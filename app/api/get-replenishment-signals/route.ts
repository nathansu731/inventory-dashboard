export async function GET(request: Request) {
  const { appsyncRequest } = await import("@/lib/appsync")
  const { loadLiveReplenishments } = await import("@/lib/live-replenishments")
  const { getAuthenticatedApiContext, withAuthCookies } = await import("@/lib/server-auth")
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

  let live
  try {
    const mergedJson = await appsyncRequest(idToken, mergedQuery, { runId })
    live = await loadLiveReplenishments(mergedJson?.data, tokenCtx.tenantId, horizonDays)
  } catch {
    return withAuthCookies(NextResponse.json({ error: "replenishment_data_unavailable" }, { status: 503 }), cookiesToSet)
  }
  const { replenishmentRows, inventorySnapshot } = live
  const providedCount = replenishmentRows.filter((row) => row.onHandSource === "provided").length

  const response = NextResponse.json({
    status: replenishmentRows.length ? "success" : "empty",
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
