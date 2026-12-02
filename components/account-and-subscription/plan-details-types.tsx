import {Gift, Rocket, Star, Zap} from "lucide-react";
import type React from "react";

export type PlanType = "free" | "launch" | "professional" | "enterprise"

export type ModalStep = "plan-details" | "payment"

type PlanDetailsTypes = {
    name: string
    price: string
    priceId?: string
    interval: string
    description: string
    features: string[]
    icon?: React.ReactNode
    popular?: boolean
}

export const planDetails: Record<PlanType, PlanDetailsTypes> = {
    free: {
        name: "Free",
        price: "A$0",
        interval: "month",
        description: "Perfect for getting started",
        features: [
            "Full-accuracy forecasting models",
            "100 SKU runs per month",
            "Forecast accuracy tracking",
            "2-month run history",
            "CSV import/export",
            "Community support",
            "Single store",
            "2 user seats",
        ],
        icon: <Gift className="h-5 w-5" />,
    },
    launch: {
        name: "Launch",
        price: "A$139",
        priceId: process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_LAUNCH || "",
        interval: "month",
        description: "Everything on Free tier, plus",
        features: [
            "2,500 SKU runs per month for weekly planning",
            "5 user seats",
            "2-year run history",
            "Xero and MYOB file imports",
            "Up to 3 stores",
            "Email support",
        ],
        icon: <Rocket className="h-5 w-5" />,
    },
    professional: {
        name: "Professional",
        price: "A$379",
        priceId: process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_PROFESSIONAL || "",
        interval: "month",
        description: "Ideal for SMB",
        features: [
            "10,000 SKU runs per month for weekly planning",
            "15 user seats",
            "5-year run history",
            "Xero and MYOB file imports",
            "Up to 6 stores",
            "Priority support",
        ],
        icon: <Star className="h-5 w-5" />,
        popular: true,
    },
    enterprise: {
        name: "Enterprise",
        price: "Custom",
        interval: "month",
        description: "For scale and custom requirements",
        features: [
            "Unlimited SKU runs",
            "Unlimited store locations",
            "Advanced dashboards",
            "Dedicated support",
            "Multi-channel forecasting",
            "Unlimited run history",
        ],
        icon: <Zap className="h-5 w-5 text-accent" />,
    },
}
