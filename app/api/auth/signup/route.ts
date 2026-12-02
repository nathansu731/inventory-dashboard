import { NextRequest } from "next/server";
import { CognitoIdentityProviderClient, SignUpCommand } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import crypto from "crypto";
import {
    canSendTransactionalEmail,
    escapeHtml,
    getTransactionalEmailConfig,
    sendTransactionalEmail,
} from "@/lib/transactional-email";
import { redirectAfterPost } from "@/lib/post-redirect";

const resolveRegion = (domain: string) => {
    try {
        const host = new URL(domain).host;
        const match = host.match(/auth\.([a-z0-9-]+)\.amazoncognito\.com/i);
        return match?.[1] || "";
    } catch {
        return "";
    }
};

export async function POST(req: NextRequest) {
    const formData = await req.formData();
    const firstName = formData.get("first_name");
    const lastName = formData.get("last_name");
    const email = formData.get("email");
    const password = formData.get("password");
    const requestedPlan = formData.get("plan");
    const signupPlan = requestedPlan === "launch" || requestedPlan === "professional" ? requestedPlan : "free";
    const signupError = (error: string) => {
        const target = new URL("/signup", req.url);
        target.searchParams.set("error", error);
        target.searchParams.set("plan", signupPlan);
        return redirectAfterPost(target);
    };
    const confirmPassword = formData.get("confirm_password");

    if (!firstName || !lastName || !email || !password || !confirmPassword) {
        return signupError("missing_fields");
    }

    if (password !== confirmPassword) {
        return signupError("password_mismatch");
    }

    const clientId = process.env.COGNITO_CLIENT_ID || process.env.NEXT_PUBLIC_COGNITO_CLIENT_ID || "";
    const clientSecret = process.env.COGNITO_CLIENT_SECRET || "";
    const domain = process.env.NEXT_PUBLIC_COGNITO_DOMAIN || "";
    const region = process.env.COGNITO_REGION || resolveRegion(domain);

    if (!clientId || !region || !process.env.TENANTS_TABLE) {
        return signupError("missing_config");
    }

    const secretHash = clientSecret
        ? crypto
              .createHmac("sha256", clientSecret)
              .update(`${email}${clientId}`)
              .digest("base64")
        : undefined;

    const tenantId = crypto.randomUUID();
    const client = new CognitoIdentityProviderClient({ region });
    const command = new SignUpCommand({
        ClientId: clientId,
        Username: String(email),
        Password: String(password),
        SecretHash: secretHash,
        UserAttributes: [
            { Name: "email", Value: String(email) },
            { Name: "given_name", Value: String(firstName) },
            { Name: "family_name", Value: String(lastName) },
            { Name: "custom:tenant_id", Value: tenantId },
        ],
    });

    try {
        const result = await client.send(command);
        const normalizedEmail = String(email).trim().toLowerCase();
        const normalizedFirstName = String(firstName).trim();
        const normalizedLastName = String(lastName).trim();
        const tenantsTable = process.env.TENANTS_TABLE || "";
        if (tenantsTable) {
            try {
                const ddb = new DynamoDBClient({ region });
                const createdAt = new Date().toISOString();
                await ddb.send(
                    new PutItemCommand({
                        TableName: tenantsTable,
                        Item: marshall({
                            tenantId,
                            name: `${normalizedFirstName} ${normalizedLastName}`.trim(),
                            primaryUserEmail: normalizedEmail,
                            isOnboardingUser: true,
                            signupPlan,
                            status: "active",
                            plan: "free",
                            isOnFreePlan: true,
                            createdAt,
                            users: result.UserSub
                                ? {
                                      [result.UserSub]: {
                                          userId: result.UserSub,
                                          email: normalizedEmail,
                                          firstName: normalizedFirstName,
                                          lastName: normalizedLastName,
                                          role: "admin",
                                          inviteState: "sent",
                                          isActive: true,
                                          isDeleted: false,
                                          createdAt,
                                          updatedAt: createdAt,
                                      },
                                  }
                                : {},
                        }),
                        ConditionExpression: "attribute_not_exists(tenantId)",
                    }),
                );
            } catch {
                return signupError("workspace_setup_failed");
            }
        }
        if (canSendTransactionalEmail()) {
            try {
                const { signupNotificationToEmail } = getTransactionalEmailConfig();
                const submittedAt = new Date().toISOString();
                const origin = req.nextUrl.origin;
                const textBody = [
                    "New ARK Forecasting signup",
                    "",
                    `First name: ${normalizedFirstName}`,
                    `Last name: ${normalizedLastName}`,
                    `Email: ${normalizedEmail}`,
                    `Tenant ID: ${tenantId}`,
                    `Cognito user sub: ${result.UserSub || "-"}`,
                    `User confirmed: ${result.UserConfirmed ? "yes" : "no"}`,
                    `Submitted at: ${submittedAt}`,
                    `Origin: ${origin}`,
                ].join("\n");

                const htmlBody = `
                    <h2>New ARK Forecasting signup</h2>
                    <table style="border-collapse:collapse;border:1px solid #ddd">
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">First name</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(normalizedFirstName)}</td></tr>
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">Last name</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(normalizedLastName)}</td></tr>
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">Email</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(normalizedEmail)}</td></tr>
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">Tenant ID</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(tenantId)}</td></tr>
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">Cognito user sub</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(result.UserSub || "-")}</td></tr>
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">User confirmed</td><td style="padding:6px 10px;border:1px solid #ddd">${result.UserConfirmed ? "yes" : "no"}</td></tr>
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">Submitted at</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(submittedAt)}</td></tr>
                      <tr><td style="padding:6px 10px;border:1px solid #ddd;font-weight:600">Origin</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(origin)}</td></tr>
                    </table>
                `;

                await sendTransactionalEmail({
                    to: signupNotificationToEmail,
                    subject: `[Signup] ${normalizedFirstName} ${normalizedLastName} <${normalizedEmail}>`,
                    textBody,
                    htmlBody,
                    replyTo: normalizedEmail,
                });
            } catch (emailError) {
                console.error("signup_admin_notification_failed", emailError);
            }
        }
        const target = result.UserConfirmed
            ? "/login?signup=success"
            : `/confirm?email=${encodeURIComponent(String(email))}&sent=1`;
        return redirectAfterPost(new URL(target, req.url));
    } catch (err) {
        const errorName = err instanceof Error ? err.name : "signup_failed";
        return signupError(errorName);
    }
}
