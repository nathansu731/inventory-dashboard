import { buildInventorySeriesKey, loadInventorySnapshot } from "@/lib/inventory-snapshot"
import { buildMergedDailyForecasts, type ForecastValuesPayload } from "@/lib/merged-forecast-views"
import { buildReplenishmentRows } from "@/lib/replenishments"

const isReadable = (artifact?: Artifact) => artifact?.status === "success" || artifact?.status === "empty"

type Artifact = { status?: string; result?: unknown }
type ReplenishmentArtifacts = {
  getMergedSkuForecastValues?: Artifact
  getSKUsMetadata?: Artifact
  getDailyForecasts?: Artifact
}

export async function loadLiveReplenishments(data: ReplenishmentArtifacts | undefined, tenantId: string, horizonDays: number) {
  const mergedPayload = data?.getMergedSkuForecastValues
  const metadataPayload = data?.getSKUsMetadata
  const dailyPayload = data?.getDailyForecasts
  if (!isReadable(mergedPayload) || !isReadable(metadataPayload)) {
    throw new Error("replenishment_data_unavailable")
  }
  const mergedResult =
    typeof mergedPayload?.result === "string" ? JSON.parse(mergedPayload.result) : mergedPayload?.result
  const metadataResult =
    typeof metadataPayload?.result === "string" ? JSON.parse(metadataPayload.result) : metadataPayload?.result
  const dailyResult =
    typeof dailyPayload?.result === "string" ? JSON.parse(dailyPayload.result) : dailyPayload?.result

  const mergedDailyRows = buildMergedDailyForecasts((mergedResult ?? {}) as ForecastValuesPayload, Infinity)
  const mergedSeries = new Set(mergedDailyRows.map((row) => buildInventorySeriesKey(row.sku, row.store || "Unknown")))
  const artifactDailyRows = (isReadable(dailyPayload) && Array.isArray(dailyResult) ? dailyResult : [])
    .filter((row): row is { sku: string; store?: string; date: string; forecast: number } =>
      Boolean(row && typeof row.sku === "string" && typeof row.date === "string" && row.forecast != null && Number.isFinite(Number(row.forecast)))
    )
    .filter((row) => !mergedSeries.has(buildInventorySeriesKey(row.sku, row.store || "Unknown")))
    .map((row) => ({ ...row, forecast: Number(row.forecast) }))
  const dailyRows = [...mergedDailyRows, ...artifactDailyRows]
  const inventorySnapshot = await loadInventorySnapshot(tenantId, true)
  const inventoryBySeries = inventorySnapshot.rows.reduce<Record<string, { onHand: number; asOfDate?: string | null; scope?: "sku_store" }>>((acc, row) => {
    acc[buildInventorySeriesKey(row.sku, row.store)] = { onHand: row.onHand, asOfDate: row.asOfDate, scope: row.scope }
    return acc
  }, {})
  const replenishmentRows = buildReplenishmentRows(
    (metadataResult ?? {}) as Record<string, { store?: string; skuDesc?: string; ABCclass?: string; ABCpercentage?: number }>,
    dailyRows,
    horizonDays,
    inventoryBySeries
  )
  // Older runs can rely on the daily file. If it failed, only publish when
  // the adjustment-aware projection already supplies every series.
  if (!isReadable(dailyPayload) && (!replenishmentRows.length || replenishmentRows.some(row => !mergedSeries.has(buildInventorySeriesKey(row.sku, row.store))))) {
    throw new Error("daily_forecasts_unavailable")
  }
  return { replenishmentRows, inventorySnapshot }
}
