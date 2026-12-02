import { NextResponse } from "next/server"

import {
  subscriptionPlan,
  subscriptionRenewsAt,
  syncBillingState,
} from "@/lib/billing-sync"
import { getAuthenticatedApiContext, withAuthCookies } from "@/lib/server-auth"
import { stripe } from "@/lib/stripe"

export async function POST(request: Request) {
  const { cookiesToSet, errorResponse, tenantRecord, tokenCtx } = await getAuthenticatedApiContext({ allowRestricted: true, requireAdmin: true })
  if (errorResponse) return errorResponse
  if (!tokenCtx || !tenantRecord) {
    return withAuthCookies(NextResponse.json({ error: "missing_tenant" }, { status: 403 }), cookiesToSet)
  }

  let body: { sessionId?: string } = {}
  try {
    body = await request.json() as { sessionId?: string }
  } catch {
    return withAuthCookies(NextResponse.json({ error: "invalid_request" }, { status: 400 }), cookiesToSet)
  }
  const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : ""
  if (!sessionId.startsWith("cs_")) {
    return withAuthCookies(NextResponse.json({ error: "invalid_checkout_session" }, { status: 400 }), cookiesToSet)
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["subscription", "subscription.items.data.price"],
    })
    const subscription = typeof session.subscription === "string" || !session.subscription
      ? null
      : session.subscription
    if (
      session.mode !== "subscription" ||
      session.status !== "complete" ||
      !["paid", "no_payment_required"].includes(session.payment_status) ||
      !subscription
    ) {
      return withAuthCookies(NextResponse.json({ error: "checkout_not_paid" }, { status: 409 }), cookiesToSet)
    }

    const sessionTenantId = session.metadata?.tenant_id || subscription.metadata?.tenant_id || ""
    const sessionUserSub = session.metadata?.user_sub || session.client_reference_id || ""
    const tenantCustomerId = typeof tenantRecord.stripeCustomerId === "string" ? tenantRecord.stripeCustomerId : ""
    const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id || ""
    if (
      (!sessionTenantId && !sessionUserSub && !tenantCustomerId) ||
      (sessionTenantId && sessionTenantId !== tokenCtx.tenantId) ||
      (sessionUserSub && sessionUserSub !== tokenCtx.sub) ||
      (tenantCustomerId && customerId && tenantCustomerId !== customerId)
    ) {
      return withAuthCookies(NextResponse.json({ error: "checkout_session_forbidden" }, { status: 403 }), cookiesToSet)
    }

    const result = await syncBillingState({
      tenantId: tokenCtx.tenantId,
      email: typeof tenantRecord.primaryUserEmail === "string" ? tenantRecord.primaryUserEmail : tokenCtx.email,
      customerId,
      subscriptionId: subscription.id,
      status: subscription.status,
      plan: subscriptionPlan(subscription, session.metadata?.plan_key, session.metadata?.plan),
      renewsAt: subscriptionRenewsAt(subscription),
      interval: subscription.items.data[0]?.price?.recurring?.interval || session.metadata?.plan_interval,
    })
    return withAuthCookies(NextResponse.json({ synchronized: true, ...result }, {
      headers: { "Cache-Control": "no-store" },
    }), cookiesToSet)
  } catch (error) {
    const message = error instanceof Error ? error.message : "billing_reconciliation_failed"
    const status = message === "billing_tenant_not_found" || message === "billing_tenant_mismatch" ? 403 : 502
    return withAuthCookies(NextResponse.json({ error: message }, { status }), cookiesToSet)
  }
}
