import { NextResponse } from "next/server";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
    getTenantRecord,
    getTenantsTableName,
    getTokenUserContext,
    normalizeRole,
    normalizeUsersMap,
    resolveAwsRegion,
    roleForUser,
} from "@/lib/tenant-users";
import { getSubscriptionAccessState } from "@/lib/subscription-state";
import { getValidIdToken, withAuthCookies } from "@/lib/server-auth";

const decodeJwtPayload = (token: string) => {
    const parts = token.split(".");
    if (parts.length < 2) {
        throw new Error("invalid token");
    }
    let payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padding = payload.length % 4;
    if (padding) {
        payload = payload.padEnd(payload.length + (4 - padding), "=");
    }
    const json = Buffer.from(payload, "base64").toString("utf8");
    return JSON.parse(json) as Record<string, unknown>;
};

export async function GET() {
    const { idToken, cookiesToSet } = await getValidIdToken();
    if (!idToken) {
        return withAuthCookies(NextResponse.json({ error: "unauthorized" }, { status: 401 }), cookiesToSet);
    }

    try {
        const profile = decodeJwtPayload(idToken);
        let appRole: "admin" | "manager" = "admin";
        let tenantPlan: string | null = null;
        let tenantStatus: string | null = null;
        let isOnFreePlan = false;
        let companyName: string | null = null;
        let stripeCustomerId: string | null = null;
        let stripeSubscriptionId: string | null = null;
        let planInterval: string | null = null;
        let hasTenantRecord = false;

        const tokenCtx = getTokenUserContext(idToken);
        const tableName = getTenantsTableName();
        const region = resolveAwsRegion();
        if (tokenCtx && tableName && region) {
            const ddb = new DynamoDBClient({ region });
            const tenantRecord = await getTenantRecord(ddb, tableName, tokenCtx.tenantId);
            if (tenantRecord) {
                hasTenantRecord = true;
                const users = normalizeUsersMap(tenantRecord.users);
                appRole = normalizeRole(roleForUser(users, tokenCtx.sub));
                tenantPlan = typeof tenantRecord.plan === "string" ? tenantRecord.plan : null;
                tenantStatus = typeof tenantRecord.status === "string" ? tenantRecord.status : null;
                isOnFreePlan = tenantRecord.isOnFreePlan === true || tenantRecord.plan === "free";
                companyName = typeof tenantRecord.companyName === "string" ? tenantRecord.companyName.trim() || null : null;
                stripeCustomerId = typeof tenantRecord.stripeCustomerId === "string" ? tenantRecord.stripeCustomerId : null;
                stripeSubscriptionId = typeof tenantRecord.stripeSubId === "string" ? tenantRecord.stripeSubId : null;
                planInterval = typeof tenantRecord.planInterval === "string" ? tenantRecord.planInterval : null;
            }
        }

        const accessState = getSubscriptionAccessState({
            plan: tenantPlan ?? profile["custom:plan"],
            tenantStatus,
            subscriptionStatus: profile["custom:sub_status"],
        });

        return withAuthCookies(NextResponse.json(
            {
                profile: {
                    ...profile,
                    "custom:plan": hasTenantRecord ? tenantPlan || "free" : profile["custom:plan"],
                    "custom:plan_interval": hasTenantRecord ? planInterval || "unknown" : profile["custom:plan_interval"],
                    "custom:stripe_cus_id": hasTenantRecord ? stripeCustomerId || "unknown" : profile["custom:stripe_cus_id"],
                    "custom:stripe_sub_id": hasTenantRecord ? stripeSubscriptionId || "unknown" : profile["custom:stripe_sub_id"],
                    "custom:sub_status": hasTenantRecord ? tenantStatus || "active" : profile["custom:sub_status"],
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
