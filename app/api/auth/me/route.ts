import { NextResponse } from "next/server";
import { getAuthenticatedApiContext, withAuthCookies } from "@/lib/server-auth";
import { decodeJwtPayload } from "@/lib/auth";
import { normalizeUsersMap, roleForUser } from "@/lib/tenant-users";

export async function GET() {
    const { idToken, cookiesToSet, tokenCtx, tenantRecord, accessState, errorResponse } = await getAuthenticatedApiContext({ allowRestricted: true });
    if (errorResponse || !idToken || !tenantRecord || !tokenCtx || !accessState) return errorResponse!;
    try {
        const profile = decodeJwtPayload(idToken);
        const appRole = roleForUser(normalizeUsersMap(tenantRecord.users), tokenCtx.sub);
        const tenantPlan = tenantRecord.plan ?? "free";
        const tenantStatus = tenantRecord.status ?? "active";
        const planInterval = tenantRecord.planInterval ?? "unknown";
        const stripeCustomerId = tenantRecord.stripeCustomerId ?? "unknown";
        const stripeSubscriptionId = tenantRecord.stripeSubId ?? "unknown";
        const companyName = tenantRecord.companyName ?? null;
        const isOnFreePlan = accessState.isOnFreePlan;

        return withAuthCookies(NextResponse.json(
            {
                profile: {
                    ...profile,
                    "custom:plan": tenantPlan,
                    "custom:plan_interval": planInterval,
                    "custom:stripe_cus_id": stripeCustomerId,
                    "custom:stripe_sub_id": stripeSubscriptionId,
                    "custom:sub_status": tenantStatus,
                    app_role: appRole,
                    company_name: companyName,
                    tenant_plan: tenantPlan,
                    tenant_status: tenantStatus,
                    effective_tenant_status: accessState.effectiveStatus || tenantStatus,
                    is_on_free_plan: isOnFreePlan || accessState.isOnFreePlan,
                    access_restricted: accessState.accessRestricted,
                },
            },
            {
                headers: {
                    "Cache-Control": "no-store",
                },
            },
        ), cookiesToSet);
    } catch {
        return withAuthCookies(NextResponse.json({ error: "invalid_token" }, { status: 401 }), cookiesToSet);
    }
}
