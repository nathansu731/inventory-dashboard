import { NextResponse } from "next/server"
import { stripe } from "@/lib/stripe"
import { getAuthenticatedApiContext } from "@/lib/server-auth"

type PlanKey = "free" | "launch" | "professional" | "enterprise"

const PLAN_PRICE_IDS: Record<PlanKey, string> = {
  free: "",
  launch: process.env.STRIPE_PRICE_ID_LAUNCH || process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_LAUNCH || "",
  professional:
    process.env.STRIPE_PRICE_ID_PROFESSIONAL || process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_PROFESSIONAL || "",
  enterprise: "",
}

const formatAmount = (unitAmount: number | null, currency: string, interval: string) => {
  if (unitAmount === null) return "Custom"
  const normalizedCurrency = (currency || "aud").toUpperCase()
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: normalizedCurrency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(unitAmount / 100)
  return interval ? `${amount}/${interval}` : amount
}

export async function GET() {
  const { idToken, cookiesToSet, errorResponse } = await getAuthenticatedApiContext({ allowRestricted: true })
  if (errorResponse || !idToken) return errorResponse!

  const responsePlans: Record<PlanKey, { priceId: string; unitAmount: number | null; currency: string; interval: string; displayPrice: string }> = {
    free: { priceId: "", unitAmount: 0, currency: "aud", interval: "month", displayPrice: "A$0/month" },
    launch: { priceId: PLAN_PRICE_IDS.launch, unitAmount: 13900, currency: "aud", interval: "month", displayPrice: "A$139/month" },
    professional: { priceId: PLAN_PRICE_IDS.professional, unitAmount: 37900, currency: "aud", interval: "month", displayPrice: "A$379/month" },
    enterprise: { priceId: PLAN_PRICE_IDS.enterprise, unitAmount: null, currency: "aud", interval: "month", displayPrice: "Custom" },
  }

  try {
    const keys = Object.keys(PLAN_PRICE_IDS) as PlanKey[]
    await Promise.all(
      keys.map(async (key) => {
        try {
          if (!PLAN_PRICE_IDS[key]) return
          const price = await stripe.prices.retrieve(PLAN_PRICE_IDS[key])
          const amount = typeof price.unit_amount === "number" ? price.unit_amount : null
          const currency = typeof price.currency === "string" ? price.currency : "aud"
          const interval = price.recurring?.interval || "month"
          responsePlans[key] = {
            priceId: PLAN_PRICE_IDS[key],
            unitAmount: amount,
            currency,
            interval,
            displayPrice: formatAmount(amount, currency, interval),
          }
        } catch {
          // Keep fallback values when Stripe retrieval fails for an individual plan.
        }
      })
    )

    const response = NextResponse.json({ plans: responsePlans })
    for (const cookie of cookiesToSet) {
      response.cookies.set(cookie.name, cookie.value, cookie.options)
    }
    return response
  } catch {
    const response = NextResponse.json({ plans: responsePlans })
    for (const cookie of cookiesToSet) {
      response.cookies.set(cookie.name, cookie.value, cookie.options)
    }
    return response
  }
}
