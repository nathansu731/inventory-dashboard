import { NextResponse } from "next/server"
import { stripe } from "@/lib/stripe"
import { getAuthenticatedApiContext } from "@/lib/server-auth"

export async function POST(request: Request) {
  const { idToken, cookiesToSet, errorResponse, tenantRecord } = await getAuthenticatedApiContext({ allowRestricted: true, requireAdmin: true })
  if (errorResponse || !idToken) return errorResponse!

  let body: { customerId?: string; subscriptionId?: string; returnUrl?: string } = {}
  try {
    body = (await request.json()) as { customerId?: string; subscriptionId?: string; returnUrl?: string }
  } catch {
    body = {}
  }

  const customerId = typeof body.customerId === "string" ? body.customerId : ""
  const subscriptionId = typeof body.subscriptionId === "string" ? body.subscriptionId : ""
  const tenantCustomerId = typeof tenantRecord?.stripeCustomerId === "string" ? tenantRecord.stripeCustomerId : ""
  const tenantSubscriptionId = typeof tenantRecord?.stripeSubId === "string" ? tenantRecord.stripeSubId : ""
  if (!customerId) {
    const response = NextResponse.json({ error: "missing_customer_id" }, { status: 400 })
    for (const cookie of cookiesToSet) {
      response.cookies.set(cookie.name, cookie.value, cookie.options)
    }
    return response
  }
  if (!tenantCustomerId || customerId !== tenantCustomerId) {
    const response = NextResponse.json({ error: "forbidden" }, { status: 403 })
    for (const cookie of cookiesToSet) {
      response.cookies.set(cookie.name, cookie.value, cookie.options)
    }
    return response
  }
  if (subscriptionId && (!tenantSubscriptionId || subscriptionId !== tenantSubscriptionId)) {
    const response = NextResponse.json({ error: "forbidden" }, { status: 403 })
    for (const cookie of cookiesToSet) {
      response.cookies.set(cookie.name, cookie.value, cookie.options)
    }
    return response
  }

  const origin = (() => {
    try {
      const url = new URL(request.url)
      return `${url.protocol}//${url.host}`
    } catch {
      return ""
    }
  })()

  const defaultReturnUrl = origin ? `${origin}/billing` : "http://localhost:3000/billing"
  const returnUrl = typeof body.returnUrl === "string" && body.returnUrl ? body.returnUrl : defaultReturnUrl

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
      ...(subscriptionId
        ? {
            flow_data: {
              type: "subscription_cancel" as const,
              subscription_cancel: { subscription: subscriptionId },
              after_completion: {
                type: "redirect" as const,
                redirect: { return_url: returnUrl },
              },
            },
          }
        : {}),
    })

    const response = NextResponse.json({ url: session.url })
    for (const cookie of cookiesToSet) {
      response.cookies.set(cookie.name, cookie.value, cookie.options)
    }
    return response
  } catch (err) {
    const message = err instanceof Error ? err.message : "portal_session_failed"
    const response = NextResponse.json({ error: message }, { status: 500 })
    for (const cookie of cookiesToSet) {
      response.cookies.set(cookie.name, cookie.value, cookie.options)
    }
    return response
  }
}
