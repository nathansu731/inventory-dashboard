import "server-only"

import {
  DynamoDBClient,
  PutItemCommand,
  ScanCommand,
  UpdateItemCommand,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb"
import {
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider"
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"
import type Stripe from "stripe"

import { getTenantRecord, type TenantRecord } from "@/lib/tenant-users"

export type BillingPlan = "free" | "launch" | "professional" | "enterprise"

const PLAN_CAPS: Record<BillingPlan, {
  requestsPerMonth: number
  tokensPerMonth: number
  skuRunsPerMonth: number | null
  seatLimit: number | null
  storeLimit: number | null
  reportHistoryDays: number | null
}> = {
  free: { requestsPerMonth: 100, tokensPerMonth: 200000, skuRunsPerMonth: 100, seatLimit: 2, storeLimit: 1, reportHistoryDays: 2 * 31 },
  launch: { requestsPerMonth: 100, tokensPerMonth: 200000, skuRunsPerMonth: 2500, seatLimit: 5, storeLimit: 3, reportHistoryDays: 2 * 365 },
  professional: { requestsPerMonth: 500, tokensPerMonth: 2000000, skuRunsPerMonth: 10000, seatLimit: 15, storeLimit: 6, reportHistoryDays: 5 * 365 },
  enterprise: { requestsPerMonth: 2000, tokensPerMonth: 10000000, skuRunsPerMonth: null, seatLimit: null, storeLimit: null, reportHistoryDays: null },
}

const region = process.env.AWS_REGION || process.env.COGNITO_REGION || ""
const userPoolId = process.env.COGNITO_USER_POOL_ID || ""
const tenantsTable = process.env.TENANTS_TABLE || ""
const entitlementsTable = process.env.ENTITLEMENTS_TABLE || ""
const ddb = region ? new DynamoDBClient({ region }) : null

export const normalizeBillingPlan = (value: unknown): BillingPlan => {
  const plan = String(value || "").toLowerCase().trim()
  if (plan.includes("enterprise")) return "enterprise"
  if (plan === "core" || plan === "pro" || plan.includes("professional")) return "professional"
  if (plan.includes("launch")) return "launch"
  return "free"
}

export const billingPlanForPriceId = (priceId: unknown): Exclude<BillingPlan, "free" | "enterprise"> | null => {
  const value = String(priceId || "")
  const launchPriceId = process.env.STRIPE_PRICE_ID_LAUNCH || process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_LAUNCH || ""
  const professionalPriceId = process.env.STRIPE_PRICE_ID_PROFESSIONAL || process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_PROFESSIONAL || ""
  if (value && value === launchPriceId) return "launch"
  if (value && value === professionalPriceId) return "professional"
  return null
}

export const inferBillingPlan = (...values: unknown[]): BillingPlan => {
  for (const value of values) {
    const normalized = normalizeBillingPlan(value)
    if (normalized !== "free") return normalized
  }
  return "free"
}

export const subscriptionPlan = (
  subscription: Stripe.Subscription,
  ...hints: unknown[]
): BillingPlan => {
  const price = subscription.items.data[0]?.price
  return billingPlanForPriceId(price?.id) || inferBillingPlan(
    ...hints,
    subscription.metadata?.plan_key,
    subscription.metadata?.plan,
    price?.lookup_key,
    price?.nickname,
  )
}

export const subscriptionRenewsAt = (subscription: Stripe.Subscription) => {
  const epoch = subscription.items.data[0]?.current_period_end
  return typeof epoch === "number" && Number.isFinite(epoch)
    ? new Date(epoch * 1000).toISOString()
    : null
}

const findTenantByField = async (field: string, value: string): Promise<TenantRecord | null> => {
  if (!ddb || !tenantsTable || !field || !value) return null
  let exclusiveStartKey: Record<string, AttributeValue> | undefined
  do {
    const result = await ddb.send(new ScanCommand({
      TableName: tenantsTable,
      FilterExpression: "#field = :value",
      ExpressionAttributeNames: { "#field": field },
      ExpressionAttributeValues: marshall({ ":value": value }),
      ExclusiveStartKey: exclusiveStartKey,
    }))
    const first = result.Items?.[0]
    if (first) return unmarshall(first) as TenantRecord
    exclusiveStartKey = result.LastEvaluatedKey
  } while (exclusiveStartKey)
  return null
}

const resolveTenant = async ({
  tenantId,
  email,
  customerId,
}: {
  tenantId?: string
  email?: string
  customerId?: string
}) => {
  if (!ddb || !tenantsTable) return null
  if (tenantId) {
    const tenant = await getTenantRecord(ddb, tenantsTable, tenantId)
    if (tenant) return tenant
  }
  const byCustomer = customerId ? await findTenantByField("stripeCustomerId", customerId) : null
  if (byCustomer) return byCustomer
  return email ? findTenantByField("primaryUserEmail", email.toLowerCase()) : null
}

const updateTenant = async (tenantId: string, values: Record<string, unknown>) => {
  if (!ddb || !tenantsTable) throw new Error("billing_storage_not_configured")
  const cleaned = { ...values, updatedAt: new Date().toISOString() }
  const names: Record<string, string> = {}
  const expressionValues: Record<string, unknown> = {}
  const expressions: string[] = []
  for (const [key, value] of Object.entries(cleaned)) {
    if (value === undefined) continue
    names[`#${key}`] = key
    expressionValues[`:${key}`] = value
    expressions.push(`#${key} = :${key}`)
  }
  await ddb.send(new UpdateItemCommand({
    TableName: tenantsTable,
    Key: marshall({ tenantId }),
    UpdateExpression: `SET ${expressions.join(", ")}`,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: marshall(expressionValues, { removeUndefinedValues: true }),
  }))
}

const writeEntitlements = async ({
  tenantId,
  plan,
  isActive,
  stripeSubId,
  renewsAt,
}: {
  tenantId: string
  plan: BillingPlan
  isActive: boolean
  stripeSubId?: string
  renewsAt?: string | null
}) => {
  if (!ddb || !entitlementsTable) throw new Error("billing_entitlements_not_configured")
  const caps = PLAN_CAPS[plan]
  await ddb.send(new PutItemCommand({
    TableName: entitlementsTable,
    Item: marshall({
      tenantId,
      plan,
      isActive,
      stripeSubId: stripeSubId || undefined,
      renewsAt: renewsAt || undefined,
      llmRequestsPerMonth: caps.requestsPerMonth,
      llmTokensPerMonth: caps.tokensPerMonth,
      skuRunsPerMonth: caps.skuRunsPerMonth ?? undefined,
      seatLimit: caps.seatLimit ?? undefined,
      storeLimit: caps.storeLimit ?? undefined,
      reportHistoryDays: caps.reportHistoryDays ?? undefined,
      updatedAt: new Date().toISOString(),
    }, { removeUndefinedValues: true }),
  }))
}

const updateCognitoUser = async (email: string, attributes: Record<string, string>) => {
  if (!region || !userPoolId || !email) return
  const client = new CognitoIdentityProviderClient({ region })
  await client.send(new AdminUpdateUserAttributesCommand({
    UserPoolId: userPoolId,
    Username: email,
    UserAttributes: Object.entries(attributes).map(([Name, Value]) => ({ Name, Value })),
  }))
}

const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"])

export const syncBillingState = async ({
  tenantId,
  email,
  customerId,
  subscriptionId,
  status,
  plan,
  renewsAt,
  interval,
}: {
  tenantId?: string
  email?: string
  customerId?: string
  subscriptionId?: string
  status: string
  plan: BillingPlan
  renewsAt?: string | null
  interval?: string
}) => {
  const tenant = await resolveTenant({ tenantId, email, customerId })
  const resolvedTenantId = typeof tenant?.tenantId === "string" ? tenant.tenantId : ""
  if (!resolvedTenantId) throw new Error("billing_tenant_not_found")
  if (tenantId && resolvedTenantId !== tenantId) throw new Error("billing_tenant_mismatch")
  const existingCustomerId = typeof tenant?.stripeCustomerId === "string" ? tenant.stripeCustomerId : ""
  if (existingCustomerId && customerId && existingCustomerId !== customerId) {
    throw new Error("billing_customer_mismatch")
  }

  const normalizedStatus = String(status || "unknown").toLowerCase()
  const normalizedPlan = normalizeBillingPlan(plan)
  const isFree = normalizedPlan === "free"
  await updateTenant(resolvedTenantId, {
    plan: normalizedPlan,
    stripeCustomerId: customerId || existingCustomerId || undefined,
    stripeSubId: isFree ? null : subscriptionId || tenant?.stripeSubId || null,
    status: isFree ? "active" : normalizedStatus,
    renewsAt: isFree ? null : renewsAt || null,
    planInterval: isFree ? null : interval || tenant?.planInterval || null,
    isOnFreePlan: isFree,
  })
  await writeEntitlements({
    tenantId: resolvedTenantId,
    plan: normalizedPlan,
    isActive: isFree || ACTIVE_SUBSCRIPTION_STATUSES.has(normalizedStatus),
    stripeSubId: isFree ? undefined : subscriptionId,
    renewsAt: isFree ? null : renewsAt,
  })

  const resolvedEmail = email || (typeof tenant?.primaryUserEmail === "string" ? tenant.primaryUserEmail : "")
  if (resolvedEmail) {
    try {
      await updateCognitoUser(resolvedEmail, {
        "custom:plan": normalizedPlan,
        "custom:plan_interval": interval || "unknown",
        "custom:stripe_cus_id": customerId || existingCustomerId || "unknown",
        "custom:stripe_sub_id": isFree ? "unknown" : subscriptionId || "unknown",
        "custom:sub_status": isFree ? "active" : normalizedStatus,
      })
    } catch {
      // DynamoDB is the application source of truth. A stale ID token must not
      // make an otherwise successful, idempotent billing update fail.
      console.error("Unable to mirror billing state to Cognito")
    }
  }

  return {
    tenantId: resolvedTenantId,
    plan: normalizedPlan,
    status: isFree ? "active" : normalizedStatus,
  }
}
