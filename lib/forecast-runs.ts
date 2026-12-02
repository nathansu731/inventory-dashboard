export type ForecastRunSummary = {
  totalSkus?: number
  totalSeries?: number
  rows?: number
  dateStart?: string
  dateEnd?: string
  runConfig?: {
    executedModel?: string
    executedMode?: string
    detectedFrequency?: string
  }
  validation?: {
    selectedModel?: {
      model?: string
      mode?: string
      metrics?: {
        wmape?: number
        mae?: number
        rmse?: number
      }
    }
  }
}

export type ForecastRunItem = {
  runId: string
  originalFilename?: string | null
  tenantId: string
  snapshotId?: string | null
  parentRunId?: string | null
  isScenario?: boolean
  adjustmentsKey?: string | null
  scenarioLabel?: string | null
  editedAt?: string | null
  editedCellCount?: number | null
  portfolioUpdateMode?: "merge" | "replace" | null
  model?: string | null
  mode?: string | null
  frequency?: string | null
  executionMode?: string | null
  status: string
  createdAt?: string
  updatedAt?: string
  s3OutputPrefix?: string | null
  summary?: string | Record<string, unknown> | null
}

export type ForecastRunOption = ForecastRunItem & {
  parsedSummary: ForecastRunSummary | null
}

export const parseForecastRunSummary = (summary: ForecastRunItem["summary"]): ForecastRunSummary | null => {
  if (!summary) return null
  if (typeof summary === "string") {
    try {
      return JSON.parse(summary) as ForecastRunSummary
    } catch {
      return null
    }
  }
  return summary as ForecastRunSummary
}

export const buildRunScopedUrl = (url: string, runId?: string | null) => {
  if (!runId) return url
  const separator = url.includes("?") ? "&" : "?"
  return `${url}${separator}runId=${encodeURIComponent(runId)}`
}

export const selectDefaultForecastRun = (runs: ForecastRunOption[]) =>
  runs.find((run) => String(run.status).toUpperCase() === "DONE" && !run.isScenario) ??
  runs.find((run) => String(run.status).toUpperCase() === "DONE") ??
  runs[0]

export const fetchForecastRuns = async (limit = 25): Promise<ForecastRunOption[]> => {
  const completed: ForecastRunItem[] = []
  let nextToken: string | null = null
  do {
    const params = new URLSearchParams({ limit: "100" })
    if (nextToken) params.set("nextToken", nextToken)
    const res = await fetch(`/api/list-forecast-runs?${params.toString()}`, { cache: "no-store" })
    if (!res.ok) break
    const json = await res.json() as { items?: ForecastRunItem[]; nextToken?: string | null }
    completed.push(...(json.items ?? []).filter((item) => String(item.status || "").toUpperCase() === "DONE"))
    nextToken = typeof json.nextToken === "string" && json.nextToken ? json.nextToken : null
  } while (nextToken && completed.length < limit)

  return completed
    .slice(0, limit)
    .map((item) => ({
      ...item,
      parsedSummary: parseForecastRunSummary(item.summary),
    }))
}

export const formatRunTimestamp = (value?: string) => {
  if (!value) return "-"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString("en-AU", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export const buildRunOptionLabel = (run: ForecastRunOption) => {
  const model =
    run.parsedSummary?.runConfig?.executedModel ||
    run.parsedSummary?.validation?.selectedModel?.model ||
    "model"
  const runType = run.isScenario
    ? `SCENARIO: ${run.scenarioLabel || "Manual override"}`
    : run.portfolioUpdateMode === "replace" ? "BASELINE · PORTFOLIO REPLACE" : "BASELINE"
  return `${run.runId} · ${String(model).toUpperCase()} · ${runType} · ${formatRunTimestamp(run.createdAt)}`
}
