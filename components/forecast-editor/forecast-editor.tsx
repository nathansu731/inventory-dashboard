"use client"

import type React from "react"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { ForecastEditorControlsRow } from "@/components/forecast-editor/forecast-editor-controls-row"
import { ForecastEditorMainContentLeft } from "@/components/forecast-editor/forecast-editor-main-content-left"
import { ForecastEditorMainContentRight } from "@/components/forecast-editor/forecast-editor-main-content-right"
import { fetchForecastResult } from "@/lib/forecasting"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { ForecastRunSelector } from "@/components/forecasts/forecast-run-selector"
import { buildRunScopedUrl, fetchForecastRuns, formatRunTimestamp, selectDefaultForecastRun, type ForecastRunOption } from "@/lib/forecast-runs"
import {
    getForecastApproval,
    listForecastApprovals,
    updateForecastApproval,
    subscribeForecastApprovalChanges,
    type ApprovalMap,
} from "@/lib/forecast-approvals"
import { useRunStatusStream, type StreamRunSummary } from "@/components/data-input-page/use-run-status-stream"
import { ForecastRunStatusSection } from "@/components/data-input-page/forecast-run-status-section"
import { useForecastCopilot } from "@/components/copilot/forecast-copilot-provider"
import type { ScenarioRunUsage } from "@/lib/scenario-run-usage"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { buildScenarioForecastTotals } from "@/lib/merged-forecast-views"

type MonthlyMetric = {
    value: number
    variance: number
    status: "positive" | "negative" | "stable"
}

type MonthlyTotalsResult = {
    totalRevenue?: MonthlyMetric
    newCustomers?: MonthlyMetric
    activeAccounts?: MonthlyMetric
    growthRate?: MonthlyMetric
}

type SkuForecastItem = {
    sku: string
    store: string
    frequency: string
    periods: string[]
    demand: Record<string, number | null>
    forecastBaseline: Record<string, number | null>
    demandAdjustment: Record<string, number | null>
    forecastAdjustment: Record<string, number | null>
    lower80?: Record<string, number | null>
    upper80?: Record<string, number | null>
    lower95?: Record<string, number | null>
    upper95?: Record<string, number | null>
    originalDemand?: Record<string, number | null>
    originalForecastBaseline?: Record<string, number | null>
    scenarioBaseline?: Record<string, number | null>
    baselinePrice?: Record<string, number | null>
    scenarioPrice?: Record<string, number | null>
    baselineForecastRevenue?: Record<string, number | null>
    scenarioForecastRevenue?: Record<string, number | null>
    priceElasticity?: number | null
    priceElasticityEstimated?: boolean
    priceElasticityReason?: string | null
    priceElasticityObservations?: number | null
    priceResponseLag?: number | null
}

type SkuForecastValues = {
    frequency: string
    items: SkuForecastItem[]
}

type ForecastRow = {
    metric: string
    metricKey: string
    [key: string]: number | string | null
}

type ScenarioMode = "price" | "manual"

type ScenarioOutcome = {
    baselineQuantity: number
    scenarioQuantity: number
    baselineRevenue: number
    scenarioRevenue: number
    elasticity: number | null
    elasticityEstimated: boolean
    elasticityReason: string | null
    lagPeriods: number
    revenueAvailable: boolean
}

type VintageMeasure = "quantity" | "revenue" | "unit_price"

type VintageMetrics = {
    observations: number
    wmape: number | null
    accuracy: number | null
    bias: number | null
    mae: number | null
}

type VintageAnalysis = {
    aggregation: Frequency
    measure: VintageMeasure
    selectedLag: number | null
    availableLags: number[]
    availableMeasures: VintageMeasure[]
    historyDays: number | null
    runCount: number
    legacyRunCount: number
    latestActualDate: string | null
    hasHistoricalLags: boolean
    metrics: VintageMetrics
    baselineMetrics: VintageMetrics
    rows: Array<{
        runId: string
        originDate: string
        targetDate: string
        lag: number
        isScenario: boolean
        scenarioType: string | null
        baselineForecast: number
        forecast: number
        actual: number
        error: number
        absolutePercentageError: number | null
    }>
}

const AGGREGATION_LEVELS = ["Daily", "Weekly", "Monthly", "Quarterly", "Yearly"] as const
type Frequency = "daily" | "weekly" | "monthly" | "quarterly" | "yearly"

const normalizeFrequency = (value?: string): Frequency => {
    const lower = (value ?? "").toLowerCase()
    if (lower === "daily") return "daily"
    if (lower === "weekly") return "weekly"
    if (lower === "quarterly") return "quarterly"
    if (lower === "yearly") return "yearly"
    return "monthly"
}

const frequencyToLabel = (value: Frequency): (typeof AGGREGATION_LEVELS)[number] => {
    if (value === "daily") return "Daily"
    if (value === "weekly") return "Weekly"
    if (value === "quarterly") return "Quarterly"
    if (value === "yearly") return "Yearly"
    return "Monthly"
}

const labelToFrequency = (value: string): Frequency => normalizeFrequency(value)

const frequencyRank: Record<Frequency, number> = {
    daily: 0,
    weekly: 1,
    monthly: 2,
    quarterly: 3,
    yearly: 4,
}

const toQuarter = (month: number) => Math.floor((month - 1) / 3) + 1

const getIsoWeek = (date: Date) => {
    const utcDate = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
    const day = utcDate.getUTCDay() || 7
    utcDate.setUTCDate(utcDate.getUTCDate() + 4 - day)
    const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1))
    const weekNo = Math.ceil((((utcDate.getTime() - yearStart.getTime()) / 86400000) + 1) / 7)
    return { week: weekNo, year: utcDate.getUTCFullYear() }
}

const parsePeriodDate = (period: string, frequency: Frequency): Date | null => {
    if (frequency === "daily") {
        const date = new Date(period)
        return Number.isNaN(date.getTime()) ? null : date
    }

    if (frequency === "weekly") {
        const iso = period.match(/^(\d{4})-W(\d{1,2})$/i)
        if (iso) {
            const year = Number(iso[1])
            const week = Number(iso[2])
            const jan4 = new Date(Date.UTC(year, 0, 4))
            const jan4Day = jan4.getUTCDay() || 7
            const mondayWeek1 = new Date(jan4)
            mondayWeek1.setUTCDate(jan4.getUTCDate() - jan4Day + 1)
            mondayWeek1.setUTCDate(mondayWeek1.getUTCDate() + (week - 1) * 7)
            return new Date(mondayWeek1)
        }
        const date = new Date(period)
        return Number.isNaN(date.getTime()) ? null : date
    }

    if (frequency === "monthly") {
        const monthYear = period.match(/^(\d{1,2})-(\d{4})$/)
        if (!monthYear) return null
        const month = Number(monthYear[1])
        const year = Number(monthYear[2])
        return new Date(year, month - 1, 1)
    }

    if (frequency === "quarterly") {
        const qy = period.match(/^Q([1-4])[- ]?(\d{4})$/i) ?? period.match(/^(\d{4})[- ]?Q([1-4])$/i)
        if (!qy) return null
        const quarter = Number(qy[1].startsWith("20") ? qy[2] : qy[1])
        const year = Number(qy[1].startsWith("20") ? qy[1] : qy[2])
        const month = (quarter - 1) * 3
        return new Date(year, month, 1)
    }

    const yearOnly = period.match(/^(\d{4})$/)
    if (!yearOnly) return null
    return new Date(Number(yearOnly[1]), 0, 1)
}

const toBucketKey = (date: Date, target: Frequency) => {
    if (target === "daily") return date.toISOString().slice(0, 10)
    if (target === "weekly") {
        const { week, year } = getIsoWeek(date)
        return `${year}-W${String(week).padStart(2, "0")}`
    }
    if (target === "monthly") return `${String(date.getMonth() + 1).padStart(2, "0")}-${date.getFullYear()}`
    if (target === "quarterly") return `Q${toQuarter(date.getMonth() + 1)}-${date.getFullYear()}`
    return `${date.getFullYear()}`
}

const aggregateRows = (
    rows: ForecastRow[],
    periods: string[],
    fromFrequency: Frequency,
    toFrequency: Frequency
): { periods: string[]; rows: ForecastRow[] } => {
    if (fromFrequency === toFrequency) {
        return { periods, rows }
    }

    const bucketOrder: string[] = []
    const periodToBucket = new Map<string, string>()

    periods.forEach((period) => {
        const parsed = parsePeriodDate(period, fromFrequency)
        const bucket = parsed ? toBucketKey(parsed, toFrequency) : period
        periodToBucket.set(period, bucket)
        if (!bucketOrder.includes(bucket)) bucketOrder.push(bucket)
    })

    const aggregatedRows = rows.map((row) => {
        const next: ForecastRow = {
            metric: row.metric,
            metricKey: row.metricKey,
        }
        const hasNumericByBucket: Record<string, boolean> = {}

        periods.forEach((period) => {
            const bucket = periodToBucket.get(period)
            if (!bucket) return
            const rawValue = row[period]
            if (rawValue === null || rawValue === undefined || rawValue === "") {
                if (!(bucket in next)) next[bucket] = null
                return
            }
            const numericValue = Number(rawValue)
            if (Number.isNaN(numericValue)) {
                if (!(bucket in next)) next[bucket] = null
                return
            }
            const current = Number(next[bucket] ?? 0)
            next[bucket] = current + numericValue
            hasNumericByBucket[bucket] = true
        })

        Object.keys(next).forEach((key) => {
            if (key === "metric" || key === "metricKey") return
            if (!hasNumericByBucket[key]) next[key] = null
        })

        return next
    })

    return { periods: bucketOrder, rows: aggregatedRows }
}

const toEditableAdjustmentMap = (values?: Record<string, number | null>): Record<string, number> => {
    if (!values) return {}
    return Object.entries(values).reduce<Record<string, number>>((acc, [period, value]) => {
        if (value === null || value === undefined || Number.isNaN(Number(value))) {
            acc[period] = 0
        } else {
            acc[period] = Number(value)
        }
        return acc
    }, {})
}

export const ForecastEditor = () => {
    const router = useRouter()
    const pathname = usePathname()
    const searchParams = useSearchParams()
    const { setCopilotContext } = useForecastCopilot()
    const requestedSku = useMemo(() => searchParams.get("sku")?.trim() ?? "", [searchParams])
    const requestedStore = useMemo(() => searchParams.get("store")?.trim() ?? "", [searchParams])
    const requestedRunId = useMemo(() => searchParams.get("runId")?.trim() ?? "", [searchParams])

    const [aggregationType, setAggregationType] = useState<(typeof AGGREGATION_LEVELS)[number]>("Monthly")
    const [editingCell, setEditingCell] = useState<string | null>(null)
    const [editedCells, setEditedCells] = useState<Set<string>>(new Set())
    const [monthColumns, setMonthColumns] = useState<string[]>([])
    const [summaryData, setSummaryData] = useState<MonthlyTotalsResult | null>(null)
    const [isLoading, setIsLoading] = useState(false)
    const [skuForecastValues, setSkuForecastValues] = useState<SkuForecastValues | null>(null)
    const [selectedStore, setSelectedStore] = useState<string | null>(null)
    const [skuIndex, setSkuIndex] = useState(0)
    const [tempValue, setTempValue] = useState("")
    const [showConfirm, setShowConfirm] = useState(false)
    const [isSaving, setIsSaving] = useState(false)
    const [runMessage, setRunMessage] = useState<string | null>(null)
    const [runs, setRuns] = useState<ForecastRunOption[]>([])
    const [selectedRunId, setSelectedRunId] = useState(requestedRunId)
    const [scenarioRunStatus, setScenarioRunStatus] = useState<StreamRunSummary | null>(null)
    const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({})
    const [isApproved, setIsApproved] = useState(false)
    const [approvalMap, setApprovalMap] = useState<ApprovalMap>({})
    const [scenarioUsage, setScenarioUsage] = useState<ScenarioRunUsage | null>(null)
    const [scenarioMode, setScenarioMode] = useState<ScenarioMode>("price")
    const [priceMode, setPriceMode] = useState<"percentage" | "absolute">("percentage")
    const [priceValue, setPriceValue] = useState("-10")
    const [priceStartDate, setPriceStartDate] = useState("")
    const [priceEndDate, setPriceEndDate] = useState("")
    const [priceLagPeriods, setPriceLagPeriods] = useState("0")
    const [scenarioOutcome, setScenarioOutcome] = useState<ScenarioOutcome | null>(null)
    const [vintageMeasure, setVintageMeasure] = useState<VintageMeasure>("quantity")
    const [vintageLag, setVintageLag] = useState<number | null>(null)
    const [vintageAnalysis, setVintageAnalysis] = useState<VintageAnalysis | null>(null)
    const [isVintageLoading, setIsVintageLoading] = useState(false)
    useRunStatusStream(scenarioRunStatus?.runId, setScenarioRunStatus)

    const storeGroups = useMemo(() => {
        const groups: Record<string, SkuForecastItem[]> = {}
        if (!skuForecastValues?.items) return groups
        for (const item of skuForecastValues.items) {
            if (!groups[item.store]) groups[item.store] = []
            groups[item.store].push(item)
        }
        Object.values(groups).forEach((items) => items.sort((a, b) => a.sku.localeCompare(b.sku)))
        return groups
    }, [skuForecastValues])

    const stores = useMemo(() => Object.keys(storeGroups).sort(), [storeGroups])

    const currentStore = selectedStore ?? stores[0] ?? null
    const currentSkus = currentStore ? storeGroups[currentStore] || [] : []
    const currentItem = currentSkus[skuIndex] || null

    useEffect(() => {
        setVintageLag(null)
        setVintageMeasure("quantity")
        setVintageAnalysis(null)
    }, [currentItem?.sku, currentItem?.store])

    useEffect(() => {
        if (!currentItem) return
        const controller = new AbortController()
        const loadVintageAnalysis = async () => {
            setIsVintageLoading(true)
            try {
                const params = new URLSearchParams({
                    sku: currentItem.sku,
                    store: currentItem.store,
                    aggregation: labelToFrequency(aggregationType),
                    measure: vintageMeasure,
                    windowPeriods: "12",
                })
                if (vintageLag !== null) params.set("lag", String(vintageLag))
                const response = await fetch(`/api/forecast/vintage-analysis?${params.toString()}`, {
                    cache: "no-store",
                    signal: controller.signal,
                })
                if (!response.ok) throw new Error("vintage_analysis_unavailable")
                const payload = await response.json()
                const result = typeof payload?.result === "string" ? JSON.parse(payload.result) : payload?.result
                const next = result as VintageAnalysis
                setVintageAnalysis(next)
                if (vintageLag === null && typeof next?.selectedLag === "number") setVintageLag(next.selectedLag)
                if (next?.availableMeasures?.length && !next.availableMeasures.includes(vintageMeasure)) {
                    setVintageMeasure(next.availableMeasures[0])
                }
            } catch (error) {
                if ((error as Error)?.name !== "AbortError") setVintageAnalysis(null)
            } finally {
                if (!controller.signal.aborted) setIsVintageLoading(false)
            }
        }
        void loadVintageAnalysis()
        return () => controller.abort()
    }, [aggregationType, currentItem, vintageLag, vintageMeasure])

    const [adjustments, setAdjustments] = useState<{
        demandAdjustment: Record<string, number>
        forecastAdjustment: Record<string, number>
    }>({ demandAdjustment: {}, forecastAdjustment: {} })

    useEffect(() => {
        const loadRuns = async () => {
            const nextRuns = await fetchForecastRuns(25)
            setRuns(nextRuns)
            const defaultRun = selectDefaultForecastRun(nextRuns)
            if (!selectedRunId && defaultRun?.runId) {
                setSelectedRunId(defaultRun.runId)
            }
        }
        void loadRuns()
    }, [selectedRunId])

    useEffect(() => {
        const loadScenarioUsage = async () => {
            try {
                const response = await fetch("/api/forecast/scenario-usage", { cache: "no-store" })
                if (response.ok) setScenarioUsage((await response.json()) as ScenarioRunUsage)
            } catch {
                setScenarioUsage(null)
            }
        }
        void loadScenarioUsage()
    }, [])

    useEffect(() => {
        const params = new URLSearchParams(searchParams.toString())
        if (selectedRunId) params.set("runId", selectedRunId)
        else params.delete("runId")
        const nextQuery = params.toString()
        const currentQuery = searchParams.toString()
        if (nextQuery !== currentQuery) {
            router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false })
        }
    }, [pathname, router, searchParams, selectedRunId])

    useEffect(() => {
        const loadData = async () => {
            setIsLoading(true)
            const [monthlyTotals, skuValues] = await Promise.all([
                fetchForecastResult<MonthlyTotalsResult>(buildRunScopedUrl("/api/get-monthly-totals", selectedRunId)),
                fetchForecastResult<SkuForecastValues>(buildRunScopedUrl("/api/get-sku-forecast-values", selectedRunId)),
            ])

            if (monthlyTotals) {
                setSummaryData(monthlyTotals)
            }
            if (skuValues) {
                const items = skuValues.items ?? []
                setSkuForecastValues({ ...skuValues, items })

                const grouped: Record<string, SkuForecastItem[]> = {}
                for (const item of items) {
                    if (!grouped[item.store]) grouped[item.store] = []
                    grouped[item.store].push(item)
                }
                Object.values(grouped).forEach((groupItems) => groupItems.sort((a, b) => a.sku.localeCompare(b.sku)))

                let initialStore = items[0]?.store || null
                let initialIndex = 0

                if (requestedStore && grouped[requestedStore]) {
                    initialStore = requestedStore
                }

                if (requestedSku) {
                    const candidateStore =
                        (initialStore && grouped[initialStore]?.some((item) => item.sku === requestedSku) ? initialStore : null) ??
                        Object.keys(grouped).find((store) => grouped[store].some((item) => item.sku === requestedSku)) ??
                        null

                    if (candidateStore) {
                        initialStore = candidateStore
                        initialIndex = grouped[candidateStore].findIndex((item) => item.sku === requestedSku)
                        if (initialIndex < 0) initialIndex = 0
                    }
                }

                setSelectedStore(initialStore)
                setSkuIndex(initialIndex)
            }
            setIsLoading(false)
        }

        loadData()
    }, [requestedSku, requestedStore, selectedRunId])

    useEffect(() => {
        const status = String(scenarioRunStatus?.status || "").toUpperCase()
        const scenarioRunId = scenarioRunStatus?.runId
        if (!scenarioRunId || (status !== "DONE" && status !== "FAILED")) return

        const refreshScenario = async () => {
            const [nextRuns, usageResponse] = await Promise.all([
                fetchForecastRuns(25),
                fetch("/api/forecast/scenario-usage", { cache: "no-store" }),
            ])
            setRuns(nextRuns)
            if (usageResponse.ok) setScenarioUsage((await usageResponse.json()) as ScenarioRunUsage)
            if (status !== "DONE" || !currentItem) return

            const scenarioValues = await fetchForecastResult<SkuForecastValues>(
                buildRunScopedUrl("/api/get-sku-forecast-values", scenarioRunId)
            )
            const scenarioItem = scenarioValues?.items?.find(
                (item) => item.sku === currentItem.sku && item.store === currentItem.store
            )
            if (!scenarioItem) return
            const totals = buildScenarioForecastTotals({ items: [scenarioItem] }, 30)
            setScenarioOutcome({
                baselineQuantity: totals.baselineQuantity,
                scenarioQuantity: totals.scenarioQuantity,
                baselineRevenue: totals.baselineRevenue ?? 0,
                scenarioRevenue: totals.scenarioRevenue ?? 0,
                elasticity: typeof scenarioItem.priceElasticity === "number" ? scenarioItem.priceElasticity : null,
                elasticityEstimated: Boolean(scenarioItem.priceElasticityEstimated),
                elasticityReason: scenarioItem.priceElasticityReason || null,
                lagPeriods: Number(scenarioItem.priceResponseLag || 0),
                revenueAvailable: totals.baselineRevenue !== null && totals.scenarioRevenue !== null,
            })
        }
        void refreshScenario()
    }, [currentItem, scenarioRunStatus?.runId, scenarioRunStatus?.status])

    const baseFrequency = useMemo(
        () => normalizeFrequency(currentItem?.frequency || skuForecastValues?.frequency || "monthly"),
        [currentItem?.frequency, skuForecastValues?.frequency]
    )

    const availableAggregations = useMemo(
        () => AGGREGATION_LEVELS.filter((label) => frequencyRank[labelToFrequency(label)] >= frequencyRank[baseFrequency]),
        [baseFrequency]
    )

    useEffect(() => {
        if (!currentItem) return
        setAggregationType(frequencyToLabel(baseFrequency))
        setAdjustments({
            demandAdjustment: toEditableAdjustmentMap(currentItem.demandAdjustment),
            forecastAdjustment: toEditableAdjustmentMap(currentItem.forecastAdjustment),
        })
        setMonthColumns(currentItem.periods || [])
        setEditedCells(new Set())
        setEditingCell(null)
        setRunMessage(null)
        setScenarioOutcome(null)

        const periodDates = (currentItem.periods || [])
            .map((period) => ({
                period,
                date: parsePeriodDate(period, baseFrequency),
                hasDemand: Number.isFinite(Number(currentItem.demand?.[period])),
                hasForecast: Number.isFinite(Number(currentItem.forecastBaseline?.[period])),
            }))
            .filter((entry): entry is typeof entry & { date: Date } =>
                entry.date instanceof Date && !Number.isNaN(entry.date.getTime())
            )
        const latestActualDate = periodDates
            .filter((entry) => entry.hasDemand)
            .map((entry) => entry.date)
            .sort((a, b) => b.getTime() - a.getTime())[0] ?? null
        const futureDates = periodDates
            .filter((entry) =>
                entry.hasForecast && (!latestActualDate || entry.date.getTime() > latestActualDate.getTime())
            )
            .map((entry) => entry.date)
            .sort((a, b) => a.getTime() - b.getTime())
        if (futureDates.length > 0) {
            const toDateInput = (date: Date) =>
                `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
            const start = futureDates[0]
            const thirtyDayEnd = new Date(start)
            thirtyDayEnd.setDate(thirtyDayEnd.getDate() + 29)
            const horizonEnd = futureDates[futureDates.length - 1]
            setPriceStartDate(toDateInput(start))
            setPriceEndDate(toDateInput(thirtyDayEnd < horizonEnd ? thirtyDayEnd : horizonEnd))
        } else {
            setPriceStartDate("")
            setPriceEndDate("")
        }
    }, [currentItem, baseFrequency])

    useEffect(() => {
        const loadApprovals = async () => {
            const map = await listForecastApprovals()
            setApprovalMap(map)
        }
        loadApprovals()
        return subscribeForecastApprovalChanges(async () => {
            const map = await listForecastApprovals()
            setApprovalMap(map)
        })
    }, [])

    useEffect(() => {
        if (!currentItem) {
            setIsApproved(false)
            return
        }
        setIsApproved(getForecastApproval(approvalMap, currentItem.sku, currentItem.store))
    }, [approvalMap, currentItem])

    const selectedRun = useMemo(
        () => runs.find((run) => run.runId === selectedRunId) ?? null,
        [runs, selectedRunId]
    )

    useEffect(() => {
        setCopilotContext({
            runId: selectedRunId || null,
            pageId: "forecast-editor",
            route: pathname || "/forecasts/forecast-editor",
            contextMode: "analysis",
            selectedSku: currentItem?.sku || null,
            selectedStore: currentItem?.store || currentStore || null,
        })

        return () => setCopilotContext(null)
    }, [currentItem?.sku, currentItem?.store, currentStore, pathname, selectedRunId, setCopilotContext])

    const formatPeriod = (period: string, frequency: string) => {
        if (frequency === "daily" || frequency === "weekly") {
            const week = period.match(/^(\d{4})-W(\d{1,2})$/i)
            if (week) return `W${String(Number(week[2])).padStart(2, "0")} ${week[1]}`
            const date = new Date(period)
            if (!Number.isNaN(date.getTime())) {
                return date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
            }
            return period
        }
        if (frequency === "monthly") {
            const [month, year] = period.split("-")
            const date = new Date(Number(year), Number(month) - 1, 1)
            return date.toLocaleDateString("en-US", { month: "short", year: "numeric" })
        }
        if (frequency === "quarterly") return period.replace("-", " ")
        return period
    }

    const forecastValues: ForecastRow[] = useMemo(() => {
        if (!currentItem) return []
        return [
            {
                metric: "Demand",
                metricKey: "demand",
                ...currentItem.demand,
            },
            {
                metric: "Demand Adjustment",
                metricKey: "demandAdjustment",
                ...adjustments.demandAdjustment,
            },
            {
                metric: "Forecast Baseline",
                metricKey: "forecastBaseline",
                ...currentItem.forecastBaseline,
            },
            {
                metric: "Forecast Adjustment",
                metricKey: "forecastAdjustment",
                ...adjustments.forecastAdjustment,
            },
            {
                metric: "Lower 80%",
                metricKey: "lower80",
                ...(currentItem.lower80 || {}),
            },
            {
                metric: "Upper 80%",
                metricKey: "upper80",
                ...(currentItem.upper80 || {}),
            },
        ]
    }, [currentItem, adjustments])

    const aggregatedData = useMemo(
        () => aggregateRows(forecastValues, monthColumns, baseFrequency, labelToFrequency(aggregationType)),
        [forecastValues, monthColumns, baseFrequency, aggregationType]
    )

    const displayMonthColumns = useMemo(() => aggregatedData.periods, [aggregatedData.periods])
    const displayForecastValues = useMemo(() => aggregatedData.rows, [aggregatedData.rows])
    const displayFormattedColumns = useMemo(() => {
        const targetFrequency = labelToFrequency(aggregationType)
        return displayMonthColumns.map((column) => formatPeriod(column, targetFrequency))
    }, [displayMonthColumns, aggregationType])

    useEffect(() => {
        setColumnVisibility((prev) => {
            const next: Record<string, boolean> = {}
            displayMonthColumns.forEach((period) => {
                next[period] = prev[period] ?? true
            })
            return next
        })
    }, [displayMonthColumns])

    const visibleMonthColumns = useMemo(() => {
        return displayMonthColumns.filter((column) => columnVisibility[column] !== false)
    }, [displayMonthColumns, columnVisibility])

    const visibleFormattedColumns = useMemo(() => {
        return displayMonthColumns
            .map((column, index) => ({ column, label: displayFormattedColumns[index] }))
            .filter(({ column }) => columnVisibility[column] !== false)
            .map(({ label }) => label)
    }, [displayMonthColumns, displayFormattedColumns, columnVisibility])

    const dirtyCount = editedCells.size
    const scenarioLimitReached = scenarioUsage?.remaining === 0
    const hasBaselinePrice = Object.values(currentItem?.baselinePrice || {}).some((value) => {
        const numeric = Number(value)
        return Number.isFinite(numeric) && numeric > 0
    })
    // Older baseline artifacts do not publish baselinePrice even though the
    // scenario runtime can resolve pricing from the baseline's source snapshot.
    // Gate on values the user can actually complete here and let the runtime
    // return a specific source-price validation error when required.
    const priceScenarioReady = Boolean(
        priceStartDate &&
        priceEndDate &&
        Number.isFinite(Number(priceValue)) &&
        (priceMode !== "absolute" || Number(priceValue) > 0) &&
        (priceMode !== "percentage" || Number(priceValue) > -100)
    )
    const scenarioReady = scenarioMode === "manual" ? dirtyCount > 0 : priceScenarioReady
    const editableCellKeys = useMemo(() => {
        if (!currentItem || labelToFrequency(aggregationType) !== baseFrequency) return new Set<string>()
        const editable = new Set<string>()
        for (const period of monthColumns) {
            const demand = currentItem.demand?.[period]
            const forecast = currentItem.forecastBaseline?.[period]
            if (demand !== null && demand !== undefined && Number.isFinite(Number(demand))) {
                editable.add(`demandAdjustment:${period}`)
            }
            if (forecast !== null && forecast !== undefined && Number.isFinite(Number(forecast))) {
                editable.add(`forecastAdjustment:${period}`)
            }
        }
        return editable
    }, [aggregationType, baseFrequency, currentItem, monthColumns])
    const baselineHorizonTotal = useMemo(() => {
        if (!currentItem) return 0
        return monthColumns.reduce((sum, period) => sum + Number(currentItem.forecastBaseline?.[period] ?? 0), 0)
    }, [currentItem, monthColumns])

    const adjustedHorizonTotal = useMemo(() => {
        if (!currentItem) return 0
        return monthColumns.reduce(
            (sum, period) =>
                sum +
                Number(currentItem.forecastBaseline?.[period] ?? 0) +
                Number(adjustments.forecastAdjustment?.[period] ?? 0),
            0
        )
    }, [adjustments.forecastAdjustment, currentItem, monthColumns])

    const totalAdjustmentDelta = adjustedHorizonTotal - baselineHorizonTotal
    const formatHorizonTotal = (value: number) =>
        Number.isFinite(value) ? Math.round(value).toLocaleString() : "--"
    const formatCurrency = (value: number) =>
        Number.isFinite(value) ? new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(value) : "--"
    const formatPercentDelta = (scenario: number, baseline: number) =>
        baseline !== 0 && Number.isFinite(scenario) && Number.isFinite(baseline)
            ? `${(((scenario - baseline) / Math.abs(baseline)) * 100).toFixed(1)}%`
            : "--"

    const handleCellClick = (metricKey: string, period: string, value: number) => {
        const cellKey = `${metricKey}:${period}`
        setEditingCell(cellKey)
        setTempValue(String(value ?? 0))
    }

    const handleCellBlur = (metricKey: string, period: string) => {
        const cellKey = `${metricKey}:${period}`
        const numericValue = Number.parseFloat(tempValue) || 0

        setAdjustments((prev) => {
            const updated = { ...prev }
            if (metricKey === "demandAdjustment") {
                updated.demandAdjustment = { ...prev.demandAdjustment, [period]: numericValue }
            }
            if (metricKey === "forecastAdjustment") {
                updated.forecastAdjustment = { ...prev.forecastAdjustment, [period]: numericValue }
            }
            return updated
        })

        setEditedCells((prev) => new Set([...prev, cellKey]))
        setScenarioMode("manual")
        setEditingCell(null)
    }

    const handleKeyPress = (e: React.KeyboardEvent, metricKey: string, period: string) => {
        if (e.key === "Enter") {
            handleCellBlur(metricKey, period)
        }
    }

    const resetChanges = () => {
        if (!currentItem) return
        setAdjustments({
            demandAdjustment: toEditableAdjustmentMap(currentItem.demandAdjustment),
            forecastAdjustment: toEditableAdjustmentMap(currentItem.forecastAdjustment),
        })
        setEditedCells(new Set())
        setEditingCell(null)
        setRunMessage(null)
    }

    const onPrevSku = () => {
        if (currentSkus.length <= 1) return
        setSkuIndex((prev) => (prev - 1 + currentSkus.length) % currentSkus.length)
    }

    const onNextSku = () => {
        if (currentSkus.length <= 1) return
        setSkuIndex((prev) => (prev + 1) % currentSkus.length)
    }

    const buildAdjustmentPayload = () => {
        if (!currentItem) return null
        if (scenarioMode === "price") {
            return {
                type: "price_scenario",
                sku: currentItem.sku,
                store: currentItem.store,
                frequency: currentItem.frequency,
                startDate: priceStartDate,
                endDate: priceEndDate,
                priceMode,
                value: Number(priceValue),
                lagPeriods: Number(priceLagPeriods),
            }
        }
        return {
            type: "forecast_adjustments",
            sku: currentItem.sku,
            store: currentItem.store,
            frequency: currentItem.frequency,
            periods: monthColumns,
            adjustments: {
                demandAdjustment: adjustments.demandAdjustment,
                forecastAdjustment: adjustments.forecastAdjustment,
            },
            original: {
                demandAdjustment: currentItem.demandAdjustment,
                forecastAdjustment: currentItem.forecastAdjustment,
            },
        }
    }

    const saveAdjustments = async () => {
        if (!currentItem) return
        const payload = buildAdjustmentPayload()
        if (!payload) return

        setIsSaving(true)
        setRunMessage(null)
        setScenarioRunStatus(null)
        setScenarioOutcome(null)

        try {
            const payloadJson = JSON.stringify(payload)
            const filename = `forecast-adjustments-${currentItem.sku}-${Date.now()}.json`
            const uploadRes = await fetch("/api/upload-url", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    filename,
                    contentType: "application/json",
                    fileSize: payloadJson.length,
                    purpose: "forecast_scenario",
                }),
            })

            if (!uploadRes.ok) {
                setRunMessage("Failed to get upload URL")
                setIsSaving(false)
                return
            }

            const { uploadUrl, s3Key, s3Bucket } = await uploadRes.json()
            const putRes = await fetch(uploadUrl, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: payloadJson,
            })

            if (!putRes.ok) {
                setRunMessage("Failed to upload adjustments")
                setIsSaving(false)
                return
            }

            const runRes = await fetch("/api/forecast/start", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    s3Bucket,
                    s3Key,
                    adjustmentsKey: s3Key,
                    parentRunId: selectedRunId || null,
                    scenarioLabel: scenarioMode === "price"
                        ? `Price ${priceMode === "percentage" ? `${Number(priceValue) >= 0 ? "+" : ""}${priceValue}%` : `to ${priceValue}`} for ${currentItem.sku} · ${currentItem.store}`
                        : `Manual override for ${currentItem.sku} · ${currentItem.store}`,
                    editedCellCount: scenarioMode === "manual" ? editedCells.size : 0,
                    sku: currentItem.sku,
                    store: currentItem.store,
                    frequency: currentItem.frequency,
                    originalFilename: filename,
                }),
            })

            const runJson = await runRes.json()
            if (!runRes.ok || runJson?.status === "error") {
                setRunMessage(runJson?.error || runJson?.message || "Failed to start adjustment run")
                setIsSaving(false)
                return
            }

            if (runJson?.scenarioUsage) setScenarioUsage(runJson.scenarioUsage as ScenarioRunUsage)

            setScenarioRunStatus({
                runId: runJson?.run?.runId,
                status: runJson?.run?.status,
                createdAt: runJson?.run?.createdAt,
                updatedAt: runJson?.run?.updatedAt,
            })
            setRunMessage(`Scenario run ${runJson?.run?.runId || ""} started. Progress and completion are shown above the editor.`)
            const nextRuns = await fetchForecastRuns(25)
            setRuns(nextRuns)
        } catch {
            setRunMessage("Unexpected error while saving adjustments")
        } finally {
            setIsSaving(false)
            setShowConfirm(false)
        }
    }

    const handleExport = () => {
        const columnsToExport = visibleMonthColumns.length > 0 ? visibleMonthColumns : displayMonthColumns
        const headerLabels = columnsToExport.map((column) => {
            const index = displayMonthColumns.indexOf(column)
            return displayFormattedColumns[index] ?? column
        })

        if (columnsToExport.length === 0 || displayForecastValues.length === 0) return

        const headers = ["Metric", ...headerLabels]
        const rows = displayForecastValues.map((row) => [
            row.metric,
            ...columnsToExport.map((column) => {
                const value = row[column]
                return value === null || value === undefined || value === "" ? "--" : String(value)
            }),
        ])
        const csv = [headers.join(","), ...rows.map((row) => row.join(","))].join("\n")

        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" })
        const url = URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = url
        link.setAttribute("download", `forecast-editor-${currentItem?.sku ?? "export"}.csv`)
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        URL.revokeObjectURL(url)
    }

    return (
        <div className="min-h-screen bg-background">
            <div className="container max-w-[2000px] mx-auto p-5 min-w-0 space-y-5">
                <div>
                    <h1 className="text-3xl font-bold text-foreground">Forecast Editor</h1>
                    <p className="text-muted-foreground mt-1">Review forecast values, apply adjustments, and rerun selected SKU-location scenarios with run lineage.</p>
                </div>
                <Card className="gap-2 py-3">
                    <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4">
                        <div className="flex flex-wrap items-center gap-2">
                            <ForecastRunSelector runs={runs} value={selectedRunId} onValueChange={setSelectedRunId} />
                            <Badge variant="outline">
                                {scenarioUsage
                                    ? scenarioUsage.limit === null
                                        ? `${scenarioUsage.used} scenario runs this month · Unlimited`
                                        : `${scenarioUsage.used}/${scenarioUsage.limit} scenario runs this month`
                                    : "Scenario run usage unavailable"}
                            </Badge>
                            <Badge variant="outline">Run created {formatRunTimestamp(selectedRun?.createdAt)}</Badge>
                            {currentItem ? <Badge variant="secondary">{currentItem.sku} · {currentItem.store}</Badge> : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                            <span>{dirtyCount} edited cells</span>
                            <span>·</span>
                            <span>{aggregationType} view</span>
                        </div>
                    </CardContent>
                </Card>
                {scenarioRunStatus?.runId ? <ForecastRunStatusSection runStatus={scenarioRunStatus} /> : null}
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                    <Card className="gap-2 py-2"><CardHeader><CardTitle className="text-sm">Baseline Horizon</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{formatHorizonTotal(baselineHorizonTotal)}</p></CardContent></Card>
                    <Card className="gap-2 py-2"><CardHeader><CardTitle className="text-sm">Adjusted Horizon</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{formatHorizonTotal(adjustedHorizonTotal)}</p></CardContent></Card>
                    <Card className="gap-2 py-2"><CardHeader><CardTitle className="text-sm">Scenario Delta</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{formatHorizonTotal(totalAdjustmentDelta)}</p></CardContent></Card>
                    <Card className="gap-2 py-2"><CardHeader><CardTitle className="text-sm">Approval State</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold">{isApproved ? "Approved" : "Pending"}</p></CardContent></Card>
                </div>
                <Card className="gap-3 py-4">
                    <CardHeader className="px-5">
                        <CardTitle className="text-base">Scenario builder</CardTitle>
                        <p className="text-sm text-muted-foreground">
                            Test a temporary price over a date range, or run the manual demand and forecast overrides in the grid.
                        </p>
                    </CardHeader>
                    <CardContent className="space-y-4 px-5">
                        <div className="flex flex-wrap gap-2">
                            <Button type="button" size="sm" variant={scenarioMode === "price" ? "default" : "outline"} onClick={() => setScenarioMode("price")}>
                                Price scenario
                            </Button>
                            <Button type="button" size="sm" variant={scenarioMode === "manual" ? "default" : "outline"} onClick={() => setScenarioMode("manual")}>
                                Manual override
                            </Button>
                        </div>
                        {scenarioMode === "price" ? (
                            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                                <div className="space-y-2">
                                    <Label htmlFor="scenario-price-mode">Price change</Label>
                                    <Select value={priceMode} onValueChange={(value) => setPriceMode(value as "percentage" | "absolute")}>
                                        <SelectTrigger id="scenario-price-mode"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="percentage">Percentage change</SelectItem>
                                            <SelectItem value="absolute">Set unit price</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="scenario-price-value">{priceMode === "percentage" ? "Change (%)" : "Unit price"}</Label>
                                    <Input id="scenario-price-value" type="number" step="0.01" value={priceValue} onChange={(event) => setPriceValue(event.target.value)} />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="scenario-start-date">Start date</Label>
                                    <Input id="scenario-start-date" type="date" value={priceStartDate} onChange={(event) => setPriceStartDate(event.target.value)} />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="scenario-end-date">End date</Label>
                                    <Input id="scenario-end-date" type="date" value={priceEndDate} onChange={(event) => setPriceEndDate(event.target.value)} />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="scenario-price-lag">Demand response lag</Label>
                                    <Select value={priceLagPeriods} onValueChange={setPriceLagPeriods}>
                                        <SelectTrigger id="scenario-price-lag"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="0">Lag 0 · same period</SelectItem>
                                            <SelectItem value="1">Lag 1 · next period</SelectItem>
                                            <SelectItem value="2">Lag 2 · two periods</SelectItem>
                                            <SelectItem value="3">Lag 3 · three periods</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                                <p className="text-xs text-muted-foreground md:col-span-2 xl:col-span-5">
                                    {hasBaselinePrice
                                        ? "Quantity impact uses the historical price-to-demand relationship for this SKU and store. Revenue compares forecast quantity × unit price. Lag delays the quantity response; the price itself changes on the selected dates."
                                        : "This baseline predates stored price projections. The scenario run will resolve and validate price history from its original source snapshot."}
                                </p>
                            </div>
                        ) : (
                            <p className="text-sm text-muted-foreground">
                                Edit Demand Adjustment or Forecast Adjustment cells below. Forecast adjustments change planned future quantity across scenario-aware pages. Demand adjustments correct reviewed history only; they do not retrain the model. Each scenario is saved as a child run linked to the selected baseline.
                            </p>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                            <p className="text-xs text-muted-foreground">
                                {scenarioLimitReached
                                    ? "Your monthly scenario-run limit has been reached."
                                    : scenarioMode === "price" && !priceScenarioReady
                                            ? "Enter a valid price change and forecast date range. No grid adjustment is required."
                                            : scenarioMode === "manual" && dirtyCount === 0
                                                ? "Edit at least one Demand Adjustment or Forecast Adjustment cell."
                                                : "Ready to create a child scenario run."}
                            </p>
                            <Button
                                type="button"
                                onClick={() => setShowConfirm(true)}
                                disabled={isSaving || !scenarioReady || scenarioLimitReached || (scenarioMode === "manual" && labelToFrequency(aggregationType) !== baseFrequency)}
                            >
                                {isSaving ? "Starting..." : scenarioMode === "price" ? "Run Price Scenario" : "Run Override Scenario"}
                            </Button>
                        </div>
                    </CardContent>
                </Card>
                <Card className="gap-3 py-4">
                    <CardHeader className="px-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <CardTitle className="text-base">Forecast vintage accuracy</CardTitle>
                                <p className="mt-1 text-sm text-muted-foreground">
                                    Compare what was forecast at each data cutoff with the actual demand recorded later. A lag is shown only after that target period is complete.
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                {(vintageAnalysis?.availableMeasures?.length ?? 0) > 1 ? (
                                    <Select value={vintageMeasure} onValueChange={(value) => setVintageMeasure(value as VintageMeasure)}>
                                        <SelectTrigger className="w-[150px]" aria-label="Vintage measure"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="quantity">Quantity</SelectItem>
                                            <SelectItem value="revenue">Revenue</SelectItem>
                                            <SelectItem value="unit_price">Unit price</SelectItem>
                                        </SelectContent>
                                    </Select>
                                ) : <Badge variant="outline">Quantity</Badge>}
                                {(vintageAnalysis?.availableLags?.length ?? 0) > 1 ? (
                                    <Select value={vintageLag === null ? undefined : String(vintageLag)} onValueChange={(value) => setVintageLag(Number(value))}>
                                        <SelectTrigger className="w-[130px]" aria-label="Forecast vintage lag"><SelectValue placeholder="Select lag" /></SelectTrigger>
                                        <SelectContent>
                                            {vintageAnalysis?.availableLags.map((lag) => (
                                                <SelectItem key={lag} value={String(lag)}>Lag {lag}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                ) : typeof vintageAnalysis?.selectedLag === "number" ? (
                                    <Badge variant="outline">Lag {vintageAnalysis.selectedLag}</Badge>
                                ) : null}
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-4 px-5">
                        {isVintageLoading ? (
                            <p className="text-sm text-muted-foreground">Aligning archived forecasts with completed actual periods…</p>
                        ) : !vintageAnalysis?.hasHistoricalLags ? (
                            <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
                                No matured forecast vintages are available yet for this SKU and store. After a later data refresh supplies actuals for a previously forecast period, its Lag accuracy will appear here automatically.
                            </div>
                        ) : (
                            <>
                                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                                    <div className="rounded-md border p-3">
                                        <p className="text-xs text-muted-foreground">Forecasting Accuracy</p>
                                        <p className="mt-1 text-xl font-semibold">{vintageAnalysis.metrics.accuracy === null ? "--" : `${vintageAnalysis.metrics.accuracy.toFixed(1)}%`}</p>
                                        <p className="text-xs text-muted-foreground">100% - wMAPE</p>
                                    </div>
                                    <div className="rounded-md border p-3">
                                        <p className="text-xs text-muted-foreground">Bias</p>
                                        <p className="mt-1 text-xl font-semibold">{vintageAnalysis.metrics.bias === null ? "--" : `${vintageAnalysis.metrics.bias.toFixed(1)}%`}</p>
                                        <p className="text-xs text-muted-foreground">Positive means over-forecast</p>
                                    </div>
                                    <div className="rounded-md border p-3">
                                        <p className="text-xs text-muted-foreground">MAE</p>
                                        <p className="mt-1 text-xl font-semibold">{vintageAnalysis.metrics.mae === null ? "--" : vintageAnalysis.metrics.mae.toLocaleString(undefined, { maximumFractionDigits: 2 })}</p>
                                        <p className="text-xs text-muted-foreground">Average absolute error</p>
                                    </div>
                                    <div className="rounded-md border p-3">
                                        <p className="text-xs text-muted-foreground">Comparable vintages</p>
                                        <p className="mt-1 text-xl font-semibold">{vintageAnalysis.metrics.observations}</p>
                                        <p className="text-xs text-muted-foreground">Through {vintageAnalysis.latestActualDate ?? "--"}</p>
                                    </div>
                                </div>
                                <div className="overflow-x-auto rounded-md border">
                                    <table className="w-full min-w-[720px] text-sm">
                                        <thead className="bg-muted/40 text-left">
                                            <tr>
                                                <th className="px-3 py-2 font-medium">Forecast origin</th>
                                                <th className="px-3 py-2 font-medium">Target period</th>
                                                <th className="px-3 py-2 text-right font-medium">Baseline</th>
                                                <th className="px-3 py-2 text-right font-medium">Planner</th>
                                                <th className="px-3 py-2 text-right font-medium">Actual</th>
                                                <th className="px-3 py-2 text-right font-medium">Error</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {vintageAnalysis.rows.slice(-8).map((row) => {
                                                const formatValue = (value: number) => vintageMeasure === "quantity"
                                                    ? value.toLocaleString(undefined, { maximumFractionDigits: 2 })
                                                    : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: vintageMeasure === "unit_price" ? 2 : 0 }).format(value)
                                                return (
                                                    <tr key={`${row.runId}-${row.targetDate}`} className="border-t">
                                                        <td className="px-3 py-2">{row.originDate}</td>
                                                        <td className="px-3 py-2">{row.targetDate}</td>
                                                        <td className="px-3 py-2 text-right">{formatValue(row.baselineForecast)}</td>
                                                        <td className="px-3 py-2 text-right">{formatValue(row.forecast)}</td>
                                                        <td className="px-3 py-2 text-right">{formatValue(row.actual)}</td>
                                                        <td className="px-3 py-2 text-right">{formatValue(row.error)}</td>
                                                    </tr>
                                                )
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    {vintageAnalysis.legacyRunCount > 0 ? `${vintageAnalysis.legacyRunCount} older run${vintageAnalysis.legacyRunCount === 1 ? " was" : "s were"} reconstructed from preserved run artifacts. ` : ""}
                                    Time aggregation follows the editor&apos;s {aggregationType.toLowerCase()} view; Quantity, Revenue and Unit price are measures rather than time aggregations.
                                </p>
                            </>
                        )}
                    </CardContent>
                </Card>
                <div className="rounded-md border bg-background">
                    <ForecastEditorControlsRow
                        aggregationType={aggregationType}
                        setAggregationType={setAggregationType}
                        availableAggregations={availableAggregations}
                        storeLabel={currentItem?.store ?? null}
                        skuLabel={currentItem?.sku ?? null}
                        skuIndex={skuIndex}
                        skuCount={currentSkus.length}
                        onPrevSku={onPrevSku}
                        onNextSku={onNextSku}
                        onSave={() => setShowConfirm(true)}
                        isSaving={isSaving}
                        disableSave={(scenarioMode === "manual" && labelToFrequency(aggregationType) !== baseFrequency) || !scenarioReady || scenarioLimitReached}
                        onExport={handleExport}
                        isApproved={isApproved}
                        onToggleApproval={() => {
                            if (!currentItem) return
                            const next = !isApproved
                            updateForecastApproval(currentItem.sku, next, currentItem.store)
                            setIsApproved(next)
                        }}
                        disableApproval={!currentItem}
                        onReset={resetChanges}
                        dirtyCount={dirtyCount}
                    />
                    <div className="flex overflow-x-auto">
                        <ForecastEditorMainContentLeft summaryData={summaryData} isLoading={isLoading}/>
                        <ForecastEditorMainContentRight
                            forecastValues={displayForecastValues}
                            monthColumns={visibleMonthColumns}
                            formattedColumns={visibleFormattedColumns}
                            editingCell={editingCell}
                            editedCells={editedCells}
                            handleCellClick={(rowIndex, period) => {
                                const row = displayForecastValues[rowIndex]
                                const value = Number(row?.[period] ?? 0)
                                handleCellClick(row.metricKey, period, value)
                            }}
                            tempValue={tempValue}
                            setTempValue={setTempValue}
                            handleCellBlur={(rowIndex, period) => {
                                const row = displayForecastValues[rowIndex]
                                handleCellBlur(row.metricKey, period)
                            }}
                            handleKeyPress={(e, rowIndex, period) => {
                                const row = displayForecastValues[rowIndex]
                                handleKeyPress(e, row.metricKey, period)
                            }}
                            isLoading={isLoading}
                            editableCellKeys={editableCellKeys}
                        />
                    </div>
                </div>
                {runMessage && (
                    <div className="text-sm text-muted-foreground">
                        {runMessage}
                    </div>
                )}
                {scenarioOutcome ? (
                    <Card className="border-emerald-200 bg-emerald-50/60">
                        <CardHeader>
                            <CardTitle className="text-base">Scenario outcome</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                                <div><div className="text-xs text-muted-foreground">Baseline quantity</div><div className="text-xl font-semibold">{formatHorizonTotal(scenarioOutcome.baselineQuantity)}</div></div>
                                <div><div className="text-xs text-muted-foreground">Scenario quantity</div><div className="text-xl font-semibold">{formatHorizonTotal(scenarioOutcome.scenarioQuantity)} <span className="text-sm text-muted-foreground">({formatPercentDelta(scenarioOutcome.scenarioQuantity, scenarioOutcome.baselineQuantity)})</span></div></div>
                                <div><div className="text-xs text-muted-foreground">Baseline revenue</div><div className="text-xl font-semibold">{scenarioOutcome.revenueAvailable ? formatCurrency(scenarioOutcome.baselineRevenue) : "Not available"}</div></div>
                                <div><div className="text-xs text-muted-foreground">Scenario revenue</div><div className="text-xl font-semibold">{scenarioOutcome.revenueAvailable ? formatCurrency(scenarioOutcome.scenarioRevenue) : "Not available"} {scenarioOutcome.revenueAvailable ? <span className="text-sm text-muted-foreground">({formatPercentDelta(scenarioOutcome.scenarioRevenue, scenarioOutcome.baselineRevenue)})</span> : null}</div></div>
                            </div>
                            <p className="text-xs text-muted-foreground">
                                {scenarioMode === "price"
                                    ? scenarioOutcome.elasticityEstimated
                                        ? `Estimated price elasticity ${scenarioOutcome.elasticity?.toFixed(2)} from this SKU-location history; demand response lag ${scenarioOutcome.lagPeriods}.`
                                        : `Quantity uplift was not applied because price sensitivity could not be estimated (${String(scenarioOutcome.elasticityReason || "insufficient history").replaceAll("_", " ")}). Revenue still reflects the selected price.`
                                    : "Forecast adjustments change planned quantity throughout scenario-aware pages. Demand adjustments correct the reviewed history but do not retrain the selected model."}
                            </p>
                        </CardContent>
                    </Card>
                ) : null}
                {scenarioRunStatus?.runId ? (
                    <Card className="border-blue-200 bg-blue-50/70">
                        <CardContent className="space-y-2 p-4 text-sm text-blue-900">
                            <div className="font-medium">Scenario Run {scenarioRunStatus.runId}</div>
                            <div>Status: {scenarioRunStatus.status || "IN_PROGRESS"}</div>
                            <div>Parent run: {selectedRunId || "--"}</div>
                            <div>Edited cells: {dirtyCount}</div>
                            {scenarioRunStatus.message ? <div>{scenarioRunStatus.message}</div> : null}
                            <div className="flex flex-wrap gap-2 pt-1">
                                <Button size="sm" variant="outline" asChild>
                                    <Link href={`/forecasts/forecast-navigator?sku=${encodeURIComponent(currentItem?.sku || "")}&store=${encodeURIComponent(currentItem?.store || "")}&runId=${encodeURIComponent(scenarioRunStatus.runId || "")}`}>
                                        Open Scenario In Navigator
                                    </Link>
                                </Button>
                                <Button size="sm" variant="outline" asChild>
                                    <Link href={`/forecasts/forecasting-summary?runId=${encodeURIComponent(scenarioRunStatus.runId || "")}`}>
                                        Open Scenario In Summary
                                    </Link>
                                </Button>
                            </div>
                        </CardContent>
                    </Card>
                ) : null}
            </div>

            <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{scenarioMode === "price" ? "Run this price scenario?" : "Save this override scenario?"}</DialogTitle>
                    </DialogHeader>
                    <div className="text-sm text-muted-foreground">
                        This creates a separate scenario run linked to {selectedRunId || "the selected baseline"} and uses one monthly scenario run. {scenarioMode === "manual" ? "Forecast adjustments update planned quantities without retraining; demand adjustments remain reviewed-history corrections." : "Price and estimated elasticity determine the scenario quantity and revenue impact."}
                    </div>
                    <div className="flex justify-end gap-2 mt-4">
                        <Button variant="outline" onClick={() => setShowConfirm(false)}>
                            Cancel
                        </Button>
                        <Button onClick={saveAdjustments} disabled={isSaving}>
                            {isSaving ? "Starting..." : "Confirm & Run"}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    )
}
