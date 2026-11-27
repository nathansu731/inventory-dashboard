import { NextResponse } from "next/server"
import type Stripe from "stripe"

import {
  billingPlanForPriceId,
  inferBillingPlan,
  subscriptionPlan,
  subscriptionRenewsAt,
  syncBillingState,
} from "@/lib/billing-sync"
import { stripe } from "@/lib/stripe"

const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || ""

const resolveCustomerEmail = async (customerId: string, fallbackEmail = "") => {
  if (fallbackEmail) return fallbackEmail.toLowerCase()
  if (!customerId) return ""
  try {
    const customer = await stripe.customers.retrieve(customerId)
    return customer && !("deleted" in customer) ? customer.email?.toLowerCase() || "" : ""
  } catch {
    return ""
  }
}

const retrieveSubscription = async (subscriptionId: string) => {
  if (!subscriptionId) return null
  try {
    return await stripe.subscriptions.retrieve(subscriptionId, { expand: ["items.data.price"] })
  } catch {
    return null
  }
}

const syncCheckoutSession = async (session: Stripe.Checkout.Session) => {
  if (
    session.mode !== "subscription" ||
    session.status !== "complete" ||
    !["paid", "no_payment_required"].includes(session.payment_status)
  ) return
  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id || ""
  const subscriptionId = typeof session.subscription === "string"
    ? session.subscription
    : session.subscription?.id || ""
  const subscription = await retrieveSubscription(subscriptionId)
  if (!subscription) throw new Error("billing_subscription_not_found")
  const email = await resolveCustomerEmail(
    customerId,
    session.customer_email || session.customer_details?.email || session.metadata?.email || "",
  )
  await syncBillingState({
    tenantId: session.metadata?.tenant_id || subscription.metadata?.tenant_id || undefined,
    email,
    customerId,
    subscriptionId: subscription.id,
    status: subscription.status,
    plan: subscriptionPlan(subscription, session.metadata?.plan_key, session.metadata?.plan),
    renewsAt: subscriptionRenewsAt(subscription),
    interval: subscription.items.data[0]?.price?.recurring?.interval || session.metadata?.plan_interval,
  })
}

const syncSubscription = async (subscription: Stripe.Subscription, canceled: boolean) => {
  const customerId = typeof subscription.customer === "string"
    ? subscription.customer
    : subscription.customer?.id || ""
  const email = await resolveCustomerEmail(customerId)
  await syncBillingState({
    tenantId: subscription.metadata?.tenant_id || undefined,
    email,
    customerId,
    subscriptionId: canceled ? "" : subscription.id,
    status: canceled ? "active" : subscription.status,
    plan: canceled ? "free" : subscriptionPlan(subscription),
    renewsAt: canceled ? null : subscriptionRenewsAt(subscription),
    interval: subscription.items.data[0]?.price?.recurring?.interval,
  })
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
      await syncCheckoutSession(event.data.object as Stripe.Checkout.Session)
    } else if (event.type === "customer.subscription.updated") {
      await syncSubscription(event.data.object as Stripe.Subscription, false)
    } else if (event.type === "customer.subscription.deleted") {
      await syncSubscription(event.data.object as Stripe.Subscription, true)
    } else if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object as Stripe.Invoice
      const invoiceSubscription = (invoice as Stripe.Invoice & { subscription?: unknown }).subscription
      const parentSubscription = invoice.parent?.type === "subscription_details"
        ? invoice.parent.subscription_details?.subscription
        : null
      const subscriptionId = typeof invoiceSubscription === "string"
        ? invoiceSubscription
        : typeof parentSubscription === "string"
          ? parentSubscription
          : parentSubscription?.id || ""
      const subscription = await retrieveSubscription(subscriptionId)
      if (subscription) {
        await syncSubscription(subscription, false)
      } else {
        const customerId = typeof invoice.customer === "string" ? invoice.customer : ""
        const priceId = invoice.lines.data[0]?.pricing?.price_details?.price
        const plan = billingPlanForPriceId(priceId) || inferBillingPlan(
          invoice.parent?.type === "subscription_details"
            ? invoice.parent.subscription_details?.metadata?.plan_key
            : undefined,
        )
        if (plan === "free") throw new Error("billing_plan_not_found")
        await syncBillingState({
          email: await resolveCustomerEmail(customerId),
          customerId,
          subscriptionId,
          status: "past_due",
          plan,
        })
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "webhook_handler_failed",
    }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}
