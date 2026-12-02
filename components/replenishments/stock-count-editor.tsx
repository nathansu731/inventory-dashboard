"use client"

import { useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { ReplenishmentRow } from "@/lib/replenishments"

type Props = {
  rows: ReplenishmentRow[]
  runId: string
  singleKey: string | null
  snapshotKey: string | null | undefined
  loading: boolean
  restoreFocus: () => void
  onClose: () => void
  onSaved: (count: number) => void
  onRefresh: () => void
}

const pageSize = 8

export function StockCountEditor({ rows, runId, singleKey, snapshotKey, loading, restoreFocus, onClose, onSaved, onRefresh }: Props) {
  const firstInput = useRef<HTMLInputElement>(null)
  const today = new Date().toISOString().slice(0, 10)
  const [date, setDate] = useState(today)
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const requestPending = useRef(false)
  const [error, setError] = useState("")
  const [conflict, setConflict] = useState(false)
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return rows.filter(row => singleKey ? row.seriesKey === singleKey :
      [row.sku, row.store, row.skuDesc].some(value => value.toLowerCase().includes(term)))
  }, [rows, singleKey, search])
  const lastPage = Math.max(0, Math.ceil(filtered.length / pageSize) - 1)
  const currentPage = Math.min(page, lastPage)
  const visible = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const pending = rows.filter(row => Boolean(drafts[row.seriesKey]?.trim()))
  const invalidQty = pending.some(row => {
    const n = Number(drafts[row.seriesKey])
    return !Number.isFinite(n) || n < 0
  })

  const valid = pending.length > 0 && date && date <= today && !invalidQty

  async function save() {
    if (!valid || requestPending.current || conflict || loading || snapshotKey === undefined) return
    requestPending.current = true
    setSaving(true)
    setError("")
    try {
      const response = await fetch("/api/inventory-snapshot", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId, expectedKey: snapshotKey, rows: pending.map(row => ({
          sku: row.sku, store: row.store, onHand: Number(drafts[row.seriesKey]), asOfDate: date,
        })) }),
      })
      const result = await response.json()
      if (!response.ok) {
        setConflict(result.code === "SNAPSHOT_CHANGED")
        throw new Error(result.error || "Could not save the counts. Try again.")
      }
      onSaved(result.savedCount)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the counts. Try again.")
    } finally {
      requestPending.current = false
      setSaving(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !requestPending.current) onClose() }}>
    <DialogContent onOpenAutoFocus={e => { if (firstInput.current) { e.preventDefault(); firstInput.current.focus() } }}
      onCloseAutoFocus={e => { e.preventDefault(); restoreFocus() }} showCloseButton={!saving} onInteractOutside={e => { if (pending.length) e.preventDefault() }}
      className="flex max-h-[90dvh] flex-col sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{singleKey ? "Enter on-hand count" : "Enter stock counts"}</DialogTitle>
        <DialogDescription>Enter the units you counted at each store. Use 0 for an empty shelf. Blank fields keep their existing stock.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm font-medium">Count date (UTC)
          <Input aria-label="Count date (UTC)" type="date" value={date} max={today} required disabled={saving} onChange={e => setDate(e.target.value)} />
        </label>
        {!singleKey && <label className="grid min-w-32 flex-1 gap-1 text-sm font-medium">Find an item
          <Input ref={firstInput} type="search" placeholder="Search SKU, item or store" value={search} onChange={e => { setSearch(e.target.value); setPage(0) }} />
        </label>}
      </div>
      <p className="text-xs text-muted-foreground">The date applies to all counts entered here. Reorder suggestions use counts from the past seven days.</p>
      <div className="min-h-0 overflow-y-auto rounded-md border">
        {visible.map(row => <label key={row.seriesKey} className="flex items-center justify-between gap-3 border-b px-3 py-2 last:border-0">
          <span className="min-w-0 text-sm">
            <span className="block break-words font-medium">{row.sku} · {row.store}</span>
            {row.skuDesc !== "N/A" && <span className="block break-words text-xs text-muted-foreground">{row.skuDesc}</span>}
            <span className="block text-xs text-muted-foreground">{row.onHandSource === "provided"
              ? `Last count: ${row.estimatedOnHand}${row.inventoryAsOf ? " on " + row.inventoryAsOf : " (undated)"}`
              : "No recorded count"}</span>
          </span>
          <Input ref={singleKey ? firstInput : undefined} type="number" min="0" step="any" inputMode="decimal" aria-label={`On hand for ${row.sku} at ${row.store}`}
            className="w-28 shrink-0 text-right" placeholder="Units" disabled={saving} value={drafts[row.seriesKey] ?? ""}
            onChange={e => { const value = e.target.value; setDrafts(previous => ({ ...previous, [row.seriesKey]: value })) }} />
        </label>)}
        {!visible.length && <p className="p-4 text-sm text-muted-foreground">{loading ? "Loading stock…" : "No matching items."}</p>}
      </div>
      {lastPage > 0 && <div className="flex items-center justify-between gap-2 text-xs">
        <Button size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button>
        <span>Page {currentPage + 1} of {lastPage + 1}</span>
        <Button size="sm" variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Next</Button>
      </div>}
      {(invalidQty || !date || date > today) && <p role="alert" className="text-sm text-destructive">
        {invalidQty ? "Enter a quantity of zero or more." : "Choose a count date on or before today (UTC)."}
      </p>}
      {(error || (!loading && snapshotKey === undefined)) && <div role="alert" className="space-y-2 text-sm text-destructive">
        <p>{error || "Current stock could not be loaded."}</p>
        {(conflict || snapshotKey === undefined) && <Button size="sm" variant="outline" disabled={loading} onClick={() => {
          setConflict(false); setError(""); onRefresh()
        }}>Load latest counts</Button>}
      </div>}
      <DialogFooter>
        <Button variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
        <Button disabled={!valid || saving || loading || conflict || snapshotKey === undefined} onClick={() => void save()}>
          {saving ? "Saving…" : pending.length ? `Save ${pending.length} count${pending.length === 1 ? "" : "s"}` : "Save counts"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
