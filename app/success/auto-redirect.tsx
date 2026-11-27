"use client"

import { useCallback, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"

export function AutoRedirect({ sessionId, delayMs = 1500 }: { sessionId: string; delayMs?: number }) {
  const router = useRouter()
  const [state, setState] = useState<"syncing" | "complete" | "error">("syncing")
  const [error, setError] = useState("")

  const reconcile = useCallback(async () => {
    setState("syncing")
    setError("")
    try {
      const response = await fetch("/api/billing/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
        cache: "no-store",
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || `billing_sync_${response.status}`)
      window.dispatchEvent(new Event("tenant-profile-updated"))
      setState("complete")
      window.setTimeout(() => router.replace("/overview?subscription=activated"), delayMs)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "billing_reconciliation_failed")
      setState("error")
    }
  }, [delayMs, router, sessionId])

  useEffect(() => {
    void reconcile()
  }, [reconcile])

  if (state === "error") {
    return (
      <div className="mt-8 space-y-3" role="alert">
        <p className="text-sm text-amber-300">
          Your payment succeeded, but account activation is still pending. You will not be charged again.
        </p>
        <Button type="button" variant="secondary" onClick={() => void reconcile()}>
          Retry activation
        </Button>
        <p className="text-xs text-white/60">Reference: {error}</p>
      </div>
    )
  }

  return (
    <p className="mt-8 text-sm text-white/70" aria-live="polite">
      {state === "complete" ? "Subscription activated. Redirecting to overview..." : "Payment received. Activating your subscription..."}
    </p>
  )
}
