type SkuMetadata = {
  sku?: string
  store?: string
  skuDesc?: string
  ABCclass?: string
  leadTimeDays?: number | null
  safetyStockDays?: number | null
  ABCpercentage?: number
}

type DailyForecast = {
  sku: string
  store?: string
  date: string
  forecast: number
}

export type ReplenishmentRiskTier = "Critical" | "High" | "Medium" | "Healthy" | "Unavailable"

export const isAtRisk = (risk: unknown) => risk === "Critical" || risk === "High" || risk === "Medium"

export function hasReplenishmentRisk<T extends { sku?: string; risk?: unknown }>(item: T | null): item is T & { sku: string; risk: ReplenishmentRiskTier } {
  return Boolean(item?.sku && (isAtRisk(item.risk) || item.risk === "Healthy" || item.risk === "Unavailable"))
}

export type ReplenishmentRow = {
  seriesKey: string
  sku: string
  skuDesc: string
  store: string
  abcClass: string
  avgDailyDemand: number
  horizonDemand: number
  estimatedOnHand: number
  onHandSource?: "provided" | "estimated" | "unknown"
  daysOfCover: number | null
  predictedStockoutDate: string | null
  reorderByDate: string | null
  recommendedReorderQty: number | null
  policySource?: string
  inventoryAsOf?: string | null
  forecastCutoff?: string | null
  windowStart?: string | null
  windowEnd?: string | null
  leadTimeDays: number
  safetyStockDays: number
  risk: ReplenishmentRiskTier
  reason: string
}

export type InventorySnapshotLookup = Record<
  string,
  {
    onHand: number
    scope?: "sku_store"
    asOfDate?: string | null
  }
>

type RiskSummary = {
  totalSkus: number
  critical: number
  high: number
  medium: number
  healthy: number
  atRisk: number
  stockoutIn7Days: number
}

const LEAD_TIME_BY_CLASS: Record<string, number> = {
  A: 7,
  B: 14,
  C: 21,
}

const SAFETY_DAYS_BY_CLASS: Record<string, number> = {
  A: 4,
  B: 6,
  C: 8,
}

const COVER_DAYS_PROXY_BY_CLASS: Record<string, number> = {
  A: 8,
  B: 14,
  C: 22,
}

const riskScore = (risk: ReplenishmentRiskTier) => {
  if (risk === "Critical") return 4
  if (risk === "High") return 3
  if (risk === "Medium") return 2
  return 1
}

const normalizeClass = (abcClass?: string) => {
  const value = (abcClass || "C").toUpperCase()
  return value === "A" || value === "B" || value === "C" ? value : "C"
}

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10)

const addDays = (date: Date, days: number) => {
  const next = new Date(date)
  next.setUTCDate(next.getUTCDate() + days)
  return next
}

const parseDate = (value: string) => {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

const computeAvg = (values: number[]) => {
  if (!values.length) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

const computeStdDev = (values: number[]) => {
  if (values.length < 2) return 0
  const mean = computeAvg(values)
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  return Math.sqrt(variance)
}

const computeRiskTier = (daysOfCover: number | null, leadTimeDays: number, safetyStockDays: number): ReplenishmentRiskTier => {
  if (daysOfCover === null) return "Healthy"
  if (daysOfCover <= Math.max(3, Math.ceil(leadTimeDays * 0.6))) return "Critical"
  if (daysOfCover <= leadTimeDays) return "High"
  if (daysOfCover <= leadTimeDays + safetyStockDays) return "Medium"
  return "Healthy"
}

const buildSeriesKey = (sku: string, store: string) => `${sku}::${store}`
const buildInventoryLookupKey = (sku: string, store: string) =>
  `${sku.trim().toLowerCase()}::${(store || "Unknown").trim().toLowerCase()}`

const buildRiskReason = (
  risk: ReplenishmentRiskTier,
  daysOfCover: number | null,
  leadTimeDays: number,
  safetyStockDays: number,
  onHandSource?: "provided" | "estimated" | "unknown"
) => {
  const inventoryNote = onHandSource === "estimated" ? " Inventory is estimated." : ""
  if (daysOfCover === null) {
    return `No positive forecast demand exists in the selected horizon, so days of cover is not applicable.${inventoryNote}`
  }
  if (risk === "Critical") {
    return `Days of cover (${daysOfCover.toFixed(1)}) is below 60% of lead time (${leadTimeDays}d).${inventoryNote}`
  }
  if (risk === "High") {
    return `Days of cover (${daysOfCover.toFixed(1)}) is below lead time (${leadTimeDays}d).${inventoryNote}`
  }
  if (risk === "Medium") {
    return `Days of cover (${daysOfCover.toFixed(1)}) is inside the lead time + safety stock buffer (${leadTimeDays + safetyStockDays}d).${inventoryNote}`
  }
  return `Coverage is above the lead time + safety stock buffer.${inventoryNote}`
}

export const buildReplenishmentRows = (
  metadata: Record<string, SkuMetadata>,
  dailyForecasts: DailyForecast[],
  horizonDays = 30,
  inventorySnapshot: InventorySnapshotLookup = {},
  today = new Date()
): ReplenishmentRow[] => {
  const planningDate = toIsoDate(today)
  const tomorrow = toIsoDate(addDays(today, 1))
  const oldestCount = toIsoDate(addDays(today, -7))
  const locations = new Map<string, Set<string>>()
  for (const [key, meta] of Object.entries(metadata)) {
    const sku = (meta.sku || key.split("::")[0]).trim().toLowerCase()
    const store = (meta.store || key.split("::")[1] || "Unknown").trim().toLowerCase()
    const stores = locations.get(sku) || new Set<string>()
    stores.add(store)
    locations.set(sku, stores)
  }
  const forecastsBySeries = new Map<string, DailyForecast[]>()
  for (const row of dailyForecasts) {
    if (!parseDate(row.date) || !Number.isFinite(row.forecast)) continue
    const key = buildSeriesKey(row.sku, row.store || "Unknown")
    const series = forecastsBySeries.get(key) || []
    series.push(row)
    forecastsBySeries.set(key, series)
  }

  const rows: ReplenishmentRow[] = Object.entries(metadata).map(([seriesKey, meta]) => {
    const sku = meta.sku || seriesKey.split("::")[0] || seriesKey
    const store = meta.store || seriesKey.split("::")[1] || "Unknown"
    const abcClass = normalizeClass(meta.ABCclass)
    const providedLead = typeof meta.leadTimeDays === "number" && Number.isFinite(meta.leadTimeDays) && meta.leadTimeDays > 0
    const providedSafety = typeof meta.safetyStockDays === "number" && Number.isFinite(meta.safetyStockDays) && meta.safetyStockDays >= 0
    const leadTimeDays = providedLead ? Math.ceil(meta.leadTimeDays!) : LEAD_TIME_BY_CLASS[abcClass]
    const safetyStockDays = providedSafety ? Math.ceil(meta.safetyStockDays!) : SAFETY_DAYS_BY_CLASS[abcClass]
    const policySource = "Lead time " + (providedLead ? "from sales file" : "from class " + abcClass) +
      ", safety stock " + (providedSafety ? "from sales file" : "from class " + abcClass)
    const baseCoverDays = COVER_DAYS_PROXY_BY_CLASS[abcClass] ?? COVER_DAYS_PROXY_BY_CLASS.C

    const available = (forecastsBySeries.get(buildSeriesKey(sku, store)) || [])
      .sort((a, b) => a.date.localeCompare(b.date))
    const forecastCutoff = available.length ? toIsoDate(addDays(new Date(available[0].date), -1)) : null
    const upcoming = available.filter((row) => row.date >= planningDate)
    const series = (upcoming.length ? upcoming : available).slice(0, Math.max(1, horizonDays))
    const windowStart = series[0]?.date || null
    const windowEnd = series.at(-1)?.date || null
    const policyDays = leadTimeDays + safetyStockDays
    const policyWindow = upcoming.slice(0, policyDays)
    const hasCurrentForecast = policyWindow.length === policyDays &&
      (windowStart === planningDate || windowStart === tomorrow) &&
      policyWindow.every((row, i) => row.date === toIsoDate(addDays(new Date(windowStart), i)))

    const demandSeries = series.map((entry) => Math.max(0, Number(entry.forecast ?? 0)))
    const avgDailyDemand = computeAvg(demandSeries)
    const horizonDemand = demandSeries.reduce((sum, value) => sum + value, 0)
    const variability = avgDailyDemand > 0 ? computeStdDev(demandSeries) / avgDailyDemand : 0

    const coverAdjustment = variability > 0.7 ? -3 : variability > 0.4 ? -2 : variability > 0.25 ? -1 : 1
    const estimatedCoverDays = Math.max(2, baseCoverDays + coverAdjustment)
    const estimatedOnHand = Math.round(avgDailyDemand * estimatedCoverDays)
    const sharedStock = inventorySnapshot[buildInventoryLookupKey(sku, "Unknown")]
    const oneLocation = locations.get(sku.trim().toLowerCase())?.size === 1
    const exact = store.trim().toLowerCase() !== "unknown" ? inventorySnapshot[buildInventoryLookupKey(sku, store)] : undefined
    const sharedApplies = sharedStock?.scope === "sku_store" ? store.trim().toLowerCase() === "unknown" : oneLocation
    const stock = exact || (sharedApplies ? sharedStock : undefined)
    const inventoryAsOf = stock?.asOfDate || null
    const dated = inventoryAsOf && /^\d{4}-\d{2}-\d{2}$/.test(inventoryAsOf) && parseDate(inventoryAsOf)
    const hasFreshStock = dated && toIsoDate(dated) === inventoryAsOf && inventoryAsOf >= oldestCount && inventoryAsOf <= planningDate
    const provided = Number.isFinite(stock?.onHand) && Number(stock?.onHand) >= 0
    const effectiveOnHand = provided ? stock!.onHand : estimatedOnHand
    const onHandSource = provided ? "provided" : "estimated"
    let hold = ""
    if (!provided) hold = sharedStock && !oneLocation ? "Upload a separate stock count for each location." : "Upload a stock count for this item and location."
    else if (!hasFreshStock) hold = "Provide a stock count dated within the past seven days."
    else if (!hasCurrentForecast) hold = "Refresh sales history or extend the forecast to cover the full lead time and safety buffer."
    const daysOfCover = avgDailyDemand > 0 ? effectiveOnHand / avgDailyDemand : null

    const risk = !series.length ? "Unavailable" : computeRiskTier(daysOfCover, leadTimeDays, safetyStockDays)
    const predictedStockoutDate =
      !hold && daysOfCover !== null ? toIsoDate(addDays(new Date(windowStart!), Math.max(0, Math.floor(daysOfCover)))) : null
    const policyDemand = policyWindow.reduce((total, row) => total + Math.max(0, row.forecast), 0)
    const recommendedReorderQty = hold ? null : Math.max(0, Math.ceil(policyDemand - effectiveOnHand))
    const deadline = predictedStockoutDate ? toIsoDate(addDays(new Date(predictedStockoutDate), -leadTimeDays)) : planningDate
    const reorderByDate = recommendedReorderQty && recommendedReorderQty > 0 ? (deadline < planningDate ? planningDate : deadline) : null

    return {
      seriesKey: buildSeriesKey(sku, store),
      sku,
      skuDesc: meta.skuDesc || "N/A",
      store,
      abcClass,
      avgDailyDemand: Number(avgDailyDemand.toFixed(2)),
      horizonDemand: Math.round(horizonDemand),
      estimatedOnHand: effectiveOnHand,
      onHandSource,
      daysOfCover: daysOfCover === null ? null : Number(daysOfCover.toFixed(1)),
      predictedStockoutDate,
      reorderByDate,
      policySource,
      inventoryAsOf, forecastCutoff, windowStart, windowEnd: policyWindow.at(-1)?.date || windowEnd,
      recommendedReorderQty,
      leadTimeDays,
      safetyStockDays,
      risk,
      reason: !series.length ? "Forecast demand is unavailable for this item and location." : hold || buildRiskReason(risk, daysOfCover === null ? null : Number(daysOfCover.toFixed(1)), leadTimeDays, safetyStockDays, onHandSource),
    }
  })

  return rows.sort((a, b) => {
    const byRisk = riskScore(b.risk) - riskScore(a.risk)
    if (byRisk !== 0) return byRisk
    if (!a.predictedStockoutDate && !b.predictedStockoutDate) return a.sku.localeCompare(b.sku)
    if (!a.predictedStockoutDate) return 1
    if (!b.predictedStockoutDate) return -1
    return a.predictedStockoutDate.localeCompare(b.predictedStockoutDate)
  })
}

export const summarizeReplenishment = (rows: ReplenishmentRow[]): RiskSummary => {
  const summary: RiskSummary = {
    totalSkus: rows.length,
    critical: 0,
    high: 0,
    medium: 0,
    healthy: 0,
    atRisk: 0,
    stockoutIn7Days: 0,
  }

  const today = new Date()
  const threshold = toIsoDate(addDays(today, 7))

  for (const row of rows) {
    if (row.risk === "Critical") summary.critical += 1
    if (row.risk === "High") summary.high += 1
    if (row.risk === "Medium") summary.medium += 1
    if (row.risk === "Healthy") summary.healthy += 1
    if (isAtRisk(row.risk)) summary.atRisk += 1
    if (row.predictedStockoutDate && row.predictedStockoutDate <= threshold) {
      summary.stockoutIn7Days += 1
    }
  }

  return summary
}

export const purchasingCsv = (rows: ReplenishmentRow[]) => {
  const cells = (values: (string | number | null | undefined)[]) => values.map((value) => {
    let cell = String(value ?? "")
    if (typeof value === "string" && /^\s*[=+@-]|^[\t\r\n]/.test(cell)) cell = "'" + cell
    return '"' + cell.replaceAll('"', '""') + '"'
  }).join(",")
  return [
    cells(["SKU", "Location", "Suggested quantity", "Reorder by", "On hand", "Stock as of", "Forecast cutoff",
      "Demand from", "Demand to", "Lead time (days)", "Safety stock (days)", "Policy", "Reason"]),
    ...rows.filter((row) => (row.recommendedReorderQty ?? 0) > 0).map((row) =>
      cells([row.sku, row.store, row.recommendedReorderQty, row.reorderByDate, row.estimatedOnHand, row.inventoryAsOf,
        row.forecastCutoff, row.windowStart, row.windowEnd, row.leadTimeDays, row.safetyStockDays, row.policySource, row.reason])),
  ].join("\r\n")
}
