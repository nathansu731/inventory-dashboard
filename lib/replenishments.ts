type SkuMetadata = {
  sku?: string
  store?: string
  skuDesc?: string
  ABCclass?: string
  ABCpercentage?: number
}

type DailyForecast = {
  sku: string
  store?: string
  date: string
  forecast: number
}

export type ReplenishmentRiskTier = "Critical" | "High" | "Medium" | "Healthy"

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
  recommendedReorderQty: number
  leadTimeDays: number
  safetyStockDays: number
  risk: ReplenishmentRiskTier
  reason: string
}

export type InventorySnapshotLookup = Record<
  string,
  {
    onHand: number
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
  next.setDate(next.getDate() + days)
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
  inventorySnapshot: InventorySnapshotLookup = {}
): ReplenishmentRow[] => {
  const today = new Date()

  const rows: ReplenishmentRow[] = Object.entries(metadata).map(([seriesKey, meta]) => {
    const sku = meta.sku || seriesKey.split("::")[0] || seriesKey
    const store = meta.store || seriesKey.split("::")[1] || "Unknown"
    const abcClass = normalizeClass(meta.ABCclass)
    const leadTimeDays = LEAD_TIME_BY_CLASS[abcClass] ?? LEAD_TIME_BY_CLASS.C
    const safetyStockDays = SAFETY_DAYS_BY_CLASS[abcClass] ?? SAFETY_DAYS_BY_CLASS.C
    const baseCoverDays = COVER_DAYS_PROXY_BY_CLASS[abcClass] ?? COVER_DAYS_PROXY_BY_CLASS.C

    // The forecast artifact is already positioned immediately after its data cutoff.
    // Do not compare its dates with the wall clock: historical uploads still contain
    // a valid forward forecast horizon even when those ISO dates precede today.
    const seriesCandidates = dailyForecasts
      .filter((entry) => entry.sku === sku && (entry.store || "Unknown") === store)
      .filter((entry) => Boolean(parseDate(entry.date)))
      .sort((a, b) => a.date.localeCompare(b.date))
    const selectedDates = new Set(
      Array.from(new Set(seriesCandidates.map((entry) => entry.date))).slice(0, Math.max(1, horizonDays))
    )
    const series = seriesCandidates.filter((entry) => selectedDates.has(entry.date))

    const demandSeries = series.map((entry) => Math.max(0, Number(entry.forecast ?? 0)))
    const avgDailyDemand = computeAvg(demandSeries)
    const horizonDemand = demandSeries.reduce((sum, value) => sum + value, 0)
    const variability = avgDailyDemand > 0 ? computeStdDev(demandSeries) / avgDailyDemand : 0

    const coverAdjustment = variability > 0.7 ? -3 : variability > 0.4 ? -2 : variability > 0.25 ? -1 : 1
    const estimatedCoverDays = Math.max(2, baseCoverDays + coverAdjustment)
    const estimatedOnHand = Math.round(avgDailyDemand * estimatedCoverDays)
    // A snapshot row with no store is a valid SKU-wide inventory position.
    // Prefer a specific SKU-location row when present, then fall back to it.
    const providedOnHand =
      inventorySnapshot[buildInventoryLookupKey(sku, store)]?.onHand ??
      inventorySnapshot[buildInventoryLookupKey(sku, "Unknown")]?.onHand
    const effectiveOnHand = Number.isFinite(providedOnHand) ? Number(providedOnHand) : estimatedOnHand
    const onHandSource = Number.isFinite(providedOnHand) ? "provided" : "estimated"
    const daysOfCover = avgDailyDemand > 0 ? effectiveOnHand / avgDailyDemand : null

    const risk = computeRiskTier(daysOfCover, leadTimeDays, safetyStockDays)
    const predictedStockoutDate =
      daysOfCover !== null ? toIsoDate(addDays(today, Math.max(1, Math.floor(daysOfCover)))) : null
    const reorderByDate =
      predictedStockoutDate && risk !== "Healthy"
        ? toIsoDate(addDays(parseDate(predictedStockoutDate) || today, -leadTimeDays))
        : null
    const recommendedReorderQty = Math.max(
      0,
      Math.ceil((leadTimeDays + safetyStockDays) * avgDailyDemand - effectiveOnHand)
    )

    return {
      seriesKey: buildSeriesKey(sku, store),
      sku,
      skuDesc: meta.skuDesc || "N/A",
      store,
      abcClass,
      avgDailyDemand: Number(avgDailyDemand.toFixed(2)),
      horizonDemand: Math.round(horizonDemand),
      estimatedOnHand: Math.round(effectiveOnHand),
      onHandSource,
      daysOfCover: daysOfCover === null ? null : Number(daysOfCover.toFixed(1)),
      predictedStockoutDate,
      reorderByDate,
      recommendedReorderQty,
      leadTimeDays,
      safetyStockDays,
      risk,
      reason: buildRiskReason(risk, daysOfCover === null ? null : Number(daysOfCover.toFixed(1)), leadTimeDays, safetyStockDays, onHandSource),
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
    if (row.risk !== "Healthy") summary.atRisk += 1
    if (row.predictedStockoutDate && row.predictedStockoutDate <= threshold) {
      summary.stockoutIn7Days += 1
    }
  }

  return summary
}
