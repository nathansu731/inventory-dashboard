import "server-only"
import { CognitoJwtVerifier } from "aws-jwt-verify"
import { DynamoDBClient, PutItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb"
import { marshall } from "@aws-sdk/util-dynamodb"
import { getServerCognitoConfig } from "@/lib/server-runtime-config"
import { getTenantRecord, getTenantsTableName, getTokenUserContext, normalizeUsersMap, roleForUser, resolveAwsRegion } from "@/lib/tenant-users"

const createVerifier = () => {
  const { userPoolId, clientId } = getServerCognitoConfig()
  return CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: "id" })
}

let verifier: ReturnType<typeof createVerifier> | undefined
export const verifySessionToken = async (token: string) => {
  verifier ??= createVerifier()
  const claims = await verifier.verify(token)
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) throw new Error("expired_token")
  return claims
}

// Only a completed sign-in can provision a personal federated workspace or accept an invitation.
export const completeWorkspaceSignIn = async (idToken: string) => {
  const claims = await verifySessionToken(idToken)
  const ctx = getTokenUserContext(idToken)
  if (!ctx) throw new Error("missing_tenant")
  const ddb = new DynamoDBClient({ region: resolveAwsRegion() })
  const table = getTenantsTableName()
  const tenant = await getTenantRecord(ddb, table, ctx.tenantId)
  const users = normalizeUsersMap(tenant?.users)
  const member = users[ctx.sub]
  const now = new Date().toISOString()
  const owner = { userId: ctx.sub, email: ctx.email, firstName: ctx.firstName, lastName: ctx.lastName,
    role: "admin", isActive: true, isDeleted: false, inviteState: "accepted", acceptedAt: now, createdAt: now, updatedAt: now }
  if (!tenant && !claims["custom:tenant_id"] && !claims.tenant_id) {
    await ddb.send(new PutItemCommand({ TableName: table, ConditionExpression: "attribute_not_exists(tenantId)",
      Item: marshall({ tenantId: ctx.tenantId, primaryUserEmail: ctx.email, name: [ctx.firstName, ctx.lastName].join(" ").trim(),
        plan: "free", status: "active", isOnFreePlan: true, users: { [ctx.sub]: owner }, createdAt: now, updatedAt: now }) }))
    return "/data-input"
  }
  // Older owner-only rows may predate the membership map. Never replace an existing map or membership.
  if (tenant && !member && Object.keys(tenant.users ?? {}).length === 0 && claims.email_verified === true &&
      ctx.email && String(tenant.primaryUserEmail ?? "").toLowerCase() === ctx.email) {
    await ddb.send(new UpdateItemCommand({ TableName: table, Key: marshall({ tenantId: ctx.tenantId }),
      UpdateExpression: "SET #users = :users", ConditionExpression: "#email = :email AND (attribute_not_exists(#users) OR #users = :empty)",
      ExpressionAttributeNames: { "#users": "users", "#email": "primaryUserEmail" },
      ExpressionAttributeValues: marshall({ ":users": { [ctx.sub]: owner }, ":email": tenant.primaryUserEmail, ":empty": {} }) }))
    return
  }
  if (!member || !roleForUser(users, ctx.sub)) throw new Error("inactive_membership")
  if (member.inviteState === "accepted") return
  await ddb.send(new UpdateItemCommand({ TableName: table, Key: marshall({ tenantId: ctx.tenantId }),
    UpdateExpression: "SET #users.#sub.inviteState = :accepted, #users.#sub.acceptedAt = :now",
    ConditionExpression: "#users.#sub.isActive = :yes AND (attribute_not_exists(#users.#sub.isDeleted) OR #users.#sub.isDeleted = :no)",
    ExpressionAttributeNames: { "#users": "users", "#sub": ctx.sub },
    ExpressionAttributeValues: marshall({ ":accepted": "accepted", ":now": now, ":yes": true, ":no": false }) }))
  if (member.role === "admin" && tenant?.primaryUserEmail === ctx.email) {
    const plan = tenant.signupPlan
    return plan === "launch" || plan === "professional" ? "/account-and-subscription?upgrade=" + plan : "/data-input"
  }
  return "/data-input"
}
