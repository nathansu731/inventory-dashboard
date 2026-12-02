import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import { DynamoDBClient } from "@aws-sdk/client-dynamodb"
import { S3Client } from "@aws-sdk/client-s3"
import { buildReplenishmentRows } from "../lib/replenishments.ts"
import { validateStockCounts, mergeStockCounts } from "../lib/stock-counts.ts"

const day = "2026-11-28"
const pairs = { "001::North": {}, "001::South": {}, "A": { sku: "A", store: "Unknown" } }
const count = (store, onHand, asOfDate = day) => ({ sku: "001", store, onHand, asOfDate })

test("manual counts validate all pairs, actual quantities and calendar dates", () => {
  const [row] = validateStockCounts([count(" north ", 0)], pairs, day)
  assert.deepEqual(row, { ...count("North", 0), scope: "sku_store" })
  for (const bad of [null, "", -1, "1", Infinity, NaN]) {
    assert.throws(() => validateStockCounts([count("North", bad)], pairs, day))
  }
  for (const invalidDate of [null, "2026-11-29", "2026-02-30", "2026-7-1"]) {
    assert.throws(() => validateStockCounts([count("North", 1, invalidDate)], pairs, day))
  }
  assert.throws(() => validateStockCounts([row, row], pairs, day))
  assert.throws(() => validateStockCounts([count("Elsewhere", 1)], pairs, day))
  assert.throws(() => mergeStockCounts([row], [count("North", 7, "2026-11-27")], null))
  assert.throws(() => mergeStockCounts([row], [count("South", 2)], 1))
})

test("a fractional manual count belongs to its exact store, including an unnamed store", () => {
  const stock = { "001::unknown": { onHand: 1.75, asOfDate: day, scope: "sku_store" } }
  const two = buildReplenishmentRows({ "001::Unknown": {}, "001::North": {} }, [], 30, stock, new Date(day))
  assert.equal(two.find(r => r.store === "Unknown").estimatedOnHand, 1.75)
  assert.equal(two.find(r => r.store === "North").onHandSource, "estimated")
  assert.equal(buildReplenishmentRows({ "001::North": {} }, [], 30, stock, new Date(day))[0].onHandSource, "estimated")
})

test("authenticated stock API merges, detects simultaneous edits and preserves unreadable snapshots", async t => {
  // Use the real route and persistence code. Replace only authenticated infrastructure and AWS I/O.
  const context = { idToken: "test-user", tokenCtx: { tenantId: "test-tenant" }, tenantRecord: { plan: "enterprise" }, cookiesToSet: [] }
  const dataModule = code => "data:text/javascript," + encodeURIComponent(code)
  const stubs = new Map(Object.entries({
    "next/server": 'export const NextResponse = Response',
    "@/lib/server-auth": 'export const getAuthenticatedApiContext = () => globalThis.stockTestContext; export const withAuthCookies = res => res',
    "@/lib/appsync": 'export const appsyncRequest = (...args) => globalThis.stockTestMetadata(...args)',
    "@/lib/tenant-users": 'export const getTenantsTableName = () => "test"; export const resolveAwsRegion = () => "us-east-1"',
  }))
  const hook = registerHooks({ resolve(spec, ctx, next) {
    if (stubs.has(spec)) return { shortCircuit: true, url: dataModule(stubs.get(spec)) }
    if (spec.startsWith("@/lib/")) return { shortCircuit: true, url: new URL("../lib/" + spec.slice(6) + ".ts", import.meta.url).href }
    return next(spec, ctx)
  } })
  t.after(() => { hook.deregister(); delete globalThis.stockTestContext; delete globalThis.stockTestMetadata })
  globalThis.stockTestContext = context
  globalThis.stockTestMetadata = (token, query, { runId }) => {
    assert.equal(token, "test-user")
    return { data: { getSKUsMetadata: runId === "run" ? { status: "success", result: JSON.stringify(pairs) } : { status: "empty", result: {} } } }
  }
  const originalBucket = process.env.S3_RAW_BUCKET
  process.env.S3_RAW_BUCKET = "test-bucket"
  t.after(() => { if (originalBucket === undefined) delete process.env.S3_RAW_BUCKET; else process.env.S3_RAW_BUCKET = originalBucket })
  const objects = new Map()
  let item
  let broken = false
  let lostAcknowledgement = false
  t.mock.method(S3Client.prototype, "send", async cmd => {
    const { Key, Body } = cmd.input
    if (cmd.constructor.name === "GetObjectCommand") {
      if (broken || !objects.has(Key)) throw new Error("Unavailable")
      return { Body: { transformToString: async () => objects.get(Key) } }
    }
    if (cmd.constructor.name === "PutObjectCommand") objects.set(Key, Body)
    else objects.delete(Key)
    return {}
  })
  t.mock.method(DynamoDBClient.prototype, "send", async cmd => {
    assert.equal(cmd.input.Key.tenantId.S, "test-tenant")
    if (cmd.constructor.name === "GetItemCommand") return { Item: item }
    const v = cmd.input.ExpressionAttributeValues
    if (v[":previous"]?.S !== item?.inventorySnapshotKey.S) {
      throw Object.assign(new Error("Concurrent write"), { name: "ConditionalCheckFailedException" })
    }
    assert.ok(cmd.input.ConditionExpression)
    item = v[":key"] ? { inventorySnapshotKey: v[":key"], inventorySnapshotRowCount: v[":rowCount"],
      inventorySnapshotSourceType: v[":sourceType"], inventorySnapshotAsOfDate: v[":asOfDate"] } : undefined
    if (lostAcknowledgement) {
      lostAcknowledgement = false
      throw Object.assign(new Error("Retry after successful update"), { name: "ConditionalCheckFailedException" })
    }
    return {}
  })
  const { PATCH, POST, DELETE } = await import("../app/api/inventory-snapshot/route.ts")
  const request = body => new Request("https://example.test/api/inventory-snapshot", { method: "POST", body: JSON.stringify(body) })
  const patch = (rows, expectedKey = null, runId = "run") => PATCH(request({ runId, rows, expectedKey }))
  const key = () => item.inventorySnapshotKey.S
  const saved = () => JSON.parse(objects.get(key())).rows
  assert.equal((await patch([count("North", 8)], null, "other-tenant-run")).status, 422)
  assert.equal((await patch([count("Elsewhere", 8)])).status, 400)
  assert.equal((await POST(request({ rows: [count("North", 5), count("South", 6)] }))).status, 200)
  const initial = key()
  assert.equal((await patch([count("North", 0)], initial)).status, 200)
  assert.deepEqual(saved().map(r => r.onHand), [0, 6])
  assert.equal((await patch([count("South", 8)], initial)).status, 409)
  const revision = key()
  const simultaneous = await Promise.all([patch([count("North", 1.5)], revision), patch([count("South", 2)], revision)])
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 409])
  assert.equal(objects.size, 1)
  lostAcknowledgement = true
  assert.equal((await patch([count("South", 4)], key())).status, 200)
  assert.equal(saved().find(row => row.store === "South").onHand, 4)
  broken = true
  const before = key()
  assert.equal((await patch([count("North", 10)], before)).status, 503)
  assert.equal(key(), before)
  broken = false
  assert.equal((await DELETE()).status, 200)
  assert.equal(objects.size, 0)
  globalThis.stockTestContext = { errorResponse: Response.json({}, { status: 401 }) }
  assert.equal((await patch([count("North", 8)])).status, 401)
})
