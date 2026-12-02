import Link from "next/link"
import { ArrowRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import type { ReplenishmentRow } from "@/lib/replenishments"

export type OverviewInsightDetail = {
  series: { sku: string; store: string; sourceRunId?: string | null }
  stock?: ReplenishmentRow
  forecast?: { avgError: number | null; avgBias: number | null }
}

export function OverviewInsightDetails({ title, detail }: { title: string; detail: OverviewInsightDetail }) {
  const { series: { sku, store, sourceRunId }, stock, forecast } = detail
  const stockParams = new URLSearchParams({ q: sku, store })
  const forecastParams = new URLSearchParams({ sku, store })
  if (sourceRunId) {
    stockParams.set("runId", sourceRunId)
    forecastParams.set("runId", sourceRunId)
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">View details<span className="sr-only"> for {sku} at {store}</span></Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{sku} · {store}</DialogDescription>
        </DialogHeader>
        {stock && <div className="space-y-3">
          <p className="text-sm">{stock.reason}</p>
          <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3 text-sm">
            <div><dt className="text-muted-foreground">On hand</dt>
              <dd className="font-medium">{stock.onHandSource === "unknown" ? "Unavailable" : `${stock.estimatedOnHand.toLocaleString()} units`}
                {stock.onHandSource === "estimated" && " (estimated)"}</dd>
              {stock.inventoryAsOf && <dd className="text-xs text-muted-foreground">Counted {stock.inventoryAsOf}</dd>}
            </div>
            <div><dt className="text-muted-foreground">Days of cover</dt><dd className="font-medium">{stock.daysOfCover ?? "Unavailable"}</dd></div>
            <div><dt className="text-muted-foreground">Suggested reorder</dt>
              <dd className="font-medium">{stock.recommendedReorderQty === null ? "Awaiting inputs" : `${stock.recommendedReorderQty.toLocaleString()} units`}</dd></div>
            <div><dt className="text-muted-foreground">Reorder by</dt><dd className="font-medium">{stock.reorderByDate ?? "—"}</dd></div>
          </dl>
        </div>}
        {forecast && <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3 text-sm">
          <div><dt className="text-muted-foreground">Average forecast error</dt>
            <dd className="font-medium">{forecast.avgError === null ? "Unavailable" : `${forecast.avgError.toFixed(1)}%`}</dd></div>
          <div><dt className="text-muted-foreground">Forecast bias</dt>
            <dd className="font-medium">{forecast.avgBias === null ? "Unavailable" : `${forecast.avgBias > 0 ? "+" : ""}${forecast.avgBias.toFixed(1)}%`}</dd></div>
        </dl>}
        <DialogFooter className="flex-wrap">
          {stock && <Button asChild size="sm"><Link prefetch={false} href={sourceRunId ? `/replenishments?${stockParams}` : "/replenishments"}>
            {sourceRunId ? "Review replenishment" : "Browse replenishments"} <ArrowRight aria-hidden="true" />
          </Link></Button>}
          {forecast && <Button asChild size="sm" variant={stock ? "outline" : "default"}>
            <Link prefetch={false} href={sourceRunId ? `/forecasts/forecast-navigator?${forecastParams}` : "/forecasts/forecast-navigator"}>
              {sourceRunId ? "Review forecast" : "Browse forecasts"} <ArrowRight aria-hidden="true" />
            </Link>
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
