export async function GET(request: Request) {
  const { appsyncRequest } = await import("@/lib/appsync")
  const { getAuthenticatedApiContext } = await import("@/lib/server-auth")
  const { NextResponse } = await import("next/server")

  const { idToken, cookiesToSet, errorResponse } = await getAuthenticatedApiContext()
  if (errorResponse || !idToken) return errorResponse!

  const { searchParams } = new URL(request.url)
  const sku = searchParams.get("sku")?.trim() ?? ""
  const store = searchParams.get("store")?.trim() ?? ""
  const aggregation = searchParams.get("aggregation")?.trim().toLowerCase() || "monthly"
  const measure = searchParams.get("measure")?.trim().toLowerCase() || "quantity"
  const lagValue = searchParams.get("lag")
  const parsedLag = lagValue === null || lagValue === "" ? null : Number(lagValue)
  const windowValue = Number(searchParams.get("windowPeriods") ?? "12")

  if (!sku) return NextResponse.json({ status: "error", result: { message: "missing_sku" } }, { status: 400 })

  const query = `
    query GetForecastVintageAnalysis($input: ForecastVintageAnalysisInput!) {
      getForecastVintageAnalysis(input: $input) {
        status
        result
      }
    }
  `
  const input = {
    sku,
    store: store || null,
    aggregation,
    measure,
    lag: parsedLag !== null && Number.isInteger(parsedLag) ? parsedLag : null,
    windowPeriods: Number.isFinite(windowValue) ? Math.floor(windowValue) : 12,
  }
  const json = await appsyncRequest(idToken, query, { input })
  const response = NextResponse.json(json.data.getForecastVintageAnalysis)
  for (const cookie of cookiesToSet) response.cookies.set(cookie.name, cookie.value, cookie.options)
  return response
}
