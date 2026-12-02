import { NextRequest, NextResponse } from "next/server";
import { completeWorkspaceSignIn } from "@/lib/cognito-session";
import { getServerCognitoConfig } from "@/lib/server-runtime-config";

export async function GET(req: NextRequest) {
    const { searchParams } = new URL(req.url);
    const code = searchParams.get("code");

    if (!code) {
        return NextResponse.json({ error: "Missing code" }, { status: 400 });
    }

    let cognito;
    try {
        cognito = getServerCognitoConfig();
    } catch {
        return NextResponse.redirect(new URL("/login?error=missing_config", req.url));
    }

    const body = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: cognito.clientId,
        code,
        redirect_uri: cognito.redirectUri,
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
        return NextResponse.redirect(new URL("/login?error=oauth_failed", req.url));
    }

    let onboarding;
    try {
        onboarding = await completeWorkspaceSignIn(tokens.id_token);
    } catch {
        return NextResponse.redirect(new URL("/login?error=workspace_access", req.url));
    }

    const response = NextResponse.redirect(new URL(onboarding || "/overview", req.url));
    response.cookies.set("access_token", tokens.access_token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        path: "/",
        sameSite: "lax",
    });
    response.cookies.set("id_token", tokens.id_token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        path: "/",
        sameSite: "lax",
    });
    if (tokens.refresh_token) {
        response.cookies.set("refresh_token", tokens.refresh_token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            path: "/",
            sameSite: "lax",
        });
    }

    return response;
}
