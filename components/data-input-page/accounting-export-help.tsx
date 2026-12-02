"use client"

import { useEffect, useState } from "react"
import { CheckCircle2, ChevronDown, FileSpreadsheet, TriangleAlert } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import type { AccountingExportOptions } from "@/lib/accounting-exports"
import type { AccountingExportImport } from "@/components/data-input-page/use-data-input-controller"

const GUIDE_SEEN_KEY = "ark.accountingExportGuideSeen"
const NO_STORE = "__none__"
// Same treatment the page uses when it points the user at a section.
export const NEEDS_ATTENTION_CLASS = "ring-2 ring-amber-400 bg-amber-50/40 dark:bg-amber-950/20 rounded-md"

const formatIsoDate = (value: string | null) => {
  if (!value) return ""
  const [year, month, day] = value.split("-")
  return `${day}/${month}/${year}`
}

const plural = (count: number, word: string) => `${count.toLocaleString("en-AU")} ${word}${count === 1 ? "" : "s"}`

/** How-to-export steps. Starts collapsed. Highlight the instructions on a first visit until they are dismissed or a file is selected. */
export const AccountingExportGuide = ({ hasUpload }: { hasUpload: boolean }) => {
  const [open, setOpen] = useState(false)
  const [isNew, setIsNew] = useState(false)

  useEffect(() => {
    try {
      if (window.localStorage.getItem(GUIDE_SEEN_KEY)) return
      if (hasUpload) {
        window.localStorage.setItem(GUIDE_SEEN_KEY, "1")
        return
      }
      setIsNew(true)
    } catch {
      // Storage can be unavailable (private windows, blocked site data); the guide still works closed.
    }
    // Runs once on mount; later uploads are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const markSeen = () => {
    setIsNew(false)
    try {
      window.localStorage.setItem(GUIDE_SEEN_KEY, "1")
    } catch {
      // The guide remains usable when the browser cannot save its first-visit indicator.
    }
  }

  useEffect(() => {
    if (!hasUpload) return
    setOpen(false)
    if (isNew) markSeen()
    // Only react to a new upload, not to the first-visit flag changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUpload])

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next && isNew) markSeen()
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={handleOpenChange}
      className={`rounded-lg border ${isNew ? "border-primary/50 bg-primary/5" : "border-border"}`}
    >
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-medium">
        <span className="flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-primary" />
          Use Xero or MYOB? Upload their sales export directly
          {isNew && <Badge className="ml-1">New</Badge>}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 border-t border-border px-4 py-3 text-sm">
        <p className="text-muted-foreground">
          ARK converts the export into daily sales per item for you. Only sales lines that use an inventory item code are
          forecast, unless you choose to use descriptions instead. Upload the files as downloaded: opening and re-saving them in
          Excel can change dates and item codes.
        </p>
        <div className="space-y-1">
          <p className="font-medium">Xero</p>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Go to Business &gt; Invoices.</li>
            <li>On the Paid tab, search by date to cover up to the last 2 years, then select Export.</li>
            <li>Repeat on the Awaiting Payment tab.</li>
            <li>Upload all the Invoices.csv files together. Invoices that appear in more than one file are counted once.</li>
          </ol>
        </div>
        <div className="space-y-1">
          <p className="font-medium">MYOB AccountRight</p>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>Go to File &gt; Import/Export Assistant &gt; Export data.</li>
            <li>Choose Sales, then Item Sales. Select All Invoices and a date range of up to 2 years.</li>
            <li>Keep the header row option ticked, add all fields, then export the .txt file.</li>
            <li>Upload the .txt file.</li>
          </ol>
          <p className="text-xs text-muted-foreground">
            MYOB Business in a browser has no item sales export. Export its Sales [Item Detail] report to Excel, save it as a CSV
            with date, sku and quantity columns, and upload that instead.
          </p>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

type AccountingExportSummaryProps = {
  summary: AccountingExportImport
  onOptionsChange: (changes: AccountingExportOptions) => void
}

export const AccountingExportSummary = ({ summary, onOptionsChange }: AccountingExportSummaryProps) => {
  const { stats, warnings, originalFileNames, storeOptions, storeField, useDescriptionWhenNoItemCode } = summary
  const leftOut = [
    stats.skippedNoItemCode > 0 ? `${plural(stats.skippedNoItemCode, "line")} without an item code` : "",
    stats.skippedStatus > 0 ? `${plural(stats.skippedStatus, "line")} on drafts, voided invoices, quotes or orders` : "",
    stats.skippedNotSale > 0 ? `${plural(stats.skippedNotSale, "bill line")}` : "",
    stats.skippedBadDate > 0 ? `${plural(stats.skippedBadDate, "line")} with unreadable dates` : "",
    stats.skippedBadQuantity > 0 ? `${plural(stats.skippedBadQuantity, "line")} with no quantity` : "",
    stats.duplicateInvoicesSkipped > 0 ? `${plural(stats.duplicateInvoicesSkipped, "duplicate invoice")}` : "",
  ].filter(Boolean)

  const storeNeedsDecision = storeOptions.length > 0 && storeField === null
  const showDescriptionOption = stats.skippedNoItemCodeWithDescription > 0 || useDescriptionWhenNoItemCode
  const descriptionNeedsDecision =
    !useDescriptionWhenNoItemCode && stats.linesRead > 0 && stats.skippedNoItemCodeWithDescription / stats.linesRead > 0.2

  return (
    <div className="space-y-3 rounded-lg border border-emerald-300 bg-emerald-50/40 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-950/20" aria-live="polite">
      <div className="space-y-1">
        <p className="flex items-center gap-2 font-medium">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          Converted from {stats.sourceLabel}
          {stats.files > 1 ? ` (${stats.files} files)` : ""}
        </p>
        <p className="text-muted-foreground">
          {plural(stats.skuCount, "SKU")}
          {stats.storeCount > 0 ? ` · ${plural(stats.storeCount, "store")} from ${stats.storeSource}` : ""}
          {stats.firstDate ? ` · ${formatIsoDate(stats.firstDate)} to ${formatIsoDate(stats.lastDate)}` : ""}
          {` · ${plural(stats.outputRows, "daily row")}`}
        </p>
        <p className="text-muted-foreground">
          Eligible invoice units after returns: {stats.eligibleNetUnits.toLocaleString("en-AU", { maximumFractionDigits: 6 })}.
          {" "}Units in forecast history: {stats.forecastUnits.toLocaleString("en-AU", { maximumFractionDigits: 6 })}.
          {stats.negativeDaysClamped > 0 && " A day with more returns than sales contributes zero demand."}
        </p>
        <p className="text-muted-foreground">
          Used {stats.linesUsed.toLocaleString("en-AU")} of {plural(stats.linesRead, "line")}
          {stats.creditLines > 0 ? `, including ${plural(stats.creditLines, "return")} netted off` : ""}.
          {leftOut.length > 0 ? ` Left out: ${leftOut.join(", ")}.` : ""}
        </p>
        {stats.paddedSeries > 0 && (
          <p className="text-muted-foreground">
            {plural(stats.paddedSeries, stats.storeCount > 0 ? "SKU-store pair" : "SKU")} last sold before {formatIsoDate(stats.lastDate)}, when the export ends, so a zero day
            was added on that date. This lets the forecast see their recent weeks without sales.
          </p>
        )}
      </div>

      <div className={`-mx-1 space-y-1 p-1 ${storeNeedsDecision ? NEEDS_ATTENTION_CLASS : ""}`}>
        <Label htmlFor="export-store-field">Store or location</Label>
        {storeOptions.length > 0 ? (
          <Select
            value={storeField ?? NO_STORE}
            onValueChange={(value) => onOptionsChange({ storeField: value === NO_STORE ? null : value })}
          >
            <SelectTrigger id="export-store-field" className="bg-background">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {storeOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                  {option.suggested ? " (suggested)" : ""}
                </SelectItem>
              ))}
              <SelectItem value={NO_STORE}>None: forecast each SKU across all locations</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <p className="text-muted-foreground">No store or location field found, so each SKU is forecast as one series.</p>
        )}
        {storeNeedsDecision && (
          <p className="text-xs text-amber-800 dark:text-amber-300">
            Choose the field that holds your store or location if you sell from more than one.
          </p>
        )}
      </div>

      {showDescriptionOption && (
        <div className={`-mx-1 space-y-1 p-1 ${descriptionNeedsDecision ? NEEDS_ATTENTION_CLASS : ""}`}>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="export-description-sku" className="leading-snug">
              Use descriptions as SKUs for lines without an item code
              {stats.skippedNoItemCodeWithDescription > 0 ? ` (${plural(stats.skippedNoItemCodeWithDescription, "line")})` : ""}
            </Label>
            <Switch
              id="export-description-sku"
              checked={useDescriptionWhenNoItemCode}
              onCheckedChange={(checked) => onOptionsChange({ useDescriptionWhenNoItemCode: checked })}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {useDescriptionWhenNoItemCode
              ? `${plural(stats.descriptionSkuLines, "line")} now use their description. Freight, services and other described lines become SKUs too, so check the SKU list before forecasting.`
              : "Turn this on if your invoices describe products in words instead of using inventory items."}
          </p>
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-1">
          {warnings.map((warning) => (
            <li key={warning} className="flex items-start gap-2 text-amber-700 dark:text-amber-400">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Source files: {originalFileNames.join(", ")}</p>
    </div>
  )
}
