import Link from "next/link";
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from "@/components/ui/dialog";
import {ModalStep, planDetails, PlanType} from "@/components/account-and-subscription/plan-details-types";
import {Badge} from "@/components/ui/badge";
import {ArrowRight, Calendar, Check, CreditCard, Lock, Shield, Star} from "lucide-react";
import {Button} from "@/components/ui/button";
import {handleSubscribeTeam} from "@/components/handle-subscriptions/handle-subscribe-team";
import { useState } from "react";

type PlanDetailsModalProps = {
    isModalOpen: boolean,
    setIsModalOpen: React.Dispatch<React.SetStateAction<boolean>>,
    selectedPlan: PlanType | null,
    modalStep: ModalStep,
    handleProceedToPayment: () => void,
    handleCloseModal: () => void,
    handleBackToPlan: () => void,
    customerEmail?: string,
    customerId?: string,
    stripeCustomerId?: string,
    planPrices?: Partial<Record<PlanType, { displayPrice: string; priceId?: string }>>,
}

export const PlanDetailsModal = ({
     isModalOpen,
     setIsModalOpen,
     selectedPlan,
     modalStep,
     handleProceedToPayment,
     handleCloseModal,
     handleBackToPlan,
     customerEmail,
     customerId,
     stripeCustomerId,
     planPrices,
     }: PlanDetailsModalProps) => {
    const livePrice = selectedPlan ? planPrices?.[selectedPlan]?.displayPrice : undefined
    const livePriceId = selectedPlan ? planPrices?.[selectedPlan]?.priceId : undefined
    const normalizedLivePrice = livePrice?.replace(/\.00(?=\/|$)/, "")
    const modalPrice = normalizedLivePrice || (selectedPlan ? `${planDetails[selectedPlan].price}/month` : "")
    const dueTodayPrice = normalizedLivePrice ? normalizedLivePrice.split("/")[0] : selectedPlan ? planDetails[selectedPlan].price : ""
    const [checkoutError, setCheckoutError] = useState<string | null>(null)
    const [isRedirectingToCheckout, setIsRedirectingToCheckout] = useState(false)
    const isEnterprise = selectedPlan === "enterprise"

    const startCheckout = async () => {
        if (!selectedPlan || isRedirectingToCheckout || isEnterprise) return
        setCheckoutError(null)
        setIsRedirectingToCheckout(true)
        try {
            const priceId = livePriceId || planDetails[selectedPlan].priceId
            if (!priceId) {
                throw new Error("Price is not configured for this plan")
            }
            await handleSubscribeTeam({
                priceId,
                customerEmail,
                clientReferenceId: customerId,
                stripeCustomerId,
                metadata: {
                    plan_key: selectedPlan,
                    plan: planDetails[selectedPlan].name,
                    plan_interval: planDetails[selectedPlan].interval,
                    email: customerEmail || "",
                },
            })
        } catch (error) {
            const message = error instanceof Error ? error.message : "checkout_redirect_failed"
            setCheckoutError(`Unable to continue to checkout. ${message}`)
            setIsRedirectingToCheckout(false)
        }
    }

    return (
        <Dialog
            open={isModalOpen}
            onOpenChange={(open) => {
                setIsModalOpen(open)
                if (!open) handleCloseModal()
            }}
        >
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                {selectedPlan && (
                    <>
                        {modalStep === "plan-details" && (
                            <>
                                <DialogHeader>
                                    <DialogTitle className="flex items-center gap-2 text-2xl">
                                        {planDetails[selectedPlan].icon}
                                        {planDetails[selectedPlan].name} Plan
                                        {planDetails[selectedPlan].popular && (
                                            <Badge className="bg-primary text-primary-foreground ml-2">
                                                <Star className="h-3 w-3 mr-1" />
                                                Popular
                                            </Badge>
                                        )}
                                    </DialogTitle>
                                    <DialogDescription className="text-lg">{planDetails[selectedPlan].description}</DialogDescription>
                                </DialogHeader>

                                <div className="space-y-6">
                                    <div className="flex items-center justify-between p-4 bg-muted rounded-lg">
                                        <div>
                                            <h3 className="font-semibold text-lg">Monthly Price</h3>
                                            <p className="text-muted-foreground">Billed monthly, cancel anytime</p>
                                        </div>
                                        <div className="text-3xl font-bold text-primary">
                                            {modalPrice}
                                        </div>
                                    </div>
                                    <div>
                                        <h3 className="font-semibold mb-4 flex items-center gap-2">
                                            <Check className="h-5 w-5 text-primary" />
                                            What&apos;s included
                                        </h3>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                            {planDetails[selectedPlan].features.map((feature, index) => (
                                                <div key={index} className="flex items-center gap-2">
                                                    <Check className="h-4 w-4 text-primary flex-shrink-0" />
                                                    <span className="text-sm">{feature}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                        <div className="flex items-center gap-3 p-3 bg-muted/50 rounded-lg">
                                            <Shield className="h-5 w-5 text-primary" />
                                            <div>
                                                <p className="font-medium text-sm">Secure & Reliable</p>
                                                <p className="text-xs text-muted-foreground">99.9% uptime SLA</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3 p-3 bg-muted/50 rounded-lg">
                                            <Calendar className="h-5 w-5 text-primary" />
                                            <div>
                                                <p className="font-medium text-sm">Monthly Billing</p>
                                                <p className="text-xs text-muted-foreground">Cancel anytime</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3 p-3 bg-muted/50 rounded-lg">
                                            <CreditCard className="h-5 w-5 text-primary" />
                                            <div>
                                                <p className="font-medium text-sm">Easy Billing</p>
                                                <p className="text-xs text-muted-foreground">Cancel anytime</p>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex gap-3 pt-4">
                                        <Button className="flex-1" onClick={handleProceedToPayment}>
                                            Continue to Payment
                                            <ArrowRight className="h-4 w-4 ml-2" />
                                        </Button>
                                        <Button variant="outline" onClick={handleCloseModal}>
                                            Maybe Later
                                        </Button>
                                    </div>

                                    <p className="text-xs text-muted-foreground text-center">
                                        You can upgrade, downgrade, or cancel your subscription at any time from your account settings.
                                    </p>
                                </div>
                            </>
                        )}
                        {modalStep === "payment" && (
                            <>
                                <DialogHeader>
                                    <DialogTitle className="flex items-center gap-2 text-2xl">
                                        <CreditCard className="h-6 w-6" />
                                        Complete Your Subscription
                                    </DialogTitle>
                                    <DialogDescription>
                                        Secure payment powered by Stripe.
                                    </DialogDescription>
                                </DialogHeader>

                                <div className="space-y-6">
                                    {/* Order Summary */}
                                    <div className="p-4 bg-muted rounded-lg">
                                        <h3 className="font-semibold mb-3">Order Summary</h3>
                                        <div className="flex items-center justify-between mb-2">
                                            <span className="flex items-center gap-2">
                          {planDetails[selectedPlan].icon}
                            {planDetails[selectedPlan].name} Plan
                        </span>
                                            <span className="font-semibold">{modalPrice}</span>
                                        </div>
                                        <div className="flex items-center justify-between font-semibold">
                                            <span>Due today</span>
                                            <span>{dueTodayPrice}</span>
                                        </div>
                                        <p className="text-xs text-muted-foreground mt-2">
                                            Billing starts immediately after checkout. Cancel anytime from your account settings.
                                        </p>
                                    </div>
                                    <div className="p-6 border border-border rounded-lg text-center">
                                        <div className="w-12 h-12 bg-black rounded-full flex items-center justify-center mx-auto mb-4">
                                            <CreditCard className="h-5 w-5 text-white" />
                                        </div>
                                        <h3 className="font-semibold mb-2">Pay with Card</h3>
                                        <p className="text-sm text-muted-foreground">
                                            You&apos;ll be redirected to Stripe Checkout to securely enter your card details.
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-2 p-3 bg-green-50 border border-green-200 rounded-lg">
                                        <Lock className="h-4 w-4 text-green-600" />
                                        <span className="text-sm text-green-800">Your payment information is encrypted and secure</span>
                                    </div>
                                    <div className="flex gap-3 pt-4">
                                        <Button variant="outline" onClick={handleBackToPlan} className="flex-1 bg-transparent">
                                            Choose Different Plan
                                        </Button>
                                        {isEnterprise ? (
                                            <Button asChild className="flex-1">
                                                <a href="mailto:info@arkforecasting.com.au?subject=Enterprise%20Plan%20Inquiry">Contact Sales</a>
                                            </Button>
                                        ) : (
                                            <Button
                                                className="flex-1"
                                                onClick={startCheckout}
                                                disabled={isRedirectingToCheckout}
                                            >
                                                {isRedirectingToCheckout ? "Redirecting..." : "Proceed to Payment"}
                                            </Button>
                                        )}
                                    </div>
                                    {checkoutError && (
                                        <p className="text-xs text-destructive text-center">
                                            {checkoutError}
                                        </p>
                                    )}
                                    <p className="text-xs text-muted-foreground text-center">
                                        By continuing, you agree to our{" "}
                                        <Link href="/terms" className="underline underline-offset-4">
                                            Terms of Service
                                        </Link>{" "}
                                        and{" "}
                                        <Link href="/privacy" className="underline underline-offset-4">
                                            Privacy Policy
                                        </Link>
                                        . You can cancel your subscription at any time.
                                    </p>
                                </div>
                            </>
                        )}
                    </>
                )}
            </DialogContent>
        </Dialog>
    )
}
