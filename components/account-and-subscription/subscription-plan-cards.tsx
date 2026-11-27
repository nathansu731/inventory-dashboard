import {Card, CardContent, CardDescription, CardHeader, CardTitle} from "@/components/ui/card"
import {Check} from "lucide-react"
import {Button} from "@/components/ui/button"
import {Badge} from "@/components/ui/badge"
import {planDetails, type PlanType} from "@/components/account-and-subscription/plan-details-types"

type SubscriptionPlanCardsProps = {
  handlePlanClick: (plan: PlanType) => void
  currentPlan?: PlanType
  isReadOnly?: boolean
  planPrices?: Partial<Record<PlanType, { displayPrice: string }>>
}

const planOrder: PlanType[] = ["free", "launch", "professional", "enterprise"]

const displayPlanPrice = (plan: PlanType, planPrices?: Partial<Record<PlanType, { displayPrice: string }>>) => {
  if (plan === "free") return { amount: "A$0", period: null }
  if (plan === "enterprise") return { amount: "Custom", period: null }
  const livePrice = planPrices?.[plan]?.displayPrice
  const amount = livePrice?.split("/")[0]?.replace(/\.00$/, "") || (plan === "launch" ? "A$139" : "A$379")
  return { amount, period: "/month" }
}

export const SubscriptionPlanCards = ({
  handlePlanClick,
  currentPlan,
  isReadOnly = false,
  planPrices,
}: SubscriptionPlanCardsProps) => {
  const hasPaidPlan = currentPlan !== undefined && currentPlan !== "free"

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">
      {planOrder.map((plan) => {
        const details = planDetails[plan]
        const displayedPrice = displayPlanPrice(plan, planPrices)
        const isCurrent = currentPlan === plan
        const freeDowngradeManagedInBilling = plan === "free" && hasPaidPlan
        const disabled = isCurrent || isReadOnly || freeDowngradeManagedInBilling
        const buttonLabel = isCurrent
          ? "Current Plan"
          : isReadOnly
            ? "Read Only"
            : freeDowngradeManagedInBilling
              ? "Manage in Billing"
              : plan === "enterprise"
                ? "Contact Sales"
                : `Choose ${details.name}`

        return (
          <Card
            key={plan}
            className={`relative flex h-full flex-col bg-card transition-shadow hover:shadow-lg ${isCurrent ? "border-primary" : "border-border"} ${disabled ? "cursor-default" : "cursor-pointer"}`}
            onClick={() => {
              if (!disabled) handlePlanClick(plan)
            }}
          >
            {details.popular && (
              <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                <Badge className="bg-primary text-primary-foreground">Most Popular</Badge>
              </div>
            )}
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <CardTitle className="flex items-center gap-2 text-xl">
                  {details.icon}
                  {details.name}
                </CardTitle>
                {isCurrent && <Badge variant="secondary">Current</Badge>}
              </div>
              <div className="flex items-baseline">
                <span className="text-2xl font-bold">{displayedPrice.amount}</span>
                {displayedPrice.period && (
                  <span className="ml-1 text-sm font-normal text-muted-foreground">{displayedPrice.period}</span>
                )}
              </div>
              <CardDescription>{details.description}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col">
              <ul className="mb-6 space-y-3">
                {details.features.map((feature) => (
                  <li key={feature} className="flex items-start gap-2">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <span className="text-sm">{feature}</span>
                  </li>
                ))}
              </ul>
              <Button variant={details.popular ? "default" : "outline"} className="mt-auto w-full" disabled={disabled}>
                {buttonLabel}
              </Button>
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}
