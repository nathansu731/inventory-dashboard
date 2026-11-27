/*
* To be used in /overview page
*
* const res = await fetch("/api/get-monthly-totals")

*
* */
export async function GET(request: Request) {
  const { appsyncRequest } = await import("@/lib/appsync")
  const { buildInventorySeriesKey, loadInventorySnapshot } = await import("@/lib/inventory-snapshot")
  const { buildReplenishmentRows } = await import("@/lib/replenishments")
  const { getAuthenticatedApiContext } = await import("@/lib/server-auth")
  const { NextResponse } = await import("next/server")

  const { idToken, cookiesToSet, errorResponse, tokenCtx } = await getAuthenticatedApiContext()
  if (errorResponse || !idToken || !tokenCtx) return errorResponse!

  const { searchParams } = new URL(request.url)
  const runId = searchParams.get("runId")

  const query = `
    query GetMonthlyTotals($runId: ID) {
      getMonthlyTotals(runId: $runId) {
        status
        result
      }
      getMergedSkuForecastValues(runId: $runId) {
        status
        result
      }
      getSKUsMetadata(runId: $runId) { status result }
      getDailyForecasts(runId: $runId) { status result }
    }
  `

  const json = await appsyncRequest(idToken, query, { runId })
  const monthlyPayload = json.data.getMonthlyTotals
  const mergedPayload = json.data.getMergedSkuForecastValues
  const metadataPayload = json.data.getSKUsMetadata
  const dailyPayload = json.data.getDailyForecasts
  const monthlyResult = typeof monthlyPayload?.result === "string"
    ? JSON.parse(monthlyPayload.result)
    : monthlyPayload?.result
  const mergedResult = typeof mergedPayload?.result === "string"
    ? JSON.parse(mergedPayload.result)
    : mergedPayload?.result

  const mergedItems = Array.isArray(mergedResult?.items) ? mergedResult.items : []
  const metadataResult = typeof metadataPayload?.result === "string" ? JSON.parse(metadataPayload.result) : metadataPayload?.result
  const dailyResult = typeof dailyPayload?.result === "string" ? JSON.parse(dailyPayload.result) : dailyPayload?.result
  const inventorySnapshot = await loadInventorySnapshot(tokenCtx.tenantId)
  const inventoryBySeries = inventorySnapshot.rows.reduce<Record<string, { onHand: number; asOfDate?: string | null }>>((acc, row) => {
    acc[buildInventorySeriesKey(row.sku, row.store)] = { onHand: row.onHand, asOfDate: row.asOfDate }
    return acc
  }, {})
  const replenishmentRows = buildReplenishmentRows(
    (metadataResult ?? {}) as Record<string, { store?: string; skuDesc?: string; ABCclass?: string; ABCpercentage?: number }>,
    Array.isArray(dailyResult) ? dailyResult : [],
    30,
    inventoryBySeries
  )
  const atRiskCount = replenishmentRows.filter((row) => row.risk === "Critical" || row.risk === "High").length
  const atRiskVariance = replenishmentRows.length > 0 ? -(atRiskCount / replenishmentRows.length) : 0
  const result = monthlyResult && typeof monthlyResult === "object"
    ? {
        ...monthlyResult,
        ...(mergedItems.length > 0 ? {
          stockoutRiskSkus: {
            value: atRiskCount,
            variance: Number(atRiskVariance.toFixed(3)),
            status: atRiskVariance < -0.001 ? "negative" : "stable",
          },
        } : {}),
      }
    : monthlyResult
  const response = NextResponse.json({
    ...monthlyPayload,
    result: typeof monthlyPayload?.result === "string" ? JSON.stringify(result) : result,
  })
  for (const cookie of cookiesToSet) {
    response.cookies.set(cookie.name, cookie.value, cookie.options)
  }
  return response
}

/*
* Response
*
*   "getMonthlyTotals": {
      "result": "{\"totalRevenue\":{\"value\":352948.24,\"variance\":-0.244,\"status\":\"negative\"},
      * \"newCustomers\":{\"value\":15824.54,\"variance\":0.055,\"status\":\"positive\"},
      * \"activeAccounts\":{\"value\":251153.22,\"variance\":-0.288,\"status\":\"negative\"},
      * \"growthRate\":{\"value\":290601.38,\"variance\":-0.201,\"status\":\"negative\"},\
      * "operatingExpenses\":{\"value\":185870,\"variance\":-0.092,\"status\":\"negative\"},\
      * "netIncome\":{\"value\":163870.39,\"variance\":0.004,\"status\":\"stable\"},
      * \"grossMargin\":{\"value\":133776.72,\"variance\":-0.02,\"status\":\"stable\"},\
      * "ebitda\":{\"value\":221066.69,\"variance\":-0.289,\"status\":\"negative\"},
      * \"cashFlow\":{\"value\":86448.75,\"variance\":0.087,\"status\":\"positive\"},
      * \"marketShare\":{\"value\":387426.31,\"variance\":-0.233,\"status\":\"negative\"},
      * \"customerAcquisition\":{\"value\":178429.16,\"variance\":-0.032,\"status\":\"stable\"}}",
      "status": "success"
    },

*
* */
