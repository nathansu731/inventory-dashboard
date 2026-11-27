export type SubscriptionPlan = "free" | "launch" | "professional" | "enterprise"

export type SubscriptionAccessState = {
  plan: SubscriptionPlan
  tenantStatus: string
  subscriptionStatus: string
  effectiveStatus: string
  isOnFreePlan: boolean
  accessRestricted: boolean
  billingStatusLabel: string
  upgradeHref: string
}

const LEGACY_TRIAL_STATUSES = new Set(["trialing", "trial_expired"])

export const normalizePlan = (value: unknown): SubscriptionPlan => {
  const plan = String(value || "").toLowerCase().trim()
  if (plan === "enterprise") return "enterprise"
  if (plan === "professional" || plan === "core" || plan === "pro") return "professional"
  if (plan === "launch") return "launch"
  return "free"
}

const toTitleCase = (value: string) =>
  value
    .split("_")
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(" ")

export const getSubscriptionAccessState = ({
  plan,
  tenantStatus,
  subscriptionStatus,
}: {
  plan?: unknown
  tenantStatus?: unknown
  subscriptionStatus?: unknown
}): SubscriptionAccessState => {
  const normalizedTenantStatus = typeof tenantStatus === "string" ? tenantStatus.trim().toLowerCase() : ""
  const normalizedSubscriptionStatus =
    typeof subscriptionStatus === "string" ? subscriptionStatus.trim().toLowerCase() : ""
  const isLegacyFreeAccount =
    LEGACY_TRIAL_STATUSES.has(normalizedTenantStatus) || LEGACY_TRIAL_STATUSES.has(normalizedSubscriptionStatus)
  const isCanceledSubscription =
    normalizedTenantStatus === "canceled" || normalizedSubscriptionStatus === "canceled"
  const normalizedPlan = isLegacyFreeAccount || isCanceledSubscription ? "free" : normalizePlan(plan)
  const isOnFreePlan = normalizedPlan === "free"
  const effectiveStatus = isOnFreePlan
    ? "active"
    : normalizedTenantStatus || normalizedSubscriptionStatus || "active"
  const accessRestricted = !isOnFreePlan && effectiveStatus === "inactive"

  return {
    plan: normalizedPlan,
    tenantStatus: normalizedTenantStatus,
    subscriptionStatus: normalizedSubscriptionStatus,
    effectiveStatus,
    isOnFreePlan,
    accessRestricted,
    billingStatusLabel: isOnFreePlan ? "Free plan" : toTitleCase(effectiveStatus),
    upgradeHref:
      normalizedPlan === "free"
        ? "/account-and-subscription?upgrade=launch&step=plan-details"
        : normalizedPlan === "launch"
          ? "/account-and-subscription?upgrade=professional&step=plan-details"
          : "/account-and-subscription?upgrade=enterprise&step=plan-details",
  }
}
