"use client"

import { useRef, useState } from "react"
import { FileJson, FileSpreadsheet, FileText } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { downloadReport, type ReportDownloadTarget, type ReportFormat } from "@/lib/report-downloads"

type ReportDownloadDialogProps = {
  target: ReportDownloadTarget
  onClose: () => void
}

const formats: Array<{
  format: ReportFormat
  label: string
  savedDescription: string
  runDescription: string
  icon: typeof FileJson
}> = [
  { format: "json", label: "JSON", savedDescription: "Reusable report definitions", runDescription: "Structured run data", icon: FileJson },
  { format: "csv", label: "CSV", savedDescription: "One spreadsheet row per saved report", runDescription: "One spreadsheet row per run", icon: FileSpreadsheet },
  { format: "pdf", label: "PDF", savedDescription: "Formatted criteria and snapshots", runDescription: "Formatted run details and metrics", icon: FileText },
]

export const ReportDownloadDialog = ({ target, onClose }: ReportDownloadDialogProps) => {
  const [downloading, setDownloading] = useState<ReportFormat | null>(null)
  const [error, setError] = useState<string | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const title = target.kind === "runs" ? "Export forecast runs" : target.kind === "saved" ? "Download saved report" : "Download selected reports"
  const scope = target.kind === "saved" ? target.report.name
    : target.kind === "runs" ? `${target.rows.length} filtered ${target.rows.length === 1 ? "run" : "runs"}`
    : `${target.reports.length} selected ${target.reports.length === 1 ? "report" : "reports"}`

  const handleDownload = async (format: ReportFormat) => {
    setDownloading(format)
    setError(null)
    try {
      await downloadReport(target, format)
      onClose()
    } catch {
      setError(`Couldn’t prepare the ${format.toUpperCase()} file. Please try again.`)
      setDownloading(null)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !downloading) onClose() }}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        onOpenAutoFocus={() => { trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null }}
        onCloseAutoFocus={event => {
          if (trigger.current?.isConnected) {
            event.preventDefault()
            trigger.current.focus()
          }
        }}
      >
        <DialogHeader className="min-w-0 break-words pr-6">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Select a file type for {scope}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-3">
          {formats.map((item) => {
            const Icon = item.icon
            return (
              <Button
                key={item.format}
                type="button"
                variant="outline"
                className="h-auto min-h-28 flex-col items-start justify-start gap-2 whitespace-normal p-4 text-left"
                disabled={downloading !== null}
                onClick={() => void handleDownload(item.format)}
              >
                <Icon className="h-5 w-5" />
                <span className="font-medium">{downloading === item.format ? `Preparing ${item.label}...` : item.label}</span>
                <span className="text-xs font-normal text-muted-foreground">{target.kind === "runs" ? item.runDescription : item.savedDescription}</span>
              </Button>
            )
          })}
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </DialogContent>
    </Dialog>
  )
}
