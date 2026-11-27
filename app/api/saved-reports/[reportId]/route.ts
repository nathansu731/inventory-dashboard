import { NextResponse } from "next/server"
import { DeleteItemCommand, DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb"
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"
import { isWithinReportHistory, normalizePlanKey, type PlanKey } from "@/lib/plan-entitlements"

const resolveRegion = () => {
  return process.env.AWS_REGION || process.env.COGNITO_REGION || ""
}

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
    generatedAt: typeof obj.generatedAt === "string" ? obj.generatedAt : "",
  }
}

const withCookies = (response: NextResponse, cookiesToSet: Array<{ name: string; value: string; options: Record<string, unknown> }>) => {
  for (const cookie of cookiesToSet) {
    response.cookies.set(cookie.name, cookie.value, cookie.options)
  }
  return response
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

export async function GET(_request: Request, { params }: { params: Promise<{ reportId: string }> }) {
  const { error, cookiesToSet, plan, tenantId } = await getTenantContext()
  if (error) return withCookies(error, cookiesToSet)

  const tableName = process.env.SAVED_REPORTS_TABLE || ""
  const region = resolveRegion()
  if (!tableName || !region) {
    return withCookies(NextResponse.json({ error: "missing_saved_reports_config" }, { status: 500 }), cookiesToSet)
  }

  const { reportId } = await params
  if (!reportId) {
    return withCookies(NextResponse.json({ error: "missing_report_id" }, { status: 400 }), cookiesToSet)
  }

  const ddb = new DynamoDBClient({ region })
  const result = await ddb.send(
    new GetItemCommand({
      TableName: tableName,
      Key: marshall({ tenantId, id: reportId }),
      ConsistentRead: true,
    }),
  )

  if (!result.Item) {
    return withCookies(NextResponse.json({ error: "not_found" }, { status: 404 }), cookiesToSet)
  }

  const parsed = unmarshall(result.Item) as Record<string, unknown>
  const canRead = plan === "enterprise" || isWithinReportHistory(parsed.createdAt, plan)
  if (!canRead) {
    return withCookies(NextResponse.json({ error: "report_history_restricted" }, { status: 403 }), cookiesToSet)
  }
  return withCookies(
    NextResponse.json({
      id: parsed.id,
      name: parsed.name,
      criteria: sanitizeCriteria(parsed.criteria),
      snapshot: sanitizeSnapshot(parsed.snapshot),
      createdAt: parsed.createdAt,
      updatedAt: parsed.updatedAt,
    }),
    cookiesToSet,
  )
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ reportId: string }> }) {
  const { error, cookiesToSet, tenantId } = await getTenantContext()
  if (error) return withCookies(error, cookiesToSet)

  const tableName = process.env.SAVED_REPORTS_TABLE || ""
  const region = resolveRegion()
  if (!tableName || !region) {
    return withCookies(NextResponse.json({ error: "missing_saved_reports_config" }, { status: 500 }), cookiesToSet)
  }

  const { reportId } = await params
  if (!reportId) {
    return withCookies(NextResponse.json({ error: "missing_report_id" }, { status: 400 }), cookiesToSet)
  }

  const ddb = new DynamoDBClient({ region })
  await ddb.send(
    new DeleteItemCommand({
      TableName: tableName,
      Key: marshall({ tenantId, id: reportId }),
    }),
  )

  return withCookies(NextResponse.json({ ok: true }), cookiesToSet)
}
