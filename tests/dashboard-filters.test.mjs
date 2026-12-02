import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"

const aliases = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith("@/lib/")) {
    return { shortCircuit: true, url: new URL("../lib/" + specifier.slice(6) + ".ts", import.meta.url).href }
  }
  return next(specifier, context)
} })
const { buildDashboardView, dashboardWmape } = await import("../lib/dashboard-view.ts")
aliases.deregister()

const date = (offset) => new Date(Date.UTC(2026, 10, 1 + offset)).toISOString().slice(0, 10)
const series = [
  { sku: "001", store: "North", risk: "Critical", forecast: 5 },
  { sku: "001", store: "South", risk: "Healthy", forecast: 8 },
  { sku: "002", store: "North", risk: "Medium", forecast: 5 },
  { sku: "003", store: "South", risk: "High", forecast: 1 },
]
const metadata = { "002": { store: "North", ABCclass: "B" }, "003::South": {} }
const daily = series.flatMap(s => Array.from({ length: 40 }, (_, i) => ({
  sku: s.sku, store: s.store, date: date(i), forecast: s.forecast * (i + 1),
}))).reverse()
const view = (days, store = "all", risk = "all", rows = daily) =>
  buildDashboardView(metadata, rows, series, [], { days, store, risk }, date(0))

test("all horizons share one forward calendar window across summaries, chart, table and details", () => {
  for (const days of [7, 14, 21, 30]) {
    const result = view(days)
    const multiplier = days * (days + 1) / 2
    assert.equal(result.start, date(0))
    assert.equal(result.end, date(days - 1))
    assert.equal(result.chart.length, days)
    assert.equal(result.chart[0].forecast, 19)
    assert.equal(result.chart.at(-1).forecast, 19 * days)
    assert.equal(result.chart.reduce((sum, r) => sum + r.forecast, 0), 19 * multiplier)
    assert.equal(result.rows.reduce((sum, r) => sum + r.forecastDemand, 0), 19 * multiplier)
    assert.deepEqual(result.topStore, ["North", 10 * multiplier])
    assert.equal(result.bySeries.get("001::South").at(-1).date, result.end)
  }
})

test("store and risk intersect, preserve duplicate SKU identities and expose empty results", () => {
  assert.deepEqual(view(7, "all", "high").rows.map(r => r.riskLevel).sort(), ["Critical", "High"])
  assert.equal(view(7, "all", "low").rows[0].store, "South")
  const medium = view(7, "North", "medium")
  assert.deepEqual(medium.rows.map(row => row.seriesKey), ["002::North"])
  assert.equal(medium.rows[0].forecastDemand, 140)
  assert.equal(medium.chart[0].seriesCount, 1)
  assert.deepEqual(view(7, "North", "low").rows, [])
  assert.equal(view(7, "North", "low").chart.length, 0)
})

test("a gap cannot pull later dates into a shorter horizon; a recorded zero stays a zero", () => {
  const result = view(7, "North", "medium", [
    { sku: "002", store: "North", date: date(0), forecast: 0 },
    { sku: "002", store: "North", date: date(9), forecast: 90 },
  ])
  assert.equal(result.rows[0].forecastDemand, 0)
  assert.deepEqual(result.chart.map(row => row.forecast), [0])
  assert.equal(view(7, "North", "medium", []).rows[0].forecastDemand, null)
  const filters = { days: 7, store: "North", risk: "medium" }
  const staggered = [
    { sku: "001", store: "South", date: date(10), forecast: 6 },
    { sku: "002", store: "North", date: date(0), forecast: 7 },
    { sku: "002", store: "North", date: date(16), forecast: 8 },
    { sku: "002", store: "North", date: date(17), forecast: 9 },
  ]
  const current = buildDashboardView(metadata, staggered, series, [], filters, date(1))
  assert.equal(current.start, date(10))
  assert.equal(current.rows[0].forecastDemand, 8)
  const archived = buildDashboardView(metadata, staggered, series, [], filters, date(99))
  assert.equal(archived.start, date(0))
  assert.equal(archived.rows[0].forecastDemand, 7)
})

test("historical accuracy uses only the selected series and weights by actual volume", () => {
  const matching = view(7, "all", "high").keys
  const metrics = [
    { sku: "001", store: "North", metrics: { absoluteError: 10, actualVolume: 100 } },
    { sku: "003", store: "South", metrics: { wmape: 20, actualVolume: 300 } },
    { sku: "001", store: "South", metrics: { absoluteError: 80, actualVolume: 100 } },
  ]
  assert.equal(dashboardWmape(matching, true, [], 40, metrics), 17.5)
  assert.equal(dashboardWmape(matching, false, [], 40, metrics), 40)
  assert.equal(dashboardWmape(matching, true, [], 40, []), null)
  assert.equal(dashboardWmape(matching, true, [
    { sku: "001", store: "North", demand: { p: 40 }, forecastBaseline: { p: 30 } },
    { sku: "001", store: "South", demand: { p: 200 }, forecastBaseline: { p: 0 } },
  ], 40, []), 25)
})

test("signals API calculates the requested dashboard and replenishment horizons", async t => {
  const dailyRows = Array.from({ length: 65 }, (_, i) => ({
    sku: "001", store: "North", forecast: 2, date: date(i),
  }))
  const data = {
    getSKUsMetadata: { status: "success", result: { "001::North": {} } },
    getDailyForecasts: { status: "success", result: dailyRows },
    getMergedSkuForecastValues: { status: "empty", result: { items: [] } },
  }
  globalThis.dashboardSignalFixture = data
  t.after(() => { delete globalThis.dashboardSignalFixture })
  const stubs = new Map([
    ["next/server", "export const NextResponse = Response"],
    ["@/lib/appsync", "export const appsyncRequest = () => ({data: globalThis.dashboardSignalFixture})"],
    ["@/lib/server-auth", 'export const getAuthenticatedApiContext = () => ({ idToken: "fixture", tokenCtx: { tenantId: "test" }, cookiesToSet: [] }); export const withAuthCookies = res => res'],
    ["@/lib/inventory-snapshot", 'export const loadInventorySnapshot = () => ({ rows: [] }); export const buildInventorySeriesKey = (sku, store) => sku + "::" + store'],
  ])
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (stubs.has(specifier)) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stubs.get(specifier)) }
    if (specifier.startsWith("@/lib/")) return { shortCircuit: true, url: new URL("../lib/" + specifier.slice(6) + ".ts", import.meta.url).href }
    return next(specifier, context)
  } })
  t.after(() => hook.deregister())
  t.mock.timers.enable({ apis: ["Date"], now: new Date(date(0)) })
  const { GET } = await import("../app/api/get-replenishment-signals/route.ts")
  for (const [query, expected] of [["", 30], ["?horizon=9", 30], ...[7, 14, 21, 30, 60].map(days => ["?horizon=" + days, days])]) {
    const response = await GET(new Request("https://example.test/api/get-replenishment-signals" + query))
    const { result } = await response.json()
    assert.equal(result.horizonDays, expected)
    assert.equal(result.items[0].horizonDemand, 2 * expected)
  }
  const { GET: monthly } = await import("../app/api/get-monthly-totals/route.ts")
  const monthlyRequest = new Request("https://example.test/api/get-monthly-totals")
  data.getMonthlyTotals = {status: "success", result: { totalRevenue: {value: 1234}, newCustomers: {value: 999} }}
  for (const artifact of ["getMergedSkuForecastValues", "getSKUsMetadata", "getDailyForecasts"]) {
    const valid = data[artifact]
    data[artifact] = { status: "error", result: {} }
    const response = await GET(new Request("https://example.test/api/get-replenishment-signals"))
    assert.equal(response.status, 503)
    assert.equal((await response.json()).error, "replenishment_data_unavailable")
    const totals = (await (await monthly(monthlyRequest)).json()).result
    assert.equal(totals.stockoutRiskSkus.value, null)
    assert.equal(totals.totalRevenue.value, 1234)
    data[artifact] = valid
  }
  data.getDailyForecasts = {status: "error", result: {}}
  data.getMergedSkuForecastValues = {status: "success", result: {items: [
    {sku: "001", store: "North", periods: [date(0)], forecastBaseline: {[date(0)]: 0}},
  ]}}
  const riskItems = async () => (await (await GET(new Request("https://example.test/api/get-replenishment-signals"))).json()).result.items
  assert.equal((await riskItems())[0].risk, "Healthy")
  assert.equal((await (await monthly(monthlyRequest)).json()).result.stockoutRiskSkus.value, 0)
  data.getDailyForecasts = {status: "empty", result: {}}
  data.getSKUsMetadata.result["002::North"] = {}
  const missingDemand = (await riskItems()).find(item => item.sku === "002")
  assert.equal(missingDemand.risk, "Unavailable")
  assert.equal(missingDemand.recommendedReorderQty, null)
  assert.equal((await (await monthly(monthlyRequest)).json()).result.stockoutRiskSkus.assessedCount, 1)
})

test("risk coverage is independent of ABC and preserves forecasts for unassessed series", () => {
  const metadata = Object.fromEntries(["A", "B", "C"].map(sku => [sku, { ABCclass: sku, store: "East" }]))
  const daily = Object.keys(metadata).map(sku => ({ sku, store: "East", date: date(0), forecast: 7 }))
  const view = (signals, risk = "all") => buildDashboardView(metadata, daily, signals, [], { store: "East", risk, days: 7 }, date(0))
  const missing = view([])
  assert.deepEqual(missing.rows.map(row => [row.abcClass, row.riskLevel]), [["A","Unavailable"], ["B","Unavailable"], ["C","Unavailable"]])
  assert.equal(missing.chart[0].forecast, 21)
  assert.equal(missing.assessed, 0)
  assert.equal(missing.unassessed, 3)
  const partial = [{ sku: "A", store: "East", risk: "Healthy" }, { sku: "C", store: "East", risk: "unexpected" }]
  assert.equal(view(partial).assessed, 1)
  assert.equal(view(partial).unassessed, 2)
  assert.deepEqual(view(partial, "low").rows.map(row => row.sku), ["A"])
  assert.equal(view(partial, "high").rows.length, 0)
  assert.equal(view([{ sku: "B", store: "East", risk: "Low" }], "low").rows[0].sku, "B")
})
