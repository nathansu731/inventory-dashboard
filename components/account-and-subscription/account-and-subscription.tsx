"use client"

import type React from "react"
import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useProfile } from "@/hooks/use-profile"
import {ModalStep, PlanType} from "@/components/account-and-subscription/plan-details-types";
import {AccountDetailsSection} from "@/components/account-and-subscription/account-details-section";
import {SubscriptionPlanCards} from "@/components/account-and-subscription/subscription-plan-cards";
import {PlanDetailsModal} from "@/components/account-and-subscription/plan-details-modal";
import { getSubscriptionAccessState } from "@/lib/subscription-state";
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

type AccountAndSubscriptionProps = {
    initialUpgradePlan?: string
    initialStep?: string
    initialReason?: string
}

type PlanPriceInfo = {
    displayPrice: string
    priceId?: string
}

export const AccountAndSubscription = ({ initialUpgradePlan, initialStep, initialReason }: AccountAndSubscriptionProps) => {
    const router = useRouter()
    const { profile } = useProfile()
    const customerEmail = typeof profile?.email === "string" ? profile.email : undefined
    const customerId = typeof profile?.sub === "string" ? profile.sub : undefined
    const stripeCustomerIdRaw = profile?.["custom:stripe_cus_id"]
    const stripeSubscriptionIdRaw = profile?.["custom:stripe_sub_id"]
    const stripeCustomerId =
        typeof stripeCustomerIdRaw === "string" && stripeCustomerIdRaw !== "unknown" ? stripeCustomerIdRaw : undefined
    const stripeSubscriptionId =
        typeof stripeSubscriptionIdRaw === "string" && stripeSubscriptionIdRaw !== "unknown" ? stripeSubscriptionIdRaw : undefined
    const currentPlanRaw =
        typeof profile?.tenant_plan === "string"
            ? profile.tenant_plan
            : typeof profile?.["custom:plan"] === "string"
                ? profile["custom:plan"]
                : undefined
    const accessState = getSubscriptionAccessState({
        plan: currentPlanRaw,
        tenantStatus: profile?.effective_tenant_status ?? profile?.tenant_status,
        subscriptionStatus: profile?.["custom:sub_status"],
    })
    const normalizedCurrentPlan = accessState.plan
    const currentPlan =
        normalizedCurrentPlan &&
        (["free", "launch", "professional", "enterprise"] as const).includes(
            normalizedCurrentPlan as PlanType
        )
            ? (normalizedCurrentPlan as PlanType)
            : undefined
    const [selectedPlan, setSelectedPlan] = useState<PlanType | null>(null)
    const [isModalOpen, setIsModalOpen] = useState(false)
    const [modalStep, setModalStep] = useState<ModalStep>("plan-details")
    const [planPrices, setPlanPrices] = useState<Partial<Record<PlanType, PlanPriceInfo>>>({})
    const [isOpeningBillingPortal, setIsOpeningBillingPortal] = useState(false)
    const [billingPortalError, setBillingPortalError] = useState<string | null>(null)
    const lastAppliedInitialRouteStateKey = useRef<string | null>(null)
    const role = typeof profile?.app_role === "string" ? profile.app_role : "admin"
    const isReadOnly = role === "manager"
    const initialPlanFromRoute = initialUpgradePlan?.toLowerCase()
    const initialModalStateKey = `${initialReason ?? ""}|${initialPlanFromRoute ?? ""}|${initialStep ?? ""}`

    const handlePlanClick = (plan: PlanType) => {
        if (isReadOnly) return
        setSelectedPlan(plan)
        setModalStep("plan-details")
        setIsModalOpen(true)
    }

    const handleCloseModal = () => {
        setIsModalOpen(false)
        setSelectedPlan(null)
        setModalStep("plan-details")
        lastAppliedInitialRouteStateKey.current = null
        router.replace("/account-and-subscription", { scroll: false })
    }

    const handleProceedToPayment = () => {
        setModalStep("payment")
    }

    const handleBackToPlan = () => {
        handleCloseModal()
    }

    const openBillingPortal = async () => {
        if (!stripeCustomerId || isOpeningBillingPortal || isReadOnly) return
        setIsOpeningBillingPortal(true)
        setBillingPortalError(null)
        try {
            const response = await fetch("/api/billing/portal", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    customerId: stripeCustomerId,
                    subscriptionId: stripeSubscriptionId,
                    returnUrl: `${window.location.origin}/account-and-subscription`,
                }),
            })
            const payload = (await response.json()) as { url?: string; error?: string }
            if (!response.ok || !payload.url) {
                throw new Error(payload.error || `portal_error_${response.status}`)
            }
            window.location.assign(payload.url)
        } catch {
            setBillingPortalError("Unable to open subscription management. Please try again or contact support.")
            setIsOpeningBillingPortal(false)
        }
    }

    useEffect(() => {
        if (lastAppliedInitialRouteStateKey.current === initialModalStateKey) return
        lastAppliedInitialRouteStateKey.current = initialModalStateKey
        if (isReadOnly) return
        const mapped = initialPlanFromRoute === "core" ? "professional" : initialPlanFromRoute
        if (mapped === "free" || mapped === "launch" || mapped === "professional" || mapped === "enterprise") {
            const upgradePlan = mapped as PlanType
            setSelectedPlan(upgradePlan)
            setModalStep(initialStep === "payment" ? "payment" : "plan-details")
            setIsModalOpen(true)
        }
    }, [initialModalStateKey, initialPlanFromRoute, initialStep, isReadOnly])

    useEffect(() => {
        const loadPlanPrices = async () => {
            try {
                const res = await fetch("/api/subscription-plans", { cache: "no-store" })
                if (!res.ok) return
                const payload = (await res.json()) as {
                    plans?: Partial<Record<PlanType, PlanPriceInfo>>
                }
                if (payload?.plans) {
                    setPlanPrices(payload.plans)
                }
            } catch {
                setPlanPrices({})
            }
        }
        void loadPlanPrices()
    }, [])

    return (
        <div className="min-h-screen bg-background">
            <div className="container max-w-[2000px] mx-auto p-5 min-w-0 space-y-5">
                <div>
                    <h1 className="text-3xl font-bold text-foreground">Account and Subscription</h1>
                    <p className="text-muted-foreground mt-1">Manage your account details and subscription plan.</p>
                </div>
                <AccountDetailsSection/>
                <div>
                    <h2 className="text-2xl font-bold text-foreground mb-2">Choose Your Plan</h2>
                    <p className="text-muted-foreground mb-6">Select the perfect plan for your needs.</p>
                    {isReadOnly && (
                        <p className="text-sm text-muted-foreground mb-4">
                            Managers have read-only access for billing and subscription changes.
                        </p>
                    )}
                </div>
                <SubscriptionPlanCards
                    handlePlanClick={handlePlanClick}
                    currentPlan={currentPlan}
                    isReadOnly={isReadOnly}
                    planPrices={planPrices}
                />
                {currentPlan && currentPlan !== "free" && (
                    <Card className="border-border bg-card">
                        <CardHeader>
                            <CardTitle className="text-xl">Cancel Plan</CardTitle>
                        </CardHeader>
                        <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                            <div>
                                <p className="text-sm text-card-foreground">
                                    {currentPlan === "enterprise"
                                        ? "Enterprise subscriptions are managed with our support team."
                                        : "Manage cancellation and your subscription end date securely"}
                                </p>
                                {billingPortalError && (
                                    <p className="mt-2 text-sm text-destructive" role="alert">{billingPortalError}</p>
                                )}
                            </div>
                            {currentPlan === "enterprise" ? (
                                <Button asChild variant="outline">
                                    <a href="mailto:info@arkforecasting.com.au?subject=Enterprise%20Subscription%20Support">Contact Support</a>
                                </Button>
                            ) : (
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => void openBillingPortal()}
                                    disabled={!stripeCustomerId || isOpeningBillingPortal || isReadOnly}
                                >
                                    {isOpeningBillingPortal ? "Opening..." : "Cancel subscription"}
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                )}
                <div className="text-center">
                    <p className="text-sm text-muted-foreground">
                        {currentPlan === "free" && "Free never expires. "}
                        Paid plans are billed monthly and can be cancelled anytime. Questions?
                        <a href="mailto:info@arkforecasting.com.au" className="text-primary hover:underline ml-1">
                            Contact support
                        </a>
                    </p>
                </div>
            </div>
            <PlanDetailsModal
                isModalOpen={isModalOpen}
                setIsModalOpen={setIsModalOpen}
                selectedPlan={selectedPlan}
                modalStep={modalStep}
                handleProceedToPayment={handleProceedToPayment}
                handleCloseModal={handleCloseModal}
                handleBackToPlan={handleBackToPlan}
                customerEmail={customerEmail}
                customerId={customerId}
                stripeCustomerId={stripeCustomerId}
                planPrices={planPrices}
            />
        </div>
    )
}
