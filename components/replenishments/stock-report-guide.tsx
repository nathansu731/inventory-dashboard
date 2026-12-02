"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { stockReportLabels, type StockReportProvider } from "@/lib/stock-report-guide"

const reports = {
  xero: {
    open: "In Xero, open Reporting → All reports and search for Inventory Item List.",
    values: "Use the item code and quantity on hand for each tracked item. For untracked items, enter a physical count.",
    url: "https://central.xero.com/0/article/Inventory-Item-List-report-New",
  },
  myob_business: {
    open: "In MYOB Business, open Reporting → Reports → Inventory → Stock on hand. Choose Export → Excel.",
    values: "Use the item number and the On hand column. Available and Committed to customer measure different quantities.",
    url: "https://www.myob.com/au/support/myob-business/reporting/inventory-reports?productview=Browser",
  },
  myob_accountright: {
    open: "In AccountRight desktop, open Reports → Inventory → Items Register Summary. Select your items and report date.",
    values: "Use the item number and On Hand balance for that date. Export the report to a spreadsheet or enter the figures directly.",
    url: "https://www.myob.com/au/support/myob-business/reporting/inventory-reports?productview=Desktop",
  },
}
const seenDuringVisit = new Set<string>()

export function StockReportGuide({ runId, provider, autoOpen, onEnter, onUpload }: {
  runId: string
  provider: StockReportProvider | null
  autoOpen: boolean
  onEnter: () => void
  onUpload?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState<StockReportProvider | null>(null)
  const selected = choice || provider || "xero"
  const report = reports[selected]
  useEffect(() => {
    if (!autoOpen || !runId || !provider) return
    const key = "ark.stock-report.seen." + runId
    if (seenDuringVisit.has(key)) return
    try {
      if (localStorage.getItem(key)) return
      localStorage.setItem(key, "1")
    } catch { /* Still show once during this visit. */ }
    seenDuringVisit.add(key)
    setOpen(true)
  }, [autoOpen, provider, runId])

  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button variant="outline" size="sm">Stock report guide</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Add stock on hand to your forecast</DialogTitle>
        <DialogDescription>Sales tell ARK how fast items move. A dated stock count helps it work out what to reorder.</DialogDescription>
      </DialogHeader>
      <label className="grid gap-1.5 text-sm font-medium">Accounting system
        <select className="h-10 rounded-md border bg-background px-3" value={selected} onChange={e => setChoice(e.target.value as StockReportProvider)}>
          {Object.entries(stockReportLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>{report.open}</li>
        <li>{report.values}</li>
        <li>Match each SKU to its forecast store. If the report combines stores, enter a separate count at each location.</li>
      </ol>
      <a className="inline-flex items-center gap-1 text-sm underline" href={report.url} target="_blank" rel="noreferrer">
        Open {stockReportLabels[selected]} report instructions <ExternalLink className="size-3.5" />
      </a>
      <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
        <p className="font-medium">Uploading a complete stock list?</p>
        <p>Save a CSV with headers <code>sku,store,on_hand,as_of_date</code>. Keep item codes as text and use the report date in YYYY-MM-DD format. Uploading replaces the workspace stock list.</p>
      </div>
      <DialogFooter>
        {onUpload
          ? <Button variant="outline" onClick={() => { setOpen(false); onUpload() }}>Upload stock CSV</Button>
          : <Button variant="outline" asChild><Link href={"/data-input?tab=inventory-snapshot&runId=" + encodeURIComponent(runId)}>Upload stock CSV</Link></Button>}
        <Button onClick={() => { setOpen(false); onEnter() }}>Enter stock counts</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
