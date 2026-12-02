export type StockCount = {
  sku: string
  store: string
  onHand: number
  asOfDate?: string | null
  scope?: "sku_store"
}

export const buildInventorySeriesKey = (sku: string, store: string) =>
  `${sku.trim().toLowerCase()}::${(store || "Unknown").trim().toLowerCase()}`

export class StockCountError extends Error {
  readonly code: "INVALID_COUNT" | "STORE_LIMIT" | "SNAPSHOT_CHANGED"
  constructor(code: StockCountError["code"], message: string) {
    super(message)
    this.code = code
  }
}

export const snapshotChanged = () =>
  new StockCountError("SNAPSHOT_CHANGED", "Stock changed while you were editing. Review the latest counts before saving.")

export function validateStockCounts(input: unknown, pairs: Record<string, { sku?: string; store?: string }>, today: string) {
  const known = new Map(Object.entries(pairs).map(([key, meta]) => {
    const [skuPart, storePart] = key.split("::")
    const sku = meta.sku || skuPart
    const store = meta.store || storePart || "Unknown"
    return [buildInventorySeriesKey(sku, store), { sku, store }]
  }))
  if (!Array.isArray(input) || !input.length || input.length > known.size) {
    throw new StockCountError("INVALID_COUNT", "Enter counts for one or more distinct items in this run.")
  }
  const seen = new Set<string>()
  return input.map((row): StockCount => {
    if (typeof row?.sku !== "string" || typeof row.store !== "string" || !row.store.trim()) {
      throw new StockCountError("INVALID_COUNT", "Each count needs a forecast SKU and store.")
    }
    const key = buildInventorySeriesKey(row.sku, row.store)
    const pair = known.get(key)
    if (!pair || seen.has(key)) throw new StockCountError("INVALID_COUNT", "Choose each SKU and store once from the selected forecast.")
    seen.add(key)
    if (typeof row.onHand !== "number" || !Number.isFinite(row.onHand) || row.onHand < 0) {
      throw new StockCountError("INVALID_COUNT", `Enter a quantity of zero or more for ${pair.sku} at ${pair.store}.`)
    }
    const date = row.asOfDate
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      throw new StockCountError("INVALID_COUNT", "Choose a valid count date on or before today (UTC).")
    }
    return { ...pair, onHand: row.onHand, asOfDate: date, scope: "sku_store" }
  })
}

export function mergeStockCounts(existing: StockCount[], edits: StockCount[], maxStores: number | null) {
  const merged = new Map(existing.map(row => [buildInventorySeriesKey(row.sku, row.store), row]))
  for (const row of edits) {
    const key = buildInventorySeriesKey(row.sku, row.store)
    const previous = merged.get(key)
    if (previous?.asOfDate && row.asOfDate && previous.asOfDate > row.asOfDate) {
      throw new StockCountError("INVALID_COUNT", `${row.sku} at ${row.store} already has a newer count dated ${previous.asOfDate}.`)
    }
    merged.set(key, row)
  }
  const rows = Array.from(merged.values())
  const stores = new Set(rows.map(row => row.store.trim().toLowerCase()))
  stores.delete("unknown")
  if (maxStores !== null && stores.size > maxStores) {
    throw new StockCountError("STORE_LIMIT", `Your plan supports ${maxStores} stock location(s). These counts would cover ${stores.size}.`)
  }
  return rows
}
