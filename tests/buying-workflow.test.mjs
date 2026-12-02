import assert from "node:assert/strict"
import test from "node:test"
import { convertAccountingExports } from "../lib/accounting-exports.ts"
import { buildReplenishmentRows, purchasingCsv } from "../lib/replenishments.ts"

const xero = (...lines) => ({
  name: "invoices.csv",
  text: ["InvoiceNumber,InvoiceDate,InventoryItemCode,Description,Quantity,UnitAmount,Type,Status", ...lines].join("\n"),
})
const sale = (status, units = 3, sku = "001") => ["I1", "2026-10-04", sku, "Widget", units, 4, "ACCREC", status].join(",")
const myob = (...lines) => ({
  name: "items.txt",
  text: ["{}", "Invoice No.\tDate\tItem Number\tQuantity\tSale Status\tPrice", ...lines].join("\r\n"),
})

test("Xero keeps the completed invoice in either order and deduplicates identical sales", () => {
  const paid = xero(sale("Paid"))
  const draft = xero(sale("Draft"))
  for (const files of [[draft, paid, paid], [paid, paid, draft]]) {
    const result = convertAccountingExports(files)
    assert.equal(result.ok, true, result.message)
    assert.equal(result.stats.linesUsed, 1)
    assert.equal(result.stats.duplicateInvoicesSkipped, 1)
    assert.equal(result.stats.skippedStatus, 1)
    assert.match(result.csv, /2026-10-04,001,3,4/)
  }
})
test("Xero rejects conflicting eligible copies in either order", () => {
  const a = xero(sale("Paid"))
  const b = xero(sale("Paid", 7))
  for (const files of [[a, b], [b, a]]) {
    assert.match(convertAccountingExports(files).message, /different sales lines/)
  }
})
test("credits net against sales and item descriptions require explicit opt-in", () => {
  const credit = "CN1,2026-10-04,001,Widget,1,4,ACCRECCREDIT,Paid"
  const result = convertAccountingExports([xero(sale("Paid"), credit)])
  assert.equal(result.stats.creditLines, 1)
  assert.equal(result.stats.eligibleNetUnits, 2)
  assert.equal(result.stats.forecastUnits, 2)
  const separateReturn = convertAccountingExports([xero(sale("Paid"), credit.replace("10-04", "10-05"))])
  assert.equal(separateReturn.stats.eligibleNetUnits, 2)
  assert.equal(separateReturn.stats.forecastUnits, 3)
  assert.match(result.csv, /2026-10-04,001,2,4/)
  const descriptions = [xero(sale("Paid", 3, ""))]
  assert.equal(convertAccountingExports(descriptions).canUseDescriptions, true)
  assert.match(convertAccountingExports(descriptions, { useDescriptionWhenNoItemCode: true }).csv, /Widget,3,4/)
})
test("MYOB carries quote and order statuses until a new invoice or blank separator", () => {
  const result = convertAccountingExports([myob("Q1\t04/10/2026\t001\t5\tQ\t4", "\t\t001\t5\t\t4",
    "O1\t04/10/2026\t001\t5\tO\t4", "\t\t001\t5\t\t4", "",
    "INV1\t04/10/2026\t001\t3\tI\t4", "\t\t1\t2\t\t4")])
  assert.equal(result.ok, true, result.message)
  assert.equal(result.stats.linesUsed, 2)
  assert.equal(result.stats.skippedStatus, 4)
  assert.equal(result.stats.skuCount, 2)
})
test("overlapping selections without invoice identifiers require a single file", () => {
  const file = myob("\t04/10/2026\t001\t1\tI\t5")
  assert.equal(convertAccountingExports([file]).ok, true)
  assert.match(convertAccountingExports([file, file]).message, /invoice number/i)
})

const today = new Date("2026-11-02T12:00:00Z")
const metadata = (store) => ({ sku: "001", store, ABCclass: "A" })
const daily = (store, count = 30, start = Date.UTC(2026, 10, 2)) => Array.from({ length: count }, (_, i) =>
  ({ sku: "001", store, date: new Date(start + i * 86400000).toISOString().slice(0, 10), forecast: 5 }))
const stock = (onHand = 20, asOfDate = "2026-11-02") => ({ onHand, asOfDate })

test("buying review sums demand over the policy window and preserves a zero count", () => {
  const meta = { east: { ...metadata("East"), leadTimeDays: 3, safetyStockDays: 0 } }
  const forecasts = daily("East")
  forecasts[0].forecast = 10
  const [row] = buildReplenishmentRows(meta, forecasts, 30, { "001::unknown": stock(0) }, today)
  assert.equal(row.recommendedReorderQty, 20)
  assert.equal(row.reorderByDate, "2026-11-02")
  assert.equal(row.windowEnd, "2026-11-04")
  assert.equal(row.forecastCutoff, "2026-11-01")
  assert.match(row.policySource, /from sales file/)
})
test("a shared balance cannot supply multiple stores", () => {
  const meta = { east: metadata("East"), west: metadata("West") }
  const rows = buildReplenishmentRows(meta, [...daily("East"), ...daily("West")], 30,
    { "001::unknown": stock(), "001::east": stock(10) }, today)
  assert.equal(rows.find((row) => row.store === "East").recommendedReorderQty, 45)
  assert.equal(rows.find((row) => row.store === "West").recommendedReorderQty, null)
  assert.match(rows.find((row) => row.store === "West").reason, /each location/)
  assert.equal(purchasingCsv(rows).split("\r\n").length, 2)
})
test("missing, future, undated or stale stock and incomplete forecast dates hold the purchase", () => {
  for (const [inventory, forecasts] of [
    [{}, daily("East")], [{ "001::east": stock(0, null) }, daily("East")],
    [{ "001::east": stock(0, "2026-11-03") }, daily("East")],
    [{ "001::east": stock(0, "2026-10-25") }, daily("East")],
    [{ "001::east": stock() }, daily("East", 10)],
    [{ "001::east": stock() }, daily("East", 30, Date.UTC(2025, 10, 2))],
    [{ "001::east": stock() }, daily("East").filter((_, i) => i !== 2)],
  ]) {
    const [row] = buildReplenishmentRows({ east: metadata("East") }, forecasts, 30, inventory, today)
    assert.equal(row.recommendedReorderQty, null)
    assert.equal(row.reorderByDate, null)
    assert.equal(row.predictedStockoutDate, null)
    assert.equal(purchasingCsv([row]).split("\r\n").length, 1)
  }
})
test("shortlist escapes quotes, delimiters and formula-like product codes", () => {
  const [row] = buildReplenishmentRows({ east: metadata("East") }, daily("East"), 30, { "001::east": stock() }, today)
  assert.equal(row.recommendedReorderQty, 35)
  assert.match(purchasingCsv([{ ...row, sku: '=item,"special"' }]), /"'=item,""special"""/)
})
