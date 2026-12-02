import { NextResponse } from "next/server"
import type Stripe from "stripe"

import { reconcileStripeBilling } from "@/lib/billing-sync"
import { stripe } from "@/lib/stripe"

const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || ""

const resolveCustomerEmail = async (customerId: string) => {
  if (!customerId) return ""
  try {
    const customer = await stripe.customers.retrieve(customerId)
    return customer && !("deleted" in customer) ? customer.email?.toLowerCase() || "" : ""
  } catch {
    return ""
  }
}

async function applySubscription(customerId: string, subscriptionId: string, metadata?: Stripe.Metadata | null, email?: string | null) {
  // Older Stripe objects may have no tenant metadata. Customer lookup provides
  // the legacy email fallback only when a workspace ID is absent.
  await reconcileStripeBilling({ customerId, subscriptionId, tenantId: metadata?.tenant_id,
    email: email || (!metadata?.tenant_id ? await resolveCustomerEmail(customerId) : undefined) })
}

export async function POST(request: Request) {
  if (!webhookSecret) {
    return NextResponse.json({ error: "Missing STRIPE_WEBHOOK_SECRET" }, { status: 500 })
  }
  const signature = request.headers.get("stripe-signature")
  if (!signature) {
    return NextResponse.json({ error: "Missing Stripe signature" }, { status: 400 })
  }

  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(await request.text(), signature, webhookSecret)
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Invalid signature",
    }, { status: 400 })
  }

  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object
      if (session.mode === "subscription" && session.status === "complete" && ["paid", "no_payment_required"].includes(session.payment_status)) {
        await applySubscription(typeof session.customer === "string" ? session.customer : session.customer?.id || "",
          typeof session.subscription === "string" ? session.subscription : session.subscription?.id || "",
          session.metadata, session.customer_email || session.customer_details?.email)
      }
    } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
      const sub = event.data.object
      await applySubscription(typeof sub.customer === "string" ? sub.customer : sub.customer.id, sub.id, sub.metadata)
    } else if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object
      const parent = invoice.parent?.subscription_details
      const subscription = parent?.subscription || (invoice as Stripe.Invoice & { subscription?: string | Stripe.Subscription }).subscription
      if (subscription) await applySubscription(typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id || "",
        typeof subscription === "string" ? subscription : subscription.id, parent?.metadata, invoice.customer_email)
    }
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "webhook_handler_failed",
    }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}
