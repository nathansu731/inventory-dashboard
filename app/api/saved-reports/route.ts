import crypto from "crypto"
import { NextResponse } from "next/server"
import { DynamoDBClient, GetItemCommand, PutItemCommand, QueryCommand, type AttributeValue } from "@aws-sdk/client-dynamodb"
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"
import { isWithinReportHistory, normalizePlanKey, type PlanKey } from "@/lib/plan-entitlements"

const MAX_LIMIT = 100

type SavedReportCriteria = {
  searchText: string
  status: string
  model: string
  dateFrom: string
  dateTo: string
}

type SavedReportSnapshot = {
  runCount: number
  doneCount: number
  failedCount: number
  scenarioCount?: number
  averageWmape: number | null
  averageTotalSkus: number | null
  totalSeries?: number
  highErrorSeries?: number
  assumptionsAffected?: number
  assumptionDelta?: number
  bestRunId?: string | null
  worstRunId?: string | null
  periodStart: string | null
  periodEnd: string | null
  generatedAt: string
}

type SavedReportDefinition = {
  id: string
  name: string
  criteria: SavedReportCriteria
  snapshot?: SavedReportSnapshot | null
  createdAt: string
  updatedAt: string
}

const resolveRegion = () => {
  return process.env.AWS_REGION || process.env.COGNITO_REGION || ""
}

const decodeNextToken = (token: string | null) => {
  if (!token) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(token, "base64").toString("utf8")) as { offset?: unknown }
    return Number.isFinite(Number(parsed.offset)) ? Math.max(0, Math.floor(Number(parsed.offset))) : 0
  } catch {
    return 0
  }
}

const encodeNextToken = (offset: number | null) => {
  if (offset === null) return null
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64")
}

const sanitizeCriteria = (input: unknown): SavedReportCriteria => {
  const obj = typeof input === "object" && input ? (input as Record<string, unknown>) : {}
  return {
    searchText: typeof obj.searchText === "string" ? obj.searchText : "",
    status: typeof obj.status === "string" ? obj.status : "all",
    model: typeof obj.model === "string" ? obj.model : "all",
    dateFrom: typeof obj.dateFrom === "string" ? obj.dateFrom : "",
    dateTo: typeof obj.dateTo === "string" ? obj.dateTo : "",
  }
}

const sanitizeSnapshot = (input: unknown): SavedReportSnapshot | null => {
  const obj = typeof input === "object" && input ? (input as Record<string, unknown>) : null
  if (!obj) return null

  const toCount = (value: unknown) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0
    return Math.max(0, Math.floor(value))
  }
  const toNullableNumber = (value: unknown) => {
    if (typeof value !== "number" || Number.isNaN(value)) return null
    return value
  }

  return {
    runCount: toCount(obj.runCount),
    doneCount: toCount(obj.doneCount),
    failedCount: toCount(obj.failedCount),
    scenarioCount: toCount(obj.scenarioCount),
    averageWmape: toNullableNumber(obj.averageWmape),
    averageTotalSkus: toNullableNumber(obj.averageTotalSkus),
    totalSeries: toCount(obj.totalSeries),
    highErrorSeries: toCount(obj.highErrorSeries),
    assumptionsAffected: toCount(obj.assumptionsAffected),
    assumptionDelta: toNullableNumber(obj.assumptionDelta) ?? 0,
    bestRunId: typeof obj.bestRunId === "string" ? obj.bestRunId : null,
    worstRunId: typeof obj.worstRunId === "string" ? obj.worstRunId : null,
    periodStart: typeof obj.periodStart === "string" ? obj.periodStart : null,
    periodEnd: typeof obj.periodEnd === "string" ? obj.periodEnd : null,
    generatedAt: typeof obj.generatedAt === "string" ? obj.generatedAt : new Date().toISOString(),
  }
}

const parseItem = (item: Record<string, unknown>): SavedReportDefinition | null => {
  if (typeof item.id !== "string" || typeof item.name !== "string") return null
  const criteria = sanitizeCriteria(item.criteria)
  return {
    id: item.id,
    name: item.name,
    criteria,
    snapshot: sanitizeSnapshot(item.snapshot),
    createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
    updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
  }
}

const getTenantContext = async () => {
  const { getAuthenticatedApiContext } = await import("@/lib/server-auth")
  const { getTenantIdFromToken } = await import("@/lib/auth")

  const { idToken, cookiesToSet, errorResponse, tenantRecord } = await getAuthenticatedApiContext()
  if (!idToken) {
    return { error: errorResponse, cookiesToSet, plan: "free" as PlanKey, tenantId: "" }
  }

  const tenantId = getTenantIdFromToken(idToken)
  if (!tenantId) {
    return { error: NextResponse.json({ error: "missing_tenant" }, { status: 403 }), cookiesToSet, plan: "free" as PlanKey, tenantId: "" }
  }

  return { error: null, cookiesToSet, plan: normalizePlanKey(tenantRecord?.plan), tenantId }
}

const queryAllReports = async (ddb: DynamoDBClient, tableName: string, tenantId: string) => {
  const items: Record<string, unknown>[] = []
  let exclusiveStartKey: Record<string, AttributeValue> | undefined
  do {
    const result = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "tenantId = :tenantId",
        ExpressionAttributeValues: { ":tenantId": { S: tenantId } },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    )
    items.push(...(result.Items ?? []).map((item) => unmarshall(item) as Record<string, unknown>))
    exclusiveStartKey = result.LastEvaluatedKey
  } while (exclusiveStartKey)
  return items
}

const visibleReportsForPlan = (items: SavedReportDefinition[], plan: PlanKey) => {
  const sorted = [...items].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
  if (plan === "enterprise") return sorted
  return sorted.filter((item) => isWithinReportHistory(item.createdAt, plan))
}

const withCookies = (response: NextResponse, cookiesToSet: Array<{ name: string; value: string; options: Record<string, unknown> }>) => {
  for (const cookie of cookiesToSet) {
    response.cookies.set(cookie.name, cookie.value, cookie.options)
  }
  return response
}

export async function GET(request: Request) {
  const { error, cookiesToSet, plan, tenantId } = await getTenantContext()
  if (error) return withCookies(error, cookiesToSet)

  const tableName = process.env.SAVED_REPORTS_TABLE || ""
  const region = resolveRegion()
  if (!tableName || !region) {
    return withCookies(NextResponse.json({ error: "missing_saved_reports_config" }, { status: 500 }), cookiesToSet)
  }

  const { searchParams } = new URL(request.url)
  const limitRaw = Number(searchParams.get("limit") ?? "50")
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(MAX_LIMIT, limitRaw)) : 50
  const offset = decodeNextToken(searchParams.get("nextToken")) ?? 0

  const ddb = new DynamoDBClient({ region })
  const allItems = await queryAllReports(ddb, tableName, tenantId)
  const visibleItems = visibleReportsForPlan(
    allItems
    .map((item) => parseItem(item))
    .filter((it): it is SavedReportDefinition => Boolean(it))
    , plan,
  )
  const items = visibleItems.slice(offset, offset + limit)
  const nextOffset = offset + items.length < visibleItems.length ? offset + items.length : null

  return withCookies(
    NextResponse.json({
      items,
      nextToken: encodeNextToken(nextOffset),
      historyDays: plan === "free" ? 2 * 31 : plan === "launch" ? 2 * 365 : plan === "professional" ? 5 * 365 : null,
    }),
    cookiesToSet,
  )
}

export async function POST(request: Request) {
  const { error, cookiesToSet, tenantId } = await getTenantContext()
  if (error) return withCookies(error, cookiesToSet)

  const tableName = process.env.SAVED_REPORTS_TABLE || ""
  const region = resolveRegion()
  if (!tableName || !region) {
    return withCookies(NextResponse.json({ error: "missing_saved_reports_config" }, { status: 500 }), cookiesToSet)
  }

  const payload = (await request.json().catch(() => null)) as {
    id?: string
    name?: string
    criteria?: unknown
    snapshot?: unknown
  } | null

  const name = typeof payload?.name === "string" ? payload.name.trim() : ""
  if (!name) {
    return withCookies(NextResponse.json({ error: "missing_name" }, { status: 400 }), cookiesToSet)
  }

  const id = typeof payload?.id === "string" && payload.id.trim() ? payload.id.trim() : `SR-${crypto.randomUUID()}`
  const now = new Date().toISOString()
  const criteria = sanitizeCriteria(payload?.criteria)
  const snapshot = sanitizeSnapshot(payload?.snapshot)

  const ddb = new DynamoDBClient({ region })

  let createdAt = now
  const existing = await ddb.send(
    new GetItemCommand({
      TableName: tableName,
      Key: marshall({ tenantId, id }),
      ConsistentRead: true,
    }),
  )

  if (existing.Item) {
    const parsed = unmarshall(existing.Item) as Record<string, unknown>
    if (typeof parsed.createdAt === "string" && parsed.createdAt) {
      createdAt = parsed.createdAt
    }
  }

  const item = {
    tenantId,
    id,
    name,
    criteria,
    snapshot,
    createdAt,
    updatedAt: now,
  }

  await ddb.send(
    new PutItemCommand({
      TableName: tableName,
      Item: marshall(item, { removeUndefinedValues: true }),
    }),
  )

  return withCookies(NextResponse.json(item), cookiesToSet)
}
