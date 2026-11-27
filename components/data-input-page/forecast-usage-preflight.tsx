import Link from "next/link"
import { AlertTriangle, CheckCircle2, Gauge, RefreshCw } from "lucide-react"
import type { ForecastUsage } from "@/lib/forecast-usage"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"

type ForecastUsagePreflightProps = {
  usage: ForecastUsage | null
  pendingSkuRuns: number | null
  hasForecastSource: boolean
  isLoading: boolean
  quotaExceeded: boolean
  onRefresh: () => void
}

export const ForecastUsagePreflight = ({
  usage,
  pendingSkuRuns,
  hasForecastSource,
  isLoading,
  quotaExceeded,
  onRefresh,
}: ForecastUsagePreflightProps) => {
  const finiteLimit = usage?.skuRunsLimit ?? null
  const used = usage?.skuRunsUsed ?? 0
  const remaining = usage?.skuRunsRemaining ?? null
  const remainingAfter = remaining === null || pendingSkuRuns === null
    ? null
    : Math.max(0, remaining - pendingSkuRuns)
  const usagePercent = finiteLimit && finiteLimit > 0 ? Math.min(100, (used / finiteLimit) * 100) : 0
  const limitReached = finiteLimit !== null && remaining === 0
  const exhaustsLimit = finiteLimit !== null && pendingSkuRuns !== null && pendingSkuRuns > 0 && remainingAfter === 0
  const showLimitWarning = quotaExceeded || limitReached || exhaustsLimit

  return (
    <Card className={`gap-2 py-3 ${showLimitWarning ? "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/20" : "bg-muted/20"}`}>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Gauge className="h-4 w-4" />
            SKU forecast usage
          </CardTitle>
          <div className="flex items-center gap-2">
            {usage ? (
              <Badge variant={showLimitWarning ? "destructive" : "outline"}>
                {finiteLimit === null
                  ? `${used.toLocaleString()} used · Unlimited`
                  : `${used.toLocaleString()}/${finiteLimit.toLocaleString()} used`}
              </Badge>
            ) : null}
            <Button type="button" variant="ghost" size="icon" onClick={onRefresh} disabled={isLoading} aria-label="Refresh SKU forecast usage">
              <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {finiteLimit !== null ? <Progress value={usagePercent} aria-label="Monthly SKU forecast usage" /> : null}

        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading workspace usage...</p>
        ) : !usage ? (
          <p className="text-sm text-muted-foreground">
            Usage is temporarily unavailable. The backend will still validate the monthly allowance before starting.
          </p>
        ) : quotaExceeded ? (
          <div className="flex items-start gap-2 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              This run needs <strong>{(pendingSkuRuns ?? 0).toLocaleString()}</strong> SKU forecast executions, but only{" "}
              <strong>{(remaining ?? 0).toLocaleString()}</strong> remain for {usage.monthKey}. Reduce the file scope or upgrade your plan.
            </p>
          </div>
        ) : limitReached ? (
          <div className="flex items-start gap-2 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>The workspace has reached its monthly SKU forecast limit for {usage.monthKey}. New baseline forecasts are blocked until the allowance resets or the plan is upgraded.</p>
          </div>
        ) : !hasForecastSource ? (
          <p className="text-sm text-muted-foreground">Select a sales-history CSV or connector import to calculate this run&apos;s usage.</p>
        ) : pendingSkuRuns === null ? (
          <p className="text-sm text-muted-foreground">
            The selected connector import does not publish a SKU count. The backend will calculate and validate it before starting.
          </p>
        ) : exhaustsLimit ? (
          <div className="flex items-start gap-2 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              This run will consume the final <strong>{pendingSkuRuns.toLocaleString()}</strong> SKU forecast {pendingSkuRuns === 1 ? "execution" : "executions"} available for {usage.monthKey}. No baseline allowance will remain.
            </p>
          </div>
        ) : (
          <div className="flex items-start gap-2 text-sm">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <p>
              <strong>{pendingSkuRuns.toLocaleString()}</strong> distinct {pendingSkuRuns === 1 ? "SKU" : "SKUs"} detected. This run will consume{" "}
              <strong>{pendingSkuRuns.toLocaleString()}</strong> SKU forecast {pendingSkuRuns === 1 ? "execution" : "executions"}.
              {finiteLimit === null ? " Your plan has no monthly SKU limit." : ` ${remainingAfter?.toLocaleString()} will remain.`}
            </p>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          Re-running the same SKU counts again. Usage is shared by the workspace and resets monthly. View details in{" "}
          <Link href="/account-and-subscription" className="font-medium text-primary underline-offset-4 hover:underline">
            Account and Subscription
          </Link>.
        </p>
        <p className="text-xs text-muted-foreground">
          Scenario runs use a separate monthly scenario allowance and do not consume this SKU forecast allowance.
        </p>
      </CardContent>
    </Card>
  )
}
