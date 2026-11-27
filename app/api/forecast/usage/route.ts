import { NextResponse } from "next/server"
import { appsyncRequest } from "@/lib/appsync"
import { getAuthenticatedApiContext, withAuthCookies } from "@/lib/server-auth"

export async function GET() {
  const { idToken, cookiesToSet, errorResponse } = await getAuthenticatedApiContext()
  if (errorResponse || !idToken) return errorResponse!

  const query = `
    query GetForecastUsage {
      getForecastUsage {
        monthKey
        skuRunsUsed
        skuRunsLimit
        skuRunsRemaining
      }
    }
  `

  try {
    const json = await appsyncRequest(idToken, query)
    return withAuthCookies(NextResponse.json(json.data.getForecastUsage), cookiesToSet)
  } catch (error) {
    const message = error instanceof Error ? error.message : "forecast_usage_failed"
    return withAuthCookies(NextResponse.json({ error: message }, { status: 502 }), cookiesToSet)
  }
}
