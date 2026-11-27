import { NextResponse } from "next/server"
import { appsyncRequest } from "@/lib/appsync"
import { getAuthenticatedApiContext } from "@/lib/server-auth"

export async function POST(_request: Request, context: { params: Promise<{ runId: string }> }) {
  const { idToken, cookiesToSet, errorResponse, tenantRecord, tokenCtx } = await getAuthenticatedApiContext()
  if (errorResponse || !idToken || !tokenCtx) return errorResponse!

  const withCookies = (response: NextResponse) => {
    for (const cookie of cookiesToSet) response.cookies.set(cookie.name, cookie.value, cookie.options)
    return response
  }

  if (!tenantRecord) {
    return withCookies(NextResponse.json({ error: "Workspace access could not be verified." }, { status: 503 }))
  }
  const users = tenantRecord.users && typeof tenantRecord.users === "object" ? tenantRecord.users : {}
  const caller = users[tokenCtx.sub] as Record<string, unknown> | undefined
  if (
    !caller ||
    typeof caller !== "object" ||
    caller.isActive !== true ||
    caller.isDeleted === true ||
    String(caller.role || "").trim().toLowerCase() !== "admin"
  ) {
    return withCookies(NextResponse.json({ error: "Only workspace admins can cancel stale runs." }, { status: 403 }))
  }

  const { runId } = await context.params
  if (!runId) return withCookies(NextResponse.json({ error: "missing_run_id" }, { status: 400 }))

  const mutation = `
    mutation CancelForecastRun($runId: ID!) {
      cancelForecastRun(runId: $runId) {
        status
        message
        result
        run {
          runId
          status
          createdAt
          updatedAt
          cancelledAt
          cancelledBy
          cancelReason
        }
      }
    }
  `

  try {
    const json = await appsyncRequest(idToken, mutation, { runId })
    const result = json.data.cancelForecastRun
    if (result?.status === "error") {
      return withCookies(NextResponse.json({ error: result.message || "The run could not be cancelled.", ...result }, { status: 409 }))
    }
    return withCookies(NextResponse.json(result))
  } catch (error) {
    return withCookies(NextResponse.json({
      error: error instanceof Error ? error.message : "cancel_run_failed",
    }, { status: 502 }))
  }
}
