import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"
import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb"
import Stripe from "stripe"

const customer = "cus_fixture"
const tenantId = "workspace"
const secret = "whsec_local_test"
Object.assign(process.env, { AWS_REGION: "us-east-1", TENANTS_TABLE: "tenants", ENTITLEMENTS_TABLE: "entitlements",
  COGNITO_USER_POOL_ID: "", STRIPE_WEBHOOK_SECRET: secret, STRIPE_PRICE_ID_LAUNCH: "price_launch",
  STRIPE_PRICE_ID_PROFESSIONAL: "price_professional" })
globalThis.fixtureStripe = new Stripe("sk_test_fixture")
const stubs = new Map([
  ["server-only", ""],
  ["next/server", "export const NextResponse = Response"],
  ["@/lib/stripe", "export const stripe = globalThis.fixtureStripe"],
  ["@/lib/server-auth", "export const getAuthenticatedApiContext = () => globalThis.billingAuth; export const withAuthCookies = response => response"],
  ["@/lib/auth", "export const decodeJwtPayload = () => null; export const getTenantIdFromToken = () => null"],
])
const hook = registerHooks({ resolve(name, ctx, next) {
  if (stubs.has(name)) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stubs.get(name)) }
  if (name.startsWith("@/lib/")) return { shortCircuit: true, url: new URL("../lib/" + name.slice(6) + ".ts", import.meta.url).href }
  return next(name, ctx)
} })
const { POST: webhook } = await import("../app/api/stripe/webhook/route.ts")
const { POST: checkoutReturn } = await import("../app/api/billing/reconcile/route.ts")
hook.deregister()

const subscription = (id = "sub_old", status = "active", plan = "launch", created = 1) => ({
  id, customer, created, status, metadata: { tenant_id: tenantId, plan_key: plan },
  items: { data: [{ current_period_end: 1800000000, price: { id: "price_" + plan, recurring: { interval: "month" } } }] },
})
const checkout = sub => ({ id: "cs_fixture", mode: "subscription", status: "complete", payment_status: "paid", customer,
  subscription: sub, metadata: { tenant_id: tenantId, user_sub: "admin", plan_key: "launch" } })
function deliver(type, object, validSignature = true) {
  const payload = JSON.stringify({ id: "evt_fixture", type, created: 1700000000, data: { object } })
  const signature = globalThis.fixtureStripe.webhooks.generateTestHeaderString({ payload, secret: validSignature ? secret : "wrong-secret" })
  return webhook(new Request("https://fixture.test/api/stripe/webhook", { method: "POST", body: payload, headers: { "stripe-signature": signature } }))
}
const returnedCheckout = () => checkoutReturn(new Request("https://fixture.test/api/billing/reconcile", {
  method: "POST", body: JSON.stringify({ sessionId: "cs_fixture" }),
}))

function fixture(t) {
  const state = { tenant: { tenantId, primaryUserEmail: "admin@example.test" }, subscriptions: [subscription()],
    entitlements: null, reads: 0, conflictCount: 0, beforeWrite: null, failRead: false, denyWrite: false }
  globalThis.billingAuth = { tokenCtx: { tenantId, sub: "admin" }, tenantRecord: state.tenant, cookiesToSet: [] }
  t.mock.method(globalThis.fixtureStripe.subscriptions, "list", async function* (args) {
    assert.deepEqual(args, { customer, status: "all", limit: 100 })
    state.reads++
    if (state.failRead) throw new Error("Stripe read unavailable")
    yield* structuredClone(state.subscriptions)
  })
  t.mock.method(globalThis.fixtureStripe.checkout.sessions, "retrieve", async () => checkout(subscription()))
  t.mock.method(globalThis.fixtureStripe.customers, "retrieve", async () => ({ email: state.tenant.primaryUserEmail }))
  t.mock.method(DynamoDBClient.prototype, "send", async cmd => {
    const input = cmd.input
    if (cmd.constructor.name === "GetItemCommand") {
      assert.equal(input.TableName, "tenants")
      assert.equal(input.ConsistentRead, true)
      return { Item: unmarshall(input.Key).tenantId === tenantId ? marshall(state.tenant) : undefined }
    }
    if (cmd.constructor.name === "ScanCommand") {
      const field = input.ExpressionAttributeNames["#field"]
      return { Items: state.tenant[field] === unmarshall(input.ExpressionAttributeValues)[":value"] ? [marshall(state.tenant)] : [] }
    }
    assert.equal(cmd.constructor.name, "TransactWriteItemsCommand")
    assert.equal(input.TransactItems.length, 2)
    const [{Update: update}, {Put: put}] = input.TransactItems
    assert.equal(update.TableName, "tenants")
    assert.equal(put.TableName, "entitlements")
    assert.equal(unmarshall(update.Key).tenantId, tenantId)
    const values = unmarshall(update.ExpressionAttributeValues)
    const entitlement = unmarshall(put.Item)
    assert.equal(entitlement.tenantId, tenantId)
    assert.equal(entitlement.plan, values[":plan"])
    assert.match(update.UpdateExpression, /#billingRevision = :billingRevision/)
    assert.match(update.ConditionExpression, values[":previous"] === undefined ? /attribute_not_exists\(#billingRevision\)/ : /#billingRevision = :previous/)
    if (state.beforeWrite) await state.beforeWrite()
    if (state.denyWrite) throw new Error("Transaction not permitted")
    if (state.tenant.billingRevision !== values[":previous"]) {
      state.conflictCount++
      throw Object.assign(new Error("concurrent commit"), { name: "TransactionCanceledException", CancellationReasons: [{ Code: "ConditionalCheckFailed" }] })
    }
    for (const key of Object.values(update.ExpressionAttributeNames)) state.tenant[key] = values[":" + key]
    state.entitlements = entitlement
    return {}
  })
  return state
}

test("a delayed paid checkout, repeated update and failed invoice cannot revive a canceled plan", async t => {
  const state = fixture(t)
  const old = subscription()
  assert.equal((await deliver("checkout.session.completed", checkout(old.id))).status, 200)
  assert.equal(state.tenant.plan, "launch")
  assert.equal(state.entitlements.skuRunsPerMonth, 2500)
  state.subscriptions = [subscription(old.id, "canceled")]
  const events = [
    ["customer.subscription.deleted", state.subscriptions[0]],
    ["customer.subscription.updated", old],
    ["checkout.session.completed", checkout(old.id)],
    ["invoice.payment_failed", { customer, parent: { subscription_details: { subscription: old.id, metadata: old.metadata } } }],
  ]
  for (const [type, object] of events) {
    assert.equal((await deliver(type, object)).status, 200)
    assert.equal(state.tenant.plan, "free")
    assert.equal(state.tenant.stripeSubId, null)
    assert.equal(state.entitlements.skuRunsPerMonth, 100)
    assert.equal(state.entitlements.reportHistoryDays, 62)
  }
  assert.equal((await returnedCheckout()).status, 200)
  assert.equal(state.tenant.plan, "free")
})

test("an old cancellation keeps the replacement subscription and its actual current price", async t => {
  const state = fixture(t)
  const replacement = subscription("sub_new", "active", "professional", 2)
  replacement.metadata.plan_key = "launch"
  state.subscriptions = [subscription("sub_old", "canceled"), subscription("sub_late", "incomplete", "launch", 3), replacement]
  assert.equal((await deliver("customer.subscription.deleted", state.subscriptions[0])).status, 200)
  assert.equal(state.tenant.stripeSubId, replacement.id)
  assert.equal(state.tenant.plan, "professional")
  assert.equal(state.entitlements.skuRunsPerMonth, 10000)
  assert.equal(state.entitlements.reportHistoryDays, 1825)
})

test("a racing checkout retries its Stripe read after a newer cancellation has committed", async t => {
  const state = fixture(t)
  const paused = Promise.withResolvers()
  const resume = Promise.withResolvers()
  state.beforeWrite = async () => { state.beforeWrite = null; paused.resolve(); await resume.promise }
  const pending = returnedCheckout()
  await paused.promise
  try {
    state.subscriptions = [subscription("sub_old", "canceled")]
    assert.equal((await deliver("customer.subscription.deleted", state.subscriptions[0])).status, 200)
  } finally { resume.resolve() }
  assert.equal((await pending).status, 200)
  assert.equal(state.conflictCount, 1)
  assert.equal(state.reads, 3)
  assert.equal(state.tenant.billingRevision, 2)
  assert.equal(state.tenant.plan, "free")
  assert.equal(state.entitlements.plan, "free")
})

test("signature, account ownership, unknown prices and provider or database failure protect existing billing", async t => {
  const state = fixture(t)
  const old = subscription()
  assert.equal((await deliver("customer.subscription.updated", old, false)).status, 400)
  assert.equal(state.reads, 0)
  globalThis.billingAuth.tokenCtx.sub = "another-admin"
  assert.equal((await returnedCheckout()).status, 403)
  state.subscriptions = [{ ...old, metadata: { tenant_id: "someone-else" } }]
  assert.equal((await deliver("customer.subscription.updated", old)).status, 500)
  state.subscriptions = []
  assert.equal((await deliver("customer.subscription.deleted", old)).status, 500)
  state.subscriptions = [subscription("sub_old", "active", "unrecognized")]
  assert.equal((await deliver("customer.subscription.updated", old)).status, 500)
  state.failRead = true
  assert.equal((await deliver("invoice.payment_failed", { customer, subscription: old.id, customer_email: state.tenant.primaryUserEmail })).status, 500)
  state.failRead = false
  state.subscriptions = [old]
  state.denyWrite = true
  assert.equal((await deliver("customer.subscription.updated", old)).status, 500)
  assert.equal(state.tenant.billingRevision, undefined)
  assert.equal(state.entitlements, null)
})

test("a legacy subscription without tenant metadata resolves its bound customer and ignores another workspace", async t => {
  const state = fixture(t)
  state.tenant.stripeCustomerId = customer
  const legacy = { ...subscription(), metadata: {} }
  state.subscriptions = [legacy, { ...subscription("sub_other", "active", "professional", 3), metadata: { tenant_id: "elsewhere" } }]
  assert.equal((await deliver("customer.subscription.updated", legacy)).status, 200)
  assert.equal(state.tenant.stripeSubId, legacy.id)
  assert.equal(state.entitlements.plan, "launch")
})
