import "server-only"

import {
  DynamoDBClient,
  TransactWriteItemsCommand,
  ScanCommand,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb"
import {
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider"
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"
import type Stripe from "stripe"
import { stripe } from "@/lib/stripe"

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

const subscriptionPlan = (subscription: Stripe.Subscription): BillingPlan => {
  const price = subscription.items.data[0]?.price
  return billingPlanForPriceId(price?.id) || inferBillingPlan(
    subscription.metadata?.plan_key,
    subscription.metadata?.plan,
    price?.lookup_key,
    price?.nickname,
  )
}

const subscriptionRenewsAt = (subscription: Stripe.Subscription) => {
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

const resolveTenantId = async ({
  tenantId,
  email,
  customerId,
}: {
  tenantId?: string
  email?: string
  customerId?: string
}) => {
  if (!ddb || !tenantsTable) return null
  if (tenantId) return tenantId
  const byCustomer = customerId ? await findTenantByField("stripeCustomerId", customerId) : null
  if (byCustomer) return byCustomer.tenantId
  return email ? (await findTenantByField("primaryUserEmail", email.toLowerCase()))?.tenantId : null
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

type BillingReference = {
  customerId: string
  subscriptionId: string
  tenantId?: string
  email?: string
}

function subscriptionRank(sub: Stripe.Subscription) {
  if (sub.status === "active" || sub.status === "trialing") return 2
  return ACTIVE_SUBSCRIPTION_STATUSES.has(sub.status) ? 1 : 0
}

function compareSubscriptions(a: Stripe.Subscription, b: Stripe.Subscription) {
  return subscriptionRank(a) - subscriptionRank(b) || a.created - b.created || a.id.localeCompare(b.id)
}

async function currentSubscription(ref: BillingReference, tenant: TenantRecord) {
  let selected: Stripe.Subscription | null = null
  let foundSource = false
  // Old cancellation and checkout deliveries can refer to a replaced subscription.
  // Stripe's async iterator traverses all pages, including canceled subscriptions.
  for await (const sub of stripe.subscriptions.list({ customer: ref.customerId, status: "all", limit: 100 })) {
    if (sub.metadata.tenant_id && sub.metadata.tenant_id !== tenant.tenantId) {
      if (sub.id === ref.subscriptionId) throw new Error("billing_tenant_mismatch")
      continue
    }
    const source = sub.id === ref.subscriptionId
    if (source) foundSource = true
    if (sub.status === "canceled" || sub.status === "incomplete_expired") continue
    const plan = subscriptionPlan(sub)
    if (plan === "free") {
      if (source || sub.id === tenant.stripeSubId || sub.metadata.tenant_id === tenant.tenantId) throw new Error("billing_plan_not_found")
      continue
    }
    // Legacy subscriptions can predate tenant metadata. Only consider additional legacy
    // subscriptions once this workspace is bound to the Stripe customer.
    if (!source && !sub.metadata.tenant_id && sub.id !== tenant.stripeSubId && tenant.stripeCustomerId !== ref.customerId) continue
    if (!selected || compareSubscriptions(sub, selected) > 0) selected = sub
  }
  if (!foundSource) throw new Error("billing_subscription_not_found")
  return selected
}

async function mirrorBilling(email: string, tenant: TenantRecord) {
  if (!email || !userPoolId) return
  try {
    // A newer webhook may commit while Cognito is updating. Catch up to the
    // authoritative tenant row before leaving the best-effort identity mirror.
    for (let attempt = 0; attempt < 3; attempt++) {
      await updateCognitoUser(email, {
        "custom:plan": String(tenant.plan),
        "custom:plan_interval": String(tenant.planInterval || "unknown"),
        "custom:stripe_cus_id": String(tenant.stripeCustomerId || "unknown"),
        "custom:stripe_sub_id": String(tenant.stripeSubId || "unknown"),
        "custom:sub_status": String(tenant.status),
      })
      const latest = await getTenantRecord(ddb!, tenantsTable, String(tenant.tenantId))
      if (!latest || latest.billingRevision === tenant.billingRevision) return
      tenant = latest
    }
  } catch {
    console.error("Unable to mirror billing state to Cognito")
  }
}

// Read the tenant revision before contacting Stripe. A losing writer must read
// Stripe again, even when the competing events have the same creation second.
export const reconcileStripeBilling = async (ref: BillingReference) => {
  if (!ddb || !tenantsTable || !entitlementsTable) throw new Error("billing_storage_not_configured")
  if (!ref.customerId || !ref.subscriptionId) throw new Error("missing_billing_reference")
  const tenantId = await resolveTenantId(ref)
  if (!tenantId) throw new Error("billing_tenant_not_found")
  for (let attempt = 0; attempt < 3; attempt++) {
    const tenant = await getTenantRecord(ddb, tenantsTable, tenantId)
    if (!tenant) throw new Error("billing_tenant_not_found")
    if (tenant.stripeCustomerId && tenant.stripeCustomerId !== ref.customerId) throw new Error("billing_customer_mismatch")
    const sub = await currentSubscription(ref, tenant)
    const plan = sub ? subscriptionPlan(sub) : "free"
    const status = sub?.status ?? "active"
    const renewsAt = sub ? subscriptionRenewsAt(sub) : null
    const planInterval = sub?.items.data[0]?.price?.recurring?.interval ?? null
    const revision = Number(tenant.billingRevision ?? 0) + 1
    const updatedAt = new Date().toISOString()
    const fields = { plan, status, stripeCustomerId: ref.customerId, stripeSubId: sub?.id ?? null, renewsAt, planInterval,
      isOnFreePlan: !sub, billingRevision: revision, updatedAt }
    const names = Object.keys(fields)
    const values = Object.fromEntries(Object.entries(fields).map(([key, value]) => [":" + key, value]))
    const caps = PLAN_CAPS[plan]
    try {
      await ddb.send(new TransactWriteItemsCommand({ TransactItems: [
        { Update: {
          TableName: tenantsTable, Key: marshall({ tenantId }),
          UpdateExpression: "SET " + names.map(key => `#${key} = :${key}`).join(", "),
          ConditionExpression: "attribute_exists(tenantId) AND " + (tenant.billingRevision == null
            ? "attribute_not_exists(#billingRevision)" : "#billingRevision = :previous"),
          ExpressionAttributeNames: Object.fromEntries(names.map(key => ["#" + key, key])),
          ExpressionAttributeValues: marshall(tenant.billingRevision == null ? values : { ...values, ":previous": tenant.billingRevision }),
        } },
        { Put: {
          TableName: entitlementsTable,
          Item: marshall({ tenantId, plan, isActive: !sub || ACTIVE_SUBSCRIPTION_STATUSES.has(status),
            stripeSubId: sub?.id, renewsAt: renewsAt ?? undefined,
            llmRequestsPerMonth: caps.requestsPerMonth, llmTokensPerMonth: caps.tokensPerMonth,
            skuRunsPerMonth: caps.skuRunsPerMonth ?? undefined, seatLimit: caps.seatLimit ?? undefined,
            storeLimit: caps.storeLimit ?? undefined, reportHistoryDays: caps.reportHistoryDays ?? undefined, updatedAt,
          }, { removeUndefinedValues: true }),
        } },
      ] }))
    } catch (error) {
      const canceled = error as { name?: string; CancellationReasons?: { Code?: string }[] }
      if (attempt < 2 && canceled.name === "TransactionCanceledException" &&
        canceled.CancellationReasons?.some(reason => reason.Code === "ConditionalCheckFailed" || reason.Code === "TransactionConflict")) continue
      throw error
    }
    await mirrorBilling(String(tenant.primaryUserEmail || ref.email || ""), { ...tenant, ...fields })
    return { tenantId, plan, status }
  }
  throw new Error("billing_update_conflict")
}
