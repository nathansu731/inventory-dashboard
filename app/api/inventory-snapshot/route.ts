import { appsyncRequest } from "@/lib/appsync"
import { StockCountError, validateStockCounts } from "@/lib/stock-counts"
import { NextResponse } from "next/server"
import { clearInventorySnapshot, loadInventorySnapshot, normalizeInventorySnapshotRows, saveInventorySnapshot, type InventorySnapshotSourceType } from "@/lib/inventory-snapshot"
import { withAuthCookies, getAuthenticatedApiContext } from "@/lib/server-auth"
import { getPlanFileGuardrailLimits, normalizeTenantPlan } from "@/lib/upload-guardrails"

const sanitizeDate = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null)

export async function GET() {
  const { cookiesToSet, errorResponse, tokenCtx } = await getAuthenticatedApiContext()
  if (errorResponse || !tokenCtx) return errorResponse!

  try {
    const snapshot = await loadInventorySnapshot(tokenCtx.tenantId)
    return withAuthCookies(
      NextResponse.json({
        hasSnapshot: snapshot.rows.length > 0,
        metadata: snapshot.metadata,
        rowCount: snapshot.rows.length,
      }),
      cookiesToSet
    )
  } catch {
    return withAuthCookies(NextResponse.json({ error: "failed_to_load_inventory_snapshot" }, { status: 500 }), cookiesToSet)
  }
}

export async function POST(request: Request) {
  const { cookiesToSet, errorResponse, tenantRecord, tokenCtx } = await getAuthenticatedApiContext()
  if (errorResponse || !tokenCtx) return errorResponse!

  const payload = (await request.json().catch(() => null)) as {
    rows?: unknown
    asOfDate?: unknown
    sourceType?: unknown
  } | null

  const sourceType = String(payload?.sourceType || "inventory_csv").trim() as InventorySnapshotSourceType
  const rows = normalizeInventorySnapshotRows(payload?.rows)
  if (rows.length === 0) {
    return withAuthCookies(NextResponse.json({ error: "inventory_snapshot_empty" }, { status: 400 }), cookiesToSet)
  }

  const plan = normalizeTenantPlan(tenantRecord?.plan)
  const limits = getPlanFileGuardrailLimits(plan)
  const storeCount = new Set(rows.map((row) => row.store || "Unknown")).size
  if (limits.maxStores !== null && storeCount > limits.maxStores) {
    return withAuthCookies(
      NextResponse.json(
        {
          error: `This ${plan} plan supports ${limits.maxStores === 1 ? "a single store" : `up to ${limits.maxStores} stores`}. This inventory snapshot contains ${storeCount}.`,
          code: "STORE_LIMIT_EXCEEDED",
          plan,
          storeCount,
          maxStores: limits.maxStores,
        },
        { status: 409 },
      ),
      cookiesToSet,
    )
  }

  const normalizedSourceType: InventorySnapshotSourceType =
    sourceType === "sales_csv" || sourceType === "manual" ? sourceType : "inventory_csv"

  try {
    const snapshot = await saveInventorySnapshot({
      tenantId: tokenCtx.tenantId,
      rows,
      asOfDate: sanitizeDate(payload?.asOfDate),
      sourceType: normalizedSourceType,
    })
    return withAuthCookies(
      NextResponse.json({
        status: "success",
        metadata: snapshot.metadata,
        rowCount: snapshot.rows.length,
      }),
      cookiesToSet
    )
  } catch (error) {
    if (error instanceof StockCountError) return withAuthCookies(NextResponse.json({ error: error.message }, { status: 409 }), cookiesToSet)
    return withAuthCookies(NextResponse.json({ error: "failed_to_save_inventory_snapshot" }, { status: 500 }), cookiesToSet)
  }
}

export async function PATCH(request: Request) {
  const { cookiesToSet, errorResponse, idToken, tenantRecord, tokenCtx } = await getAuthenticatedApiContext()
  if (errorResponse || !idToken || !tokenCtx) return errorResponse!
  const reply = (body: object, status: number) => withAuthCookies(NextResponse.json(body, { status }), cookiesToSet)
  const payload = await request.json().catch(() => null)
  if (typeof payload?.runId !== "string" || !payload.runId.trim() ||
      (payload.expectedKey !== null && typeof payload.expectedKey !== "string")) {
    return reply({ error: "Open the stock editor from a completed forecast and try again." }, 400)
  }
  try {
    const result = await appsyncRequest(idToken,
      `query StockCountPairs($runId: ID!) { getSKUsMetadata(runId: $runId) { status result } }`,
      { runId: payload.runId })
    const metadata = result?.data?.getSKUsMetadata
    const pairs = typeof metadata?.result === "string" ? JSON.parse(metadata.result) : metadata?.result
    if (metadata?.status !== "success" || !pairs || typeof pairs !== "object" || Array.isArray(pairs)) {
      return reply({ error: "The selected forecast's items could not be loaded. Reopen the shortlist and try again." }, 422)
    }
    const rows = validateStockCounts(payload.rows, pairs, new Date().toISOString().slice(0, 10))
    const limits = getPlanFileGuardrailLimits(normalizeTenantPlan(tenantRecord?.plan))
    await saveInventorySnapshot({
      tenantId: tokenCtx.tenantId, rows, sourceType: "manual",
      merge: { expectedKey: payload.expectedKey, maxStores: limits.maxStores },
    })
    return reply({ savedCount: rows.length }, 200)
  } catch (error) {
    if (error instanceof StockCountError) {
      return reply({ error: error.message, code: error.code }, error.code === "INVALID_COUNT" ? 400 : 409)
    }
    return reply({ error: "Could not save stock counts. Your entries are still here. Try again." }, 503)
  }
}

export async function DELETE() {
  const { cookiesToSet, errorResponse, tokenCtx } = await getAuthenticatedApiContext()
  if (errorResponse || !tokenCtx) return errorResponse!

  try {
    await clearInventorySnapshot(tokenCtx.tenantId)
    return withAuthCookies(NextResponse.json({ status: "success" }), cookiesToSet)
  } catch {
    return withAuthCookies(NextResponse.json({ error: "failed_to_clear_inventory_snapshot" }, { status: 500 }), cookiesToSet)
  }
}
