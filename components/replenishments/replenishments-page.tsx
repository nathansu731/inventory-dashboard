"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { StockReportGuide } from "./stock-report-guide"
import { StockCountEditor } from "./stock-count-editor"
import { stockReportForRun } from "@/lib/stock-report-guide"
import { usePathname, useSearchParams } from "next/navigation"
import {
  AlertTriangle,
  CalendarClock,
  CircleAlert,
  ClipboardList,
  PackageCheck,
  Search,
  TriangleAlert,
} from "lucide-react"
import { fetchForecastResult } from "@/lib/forecasting"
import {
  buildReplenishmentRows,
  type ReplenishmentRiskTier,
  type ReplenishmentRow,
  summarizeReplenishment,
  purchasingCsv,
} from "@/lib/replenishments"
import {
  matchesReplenishmentPreset,
  REPLENISHMENT_EXCEPTION_PRESETS,
  type ReplenishmentExceptionPreset,
} from "@/lib/replenishment-exceptions"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useForecastCopilot } from "@/components/copilot/forecast-copilot-provider"
import { ForecastRunSelector } from "@/components/forecasts/forecast-run-selector"
import { buildRunScopedUrl, fetchForecastRuns, selectDefaultForecastRun, type ForecastRunOption } from "@/lib/forecast-runs"

type SkuMetadata = {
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

type ReplenishmentSignalItem = {
  seriesKey?: string
  sku: string
  store?: string
  skuDesc?: string
  abcClass?: string
  avgDailyDemand?: number
  horizonDemand?: number
  onHand?: number
  onHandSource?: "provided" | "estimated" | "unknown"
  daysOfCover?: number | null
  predictedStockoutDate?: string | null
  reorderByDate?: string | null
  recommendedReorderQty?: number | null
  policySource?: string
  inventoryAsOf?: string | null
  forecastCutoff?: string | null
  windowStart?: string | null
  windowEnd?: string | null
  leadTimeDays?: number
  safetyStockDays?: number
  risk?: ReplenishmentRiskTier
  reason?: string
}

type ReplenishmentSignalResult = {
  generatedAt?: string | null
  horizonDays?: number
  inventoryCoverage?: {
    totalSeries?: number
    providedCount?: number
    estimatedCount?: number
    snapshotKey?: string | null
    snapshotUploadedAt?: string | null
    snapshotAsOfDate?: string | null
    sourceType?: string | null
  }
  items?: ReplenishmentSignalItem[]
}

const formatNumber = (value: number | null) => value === null ? "—" : value.toLocaleString()

const formatDate = (value: string | null) => {
  if (!value) return "N/A"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" })
}

const riskClassName = (risk: ReplenishmentRiskTier) => {
  if (risk === "Critical") return "bg-red-100 text-red-800 border-red-200"
  if (risk === "High") return "bg-orange-100 text-orange-800 border-orange-200"
  if (risk === "Medium") return "bg-yellow-100 text-yellow-800 border-yellow-200"
  return "bg-green-100 text-green-800 border-green-200"
}

const replaceFilter = (name: "q" | "runId" | "store" | "risk" | "horizon" | "stock", value: string | null) => {
  const url = new URL(window.location.href)
  if (url.searchParams.get(name) === value) return
  if (value === null) url.searchParams.delete(name)
  else url.searchParams.set(name, value)
  window.history.replaceState(null, "", url)
}

export const ReplenishmentsPage = () => {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const { setCopilotContext } = useForecastCopilot()
  const [runs, setRuns] = useState<ForecastRunOption[]>([])

  const requestedRunId = searchParams.get("runId")
  const selectedRunId = requestedRunId || selectDefaultForecastRun(runs)?.runId || ""
  const searchTerm = searchParams.get("q") ?? ""
  const selectedStore = searchParams.get("store") || "all"
  const risk = searchParams.get("risk")
  const selectedRisk = risk === "Critical" || risk === "High" || risk === "Medium" || risk === "Healthy" ? risk : "all"
  const horizon = searchParams.get("horizon")
  const horizonDays = horizon === "14" || horizon === "60" ? horizon : "30"

  const countOpener = useRef<HTMLElement | null>(null)
  const stockAction = searchParams.get("stock")
  const [stockRevision, setStockRevision] = useState(0)
  const [stockNotice, setStockNotice] = useState<{ runId: string; count: number } | null>(null)
  const [rows, setRows] = useState<ReplenishmentRow[]>([])
  const [loadedRunId, setLoadedRunId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedPreset, setSelectedPreset] = useState<ReplenishmentExceptionPreset>("all")
  const [selectedRow, setSelectedRow] = useState<ReplenishmentRow | null>(null)
  const [inventoryCoverage, setInventoryCoverage] = useState<ReplenishmentSignalResult["inventoryCoverage"] | null>(null)

  useEffect(() => {
    let active = true
    void fetchForecastRuns(25).then((nextRuns) => {
      if (active) setRuns(nextRuns)
    }).catch(() => {
      // An explicitly selected run can still be reviewed if the run list is unavailable.
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!requestedRunId && selectedRunId && !new URLSearchParams(window.location.search).get("runId")) {
      replaceFilter("runId", selectedRunId)
    }
  }, [requestedRunId, selectedRunId])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const load = async () => {
      setLoading(true)
      setError(null)

      try {
        const [signals, metadata, dailyForecasts] = await Promise.all([
          fetchForecastResult<ReplenishmentSignalResult>(buildRunScopedUrl(`/api/get-replenishment-signals?horizon=${horizonDays}`, selectedRunId), signal),
          fetchForecastResult<Record<string, SkuMetadata>>(buildRunScopedUrl("/api/get-skus-metadata", selectedRunId), signal),
          fetchForecastResult<DailyForecast[]>(buildRunScopedUrl("/api/get-daily-forecasts", selectedRunId), signal),
        ])

        if (signal.aborted) return
        const signalItems = Array.isArray(signals?.items) ? signals.items : []
        if (signalItems.length > 0) {
          const mappedRows: ReplenishmentRow[] = signalItems.map((item) => ({
            seriesKey: item.seriesKey || `${item.sku}::${item.store || "Unknown"}`,
            sku: item.sku,
            skuDesc: item.skuDesc || "N/A",
            store: item.store || "Unknown",
            abcClass: item.abcClass || "C",
            avgDailyDemand: Number(item.avgDailyDemand ?? 0),
            horizonDemand: Number(item.horizonDemand ?? 0),
            estimatedOnHand: Number(item.onHand ?? 0),
            onHandSource: item.onHandSource || "unknown",
            daysOfCover: typeof item.daysOfCover === "number" && Number.isFinite(item.daysOfCover) ? item.daysOfCover : null,
            predictedStockoutDate: item.predictedStockoutDate ?? null,
            reorderByDate: item.reorderByDate ?? null,
            recommendedReorderQty: item.recommendedReorderQty ?? null,
            policySource: item.policySource, inventoryAsOf: item.inventoryAsOf, forecastCutoff: item.forecastCutoff,
            windowStart: item.windowStart, windowEnd: item.windowEnd,
            leadTimeDays: Number(item.leadTimeDays ?? 0),
            safetyStockDays: Number(item.safetyStockDays ?? 0),
            risk: item.risk || "Healthy",
            reason: item.reason || "No risk explanation available.",
          }))
          const sortedRows = [...mappedRows].sort((a, b) => {
            const rank = (risk: ReplenishmentRiskTier) =>
              risk === "Critical" ? 4 : risk === "High" ? 3 : risk === "Medium" ? 2 : 1
            const byRisk = rank(b.risk) - rank(a.risk)
            if (byRisk !== 0) return byRisk
            if (!a.predictedStockoutDate && !b.predictedStockoutDate) return a.seriesKey.localeCompare(b.seriesKey)
            if (!a.predictedStockoutDate) return 1
            if (!b.predictedStockoutDate) return -1
            return a.predictedStockoutDate.localeCompare(b.predictedStockoutDate)
          })
          setRows(sortedRows)
          setInventoryCoverage(signals?.inventoryCoverage || null)
          return
        }

        if (!metadata || !dailyForecasts) {
          setRows([])
          setInventoryCoverage(null)
          setError("Could not load replenishment data.")
          return
        }

        const computedRows = buildReplenishmentRows(metadata, dailyForecasts, Number(horizonDays))
        setRows(computedRows)
        setInventoryCoverage(null)
      } catch {
        if (signal.aborted) return
        setRows([])
        setInventoryCoverage(null)
        setError("Could not load replenishment data.")
      } finally {
        if (!signal.aborted) {
          setLoadedRunId(selectedRunId)
          setLoading(false)
        }
      }
    }

    void load()
    return () => controller.abort()
  }, [horizonDays, selectedRunId, stockRevision])

  const stores = useMemo(() => {
    const values = new Set<string>()
    rows.forEach((row) => values.add(row.store))
    return Array.from(values).sort()
  }, [rows])

  useEffect(() => {
    if (loadedRunId === selectedRunId && selectedStore !== "all" && stores.length > 0 && !stores.includes(selectedStore)) {
      replaceFilter("store", null)
    }
  }, [stores, selectedStore, loadedRunId, selectedRunId])

  const filteredRows = useMemo(() => {
    return rows.filter((row) => {
      const matchesSearch =
        !searchTerm ||
        row.sku.toLowerCase().includes(searchTerm.toLowerCase()) ||
        row.skuDesc.toLowerCase().includes(searchTerm.toLowerCase()) ||
        row.store.toLowerCase().includes(searchTerm.toLowerCase())
      const matchesStore = selectedStore === "all" || row.store === selectedStore
      const matchesRisk = selectedRisk === "all" || row.risk === selectedRisk
      const matchesPreset = matchesReplenishmentPreset(row, selectedPreset)
      return matchesSearch && matchesStore && matchesRisk && matchesPreset
    })
  }, [rows, searchTerm, selectedStore, selectedRisk, selectedPreset])

  useEffect(() => {
    setCopilotContext({
      pageId: "replenishments",
      runId: selectedRunId || null,
      route: pathname || "/replenishments",
      contextMode: "analysis",
      selectedSku: selectedRow?.sku || null,
      selectedStore: selectedRow?.store || (selectedStore !== "all" ? selectedStore : null),
    })

    return () => setCopilotContext(null)
  }, [pathname, selectedRow?.sku, selectedRow?.store, selectedRunId, selectedStore, setCopilotContext])

  const summary = useMemo(() => summarizeReplenishment(filteredRows), [filteredRows])
  const providedInventoryCount = inventoryCoverage?.providedCount ?? rows.filter((row) => row.onHandSource === "provided").length
  const estimatedInventoryCount = inventoryCoverage?.estimatedCount ?? Math.max(0, rows.length - providedInventoryCount)

  const demandAtRisk = useMemo(
    () => filteredRows.filter((row) => row.risk !== "Healthy").reduce((sum, row) => sum + row.horizonDemand, 0),
    [filteredRows]
  )

  const aClassAtRisk = useMemo(
    () => filteredRows.filter((row) => row.abcClass === "A" && row.risk !== "Healthy").length,
    [filteredRows]
  )

  const avgDaysCover = useMemo(
    () => {
      const coveredRows = filteredRows.filter((row) => row.daysOfCover !== null)
      return coveredRows.length > 0
        ? coveredRows.reduce((sum, row) => sum + (row.daysOfCover ?? 0), 0) / coveredRows.length
        : null
    },
    [filteredRows]
  )

  const exportShortlist = () => {
    const url = URL.createObjectURL(new Blob([purchasingCsv(filteredRows)], { type: "text/csv;charset=utf-8" }))
    const link = document.createElement("a")
    link.href = url
    link.download = "reorder-shortlist-" + new Date().toISOString().slice(0, 10) + ".csv"
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const selectedRun = runs.find(run => run.runId === selectedRunId)
  const reportProvider = stockReportForRun(selectedRunId, selectedRun?.originalFilename)
  const stockReady = Boolean(selectedRunId && selectedRunId === loadedRunId && rows.length)
  const uploadHref = buildRunScopedUrl("/data-input?tab=inventory-snapshot", selectedRunId)
  const openCounts = (seriesKey?: string) => {
    countOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    replaceFilter("stock", seriesKey ? "pair:" + seriesKey : "enter")
  }
  const restoreCountFocus = () => {
    const opener = countOpener.current
    const target = opener?.isConnected ? opener : document.getElementById("enter-stock-counts")
    target?.focus()
  }

  const topSuggestions = useMemo(() => {
    return filteredRows
      .filter((row) => row.risk !== "Healthy" && row.recommendedReorderQty !== null && row.recommendedReorderQty > 0)
      .slice(0, 5)
  }, [filteredRows])

  return (
    <div className="min-h-screen bg-background">
      <div className="container max-w-[2000px] mx-auto p-5 min-w-0 space-y-5">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Replenishments</h1>
            <p className="text-muted-foreground mt-1">
              Advisory-only stock outage visibility based on forecast demand. Automated purchasing is not enabled.
            </p>
          </div>
          <ForecastRunSelector runs={runs} value={selectedRunId} onValueChange={(value) => replaceFilter("runId", value)} />
        </div>

        <Card className="border-blue-100 bg-blue-50/70 py-0">
          <CardContent className="flex flex-col gap-2 p-4 text-sm text-blue-900 md:flex-row md:items-center md:justify-between">
            <div className="flex items-start gap-2">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                {loading ? "Loading stock coverage…" : providedInventoryCount > 0 && estimatedInventoryCount === 0
                  ? "Inventory snapshot is connected for all forecasted SKU-location pairs. Replenishment signals are based on provided stock-on-hand and forecast demand."
                  : providedInventoryCount > 0
                    ? `Inventory snapshot covers ${providedInventoryCount} SKU-location pairs. ${estimatedInventoryCount} pair(s) still use forecast-derived stock estimates.`
                    : "No recorded counts match these forecast items. Enter stock on hand or upload a stock CSV to check what to reorder."}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button id="enter-stock-counts" size="sm" disabled={!stockReady || loading} onClick={() => openCounts()}>Enter stock counts</Button>
              <Button variant="outline" asChild size="sm"><Link href={uploadHref}>Upload stock CSV</Link></Button>
              <StockReportGuide key={selectedRunId} runId={selectedRunId} provider={reportProvider}
                autoOpen={Boolean(selectedRun?.status === "DONE" && !selectedRun.isScenario && !stockAction)}
                onEnter={() => openCounts()} />
            </div>
          </CardContent>
        </Card>

        {stockNotice?.runId === selectedRunId && <p role="status" className="text-sm font-medium text-emerald-800">
          Saved {stockNotice.count} stock {stockNotice.count === 1 ? "count" : "counts"}.
          {loading ? " Updating shortlist…" : error || !inventoryCoverage ? " Reload the shortlist to check the latest stock." : " Shortlist updated."}
        </p>}
        {selectedRunId && loadedRunId === selectedRunId && (stockAction === "enter" || stockAction?.startsWith("pair:")) &&
          <StockCountEditor key={selectedRunId + stockAction} runId={selectedRunId} rows={rows}
            restoreFocus={restoreCountFocus} singleKey={stockAction === "enter" ? null : stockAction.slice(5)} loading={loading}
            snapshotKey={inventoryCoverage?.snapshotKey} onClose={() => replaceFilter("stock", null)}
            onRefresh={() => setStockRevision(value => value + 1)} onSaved={count => {
              replaceFilter("stock", null)
              setSelectedRow(null)
              setStockNotice({ runId: selectedRunId, count })
              setStockRevision(value => value + 1)
            }} />}

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Card className="gap-2 py-2">
            <CardHeader>
              <CardDescription>At-Risk SKUs</CardDescription>
              <CardTitle className="text-2xl">{summary.atRisk}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">Critical + High + Medium risk rows</CardContent>
          </Card>
          <Card className="gap-2 py-2">
            <CardHeader>
              <CardDescription>Critical Risk</CardDescription>
              <CardTitle className="text-2xl text-red-700">{summary.critical}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">Immediate replenishment attention</CardContent>
          </Card>
          <Card className="gap-2 py-2">
            <CardHeader>
              <CardDescription>Stockouts in 7 Days</CardDescription>
              <CardTitle className="text-2xl">{summary.stockoutIn7Days}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">Based on projected days of cover</CardContent>
          </Card>
          <Card className="gap-2 py-2">
            <CardHeader>
              <CardDescription>Demand Exposure At Risk</CardDescription>
              <CardTitle className="text-2xl">{formatNumber(demandAtRisk)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">Forecast units tied to non-healthy rows</CardContent>
          </Card>
          <Card className="gap-2 py-2">
            <CardHeader>
              <CardDescription>A-Class At Risk</CardDescription>
              <CardTitle className="text-2xl">{aClassAtRisk}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">High-value items requiring attention</CardContent>
          </Card>
          <Card className="gap-2 py-2">
            <CardHeader>
              <CardDescription>Average Days Of Cover</CardDescription>
              <CardTitle className="text-2xl">{avgDaysCover === null ? "--" : avgDaysCover.toFixed(1)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">Current filter scope</CardContent>
          </Card>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {REPLENISHMENT_EXCEPTION_PRESETS.map((preset) => (
            <Badge
              key={preset.value}
              variant={selectedPreset === preset.value ? "default" : "outline"}
              className="cursor-pointer"
              onClick={() => setSelectedPreset(preset.value)}
            >
              {preset.label}
            </Badge>
          ))}
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader className="space-y-4">
              <div>
                <CardTitle className="text-lg">SKU Worklist</CardTitle>
                <CardDescription>Quantities require a dated stock count and forecast coverage for the lead time and safety buffer. Reconcile incoming orders before purchasing.</CardDescription>
                <Button className="mt-3" variant="outline" disabled={loading || !filteredRows.some((row) => (row.recommendedReorderQty ?? 0) > 0)} onClick={exportShortlist}>Export reorder shortlist (CSV)</Button>
              </div>
              <div className="grid gap-3 md:grid-cols-4">
                <div className="md:col-span-2">
                  <Label htmlFor="replenishment-search" className="sr-only">
                    Search SKU
                  </Label>
                  <div className="relative">
                    <Search className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
                    <Input
                      id="replenishment-search"
                      placeholder="Search SKU or description"
                      className="pl-9"
                      value={searchTerm}
                      onChange={(event) => replaceFilter("q", event.target.value || null)}
                    />
                  </div>
                </div>
                <Select value={selectedStore} onValueChange={(value) => replaceFilter("store", value === "all" ? null : value)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Store" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Stores</SelectItem>
                    {stores.map((store) => (
                      <SelectItem key={store} value={store}>
                        {store}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={selectedRisk}
                  onValueChange={(value) => replaceFilter("risk", value === "all" ? null : value)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Risk" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Risk</SelectItem>
                    <SelectItem value="Critical">Critical</SelectItem>
                    <SelectItem value="High">High</SelectItem>
                    <SelectItem value="Medium">Medium</SelectItem>
                    <SelectItem value="Healthy">Healthy</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="w-full md:w-60">
                <Label htmlFor="replenishment-horizon" className="mb-2 block text-xs text-muted-foreground">Forecast Horizon</Label>
                <Select value={horizonDays} onValueChange={(value) => replaceFilter("horizon", value === "30" ? null : value)}>
                  <SelectTrigger id="replenishment-horizon">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="14">14 days</SelectItem>
                    <SelectItem value="30">30 days</SelectItem>
                    <SelectItem value="60">60 days</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="py-10 text-sm text-muted-foreground">Loading replenishment signals...</div>
              ) : error ? (
                <div className="py-8 text-sm text-red-700">{error}</div>
              ) : filteredRows.length === 0 ? (
                <div className="py-8 text-sm text-muted-foreground">
                  No SKUs found for current filters. Upload data or change filter values.
                </div>
              ) : (
                <div className="w-full max-w-full overflow-x-auto">
                  <Table className="min-w-[1360px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead>SKU-Location</TableHead>
                        <TableHead>ABC</TableHead>
                        <TableHead className="text-right">Avg Daily</TableHead>
                        <TableHead className="text-right">Horizon Demand</TableHead>
                        <TableHead className="text-right">On Hand</TableHead>
                        <TableHead className="text-right">Days Cover</TableHead>
                        <TableHead>Stockout</TableHead>
                        <TableHead className="text-right">Reorder Qty</TableHead>
                        <TableHead>Reorder By</TableHead>
                        <TableHead>Risk</TableHead>
                        <TableHead className="min-w-[320px]">Reason</TableHead>
                        <TableHead className="w-[96px] text-right">Details</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredRows.map((row) => (
                        <TableRow key={row.seriesKey}>
                          <TableCell className="font-medium align-top">{row.sku} · {row.store}</TableCell>
                          <TableCell className="align-top">{row.abcClass}</TableCell>
                          <TableCell className="text-right align-top">{formatNumber(Math.round(row.avgDailyDemand))}</TableCell>
                          <TableCell className="text-right align-top">{formatNumber(row.horizonDemand)}</TableCell>
                          <TableCell className="text-right align-top">
                            {formatNumber(row.estimatedOnHand)}
                            {row.onHandSource === "estimated" && (
                              <span className="ml-1 text-[10px] text-muted-foreground">(est.)</span>
                            )}
                            <button type="button" className="block ml-auto text-xs font-medium text-primary underline underline-offset-2"
                              aria-label={`Enter on-hand count for ${row.sku} at ${row.store}`} onClick={() => openCounts(row.seriesKey)}>
                              {row.onHandSource === "provided" ? "Update count" : "Add count"}
                            </button>
                          </TableCell>
                          <TableCell className="text-right align-top">{row.daysOfCover === null ? "--" : row.daysOfCover.toFixed(1)}</TableCell>
                          <TableCell className="align-top">{formatDate(row.predictedStockoutDate)}</TableCell>
                          <TableCell className="text-right align-top">{formatNumber(row.recommendedReorderQty)}</TableCell>
                          <TableCell className="align-top">{formatDate(row.reorderByDate)}</TableCell>
                          <TableCell className="align-top">
                            <Badge variant="outline" className={riskClassName(row.risk)}>
                              {row.risk}
                            </Badge>
                          </TableCell>
                          <TableCell className="whitespace-normal break-words text-xs text-muted-foreground align-top">
                            {row.reason}
                          </TableCell>
                          <TableCell className="text-right align-top">
                            <Button variant="ghost" size="sm" onClick={() => setSelectedRow(row)}>
                              View
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <ClipboardList className="h-4 w-4" />
                Priority Exceptions
              </CardTitle>
              <CardDescription>Focus only on the items that need planner review now.</CardDescription>
            </CardHeader>
            <CardContent>
              {topSuggestions.length === 0 ? (
                <div className="text-sm text-muted-foreground">No urgent replenishment exceptions in this view.</div>
              ) : (
                <div className="space-y-3">
                  {topSuggestions.map((row) => (
                    <div key={`${row.seriesKey}-suggestion`} className="rounded-lg border p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-medium">{row.sku} · {row.store}</div>
                        <Badge variant="outline" className={riskClassName(row.risk)}>
                          {row.risk}
                        </Badge>
                      </div>
                      <div className="mt-2 text-xs text-muted-foreground">
                        Order {formatNumber(row.recommendedReorderQty)} units by {formatDate(row.reorderByDate)}
                      </div>
                      <div className="mt-2 text-xs text-muted-foreground">{row.reason}</div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={Boolean(selectedRow)} onOpenChange={(open) => !open && setSelectedRow(null)}>
        <DialogContent className="sm:max-w-lg">
          {selectedRow && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <PackageCheck className="h-4 w-4" />
                  {selectedRow.sku} Replenishment Signal
                </DialogTitle>
                <DialogDescription>{selectedRow.skuDesc}</DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 text-sm">
                <div className="rounded-md border p-3">
                  <div className="mb-1 text-xs text-muted-foreground">Risk tier</div>
                  <Badge variant="outline" className={riskClassName(selectedRow.risk)}>
                    {selectedRow.risk}
                  </Badge>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-md border p-3">
                    <div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
                      <CalendarClock className="h-3.5 w-3.5" />
                      Predicted stockout
                    </div>
                    <div className="font-medium">{formatDate(selectedRow.predictedStockoutDate)}</div>
                  </div>
                  <div className="rounded-md border p-3">
                    <div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Reorder by
                    </div>
                    <div className="font-medium">{formatDate(selectedRow.reorderByDate)}</div>
                  </div>
                </div>
                <div className="rounded-md border p-3">
                  <div className="mb-1 text-xs text-muted-foreground">Recommended reorder quantity</div>
                  <div className="text-base font-semibold">{selectedRow.recommendedReorderQty === null ? "Awaiting inputs" : formatNumber(selectedRow.recommendedReorderQty) + " units"}</div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {selectedRow.leadTimeDays} days lead time and {selectedRow.safetyStockDays} days safety stock. {selectedRow.policySource}. Stock as of {selectedRow.inventoryAsOf || "unknown"}. Forecast cutoff {selectedRow.forecastCutoff || "unknown"}. Demand window {selectedRow.windowStart || "unknown"} to {selectedRow.windowEnd || "unknown"}.
                  </p>
                </div>
                <div className="rounded-md border p-3">
                  <div className="mb-1 text-xs text-muted-foreground">Why flagged</div>
                  <p className="text-xs text-muted-foreground">{selectedRow.reason}</p>
                </div>
                <div className="rounded-md border p-3">
                  <div className="mb-1 text-xs text-muted-foreground">Inventory basis</div>
                  <p className="text-xs text-muted-foreground">
                    {selectedRow.onHandSource === "provided"
                      ? "Risk is based on provided stock-on-hand values."
                      : "Risk is based on forecast-derived inventory proxies; connect live inventory to improve precision."}
                  </p>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-900">
        <div className="flex items-center gap-2 font-medium">
          <TriangleAlert className="h-4 w-4" />
          Advisory Scope
        </div>
        <p className="mt-1">
          This module does not place purchase orders or execute supplier payments. It only highlights replenishment risk.
        </p>
      </div>
    </div>
  )
}
