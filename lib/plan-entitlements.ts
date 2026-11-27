export type PlanKey = "free" | "launch" | "professional" | "enterprise"

export type PlanEntitlements = {
  seatLimit: number | null
  storeLimit: number | null
  reportHistoryDays: number | null
}

const PLAN_ENTITLEMENTS: Record<PlanKey, PlanEntitlements> = {
  free: { seatLimit: 2, storeLimit: 1, reportHistoryDays: 2 * 31 },
  launch: { seatLimit: 5, storeLimit: 3, reportHistoryDays: 2 * 365 },
  professional: { seatLimit: 15, storeLimit: 6, reportHistoryDays: 5 * 365 },
  enterprise: { seatLimit: null, storeLimit: null, reportHistoryDays: null },
}

export const normalizePlanKey = (value: unknown): PlanKey => {
  const plan = String(value || "").trim().toLowerCase()
  if (plan === "enterprise") return "enterprise"
  if (plan === "professional" || plan === "core" || plan === "pro") return "professional"
  if (plan === "launch") return "launch"
  return "free"
}

export const getPlanEntitlements = (plan: PlanKey) => PLAN_ENTITLEMENTS[plan]

export const reportHistoryCutoff = (plan: PlanKey, now = new Date()): Date | null => {
  const days = PLAN_ENTITLEMENTS[plan].reportHistoryDays
  if (days === null || days === 0) return null
  return new Date(now.getTime() - days * 86400000)
}

export const isWithinReportHistory = (createdAt: unknown, plan: PlanKey, now = new Date()) => {
  const days = PLAN_ENTITLEMENTS[plan].reportHistoryDays
  if (days === null) return true
  if (days === 0) return false
  const createdAtMs = Date.parse(typeof createdAt === "string" ? createdAt : "")
  return Number.isFinite(createdAtMs) && createdAtMs >= now.getTime() - days * 86400000
}
