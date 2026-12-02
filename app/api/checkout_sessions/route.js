import { NextResponse } from "next/server";
import { stripe } from "../../../lib/stripe";
import { getAuthenticatedApiContext, withAuthCookies } from "@/lib/server-auth";
import { billingPlanForPriceId } from "@/lib/billing-sync";

export async function POST(request) {
    try {
        const { cookiesToSet, errorResponse, tenantRecord, tokenCtx } = await getAuthenticatedApiContext({ allowRestricted: true, requireAdmin: true });
        if (errorResponse) return errorResponse;
        if (!tenantRecord || !tokenCtx) {
            return withAuthCookies(NextResponse.json({ error: "missing_tenant" }, { status: 403 }), cookiesToSet);
        }

        const origin = new URL(request.url).origin;

        const body = await request.json();
        const { price, mode, metadata, customerEmail, stripeCustomerId } = body;
        const tenantCustomerId = typeof tenantRecord?.stripeCustomerId === "string" ? tenantRecord.stripeCustomerId : "";
        const tenantEmail = typeof tenantRecord?.primaryUserEmail === "string"
            ? tenantRecord.primaryUserEmail.toLowerCase()
            : tokenCtx?.email || "";
        const planKey = billingPlanForPriceId(price);

        if (!price || mode !== "subscription") {
            return withAuthCookies(NextResponse.json(
                { error: "Invalid checkout request" },
                { status: 400 },
            ), cookiesToSet);
        }
        if (!planKey) {
            return withAuthCookies(NextResponse.json({ error: "Price is not configured for a self-service plan" }, { status: 400 }), cookiesToSet);
        }
        if (stripeCustomerId && tenantCustomerId && stripeCustomerId !== tenantCustomerId) {
            return withAuthCookies(NextResponse.json({ error: "forbidden" }, { status: 403 }), cookiesToSet);
        }
        if (customerEmail && tenantEmail && customerEmail.toLowerCase() !== tenantEmail.toLowerCase()) {
            return withAuthCookies(NextResponse.json({ error: "forbidden" }, { status: 403 }), cookiesToSet);
        }

        let customerId = tenantCustomerId;

        if (!customerId && tenantEmail) {
            const customerSearch = await stripe.customers.list({
                email: tenantEmail,
                limit: 1,
            });
            customerId = customerSearch.data[0]?.id || "";
        }

        const authoritativeMetadata = {
            ...(metadata && typeof metadata === "object" ? metadata : {}),
            plan_key: planKey,
            plan: planKey,
            tenant_id: tokenCtx?.tenantId || "",
            user_sub: tokenCtx?.sub || "",
            email: tenantEmail,
        };

        const sessionPayload = {
            line_items: [
                {
                    price,
                    quantity: 1,
                },
            ],
            mode: "subscription",
            customer: customerId || undefined,
            customer_email: customerId ? undefined : tenantEmail || undefined,
            client_reference_id: tokenCtx?.sub || undefined,
            metadata: authoritativeMetadata,
            success_url: `${origin}/success?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/?canceled=true`,
        };

        sessionPayload.subscription_data = {
            metadata: authoritativeMetadata,
        };

        const session = await stripe.checkout.sessions.create(sessionPayload);

        return withAuthCookies(NextResponse.json({ url: session.url }), cookiesToSet);
    } catch (err) {
        return NextResponse.json(
            { error: err.message },
            { status: err.statusCode || 500 },
        );
    }
}
