"use client"

import Link from "next/link";
import {Card, CardContent, CardHeader, CardTitle} from "@/components/ui/card";
import {Settings} from "lucide-react";
import {Badge} from "@/components/ui/badge";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import type React from "react";
import { useEffect, useState } from "react";
import { useProfile } from "@/hooks/use-profile";
import type { AssistantUsagePayload } from "@/lib/forecast-assistant";
import { getSubscriptionAccessState } from "@/lib/subscription-state";
import type { ScenarioRunUsage } from "@/lib/scenario-run-usage";
import type { ForecastUsage } from "@/lib/forecast-usage";

const formatDate = (unixSeconds: number | undefined) => {
    if (!unixSeconds) return "--"
    return new Date(unixSeconds * 1000).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
    })
}

export const AccountDetailsSection = () => {
    const { profile } = useProfile()
    const [usage, setUsage] = useState<AssistantUsagePayload | null>(null)
    const [scenarioUsage, setScenarioUsage] = useState<ScenarioRunUsage | null>(null)
    const [forecastUsage, setForecastUsage] = useState<ForecastUsage | null>(null)
    const [nextBillingDate, setNextBillingDate] = useState<string>("--")
    const [billingStatus, setBillingStatus] = useState<string>("--")
    const [companyName, setCompanyName] = useState("")
    const [companyNameMessage, setCompanyNameMessage] = useState<string | null>(null)
    const [isSavingCompanyName, setIsSavingCompanyName] = useState(false)
    const givenName = typeof profile?.given_name === "string" ? profile.given_name : ""
    const familyName = typeof profile?.family_name === "string" ? profile.family_name : ""
    const name = [givenName, familyName].filter(Boolean).join(" ")
        || (typeof profile?.name === "string" ? profile.name : "--")
    const email = typeof profile?.email === "string" ? profile.email : "--"
    const savedCompanyName = typeof profile?.company_name === "string" ? profile.company_name : ""
    const memberSince = typeof profile?.iat === "number" ? formatDate(profile.iat) : "--"
    const planRaw =
        typeof profile?.tenant_plan === "string"
            ? profile.tenant_plan
            : typeof profile?.["custom:plan"] === "string"
                ? profile["custom:plan"]
                : ""
    const accessState = getSubscriptionAccessState({
        plan: planRaw,
        tenantStatus: profile?.effective_tenant_status ?? profile?.tenant_status,
        subscriptionStatus: profile?.["custom:sub_status"],
    })
    const plan = accessState.plan === "enterprise"
        ? "Enterprise"
        : accessState.plan === "professional"
            ? "Professional"
            : accessState.plan === "launch"
                ? "Launch"
                : "Free"
    const stripeCustomerIdRaw = profile?.["custom:stripe_cus_id"]
    const stripeSubscriptionIdRaw = profile?.["custom:stripe_sub_id"]
    const stripeCustomerId =
        typeof stripeCustomerIdRaw === "string" && stripeCustomerIdRaw !== "unknown" ? stripeCustomerIdRaw : ""
    const stripeSubscriptionId =
        typeof stripeSubscriptionIdRaw === "string" && stripeSubscriptionIdRaw !== "unknown" ? stripeSubscriptionIdRaw : ""
    const {
        billingStatusLabel,
        isOnFreePlan,
        upgradeHref,
    } = accessState

    useEffect(() => {
        setCompanyName(savedCompanyName)
    }, [savedCompanyName])

    const saveCompanyName = async () => {
        const normalizedCompanyName = companyName.trim().replace(/\s+/g, " ")
        if (normalizedCompanyName === savedCompanyName) return

        setIsSavingCompanyName(true)
        setCompanyNameMessage(null)
        try {
            const response = await fetch("/api/account/company-name", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ companyName: normalizedCompanyName }),
            })
            if (!response.ok) {
                const payload = (await response.json().catch(() => null)) as { error?: string } | null
                throw new Error(payload?.error ?? "failed_to_save_company_name")
            }

            setCompanyName(normalizedCompanyName)
            setCompanyNameMessage(normalizedCompanyName ? "Company name saved." : "Company name cleared.")
            window.dispatchEvent(new Event("tenant-profile-updated"))
        } catch {
            setCompanyNameMessage("Unable to save the company name. Please try again.")
        } finally {
            setIsSavingCompanyName(false)
        }
    }

    useEffect(() => {
        const loadUsage = async () => {
            try {
                const [assistantResponse, scenarioResponse, forecastResponse] = await Promise.all([
                    fetch("/api/assistant/usage", { cache: "no-store" }),
                    fetch("/api/forecast/scenario-usage", { cache: "no-store" }),
                    fetch("/api/forecast/usage", { cache: "no-store" }),
                ])
                if (assistantResponse.ok) setUsage((await assistantResponse.json()) as AssistantUsagePayload)
                if (scenarioResponse.ok) setScenarioUsage((await scenarioResponse.json()) as ScenarioRunUsage)
                if (forecastResponse.ok) setForecastUsage((await forecastResponse.json()) as ForecastUsage)
            } catch {
                setUsage(null)
                setScenarioUsage(null)
                setForecastUsage(null)
            }
        }
        void loadUsage()
    }, [])

    useEffect(() => {
        const loadBilling = async () => {
            if (!stripeCustomerId) {
                setNextBillingDate("--")
                setBillingStatus(billingStatusLabel)
                return
            }

            try {
                const params = new URLSearchParams()
                params.set("customerId", stripeCustomerId)
                if (stripeSubscriptionId) params.set("subscriptionId", stripeSubscriptionId)
                const res = await fetch(`/api/billing?${params.toString()}`, { cache: "no-store" })
                if (!res.ok) {
                    setNextBillingDate("--")
                    setBillingStatus(billingStatusLabel)
                    return
                }
                const payload = (await res.json()) as {
                    subscription?: { current_period_end?: number | null; status?: string | null } | null
                }
                const renewsAt = payload?.subscription?.current_period_end
                const status = payload?.subscription?.status
                setNextBillingDate(formatDate(typeof renewsAt === "number" ? renewsAt : undefined))
                setBillingStatus(status ? String(status).replaceAll("_", " ") : billingStatusLabel)
            } catch {
                setNextBillingDate("--")
                setBillingStatus(billingStatusLabel)
            }
        }
        void loadBilling()
    }, [billingStatusLabel, stripeCustomerId, stripeSubscriptionId])

    return (
        <Card className="mb-8 bg-card border-border">
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <Settings className="h-5 w-5" />
                    Account Details
                </CardTitle>
            </CardHeader>
            <CardContent>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div>
                        <h3 className="font-semibold text-card-foreground mb-2">Profile Information</h3>
                        <div className="space-y-2 text-sm">
                            <p>
                                <span className="font-medium">Name:</span> {name}
                            </p>
                            <p>
                                <span className="font-medium">Email:</span> {email}
                            </p>
                            <div className="pt-2">
                                <label htmlFor="company-name" className="block pb-[5px] font-medium">Company name</label>
                                <div className="flex items-center gap-2">
                                    <Input
                                        id="company-name"
                                        value={companyName}
                                        onChange={(event) => setCompanyName(event.target.value)}
                                        onBlur={() => void saveCompanyName()}
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                                event.preventDefault()
                                                void saveCompanyName()
                                            }
                                        }}
                                        maxLength={120}
                                        placeholder="Enter company name"
                                        disabled={isSavingCompanyName}
                                    />
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        onClick={() => void saveCompanyName()}
                                        disabled={isSavingCompanyName || companyName.trim().replace(/\s+/g, " ") === savedCompanyName}
                                    >
                                        {isSavingCompanyName ? "Saving..." : "Save"}
                                    </Button>
                                </div>
                                {companyNameMessage && (
                                    <p className="text-xs text-muted-foreground" role="status">{companyNameMessage}</p>
                                )}
                            </div>
                            <p>
                                <span className="font-medium">Member since:</span> {memberSince}
                            </p>
                        </div>
                    </div>
                    <div>
                        <h3 className="font-semibold text-card-foreground mb-2">Current Plan</h3>
                        <div className="flex items-center gap-2 mb-2">
                            <Badge variant="secondary" className="bg-secondary text-secondary-foreground">
                                {plan}
                            </Badge>
                            <span className="text-sm text-muted-foreground">{billingStatus === "--" ? "—" : billingStatus}</span>
                        </div>
                        <p className="text-sm text-muted-foreground">Next billing: {nextBillingDate}</p>
                        {isOnFreePlan && (
                            <div className="mt-3 rounded-md border border-primary/30 bg-primary/5 p-3">
                                <p className="text-sm text-card-foreground">Your Free plan never expires.</p>
                                <Button asChild size="sm" className="mt-2">
                                    <Link href={upgradeHref}>Compare Paid Plans</Link>
                                </Button>
                            </div>
                        )}
                        {forecastUsage && (
                            <div className="mt-3 text-sm text-muted-foreground">
                                SKU runs ({forecastUsage.monthKey}):{" "}
                                <span className="font-medium text-card-foreground">
                                    {forecastUsage.skuRunsLimit === null
                                        ? `${forecastUsage.skuRunsUsed.toLocaleString()}/Unlimited`
                                        : `${forecastUsage.skuRunsUsed.toLocaleString()}/${forecastUsage.skuRunsLimit.toLocaleString()}`}
                                </span>
                            </div>
                        )}
                        {usage && (
                            <div className="mt-3 space-y-1 text-sm text-muted-foreground">
                                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground/80">Usage this month</p>
                                <p>
                                    Assistant requests ({usage.monthKey}):{" "}
                                    <span className="font-medium text-card-foreground">{usage.requestsUsed}/{usage.requestsLimit}</span>
                                </p>
                                <p>
                                    Assistant tokens:{" "}
                                    <span className="font-medium text-card-foreground">{usage.tokensUsed}/{usage.tokensLimit}</span>
                                </p>
                            </div>
                        )}
                        {scenarioUsage && (
                            <p className="text-sm text-muted-foreground">
                                Scenario runs ({scenarioUsage.monthKey}):{" "}
                                <span className="font-medium text-card-foreground">
                                    {scenarioUsage.limit === null ? `${scenarioUsage.used}/Unlimited` : `${scenarioUsage.used}/${scenarioUsage.limit}`}
                                </span>
                            </p>
                        )}
                    </div>
                </div>
            </CardContent>
        </Card>
    )
}
