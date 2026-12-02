import {
  buildForecastSeriesKey,
  getForecastMetadataDisplaySku,
  getForecastMetadataDisplayStore,
  type ForecastMetadataEntry,
} from "@/lib/forecast-metadata"
import { resolveWmape } from "@/lib/forecast-metrics"
import { hasReplenishmentRisk, type ReplenishmentRiskTier } from "@/lib/replenishments"

export type DailyForecast = {
  sku: string
  store?: string
  date: string
  forecast: number
  lower80?: number
  upper80?: number
}

export type DashboardSignal = {
  sku?: string
  store?: string
  risk?: ReplenishmentRiskTier
  daysOfCover?: number | null
  horizonDemand?: number
  predictedStockoutDate?: string | null
  recommendedReorderQty?: number | null
  reorderByDate?: string | null
  reason?: string
  onHandSource?: "provided" | "estimated" | "unknown"
}

export type ForecastMetricItem = {
  sku?: string
  store?: string
  periods?: string[]
  demand?: Record<string, number | null>
  forecastBaseline?: Record<string, number | null>
}

export type SeriesValidation = {
  seriesKey?: string
  sku?: string
  store?: string
  metrics?: { actualVolume?: number | null; absoluteError?: number | null; wmape?: number | null } | null
}

type Filters = { store: string; risk: "all" | "high" | "medium" | "low"; days: number }
type Series = {
  seriesKey: string
  sku: string
  store: string
  metadata?: ForecastMetadataEntry
  signal?: DashboardSignal
}

const keyFor = (row: { sku?: string; store?: string }) => buildForecastSeriesKey(row.sku, row.store?.trim() || "Unknown")

export function buildDashboardView(
  metadata: Record<string, ForecastMetadataEntry>,
  daily: DailyForecast[],
  signals: (Omit<DashboardSignal, "risk"> & { risk?: ReplenishmentRiskTier | "Low" })[],
  forecastItems: ForecastMetricItem[],
  filters: Filters,
  today = new Date().toISOString().slice(0, 10),
) {
  const series = new Map<string, Series>()
  function addSeries(sku: string, store?: string): Series {
    const location = store?.trim() || "Unknown"
    const seriesKey = buildForecastSeriesKey(sku, location)
    const entry = series.get(seriesKey) ?? { seriesKey, sku, store: location }
    series.set(seriesKey, entry)
    return entry
  }
  for (const [key, meta] of Object.entries(metadata)) {
    addSeries(getForecastMetadataDisplaySku(key, meta), getForecastMetadataDisplayStore(key, meta)).metadata = meta
  }
  for (const row of daily) if (row.sku) addSeries(row.sku, row.store)
  for (const item of forecastItems) if (item.sku) addSeries(item.sku, item.store)
  for (const signal of signals) {
    if (!signal?.sku) continue
    const entry = addSeries(signal.sku, signal.store)
    if (signal.risk === "Low") entry.signal = { ...signal, risk: "Healthy" }
    else if (hasReplenishmentRisk(signal)) entry.signal = signal
  }

  const stores = new Set<string>()
  const keys = new Set<string>()
  const matched = []
  let assessed = 0
  let unassessed = 0
  for (const entry of series.values()) {
    stores.add(entry.store)
    const abc = entry.metadata?.ABCclass
    const riskLevel = entry.signal?.risk ?? "Unavailable"
    const riskGroup = riskLevel === "Critical" ? "high" : riskLevel === "Healthy" ? "low" : riskLevel.toLowerCase()
    if (filters.store !== "all" && filters.store !== entry.store) continue
    if (riskLevel === "Unavailable") unassessed++
    else assessed++
    if (filters.risk !== "all" && filters.risk !== riskGroup) continue
    keys.add(entry.seriesKey)
    matched.push({ ...entry, abcClass: abc ?? "—", forecastMethod: entry.metadata?.forecastMethod ?? "—", riskLevel })
  }

  // Keep one calendar window across stores, including portfolios with staggered forecast origins.
  const dates = [...new Set(daily.map(row => row.date))].sort()
  const start = dates.find(date => date >= today) ?? dates[0]
  const end = start ? new Date(Date.parse(start) + (filters.days - 1) * 86_400_000).toISOString().slice(0, 10) : undefined
  const byDate = new Map<string, { forecast: number; lower80: number | null; upper80: number | null; seriesCount: number }>()
  const bySeries = new Map<string, DailyForecast[]>()
  const totals = new Map<string, number>()
  for (const row of daily) {
    const key = keyFor(row)
    if (!keys.has(key) || !start || !end || row.date < start || row.date > end) continue
    const rows = bySeries.get(key) ?? []
    rows.push(row)
    bySeries.set(key, rows)
    totals.set(key, (totals.get(key) ?? 0) + row.forecast)
    const point = byDate.get(row.date) ?? { forecast: 0, lower80: 0, upper80: 0, seriesCount: 0 }
    point.forecast += row.forecast
    point.lower80 = point.lower80 !== null && row.lower80 != null ? point.lower80 + row.lower80 : null
    point.upper80 = point.upper80 !== null && row.upper80 != null ? point.upper80 + row.upper80 : null
    point.seriesCount += 1
    byDate.set(row.date, point)
  }

  for (const rows of bySeries.values()) rows.sort((a, b) => a.date.localeCompare(b.date))
  const chart = Array.from(byDate, ([date, values]) => ({
    date, ...values, period: new Date(date).toLocaleDateString("en-AU", { day: "2-digit", month: "short", timeZone: "UTC" }),
  })).sort((a, b) => a.date.localeCompare(b.date))
  const rows = matched.map(row => ({ ...row, forecastDemand: totals.get(row.seriesKey) ?? null }))
  const storeTotals = new Map<string, number>()
  for (const row of rows) {
    if (row.forecastDemand !== null) storeTotals.set(row.store, (storeTotals.get(row.store) ?? 0) + row.forecastDemand)
  }
  const topStore = [...storeTotals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
  return { assessed, unassessed, stores: [...stores].sort(), rows, chart, bySeries, keys, start, end, topStore }
}

export function dashboardWmape(
  keys: Set<string>,
  filtered: boolean,
  items: ForecastMetricItem[],
  portfolioWmape?: number,
  perSeries: SeriesValidation[] = [],
) {
  if (!keys.size) return null
  if (!filtered) return resolveWmape(portfolioWmape ?? undefined, items)
  const matched = perSeries.filter(row => keys.has(row.seriesKey || keyFor(row)))
  let error = 0
  let volume = 0
  for (const row of matched) {
    const metrics = row.metrics
    if (!metrics || typeof metrics.actualVolume !== "number" || metrics.actualVolume < 0) continue
    const absoluteError = metrics.absoluteError ?? (metrics.wmape != null ? metrics.wmape * metrics.actualVolume / 100 : null)
    if (absoluteError === null || !Number.isFinite(absoluteError)) continue
    error += absoluteError
    volume += metrics.actualVolume
  }
  if (volume > 0) return 100 * error / volume
  if (keys.size === 1 && matched.length === 1 && matched[0].metrics?.wmape != null) return matched[0].metrics.wmape
  return resolveWmape(undefined, items.filter(row => row.sku && keys.has(keyFor(row))))
}
