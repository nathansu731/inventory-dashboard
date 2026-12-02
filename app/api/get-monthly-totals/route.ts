/*
* To be used in /overview page
*
* const res = await fetch("/api/get-monthly-totals")

*
* */
export async function GET(request: Request) {
  const { appsyncRequest } = await import("@/lib/appsync")
  const { loadLiveReplenishments } = await import("@/lib/live-replenishments")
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
  const monthlyResult = typeof monthlyPayload?.result === "string"
    ? JSON.parse(monthlyPayload.result)
    : monthlyPayload?.result
  let result = monthlyResult
  if (monthlyPayload?.status === "success" && monthlyResult && typeof monthlyResult === "object") {
    const live = await loadLiveReplenishments(json.data, tokenCtx.tenantId, 30).catch(() => null)
    const assessed = live?.replenishmentRows.filter(row => row.windowStart)
    const count = assessed?.filter(row => row.risk === "Critical" || row.risk === "High").length
    const fraction = assessed?.length ? (count ?? 0) / assessed.length : null
    result = {
      ...monthlyResult,
      stockoutRiskSkus: {
        value: fraction === null ? null : count,
        variance: fraction === null ? null : -Number(fraction.toFixed(3)),
        status: fraction ? "negative" : "stable",
        assessedCount: assessed?.length ?? 0,
      },
    }
  }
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
