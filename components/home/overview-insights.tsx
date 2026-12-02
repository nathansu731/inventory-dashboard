"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { hasReplenishmentRisk, isAtRisk, type ReplenishmentRiskTier, type ReplenishmentRow } from "@/lib/replenishments"
import { OverviewInsightDetails, type OverviewInsightDetail } from "./overview-insight-details"
import { buildForecastSeriesKey, getForecastMetadata } from "@/lib/forecast-metadata"

type SkuMetadata = {
  sourceRunId?: string | null
  store?: string
  skuDesc?: string
  forecastMethod?: string
  ABCclass?: string
}

type ForecastItem = {
  sourceRunId?: string | null
  sku: string
  store?: string
  periods?: string[]
  demand?: Record<string, number | string | null>
  forecastBaseline?: Record<string, number | string | null>
}

type ForecastValuesPayload = {
  items?: ForecastItem[]
}

type ReplenishmentSignalItem = {
  seriesKey?: string
  sku: string
  store?: string
  skuDesc?: string
  abcClass?: string
  avgDailyDemand?: number
  horizonDemand?: number
  onHand?: number
  inventoryAsOf?: string | null
  onHandSource?: "provided" | "estimated" | "unknown"
  daysOfCover?: number | null
  predictedStockoutDate?: string | null
  reorderByDate?: string | null
  recommendedReorderQty?: number | null
  leadTimeDays?: number
  safetyStockDays?: number
  risk?: ReplenishmentRiskTier
  reason?: string
}

type ReplenishmentSignalResult = {
  generatedAt?: string | null
  items?: ReplenishmentSignalItem[]
}

type DemandSnapshotRow = {
  seriesKey: string
  label: string
  sales30d: number
  forecast30d: number
  deltaPct: string
  trend: string
}

type StockSignal = ReplenishmentRow & { sourceRunId?: string | null }

type StockRiskRow = {
  stock: StockSignal
  seriesKey: string
  label: string
  onHand: number
  daysOfCover: number | null
  stockoutDate: string
  risk: "High" | "Medium" | "Low" | "Unavailable"
}

type ForecastQualityRow = {
  seriesKey: string
  label: string
  error: string
  bias: string
  confidence: string
  lastUpdated: string
}

type PriorityActionRow = {
  detail: OverviewInsightDetail
  seriesKey: string
  label: string
  issueType: string
  severity: "Critical" | "High" | "Moderate"
  recommendation: string
}

type SkuMetric = {
  sourceRunId?: string | null
  seriesKey: string
  sku: string
  store: string
  label: string
  latestDemand: number
  nextForecast: number
  deltaPctRaw: number
  avgError: number | null
  avgBias: number | null
}

type ReportSummary = {
  validation?: { selectedModel?: { metrics?: { wmape?: number } } }
}

const toDisplayDate = (value: string | null | undefined) => {
  if (!value) return "N/A"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" })
}

const toFiniteNumber = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const formatNumberOrDash = (value: number) => (Number.isFinite(value) ? value.toLocaleString() : "--")

const trendFromDelta = (deltaPct: number) => {
  if (deltaPct >= 10) return "Rising"
  if (deltaPct <= -10) return "Softening"
  return "Stable"
}

const confidenceFromError = (avgError: number | null) => {
  if (avgError === null) return "Unavailable"
  if (avgError <= 10) return "High"
  if (avgError <= 20) return "Medium"
  return "Low"
}

const riskBadgeVariant = (risk: StockRiskRow["risk"]) => {
  if (risk === "High") return "destructive" as const
  if (risk === "Medium") return "secondary" as const
  return "outline" as const
}

const severityBadgeVariant = (severity: PriorityActionRow["severity"]) => {
  if (severity === "Critical") return "destructive" as const
  if (severity === "High") return "secondary" as const
  return "outline" as const
}

const normalizeRisk = (risk: ReplenishmentRiskTier): StockRiskRow["risk"] => {
  if (risk === "Unavailable") return risk
  if (risk === "Critical" || risk === "High") return "High"
  if (risk === "Medium") return "Medium"
  return "Low"
}

async function fetchResult<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { cache: "no-store" })
  if (!res.ok) return null
  const json = await res.json()
  const result = typeof json?.result === "string" ? JSON.parse(json.result) : json?.result
  return (result ?? null) as T | null
}

const buildSeriesLabel = (sku: string, store: string, showStore: boolean) => (showStore ? `${sku} · ${store}` : sku)

const computeSkuMetrics = (items: ForecastItem[]): SkuMetric[] => {
  const hasMultiStore = new Set(items.map((item) => String(item.store || "Unknown"))).size > 1
  return items.map((item) => {
    const periods = [...(item.periods ?? [])].sort()
    const demandMap = item.demand ?? {}
    const forecastMap = item.forecastBaseline ?? {}
    const store = item.store || "Unknown"
    const seriesKey = buildForecastSeriesKey(item.sku, store)

    const actualPeriods = periods
      .filter((period) => toFiniteNumber(demandMap[period]) !== null)
      .slice(-30)
    const forecastPeriods = periods.filter((period) => toFiniteNumber(forecastMap[period]) !== null).slice(-30)

    const latestDemand = actualPeriods.reduce((sum, period) => sum + (toFiniteNumber(demandMap[period]) ?? 0), 0)
    const nextForecast = forecastPeriods.reduce((sum, period) => sum + (toFiniteNumber(forecastMap[period]) ?? 0), 0)
    const denom = Math.max(1, Math.abs(latestDemand))
    const deltaPctRaw = ((nextForecast - latestDemand) / denom) * 100

    let totalError = 0
    let totalBias = 0
    let points = 0
    for (const period of periods) {
      const demand = toFiniteNumber(demandMap[period])
      const forecast = toFiniteNumber(forecastMap[period])
      if (demand === null || forecast === null) continue
      const base = Math.max(1, Math.abs(demand))
      totalError += (Math.abs(forecast - demand) / base) * 100
      totalBias += ((forecast - demand) / base) * 100
      points += 1
    }

    return {
      seriesKey,
      sourceRunId: item.sourceRunId,
      sku: item.sku,
      store,
      label: buildSeriesLabel(item.sku, store, hasMultiStore),
      latestDemand,
      nextForecast,
      deltaPctRaw,
      avgError: points > 0 ? totalError / points : null,
      avgBias: points > 0 ? totalBias / points : null,
    }
  })
}

const mapSignalRows = (signalItems: ReplenishmentSignalItem[]): ReplenishmentRow[] => {
  return signalItems.filter(hasReplenishmentRisk).map((item) => ({
    seriesKey: item.seriesKey || `${item.sku}::${item.store || "Unknown"}`,
    sku: item.sku,
    skuDesc: item.skuDesc || "N/A",
    store: item.store || "Unknown",
    abcClass: item.abcClass || "C",
    avgDailyDemand: Number(item.avgDailyDemand ?? 0),
    horizonDemand: Number(item.horizonDemand ?? 0),
    estimatedOnHand: Number(item.onHand ?? 0),
    inventoryAsOf: item.inventoryAsOf,
    onHandSource: item.onHandSource || "unknown",
    daysOfCover: typeof item.daysOfCover === "number" && Number.isFinite(item.daysOfCover) ? item.daysOfCover : null,
    predictedStockoutDate: item.predictedStockoutDate ?? null,
    reorderByDate: item.reorderByDate ?? null,
    recommendedReorderQty: item.recommendedReorderQty ?? null,
    leadTimeDays: Number(item.leadTimeDays ?? 0),
    safetyStockDays: Number(item.safetyStockDays ?? 0),
    risk: item.risk,
    reason: item.reason || "No risk explanation available.",
  }))
}

export function OverviewInsights() {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [forecastItems, setForecastItems] = useState<ForecastItem[]>([])
  const [replenishmentRows, setReplenishmentRows] = useState<StockSignal[]>([])
  const [stockUnavailable, setStockUnavailable] = useState(false)
  const [generatedAt, setGeneratedAt] = useState<string | null>(null)
  const [reportSummary, setReportSummary] = useState<ReportSummary | null>(null)

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      setError(null)

      try {
        const [forecastPayload, signals, metadata, summary] = await Promise.all([
          fetchResult<ForecastValuesPayload>("/api/get-merged-sku-forecast-values"),
          fetchResult<ReplenishmentSignalResult>("/api/get-replenishment-signals").catch(() => null),
          fetchResult<Record<string, SkuMetadata>>("/api/get-skus-metadata"),
          fetchResult<ReportSummary>("/api/get-report-summary"),
        ])

        const items = (Array.isArray(forecastPayload?.items) ? forecastPayload.items : []).map(item => ({
          ...item,
          sourceRunId: item.sourceRunId ?? getForecastMetadata(metadata ?? {}, item.sku, item.store || "Unknown")?.sourceRunId,
        }))
        setForecastItems(items)
        setGeneratedAt(signals?.generatedAt ?? null)
        setReportSummary(summary)

        const signalItems = Array.isArray(signals?.items) ? signals.items : []
        const stockRows = mapSignalRows(signalItems)
        setStockUnavailable(!Array.isArray(signals?.items) || stockRows.length < signalItems.length)
        const runBySeries = new Map(items.map(item => [buildForecastSeriesKey(item.sku, item.store || "Unknown"), item.sourceRunId]))
        setReplenishmentRows(stockRows.map(row => ({
          ...row,
          sourceRunId: runBySeries.get(buildForecastSeriesKey(row.sku, row.store)) ?? getForecastMetadata(metadata ?? {}, row.sku, row.store)?.sourceRunId,
        })))
      } catch {
        setError("Failed to load overview insights.")
      } finally {
        setLoading(false)
      }
    }

    void load()
  }, [])

  const skuMetrics = useMemo(() => computeSkuMetrics(forecastItems), [forecastItems])

  const demandSnapshotData = useMemo<DemandSnapshotRow[]>(() => {
    return [...skuMetrics]
      .sort((a, b) => Math.abs(b.deltaPctRaw) - Math.abs(a.deltaPctRaw))
      .slice(0, 10)
      .map((row) => ({
        seriesKey: row.seriesKey,
        label: row.label,
        sales30d: Math.round(row.latestDemand),
        forecast30d: Math.round(row.nextForecast),
        deltaPct: `${row.deltaPctRaw >= 0 ? "+" : ""}${row.deltaPctRaw.toFixed(1)}%`,
        trend: trendFromDelta(row.deltaPctRaw),
      }))
  }, [skuMetrics])

  const stockRiskData = useMemo<StockRiskRow[]>(() => {
    const hasMultiStore = new Set(replenishmentRows.map((row) => row.store || "Unknown")).size > 1
    return replenishmentRows.slice(0, 10).map((row) => ({
      stock: row,
      seriesKey: buildForecastSeriesKey(row.sku, row.store || "Unknown"),
      label: buildSeriesLabel(row.sku, row.store || "Unknown", hasMultiStore),
      onHand: row.estimatedOnHand,
      daysOfCover: row.daysOfCover === null ? null : Number(row.daysOfCover.toFixed(1)),
      stockoutDate: toDisplayDate(row.predictedStockoutDate),
      risk: normalizeRisk(row.risk),
    }))
  }, [replenishmentRows])

  const forecastQualityData = useMemo<ForecastQualityRow[]>(() => {
    const lastUpdated = generatedAt ? toDisplayDate(generatedAt) : toDisplayDate(new Date().toISOString())
    return [...skuMetrics]
      .sort((a, b) => (b.avgError ?? -1) - (a.avgError ?? -1))
      .slice(0, 10)
      .map((row) => ({
        seriesKey: row.seriesKey,
        label: row.label,
        error: row.avgError === null
          ? `wMAPE ${reportSummary?.validation?.selectedModel?.metrics?.wmape?.toFixed(1) ?? "--"}%`
          : `${row.avgError.toFixed(1)}%`,
        bias: row.avgBias === null ? "--" : `${row.avgBias >= 0 ? "+" : ""}${row.avgBias.toFixed(1)}%`,
        confidence: confidenceFromError(row.avgError),
        lastUpdated,
      }))
  }, [skuMetrics, generatedAt, reportSummary])

  const priorityActionData = useMemo<PriorityActionRow[]>(() => {
    const metricsBySeriesKey = new Map<string, SkuMetric>(skuMetrics.map((m) => [m.seriesKey, m]))
    const fromRisk = replenishmentRows
      .filter((row) => isAtRisk(row.risk))
      .slice(0, 6)
      .map((row) => {
        const seriesKey = buildForecastSeriesKey(row.sku, row.store || "Unknown")
        const metric = metricsBySeriesKey.get(seriesKey)
        const highError = (metric?.avgError ?? 0) > 20
        const issueType = highError ? "Low stock + forecast volatility" : "Low stock risk"
        const severity: PriorityActionRow["severity"] =
          row.risk === "Critical" ? "Critical" : row.risk === "High" ? "High" : "Moderate"
        const recommendation =
          row.recommendedReorderQty !== null && row.recommendedReorderQty > 0
            ? `Order ${row.recommendedReorderQty.toLocaleString()} units and review lead time coverage.`
            : "Review reorder policy and monitor daily demand variance."
        return {
          seriesKey,
          detail: { series: row, stock: row, forecast: highError ? metric : undefined },
          label: metric?.label || buildSeriesLabel(row.sku, row.store || "Unknown", true),
          issueType,
          severity,
          recommendation,
        }
      })

    const fromAccuracy = [...skuMetrics]
      .filter((m) => (m.avgError ?? 0) > 20 && !fromRisk.some((r) => r.seriesKey === m.seriesKey))
      .sort((a, b) => (b.avgError ?? -1) - (a.avgError ?? -1))
      .slice(0, 4)
      .map((m) => ({
        seriesKey: m.seriesKey,
        detail: { series: m, forecast: m },
        label: m.label,
        issueType: "High forecast error",
        severity: "Moderate" as const,
        recommendation: "Review model selection, outliers, and demand adjustments for this SKU.",
      }))

    return [...fromRisk, ...fromAccuracy].slice(0, 10)
  }, [replenishmentRows, skuMetrics])

  const hasAnyData =
    demandSnapshotData.length > 0 ||
    stockRiskData.length > 0 ||
    forecastQualityData.length > 0 ||
    priorityActionData.length > 0

  if (loading) {
    return (
      <div className="px-4 text-sm text-muted-foreground lg:px-6">
        Loading overview insights...
      </div>
    )
  }

  if (error) {
    return (
      <div className="px-4 lg:px-6">
        <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          {error}
        </div>
      </div>
    )
  }

  if (!hasAnyData && !stockUnavailable) {
    return (
      <div className="px-4 lg:px-6">
        <div className="rounded-md border bg-muted/30 p-8 text-center">
          <p className="text-base font-medium">No overview data yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Upload source data and run a forecast to populate overview insights.
          </p>
          <Link href="/data-input" className="mt-4 inline-block text-sm font-medium text-blue-600 hover:text-blue-700">
            Upload Data
          </Link>
        </div>
      </div>
    )
  }

  return (
    <Tabs defaultValue="demand-snapshot" className="w-full flex-col gap-6 px-4 lg:px-6">
      <TabsList className="grid w-full grid-cols-2 gap-2 md:grid-cols-4">
        <TabsTrigger value="demand-snapshot">Demand Snapshot</TabsTrigger>
        <TabsTrigger value="stock-risk">Stock Risk</TabsTrigger>
        <TabsTrigger value="forecast-accuracy">Forecast Quality</TabsTrigger>
        <TabsTrigger value="priority-actions">Priority Actions</TabsTrigger>
      </TabsList>

      <TabsContent value="demand-snapshot" className="mt-0">
        <div className="overflow-hidden rounded-lg border">
          {demandSnapshotData.length > 0 ? (
            <Table>
              <TableHeader className="bg-muted">
                <TableRow>
                  <TableHead>SKU / Location</TableHead>
                  <TableHead className="text-right">Last 30d Sales</TableHead>
                  <TableHead className="text-right">Next 30d Forecast</TableHead>
                  <TableHead className="text-right">Forecast Delta</TableHead>
                  <TableHead>Trend</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {demandSnapshotData.map((row) => (
                  <TableRow key={row.seriesKey}>
                    <TableCell className="font-medium">{row.label}</TableCell>
                    <TableCell className="text-right">{formatNumberOrDash(row.sales30d)}</TableCell>
                    <TableCell className="text-right">{formatNumberOrDash(row.forecast30d)}</TableCell>
                    <TableCell className="text-right">{row.deltaPct}</TableCell>
                    <TableCell>{row.trend}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">No demand snapshot data available.</div>
          )}
        </div>
      </TabsContent>

      <TabsContent value="stock-risk" className="mt-0">
        <div className="overflow-hidden rounded-lg border">
          {stockRiskData.length > 0 ? (
            <Table>
              <TableHeader className="bg-muted">
                <TableRow>
                  <TableHead>SKU / Location</TableHead>
                  <TableHead className="text-right">On Hand</TableHead>
                  <TableHead className="text-right">Days of Cover</TableHead>
                  <TableHead>Estimated Stockout</TableHead>
                  <TableHead>Risk Level</TableHead>
                  <TableHead className="text-right">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stockRiskData.map((row) => (
                  <TableRow key={row.seriesKey}>
                    <TableCell className="font-medium">{row.label}</TableCell>
                    <TableCell className="text-right">{formatNumberOrDash(row.onHand)}</TableCell>
                    <TableCell className="text-right">{row.daysOfCover === null ? "--" : row.daysOfCover}</TableCell>
                    <TableCell>{row.stockoutDate}</TableCell>
                    <TableCell>
                      <Badge variant={riskBadgeVariant(row.risk)}>{row.risk}</Badge>
                    </TableCell>
                    <TableCell className="text-right"><OverviewInsightDetails title="Stock risk details" detail={{ series: row.stock, stock: row.stock }} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">{stockUnavailable ? "Replenishment signals could not be loaded." : "No stock risk data available."}</div>
          )}
        </div>
      </TabsContent>

      <TabsContent value="forecast-accuracy" className="mt-0">
        <div className="overflow-hidden rounded-lg border">
          {forecastQualityData.length > 0 ? (
            <Table>
              <TableHeader className="bg-muted">
                <TableRow>
                  <TableHead>SKU / Location</TableHead>
                  <TableHead className="text-right">Forecast error</TableHead>
                  <TableHead className="text-right">Bias</TableHead>
                  <TableHead>Confidence</TableHead>
                  <TableHead>Last Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {forecastQualityData.map((row) => (
                  <TableRow key={row.seriesKey}>
                    <TableCell className="font-medium">{row.label}</TableCell>
                    <TableCell className="text-right">{row.error}</TableCell>
                    <TableCell className="text-right">{row.bias}</TableCell>
                    <TableCell>{row.confidence}</TableCell>
                    <TableCell>{row.lastUpdated}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">No forecast quality data available.</div>
          )}
        </div>
      </TabsContent>

      <TabsContent value="priority-actions" className="mt-0">
        {stockUnavailable && <p role="status" className="p-3 text-sm text-muted-foreground">Stock risk could not be assessed for all items. Forecast quality actions are shown when available.</p>}
        <div className="overflow-hidden rounded-lg border">
          {priorityActionData.length > 0 ? (
            <Table>
              <TableHeader className="bg-muted">
                <TableRow>
                  <TableHead>SKU / Location</TableHead>
                  <TableHead>Issue Type</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead>Recommended Action</TableHead>
                  <TableHead className="text-right">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {priorityActionData.map((row) => (
                  <TableRow key={`${row.seriesKey}-${row.issueType}`}>
                    <TableCell className="font-medium">{row.label}</TableCell>
                    <TableCell>{row.issueType}</TableCell>
                    <TableCell>
                      <Badge variant={severityBadgeVariant(row.severity)}>{row.severity}</Badge>
                    </TableCell>
                    <TableCell className="min-w-48 whitespace-normal">{row.recommendation}</TableCell>
                    <TableCell className="text-right"><OverviewInsightDetails title={row.issueType} detail={row.detail} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">No priority actions available.</div>
          )}
        </div>
      </TabsContent>
    </Tabs>
  )
}
