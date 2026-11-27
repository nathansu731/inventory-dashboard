export async function GET(request: Request) {
  const { appsyncRequest } = await import("@/lib/appsync")
  const { getAuthenticatedApiContext } = await import("@/lib/server-auth")
  const { NextResponse } = await import("next/server")

  const { idToken, cookiesToSet, errorResponse } = await getAuthenticatedApiContext()
  if (errorResponse || !idToken) return errorResponse!

  const { searchParams } = new URL(request.url)
  const requestedLimit = Number(searchParams.get("limit") ?? "10")
  const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(100, Math.floor(requestedLimit))) : 10
  const nextToken = searchParams.get("nextToken") || null
  const activeOnly = searchParams.get("activeOnly") === "true"

  const query = `
    query ListForecastRuns($limit: Int, $nextToken: String, $activeOnly: Boolean) {
      listForecastRuns(limit: $limit, nextToken: $nextToken, activeOnly: $activeOnly) {
        items {
          runId
          tenantId
          snapshotId
          parentRunId
          isScenario
          adjustmentsKey
          scenarioLabel
          editedAt
          editedCellCount
          portfolioUpdateMode
          model
          mode
          frequency
          executionMode
          originalFilename
          skuCount
          seriesCount
          forecastHorizon
          status
          createdAt
          updatedAt
          s3OutputPrefix
          summary
          cancelledAt
          cancelledBy
          cancelReason
        }
        nextToken
        historyDays
      }
    }
  `

  const json = await appsyncRequest(idToken, query, { limit, nextToken, activeOnly })
  const response = NextResponse.json(json.data.listForecastRuns)
  for (const cookie of cookiesToSet) {
    response.cookies.set(cookie.name, cookie.value, cookie.options)
  }
  return response
}
