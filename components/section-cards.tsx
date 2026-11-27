"use client"

import { useEffect, useState } from "react"
import Image from "next/image"
import { useRouter } from "next/navigation"
import { IconTrendingDown, IconTrendingUp } from "@tabler/icons-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useProfile } from "@/hooks/use-profile"
import { resolveWmape } from "@/lib/forecast-metrics"

type MonthlyMetric = {
  value: number | null
  variance: number
  status: "positive" | "negative" | "stable"
  available?: boolean
  coverageStatus?: "complete" | "partial" | "unavailable"
}

type RevenueCoverage = {
  status: "complete" | "partial" | "unavailable"
  totalSeries: number
  coveredSeries: number
  uncoveredSeries: number
  recoveredLegacySeries?: number
  reason?: string | null
}

type MonthlyTotalsResult = {
  totalRevenue?: MonthlyMetric
  stockoutRiskSkus?: MonthlyMetric
  forecastWmape?: MonthlyMetric
  newCustomers?: MonthlyMetric
  activeAccounts?: MonthlyMetric
  growthRate?: MonthlyMetric
  revenueCoverage?: RevenueCoverage
}

type ReportSummary = {
  validation?: {
    selectedModel?: {
      metrics?: { wmape?: number }
    }
  }
}

type ForecastValuesPayload = {
  items?: Array<{
    periods?: string[]
    demand?: Record<string, number | null>
    forecastBaseline?: Record<string, number | null>
  }>
}

const EMPTY_STATE_MODAL_KEY = "overview_empty_state_modal_seen"

export function SectionCards() {
  const router = useRouter()
  const { profile, isLoading: isProfileLoading } = useProfile()
  const [data, setData] = useState<MonthlyTotalsResult | null>(null)
  const [reportSummary, setReportSummary] = useState<ReportSummary | null>(null)
  const [legacyWmape, setLegacyWmape] = useState<number | null>(null)
  const [isMonthlyTotalsLoading, setIsMonthlyTotalsLoading] = useState(true)
  const [showEmptyDataModal, setShowEmptyDataModal] = useState(false)

  useEffect(() => {
    if (isProfileLoading) return

    const loadMonthlyTotals = async () => {
      setIsMonthlyTotalsLoading(true)
      try {
        const [res, summaryRes, forecastValuesRes] = await Promise.all([
          fetch("/api/get-monthly-totals"),
          fetch("/api/get-report-summary"),
          fetch("/api/get-merged-sku-forecast-values"),
        ])
        if (!res.ok) return

        const json = await res.json()
        const status = typeof json?.status === "string" ? json.status.toLowerCase() : ""
        const result =
            typeof json.result === "string"
                ? JSON.parse(json.result)
                : json.result

        setData(result)
        if (summaryRes.ok) {
          const summaryJson = await summaryRes.json()
          const summary = typeof summaryJson?.result === "string" ? JSON.parse(summaryJson.result) : summaryJson?.result
          setReportSummary(summary as ReportSummary)
        }
        if (forecastValuesRes.ok) {
          const forecastValuesJson = await forecastValuesRes.json()
          const forecastValues =
            typeof forecastValuesJson?.result === "string"
              ? JSON.parse(forecastValuesJson.result)
              : forecastValuesJson?.result
          setLegacyWmape(resolveWmape(null, (forecastValues as ForecastValuesPayload | null)?.items))
        } else {
          setLegacyWmape(null)
        }

        const isResultEmptyObject =
          Boolean(result) && typeof result === "object" && !Array.isArray(result) && Object.keys(result).length === 0
        const shouldPromptUpload = status === "empty" && isResultEmptyObject

        if (!shouldPromptUpload) return

        const userKeyPart =
          (typeof profile?.sub === "string" && profile.sub) ||
          (typeof profile?.email === "string" && profile.email) ||
          "anonymous"
        const modalSeenKey = `${EMPTY_STATE_MODAL_KEY}:${userKeyPart}`
        const hasShownModal = window.localStorage.getItem(modalSeenKey) === "true"
        if (!hasShownModal) {
          setShowEmptyDataModal(true)
          window.localStorage.setItem(modalSeenKey, "true")
        }
      } finally {
        setIsMonthlyTotalsLoading(false)
      }
    }

    loadMonthlyTotals()
  }, [isProfileLoading, profile?.sub, profile?.email])

  const formatValue = (value?: number | null) =>
      typeof value === "number" && Number.isFinite(value) ? value.toLocaleString() : "--"

  const formatPercent = (variance?: number) =>
      typeof variance === "number" && Number.isFinite(variance) ? `${(variance * 100).toFixed(1)}%` : "--"

  const formatPercentValue = (value?: number | null) =>
      typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)}%` : "--"

  const wmape = resolveWmape(reportSummary?.validation?.selectedModel?.metrics?.wmape, undefined) ?? legacyWmape
  const forecastingAccuracy = wmape === null ? null : Math.max(0, 100 - wmape)
  const accuracyTrendStatus = data?.forecastWmape?.status === "positive"
    ? "negative"
    : data?.forecastWmape?.status === "negative"
      ? "positive"
      : data?.forecastWmape?.status
  const revenueAvailable = data?.totalRevenue?.value !== null && data?.totalRevenue?.value !== undefined
  const revenueCoverage = data?.revenueCoverage
  const revenueCoverageText = revenueCoverage?.status === "partial"
    ? `${revenueCoverage.coveredSeries} of ${revenueCoverage.totalSeries} series have revenue history; total withheld`
    : revenueCoverage?.status === "unavailable"
      ? "No compatible price history is available for the active portfolio"
      : revenueCoverage?.recoveredLegacySeries
        ? `Includes ${revenueCoverage.recoveredLegacySeries} legacy series recovered from source uploads`
        : revenueAvailable
          ? "Latest 30 observed days per SKU/location"
          : "Revenue coverage details are unavailable for the active portfolio"

  const TrendIcon = ({ status }: { status?: string }) =>
      status === "negative" ? <IconTrendingDown /> : <IconTrendingUp />

  return (
      <>
      <div className="*:data-[slot=card]:from-primary/5 *:data-[slot=card]:to-card dark:*:data-[slot=card]:bg-card grid grid-cols-1 gap-4 px-4 *:data-[slot=card]:bg-gradient-to-t *:data-[slot=card]:shadow-xs lg:px-6 @xl/main:grid-cols-2 @5xl/main:grid-cols-4">
        {/* Total Revenue */}
        <Card className="@container/card">
          <CardHeader>
            <CardDescription>Total Revenue</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
              {isMonthlyTotalsLoading
                ? "--"
                : !revenueAvailable
                ? "Unavailable"
                : `$${formatValue(data?.totalRevenue?.value)}`}
            </CardTitle>
            <CardAction>
              {isMonthlyTotalsLoading ? (
                <Badge variant="outline">--</Badge>
              ) : revenueAvailable ? (
                <Badge variant="outline">
                  <TrendIcon status={data?.totalRevenue?.status} />
                  {formatPercent(data?.totalRevenue?.variance)}
                </Badge>
              ) : <Badge variant="outline">No coverage</Badge>}
            </CardAction>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1.5 text-sm">
            <div className="line-clamp-1 flex gap-2 font-medium">
              {isMonthlyTotalsLoading ? (
                "Loading revenue data"
              ) : revenueAvailable ? (
                <>Monthly revenue trend <TrendIcon status={data?.totalRevenue?.status} /></>
              ) : "Revenue coverage incomplete"}
            </div>
            <div className="text-muted-foreground">
              {isMonthlyTotalsLoading ? "Loading latest portfolio revenue" : revenueCoverageText}
            </div>
          </CardFooter>
        </Card>

        {/* Stockout Risk */}
        <Card className="@container/card">
          <CardHeader>
            <CardDescription>Stockout Risk SKUs</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
              {formatValue(data?.stockoutRiskSkus?.value ?? data?.newCustomers?.value)}
            </CardTitle>
            <CardAction>
              <Badge variant="outline">
                <TrendIcon status={data?.stockoutRiskSkus?.status ?? data?.newCustomers?.status} />
                {formatPercent(data?.stockoutRiskSkus?.variance ?? data?.newCustomers?.variance)}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1.5 text-sm">
            <div className="line-clamp-1 flex gap-2 font-medium">
              Critical/high risk SKU trend <TrendIcon status={data?.stockoutRiskSkus?.status ?? data?.newCustomers?.status} />
            </div>
            <div className="text-muted-foreground">
              Near-term replenishment exposure
            </div>
          </CardFooter>
        </Card>

        {/* Forecasting Accuracy */}
        <Card className="@container/card">
          <CardHeader>
            <CardDescription>Forecasting Accuracy</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
              {forecastingAccuracy === null ? "--" : `${forecastingAccuracy.toFixed(1)}%`}
            </CardTitle>
            <CardAction>
              <Badge variant="outline">
                <TrendIcon status={accuracyTrendStatus} />
                {formatPercent(data?.forecastWmape?.variance)}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1.5 text-sm">
            <div className="line-clamp-1 flex gap-2 font-medium">
              Model performance vs baseline <TrendIcon status={accuracyTrendStatus} />
            </div>
            <div className="text-muted-foreground">
              Higher is better; 100% − wMAPE
            </div>
          </CardFooter>
        </Card>

        {/* Demand Growth Rate */}
        <Card className="@container/card">
          <CardHeader>
            <CardDescription>Demand Growth Rate</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
              {formatPercentValue(data?.growthRate?.value)}
            </CardTitle>
            <CardAction>
              <Badge variant="outline">
                <TrendIcon status={data?.growthRate?.status} />
                {formatPercent(data?.growthRate?.variance)}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardFooter className="flex-col items-start gap-1.5 text-sm">
            <div className="line-clamp-1 flex gap-2 font-medium">
              Actual demand momentum <TrendIcon status={data?.growthRate?.status} />
            </div>
            <div className="text-muted-foreground">
              Latest observed month vs previous observed month
            </div>
          </CardFooter>
        </Card>
      </div>
      <Dialog open={showEmptyDataModal} onOpenChange={setShowEmptyDataModal}>
        <DialogContent className="max-w-md" showCloseButton={false}>
          <div className="space-y-5">
            <Image
              src="/images/login-forecasting.svg"
              alt="Upload inventory data to start forecasting"
              width={260}
              height={160}
              className="mx-auto h-40 w-auto rounded-[30%]"
            />
            <DialogHeader className="space-y-3 text-center">
              <DialogTitle className="text-xl">No Forecast Data Yet</DialogTitle>
              <DialogDescription className="text-sm leading-6">
                If you have not added any SKUs yet, upload your data first to see forecasting trends and insights.
              </DialogDescription>
            </DialogHeader>
            <Button
              className="h-11 w-full bg-blue-600 text-white hover:bg-blue-700"
              onClick={() => {
                setShowEmptyDataModal(false)
                router.push("/data-input")
              }}
            >
              Upload Data
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      </>
  )
}
