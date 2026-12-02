export async function GET(request: Request) {
  const { appsyncRequest } = await import("@/lib/appsync")
  const { buildInventorySeriesKey, loadInventorySnapshot } = await import("@/lib/inventory-snapshot")
  const { buildMergedDailyForecasts } = await import("@/lib/merged-forecast-views")
  const { buildReplenishmentRows } = await import("@/lib/replenishments")
  const { getAuthenticatedApiContext } = await import("@/lib/server-auth")
  const { NextResponse } = await import("next/server")

  const { idToken, cookiesToSet, errorResponse, tokenCtx } = await getAuthenticatedApiContext()
  if (errorResponse || !idToken || !tokenCtx) return errorResponse!

  const url = new URL(request.url)
  const rawHorizon = Number(url.searchParams.get("horizon") ?? 30)
  const horizonDays = [7, 14, 21, 30, 60].includes(rawHorizon) ? rawHorizon : 30
  const runId = url.searchParams.get("runId")

  const mergedQuery = `
    query GetMergedAndMetadata($runId: ID) {
      getMergedSkuForecastValues(runId: $runId) {
        status
        result
      }
      getSKUsMetadata(runId: $runId) {
        status
        result
      }
      getDailyForecasts(runId: $runId) {
        status
        result
      }
    }
  `

  const mergedJson = await appsyncRequest(idToken, mergedQuery, { runId })
  const mergedPayload = mergedJson?.data?.getMergedSkuForecastValues
  const metadataPayload = mergedJson?.data?.getSKUsMetadata
  const dailyPayload = mergedJson?.data?.getDailyForecasts
  const mergedResult =
    typeof mergedPayload?.result === "string" ? JSON.parse(mergedPayload.result) : mergedPayload?.result
  const metadataResult =
    typeof metadataPayload?.result === "string" ? JSON.parse(metadataPayload.result) : metadataPayload?.result
  const dailyResult =
    typeof dailyPayload?.result === "string" ? JSON.parse(dailyPayload.result) : dailyPayload?.result

  const mergedDailyRows = buildMergedDailyForecasts({ items: mergedResult?.items ?? [] }, Infinity)
  const mergedSeries = new Set(mergedDailyRows.map((row) => buildInventorySeriesKey(row.sku, row.store || "Unknown")))
  const artifactDailyRows = (Array.isArray(dailyResult) ? dailyResult : [])
    .filter((row): row is { sku: string; store?: string; date: string; forecast: number } =>
      Boolean(row && typeof row.sku === "string" && typeof row.date === "string" && Number.isFinite(Number(row.forecast)))
    )
    .filter((row) => !mergedSeries.has(buildInventorySeriesKey(row.sku, row.store || "Unknown")))
    .map((row) => ({ ...row, forecast: Number(row.forecast) }))
  const dailyRows = [...mergedDailyRows, ...artifactDailyRows]
  const inventorySnapshot = await loadInventorySnapshot(tokenCtx.tenantId, true)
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
  const providedCount = replenishmentRows.filter((row) => row.onHandSource === "provided").length

  const response = NextResponse.json({
    status: mergedPayload?.status ?? "success",
    result: {
      generatedAt: new Date().toISOString(),
      horizonDays,
      inventoryCoverage: {
        totalSeries: replenishmentRows.length,
        providedCount,
        estimatedCount: Math.max(0, replenishmentRows.length - providedCount),
        snapshotKey: inventorySnapshot.metadata?.s3Key ?? null,
        snapshotUploadedAt: inventorySnapshot.metadata?.uploadedAt || null,
        snapshotAsOfDate: inventorySnapshot.metadata?.asOfDate || null,
        sourceType: inventorySnapshot.metadata?.sourceType || null,
      },
      items: replenishmentRows.map((row) => ({
        seriesKey: row.seriesKey,
        sku: row.sku,
        store: row.store,
        skuDesc: row.skuDesc,
        abcClass: row.abcClass,
        avgDailyDemand: row.avgDailyDemand,
        horizonDemand: row.horizonDemand,
        onHand: row.estimatedOnHand,
        onHandSource: row.onHandSource ?? "estimated",
        daysOfCover: row.daysOfCover,
        predictedStockoutDate: row.predictedStockoutDate,
        reorderByDate: row.reorderByDate,
        recommendedReorderQty: row.recommendedReorderQty,
        forecastCutoff: row.forecastCutoff,
        policySource: row.policySource,
        inventoryAsOf: row.inventoryAsOf,
        windowStart: row.windowStart,
        windowEnd: row.windowEnd,
        leadTimeDays: row.leadTimeDays,
        safetyStockDays: row.safetyStockDays,
        risk: row.risk,
        reason: row.reason,
      })),
    },
  })
  for (const cookie of cookiesToSet) {
    response.cookies.set(cookie.name, cookie.value, cookie.options)
  }
  return response
}
