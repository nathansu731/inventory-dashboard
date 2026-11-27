import { NextRequest, NextResponse } from "next/server";
import { getServerCognitoConfig } from "@/lib/server-runtime-config";

const clearAuthCookies = (response: NextResponse) => {
    const cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        path: "/",
        sameSite: "lax" as const,
        maxAge: 0,
    };

    response.cookies.set("access_token", "", cookieOptions);
    response.cookies.set("id_token", "", cookieOptions);
    response.cookies.set("refresh_token", "", cookieOptions);
};

const buildHostedLogoutUrl = (req: NextRequest) => {
    let cognito;
    try {
        cognito = getServerCognitoConfig();
    } catch {
        return "";
    }

    if (!cognito.logoutUri) {
        return "";
    }

    const logoutUri = cognito.logoutUri.startsWith("/")
        ? new URL(cognito.logoutUri, req.url).toString()
        : cognito.logoutUri;

    const params = new URLSearchParams({
        client_id: cognito.clientId,
        logout_uri: logoutUri,
    });

    return `${cognito.logoutEndpoint}?${params.toString()}`;
};

const logout = async (req: NextRequest) => {
    const hostedLogoutUrl = buildHostedLogoutUrl(req);
    const response = hostedLogoutUrl
        // A 303 changes this POST into the GET Cognito's Hosted UI logout
        // endpoint expects. NextResponse.redirect defaults to 307, which
        // preserves POST and leaves the browser on Cognito's /logout URL.
        ? NextResponse.redirect(hostedLogoutUrl, { status: 303 })
        : NextResponse.redirect(new URL("/login", req.url), { status: 303 });

    clearAuthCookies(response);
    return response;
}

// Logout changes session state and must never run from a Next.js Link prefetch.
export async function GET() {
    return NextResponse.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: "POST" } });
}

export async function POST(req: NextRequest) {
    return logout(req);
}
