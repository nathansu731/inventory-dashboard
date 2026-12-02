import { verifySessionToken } from "@/lib/cognito-session";
import { cookies as nextCookies } from "next/headers";
import { NextResponse } from "next/server";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { getServerCognitoConfig } from "@/lib/server-runtime-config";
import { getSubscriptionAccessState, type SubscriptionAccessState } from "@/lib/subscription-state";
import {
    normalizeUsersMap, roleForUser,
    getTenantRecord,
    getTenantsTableName,
    getTokenUserContext,
    resolveAwsRegion,
    type TenantRecord,
    type TokenUserContext,
} from "@/lib/tenant-users";

export type CookieToSet = {
    name: string;
    value: string;
    options: {
        httpOnly: boolean;
        secure: boolean;
        path: string;
        maxAge?: number;
        sameSite?: "lax";
    };
};

type AuthenticatedApiContext = {
    accessState: SubscriptionAccessState | null;
    cookiesToSet: CookieToSet[];
    errorCode: "missing_tenant" | "forbidden" | "workspace_unavailable" | "subscription_inactive" | "unauthorized" | null;
    errorResponse: NextResponse | null;
    idToken: string | null;
    tenantRecord: TenantRecord | null;
    tokenCtx: TokenUserContext | null;
};

const authCookieNames = ["access_token", "id_token", "refresh_token"] as const;

const refreshTokens = async (refreshToken: string) => {
    const cognito = getServerCognitoConfig();

    const body = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: cognito.clientId,
        refresh_token: refreshToken,
    });

    if (cognito.clientSecret) {
        body.append("client_secret", cognito.clientSecret);
    }

    const tokenRes = await fetch(cognito.tokenEndpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
    });

    const tokens = await tokenRes.json();
    if (!tokenRes.ok) {
        throw new Error(tokens?.error || "refresh_failed");
    }

    return tokens as {
        access_token: string;
        id_token: string;
        refresh_token?: string;
    };
};

export const getValidIdToken = async () => {
    const cookieStore = await nextCookies();
    const idToken = cookieStore.get("id_token")?.value;
    const refreshToken = cookieStore.get("refresh_token")?.value;
    const secure = process.env.NODE_ENV === "production";

    const clearAuthCookies = (): CookieToSet[] =>
        authCookieNames.map((name) => ({
            name,
            value: "",
            options: { httpOnly: true, secure, path: "/", sameSite: "lax", maxAge: 0 },
        }));

    if (idToken && await verifySessionToken(idToken).catch(() => null)) {
        return { idToken, cookiesToSet: [] as CookieToSet[] };
    }

    if (!refreshToken) {
        return { idToken: null, cookiesToSet: [] as CookieToSet[] };
    }

    try {
        const tokens = await refreshTokens(refreshToken);
        await verifySessionToken(tokens.id_token);
        const cookiesToSet: CookieToSet[] = [
            {
                name: "access_token",
                value: tokens.access_token,
                options: { httpOnly: true, secure, path: "/", sameSite: "lax" },
            },
            {
                name: "id_token",
                value: tokens.id_token,
                options: { httpOnly: true, secure, path: "/", sameSite: "lax" },
            },
        ];

        if (tokens.refresh_token) {
            cookiesToSet.push({
                name: "refresh_token",
                value: tokens.refresh_token,
                options: { httpOnly: true, secure, path: "/", sameSite: "lax" },
            });
        }

        return { idToken: tokens.id_token, cookiesToSet };
    } catch {
        const expiredCookies = clearAuthCookies();
        for (const cookie of expiredCookies) {
            cookieStore.set(cookie.name, cookie.value, cookie.options);
        }
        return { idToken: null, cookiesToSet: expiredCookies };
    }
};

export const withAuthCookies = <T extends NextResponse>(response: T, cookiesToSet: CookieToSet[]) => {
    for (const cookie of cookiesToSet) {
        response.cookies.set(cookie.name, cookie.value, cookie.options);
    }
    return response;
};

export const getAuthenticatedApiContext = async (
    { allowRestricted = false, requireAdmin = false }: { allowRestricted?: boolean; requireAdmin?: boolean } = {},
): Promise<AuthenticatedApiContext> => {
    const { idToken, cookiesToSet } = await getValidIdToken();
    const deny = (error: NonNullable<AuthenticatedApiContext["errorCode"]>, status: number): AuthenticatedApiContext => ({
        errorCode: error, errorResponse: withAuthCookies(NextResponse.json({ error }, { status }), cookiesToSet),
        cookiesToSet, idToken: null, tenantRecord: null, tokenCtx: null, accessState: null,
    });
    if (!idToken) return deny("unauthorized", 401);
    const tokenCtx = getTokenUserContext(idToken);
    if (!tokenCtx) return deny("missing_tenant", 403);
    let tenantRecord: TenantRecord | null;
    try {
        tenantRecord = await getTenantRecord(new DynamoDBClient({ region: resolveAwsRegion() }), getTenantsTableName(), tokenCtx.tenantId);
    } catch {
        return deny("workspace_unavailable", 503);
    }
    const role = roleForUser(normalizeUsersMap(tenantRecord?.users), tokenCtx.sub);
    if (!tenantRecord || !role || (requireAdmin && role !== "admin")) return deny("forbidden", 403);

    const accessState = getSubscriptionAccessState({
        plan: tenantRecord?.plan,
        tenantStatus: tenantRecord?.status,
        subscriptionStatus: "",
    });

    if (tenantRecord && accessState.accessRestricted && !allowRestricted) {
        return {
            accessState,
            cookiesToSet,
            errorCode: "subscription_inactive",
            errorResponse: withAuthCookies(
                NextResponse.json(
                    {
                        error: "subscription_inactive",
                        upgradeHref: accessState.upgradeHref,
                        upgradeRequired: true,
                    },
                    { status: 402 },
                ),
                cookiesToSet,
            ),
            idToken: null,
            tenantRecord: null,
            tokenCtx: null,
        };
    }

    return {
        accessState,
        cookiesToSet,
        errorCode: null,
        errorResponse: null,
        idToken,
        tenantRecord,
        tokenCtx,
    };
};
