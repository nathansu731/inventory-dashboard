"use client"

import { useEffect, useMemo, useState } from "react"
import { LoaderCircle, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { formatRunStatusLabel } from "@/lib/run-status"

export type ForecastRunListItem = {
  runId: string
  status: string
  createdAt?: string | null
  updatedAt?: string | null
  originalFilename?: string | null
  model?: string | null
  mode?: string | null
  skuCount?: number | null
  seriesCount?: number | null
  forecastHorizon?: number | null
  isScenario?: boolean | null
}

type Props = {
  runs: ForecastRunListItem[]
  isLoading: boolean
  canCancel: boolean
  cancellingRunId: string | null
  actionMessage: string | null
  onCancel: (runId: string) => Promise<void>
}

const STALE_RUN_AGE_MS = 30 * 60 * 1000
const ACTIVE_STATUSES = new Set(["QUEUED", "DISPATCHING", "RUNNING"])

const timeLabel = (value?: string | null) => {
  const parsed = Date.parse(value || "")
  if (!Number.isFinite(parsed)) return "Unknown"
  return new Date(parsed).toLocaleString()
}

export const ActiveForecastRunsPanel = ({ runs, isLoading, canCancel, cancellingRunId, actionMessage, onCancel }: Props) => {
  const [now, setNow] = useState(() => Date.now())
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const activeRuns = useMemo(
    () => runs.filter((run) => ACTIVE_STATUSES.has(String(run.status || "").toUpperCase())),
    [runs]
  )
  const selectedRun = activeRuns.find((run) => run.runId === selectedRunId) || null
  const hasNewerCompletedRun = selectedRun
    ? runs.some((run) => String(run.status || "").toUpperCase() === "DONE" && Date.parse(run.createdAt || "") > Date.parse(selectedRun.createdAt || ""))
    : false

  if (!isLoading && activeRuns.length === 0 && !actionMessage) return null

  return (
    <section className="mt-4 rounded-xl border border-sky-200 bg-sky-50/60 p-4" aria-label="Forecast runs in progress">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Forecast runs in progress</h2>
          <p className="mt-1 text-xs text-slate-600">
            Submitted runs continue on the server, so it is safe to leave this page. Additional submissions are allowed and consume quota.
          </p>
        </div>
        {isLoading && <LoaderCircle className="h-4 w-4 animate-spin text-sky-700" aria-label="Loading active forecast runs" />}
      </div>

      {actionMessage && <p className="mt-3 rounded-md bg-white px-3 py-2 text-xs text-slate-700">{actionMessage}</p>}

      <div className="mt-3 space-y-2">
        {activeRuns.map((run) => {
          const activityAt = Date.parse(run.updatedAt || run.createdAt || "")
          const isStale = Number.isFinite(activityAt) && now - activityAt >= STALE_RUN_AGE_MS
          const eligibleAt = Number.isFinite(activityAt) ? new Date(activityAt + STALE_RUN_AGE_MS) : null
          const scope = run.skuCount
            ? `${run.skuCount.toLocaleString()} SKU${run.skuCount === 1 ? "" : "s"}`
            : run.seriesCount
              ? `${run.seriesCount.toLocaleString()} series`
              : null

          return (
            <div key={run.runId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sky-100 bg-white p-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                  {isStale ? <TriangleAlert className="h-4 w-4 text-amber-600" /> : <LoaderCircle className="h-4 w-4 animate-spin text-sky-700" />}
                  <span>{run.originalFilename || (run.isScenario ? "Scenario run" : "Forecast run")}</span>
                  <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-800">{formatRunStatusLabel(run.status)}</span>
                  {isStale && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">No update for 30+ min</span>}
                </div>
                <p className="mt-1 break-all text-xs text-slate-500">{run.runId}</p>
                <p className="mt-1 text-xs text-slate-600">
                  Submitted {timeLabel(run.createdAt)} · Last activity {timeLabel(run.updatedAt || run.createdAt)}
                  {run.mode ? ` · ${run.mode}` : ""}{run.model ? ` / ${run.model}` : ""}{scope ? ` · ${scope}` : ""}
                </p>
                {!isStale && eligibleAt && (
                  <p className="mt-1 text-xs text-slate-500">Cancellation becomes available at {eligibleAt.toLocaleTimeString()} if no further activity is recorded.</p>
                )}
              </div>

              {isStale && (
                <Button
                  type="button"
                  variant="outline"
                  className="border-amber-300 text-amber-800 hover:bg-amber-50"
                  disabled={!canCancel || cancellingRunId === run.runId}
                  onClick={() => setSelectedRunId(run.runId)}
                >
                  {cancellingRunId === run.runId ? "Cancelling..." : canCancel ? "Cancel stale run" : "Admin action required"}
                </Button>
              )}
            </div>
          )
        })}
      </div>

      <Dialog open={Boolean(selectedRun)} onOpenChange={(open) => !open && setSelectedRunId(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Cancel this stale forecast run?</DialogTitle>
            <DialogDescription>
              Cancellation is final for this run. Any worker that later finishes will be prevented from publishing its result.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-sm text-slate-600">
            <p>The source snapshot and any partial artifacts remain available for audit and retention cleanup. Used quota is not refunded.</p>
            <p>
              {hasNewerCompletedRun
                ? "A newer completed run already exists, and it will remain active. No forecast data will be rolled back."
                : "Your last completed portfolio remains active. If there is no completed run yet, the dashboard will continue to show no published forecast."}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSelectedRunId(null)}>Keep run</Button>
            <Button
              type="button"
              variant="destructive"
              disabled={!selectedRun || cancellingRunId === selectedRun.runId}
              onClick={() => {
                if (!selectedRun) return
                void onCancel(selectedRun.runId).then(() => setSelectedRunId(null))
              }}
            >
              {selectedRun && cancellingRunId === selectedRun.runId ? "Cancelling..." : "Cancel stale run"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
