'use client'

import {useEffect, useMemo, useState} from 'react'
import {useRouter} from 'next/navigation'
import {Button} from '@/components/ui/button'
import {AlertTriangle, Calendar, Download, Package, Plus, TrendingUp} from 'lucide-react'
import {DashboardDetailModal, SkuDetail} from '@/components/dashboard/dashboard-detail-modal'
import {DashboardMetricsTiles} from '@/components/dashboard/dashboard-metrics-tiles'
import {DashboardChartAndTable} from '@/components/dashboard/dashboard-chart-and-table'
import {DashboardRightPanel} from '@/components/dashboard/dashboard-right-panel'
import { DashboardMetricInsight, DashboardMetricModal } from '@/components/dashboard/dashboard-metric-modal'
import {fetchForecastResult} from '@/lib/forecasting'
import { useProjectionDiagnostics } from "@/hooks/use-projection-diagnostics"
import { Badge } from "@/components/ui/badge"
import { extractFailureReason, formatRunStatusLabel } from "@/lib/run-status"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { buildForecastSeriesKey, getForecastMetadata, type ForecastMetadataEntry } from "@/lib/forecast-metadata"
import { buildDashboardView, dashboardWmape, type DailyForecast, type DashboardSignal, type ForecastMetricItem, type SeriesValidation } from "@/lib/dashboard-view"
import {
  buildReplenishmentException,
  type ReplenishmentException,
} from "@/lib/replenishment-exceptions"
import type { ReplenishmentRow } from "@/lib/replenishments"

type ReportSummary = {
  totalSkus: number
  totalSeries?: number
  rows: number
  dateStart: string
  dateEnd: string
  runConfig?: {
    executedModel?: string
    executedMode?: string
    detectedFrequency?: string
  }
  futureAssumptionsDiagnostics?: {
    actionableOverridesProvided?: boolean
    dailyForecastImpact?: {
      affectedItemCount?: number
      totalAbsoluteForecastDelta?: number
    }
  }
  validation?: {
    selectedModel?: {
      perSeries?: SeriesValidation[]
      metrics?: {
        wmape?: number
      }
    }
  }
}

type ForecastValuesPayload = {
  items?: ForecastMetricItem[]
}

type DashboardAlert = {
  type: string
  message: string
  time: string
}

type ApiNotification = {
  notificationId: string
  runId: string
  status: string
  createdAt?: string
  summary?: string | Record<string, unknown>
}

export const DashboardBody = () => {
  const router = useRouter()
  const [viewMode, setViewMode] = useState<"chart" | "table">("chart")
  const [selectedCategory, setSelectedCategory] = useState("all")
  const [searchTerm, setSearchTerm] = useState("")
  const [selectedSeriesKey, setSelectedSeriesKey] = useState<string | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [timeRange, setTimeRange] = useState<"7days" | "14days" | "21days" | "30days">("30days")
  const [riskLevelFilter, setRiskLevelFilter] = useState<"all" | "high" | "medium" | "low">("all")
  const [selectedMetricInsight, setSelectedMetricInsight] = useState<DashboardMetricInsight | null>(null)
  const [isMetricModalOpen, setIsMetricModalOpen] = useState(false)

  const [metadata, setMetadata] = useState<Record<string, ForecastMetadataEntry>>({})
  const [dailyForecasts, setDailyForecasts] = useState<DailyForecast[]>([])
  const [reportSummary, setReportSummary] = useState<ReportSummary | null>(null)
  const [forecastItems, setForecastItems] = useState<ForecastMetricItem[]>([])
  const days = Number.parseInt(timeRange, 10)
  const [signalResult, setSignalResult] = useState<{ days: number; items: DashboardSignal[] | null } | null>(null)
  const [signalRetry, setSignalRetry] = useState(0)
  const signalsFailed = signalResult?.days === days && signalResult.items === null
  const [portfolioLoading, setPortfolioLoading] = useState(true)
  const [portfolioError, setPortfolioError] = useState(false)
  const [notifications, setNotifications] = useState<ApiNotification[]>([])
  const projectionDiagnostics = useProjectionDiagnostics()

  useEffect(() => {
    const loadDashboardData = async () => {
      const [meta, daily, summary, values, notificationsRes] = await Promise.all([
        fetchForecastResult<Record<string, ForecastMetadataEntry>>("/api/get-skus-metadata"),
        fetchForecastResult<DailyForecast[]>("/api/get-daily-forecasts"),
        fetchForecastResult<ReportSummary>("/api/get-report-summary"),
        fetchForecastResult<ForecastValuesPayload>("/api/get-merged-sku-forecast-values"),
        fetch("/api/list-notifications?limit=8", { cache: "no-store" }).then((res) => (res.ok ? res.json() : null)),
      ])

      if (meta) setMetadata(meta)
      if (Array.isArray(daily)) {
        setDailyForecasts(daily.filter(row => row?.sku && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
          Number.isFinite(Date.parse(row.date)) && row.forecast != null && Number.isFinite(Number(row.forecast)))
          .map(row => ({ ...row, forecast: Number(row.forecast),
            lower80: row.lower80 != null ? Number(row.lower80) : undefined,
            upper80: row.upper80 != null ? Number(row.upper80) : undefined,
          })))
      }
      if (summary) setReportSummary(summary)
      setForecastItems(values?.items ?? [])
      setNotifications(((notificationsRes?.items ?? []) as ApiNotification[]))
    }

    void loadDashboardData().catch(() => setPortfolioError(true)).finally(() => setPortfolioLoading(false))
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      const result = await fetchForecastResult<{ items?: DashboardSignal[] }>(
        `/api/get-replenishment-signals?horizon=${days}`, controller.signal
      ).catch(() => null)
      if (!controller.signal.aborted) setSignalResult({ days, items: Array.isArray(result?.items) ? result.items : null })
    }
    void load()
    return () => controller.abort()
  }, [days, signalRetry])

  const getRiskBadgeColor = (risk: string) => {
    switch (risk.toLowerCase()) {
      case "critical":
      case "high":
        return "destructive"
      case "medium":
        return "default"
      case "healthy":
      case "low":
        return "secondary"
      default:
        return "default"
    }
  }

  const getAlertIcon = (type: string) => {
    switch (type) {
      case "critical":
        return "🔴"
      case "warning":
        return "🟡"
      case "info":
        return "🔵"
      default:
        return "ℹ️"
    }
  }

  const openSkuModal = (seriesKey: string) => {
    setSelectedSeriesKey(seriesKey)
    setIsModalOpen(true)
  }

  const view = useMemo(() => buildDashboardView(metadata, dailyForecasts,
    signalResult?.days === days ? signalResult.items ?? [] : [], forecastItems,
    { store: selectedCategory, risk: riskLevelFilter, days }),
  [metadata, dailyForecasts, signalResult, forecastItems, selectedCategory, riskLevelFilter, days])

  const tableData = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    return view.rows.filter(row => row.sku.toLowerCase().includes(term) || row.store.toLowerCase().includes(term))
  }, [view, searchTerm])

  const getSelectedSkuData = (): SkuDetail | null => {
    const row = view.rows.find(row => row.seriesKey === selectedSeriesKey)
    return row ? {
      sku: row.sku, skuDesc: row.metadata?.skuDesc, store: row.store, forecastMethod: row.forecastMethod,
      abcClass: row.abcClass, abcPercentage: row.metadata?.ABCpercentage,
      forecastSeries: view.bySeries.get(row.seriesKey) ?? [],
    } : null
  }

  const metricsData = useMemo(() => {
    const totalSkus = view.rows.length
    const storeCount = new Set(view.rows.map(row => row.store)).size
    const scoped = selectedCategory !== "all" || riskLevelFilter !== "all"
    const validation = reportSummary?.validation?.selectedModel
    const wmape = dashboardWmape(view.keys, scoped, forecastItems, validation?.metrics?.wmape, validation?.perSeries)
    const hasWmape = typeof wmape === "number" && Number.isFinite(wmape)
    const wmapeLabel = hasWmape ? `${wmape.toFixed(1)}%` : "--"
    const forecastingAccuracyLabel = hasWmape ? `${Math.max(0, 100 - wmape).toFixed(1)}%` : "--"
    const highRiskRows = view.rows.filter(row => row.riskLevel === "Critical" || row.riskLevel === "High")
    const highRiskCount = highRiskRows.length
    const riskUnavailable = signalsFailed || (view.assessed === 0 && view.unassessed > 0)
    const riskValue = riskUnavailable ? "--" : highRiskCount.toLocaleString()
    const soonestStockout = highRiskRows.map(row => row.signal?.predictedStockoutDate)
      .filter((date): date is string => Boolean(date && view.start && view.end && date >= view.start && date <= view.end)).sort()[0]
    const totalHorizonForecast = view.chart.reduce((sum, row) => sum + row.forecast, 0)
    const horizonDays = view.chart.length
    const horizonValue = horizonDays ? totalHorizonForecast.toLocaleString() : "--"

    return [
      {
        title: "Total Series",
        value: totalSkus.toLocaleString(),
        change: `${storeCount} ${storeCount === 1 ? "store" : "stores"} in view`,
        trend: "up" as const,
        icon: Package,
        insight: {
          title: "Total Series Coverage",
          value: totalSkus.toLocaleString(),
          description: "SKU and store combinations that match the current filters.",
          bullets: [
            `${totalSkus} SKU-location series match the selected store and risk level.`,
            `${reportSummary?.dateStart || "--"} to ${reportSummary?.dateEnd || "--"} is the portfolio history range.`,
            "Each series uses its latest completed baseline run; local and global outputs can coexist.",
          ],
          links: [
            { href: "/kpis", label: "Open KPI Summary" },
            { href: "/kpis/kpi-navigator", label: "Open KPI Explorer" },
          ],
        },
      },
      {
        title: "Forecasting Accuracy",
        value: forecastingAccuracyLabel,
        change: hasWmape ? "historical accuracy · 100% − wMAPE" : "",
        trend: "up" as const,
        icon: TrendingUp,
        insight: {
          title: "Forecasting Accuracy",
          value: forecastingAccuracyLabel,
          description: "Historical forecast accuracy for the selected stores and risk levels.",
          bullets: [
            hasWmape ? `Forecasting accuracy in this selection is ${forecastingAccuracyLabel} (100% − ${wmapeLabel} wMAPE); higher is better.` : "Historical error data is unavailable for this selection.",
            "Accuracy uses historical validation or matched actuals and forecasts. The horizon selects the forward demand window.",
          ],
          links: [
            { href: "/kpis", label: "Open KPI Summary" },
            { href: "/kpis/kpi-navigator", label: "Inspect Exceptions" },
          ],
        },
      },
      {
        title: "High-Risk Replenishment",
        value: riskValue,
        change: view.unassessed ? `${view.assessed} series assessed` : soonestStockout ? `earliest stockout ${soonestStockout}` : "no dated stockout in this window",
        trend: highRiskCount > 0 ? ("down" as const) : ("up" as const),
        icon: AlertTriangle,
        insight: {
          title: "High-Risk Replenishment",
          value: riskValue,
          description: "High and Critical risk among the selected SKU and store combinations.",
          bullets: [
            riskUnavailable ? "Stock risk is unavailable for this selection." : `${highRiskCount} series are marked High or Critical risk.`,
            ...(riskUnavailable ? [] : [soonestStockout ? `Earliest projected stockout is ${soonestStockout}.` : "No dated high-risk stockout in this forecast window."]),
            "Use replenishment view to prioritise reorder actions and days-of-cover exceptions.",
          ],
          links: [
            { href: "/replenishments", label: "Open Replenishments" },
            { href: "/kpis", label: "Open Priority Actions" },
          ],
        },
      },
      {
        title: `${days}-Day Forecast`,
        value: horizonValue,
        change: horizonDays ? `${horizonDays} forecast days in view` : "",
        trend: "up" as const,
        icon: Calendar,
        insight: {
          title: `${days}-Day Forecast Outlook`,
          value: horizonValue,
          description: "Forecast units for the selected stores and risk levels in this window.",
          bullets: [
            horizonDays ? `${horizonValue} forecast units across ${horizonDays} days with data.` : "No forecast points match this selection.",
            `Forecast window: ${view.start ?? "--"} to ${view.end ?? "--"}.`,
            "Use the table or SKU modal to see which item-locations contribute most to the horizon total.",
          ],
          links: [
            { href: "/forecasts/forecast-navigator", label: "Open Forecast Navigator" },
            { href: "/forecasts/forecasting-summary", label: "Open Forecast Summary" },
          ],
        },
      },
    ]
  }, [view, reportSummary, selectedCategory, riskLevelFilter, forecastItems, days, signalsFailed])

  const dashboardInsights = useMemo(() => {
    const peakDay = view.chart.reduce((best, item) => item.forecast > best.forecast ? item : best, view.chart[0])
    const zeroDays = view.chart.filter(item => item.forecast === 0).length
    const topStore = view.topStore
    return [
      {
        title: "Peak Forecast Day",
        value: peakDay ? peakDay.period : "--",
        detail: peakDay ? `${Math.round(peakDay.forecast).toLocaleString()} units forecast` : "No daily forecast points available",
      },
      {
        title: "Zero-Forecast Days",
        value: view.chart.length ? zeroDays.toString() : "--",
        detail: !view.chart.length ? "No forecast days in this selection" : zeroDays > 0 ? "Often reflects closures or hard overrides" : "No zeroed days in the current horizon",
      },
      {
        title: "Top Store Exposure",
        value: topStore?.[0] ?? "--",
        detail: topStore ? `${topStore[1].toLocaleString()} forecast units across matching series` : "No store exposure available",
      },
    ]
  }, [view])

  const openMetricInsight = (metric: { insight?: DashboardMetricInsight }) => {
    if (!metric.insight) return
    setSelectedMetricInsight(metric.insight)
    setIsMetricModalOpen(true)
  }



  const handleExportReport = () => {
    if (tableData.length === 0) return

    const headers = ["SKU", "Store", "ABC Class", "Forecast Method", "Forecast Demand", "Risk Level"]
    const rows = tableData.map((row) => [
      row.sku,
      row.store,
      row.abcClass,
      row.forecastMethod,
      row.forecastDemand?.toString() ?? "",
      row.riskLevel,
    ])

    const escapeCell = (value: string) => {
      if (value.includes(",") || value.includes('"') || value.includes("\n")) {
        return `"${value.replace(/"/g, '""')}"`
      }
      return value
    }

    const csv = [
      headers.map(escapeCell).join(","),
      ...rows.map((row) => row.map(escapeCell).join(",")),
    ].join("\n")

    const blob = new Blob([csv], {type: "text/csv;charset=utf-8;"})
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.setAttribute("download", "dashboard-report.csv")
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const handleAddSku = () => {
    router.push('/data-input')
  }

  const alerts = useMemo<DashboardAlert[]>(() => {
    return notifications
      .slice(0, 5)
      .map((n) => {
        const status = (n.status || "").toUpperCase()
        const type = status === "FAILED" ? "critical" : status === "DONE" ? "info" : "warning"
        const created = n.createdAt ? new Date(n.createdAt).toLocaleString() : "Latest"
        const statusLabel = formatRunStatusLabel(n.status)
        const failureReason = status === "FAILED" ? extractFailureReason(n.summary) : null
        return {
          type,
          message: failureReason
            ? `Run ${n.runId} is ${statusLabel}: ${failureReason}`
            : `Run ${n.runId} is ${statusLabel}.`,
          time: created,
        }
      })
  }, [notifications])

  const exceptions = useMemo<ReplenishmentException[]>(() => {
    const items: ReplenishmentException[] = []

    const prioritizedReplenishment = view.rows.flatMap(row => row.signal ? [row.signal] : [])
      .filter((item) => {
        const risk = String(item.risk || "").toLowerCase()
        return risk === "critical" || risk === "high"
      })
      .sort((a, b) => {
        const dateA = a.predictedStockoutDate || "9999-12-31"
        const dateB = b.predictedStockoutDate || "9999-12-31"
        return dateA.localeCompare(dateB)
      })
      .slice(0, 3)

    prioritizedReplenishment.forEach((item) => {
      const skuLabel = item.sku ?? ""
      const storeLabel = item.store?.trim() || "Unknown"
      const seriesKey = buildForecastSeriesKey(skuLabel, storeLabel)
      const meta = getForecastMetadata(metadata, skuLabel, storeLabel)
      const risk = item.risk || "High"
      const row: ReplenishmentRow = {
        seriesKey,
        sku: skuLabel,
        skuDesc: meta?.skuDesc || "N/A",
        store: storeLabel,
        abcClass: meta?.ABCclass || "C",
        avgDailyDemand: 0,
        horizonDemand: Number(item.horizonDemand ?? 0),
        estimatedOnHand: 0,
        onHandSource: item.onHandSource || "unknown",
        daysOfCover: typeof item.daysOfCover === "number" && Number.isFinite(item.daysOfCover) ? item.daysOfCover : null,
        predictedStockoutDate: item.predictedStockoutDate ?? null,
        reorderByDate: item.reorderByDate ?? null,
        recommendedReorderQty: item.recommendedReorderQty ?? null,
        leadTimeDays: 0,
        safetyStockDays: 0,
        risk,
        reason: item.reason || "Review replenishment coverage and reorder timing.",
      }
      items.push(buildReplenishmentException(row))
    })

    const topRiskRows = view.rows
      .filter((row) => row.riskLevel.toLowerCase() === "high" || row.riskLevel.toLowerCase() === "critical")
      .slice(0, 2)

    topRiskRows.forEach((row) => {
      items.push({
        severity: "medium",
        title: `${row.sku} · ${row.store}`,
        detail: `${row.forecastDemand?.toLocaleString() ?? "Unavailable"} forecast units over ${days} days with ${row.riskLevel.toLowerCase()} risk exposure.`,
        actionHref: `/forecasts/forecast-editor?sku=${encodeURIComponent(row.sku)}&store=${encodeURIComponent(row.store)}`,
        actionLabel: "Open Forecast Editor",
      })
    })

    const assumptionsAffected = Number(reportSummary?.futureAssumptionsDiagnostics?.dailyForecastImpact?.affectedItemCount ?? 0)
    const assumptionsDelta = Number(reportSummary?.futureAssumptionsDiagnostics?.dailyForecastImpact?.totalAbsoluteForecastDelta ?? 0)
    if (assumptionsAffected > 0) {
      items.push({
        severity: "info",
        title: "Assumption impact detected",
        detail: `${assumptionsAffected} forecast points changed with total absolute delta ${Math.round(assumptionsDelta).toLocaleString()} units.`,
        actionHref: "/kpis",
        actionLabel: "Open KPI Summary",
      })
    }

    const failedRun = notifications.find((item) => String(item.status || "").toUpperCase() === "FAILED")
    if (failedRun) {
      const reason = extractFailureReason(failedRun.summary)
      items.push({
        severity: "critical",
        title: `Run ${failedRun.runId} failed`,
        detail: reason || "Latest failed run needs review.",
        actionHref: "/notifications",
        actionLabel: "Open Notifications",
      })
    }

    return items.slice(0, 6)
  }, [metadata, notifications, view, reportSummary, days])

  const projectionGeneratedAtLabel = useMemo(() => {
    const raw = projectionDiagnostics?.projection?.generatedAt
    if (!raw) return null
    const date = new Date(raw)
    if (Number.isNaN(date.getTime())) return raw
    return date.toLocaleString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })
  }, [projectionDiagnostics?.projection?.generatedAt])

  const loading = portfolioLoading || signalResult?.days !== days

  const riskNotice = signalsFailed ? "Replenishment signals could not be loaded."
    : view.unassessed ? `Stock risk is unavailable for ${view.unassessed} of ${view.assessed + view.unassessed} SKU/store pairs in this selection.` : null

  return (
    <div className="min-h-screen bg-background">
      <div className="container max-w-[2000px] mx-auto p-5 min-w-0 space-y-5">
        <div className="flex items-center justify-between flex-col sm:flex-row gap-y-2 sm:gap-y-0">
          <div>
            <h1 className="text-3xl font-bold text-foreground">SKU Forecasting Dashboard</h1>
            <p className="text-muted-foreground mt-1">Monitor inventory forecasts and demand patterns.</p>
            {projectionDiagnostics?.projection?.updatedByRunId && (
              <div className="mt-2">
                <Badge variant="outline" className="text-xs">
                  Portfolio · latest per SKU/location · {projectionDiagnostics.projection.itemCount ?? 0} series · updated by {projectionDiagnostics.projection.updatedByRunId}
                  {projectionGeneratedAtLabel ? ` · ${projectionGeneratedAtLabel}` : ""}
                </Badge>
              </div>
            )}
          </div>
          <div className="flex items-center gap-4">
            <Button variant="outline" size="sm" onClick={handleExportReport} disabled={loading || portfolioError || tableData.length === 0}>
              <Download className="w-4 h-4 mr-2" />
              Export Report
            </Button>
            <Button size="sm" onClick={handleAddSku}>
              <Plus className="w-4 h-4 mr-2" />
              Add SKU
            </Button>
          </div>
        </div>
        <div className="flex flex-col min-[1300px]:flex-row overflow-x-auto">
          <div className="min-w-0 flex-1 p-6" aria-busy={loading}>
            {loading ? <p className="text-sm text-muted-foreground" role="status">Loading dashboard data…</p>
              : portfolioError ? <p role="alert">Dashboard data could not be loaded.</p> : <>
                {riskNotice && <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
                  {riskNotice}
                  {signalsFailed && <Button variant="outline" size="sm" onClick={() => { setSignalResult(null); setSignalRetry(n => n + 1) }}>Retry stock risk</Button>}
                  {riskLevelFilter !== "all" && <Button variant="link" size="sm" onClick={() => setRiskLevelFilter("all")}>Show all risk levels</Button>}
                </div>}
                {(!signalsFailed || riskLevelFilter === "all") && <>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3 mb-8">
                  {dashboardInsights.map((insight) => (
                    <Card key={insight.title} className="gap-2 py-2">
                      <CardHeader>
                        <CardTitle className="text-sm font-medium text-gray-600">{insight.title}</CardTitle>
                      </CardHeader>
                      <CardContent>
                        <div className="text-xl font-bold">{insight.value}</div>
                        <p className="text-xs text-muted-foreground mt-1">{insight.detail}</p>
                      </CardContent>
                    </Card>
                  ))}
                </div>
                <DashboardMetricsTiles metrics={metricsData} onMetricClick={openMetricInsight} />
                <DashboardChartAndTable
                  viewMode={viewMode}
                  setViewMode={setViewMode}
                  searchTerm={searchTerm}
                  setSearchTerm={setSearchTerm}
                  selectedCategory={selectedCategory}
                  setSelectedCategory={setSelectedCategory}
                  openSkuModal={openSkuModal}
                  getRiskBadgeColor={getRiskBadgeColor}
                  chartData={view.chart}
                  horizonDays={days}
                  tableData={tableData}
                  categories={view.stores}
                />
                </>}
            </>}
          </div>
          <DashboardRightPanel
            getAlertIcon={getAlertIcon}
            alerts={alerts}
            exceptions={exceptions}
            riskNotice={loading ? "Loading stock risk…" : riskNotice}
            categories={view.stores}
            timeRange={timeRange}
            setTimeRange={setTimeRange}
            selectedCategory={selectedCategory}
            setSelectedCategory={setSelectedCategory}
            riskLevelFilter={riskLevelFilter}
            setRiskLevelFilter={setRiskLevelFilter}
            onResetSearch={() => setSearchTerm("")}
          />
        </div>
        <DashboardDetailModal
          isModalOpen={isModalOpen}
          setIsModalOpen={setIsModalOpen}
          selectedSeriesKey={selectedSeriesKey}
          getSelectedSkuData={getSelectedSkuData}
          horizonDays={days}
        />
        <DashboardMetricModal
          insight={selectedMetricInsight}
          open={isMetricModalOpen}
          onOpenChange={setIsMetricModalOpen}
        />
      </div>
    </div>
  )
}
