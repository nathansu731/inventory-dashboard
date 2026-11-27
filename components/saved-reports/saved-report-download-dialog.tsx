"use client"

import { useState } from "react"
import { FileJson, FileSpreadsheet, FileText } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { downloadSavedReport, type SavedReportDownloadFormat } from "@/lib/saved-report-downloads"
import type { SavedReportDefinition } from "@/lib/saved-reports"

type SavedReportDownloadDialogProps = {
  report: SavedReportDefinition | null
  onOpenChange: (open: boolean) => void
}

const formats: Array<{
  format: SavedReportDownloadFormat
  label: string
  description: string
  icon: typeof FileJson
}> = [
  { format: "json", label: "JSON", description: "Complete reusable report definition", icon: FileJson },
  { format: "csv", label: "CSV", description: "Spreadsheet-friendly criteria and snapshot", icon: FileSpreadsheet },
  { format: "pdf", label: "PDF", description: "Formatted report definition and summary", icon: FileText },
]

export const SavedReportDownloadDialog = ({ report, onOpenChange }: SavedReportDownloadDialogProps) => {
  const [downloading, setDownloading] = useState<SavedReportDownloadFormat | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleDownload = async (format: SavedReportDownloadFormat) => {
    if (!report) return
    setDownloading(format)
    setError(null)
    try {
      await downloadSavedReport(report, format)
      onOpenChange(false)
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "download_failed")
    } finally {
      setDownloading(null)
    }
  }

  return (
    <Dialog open={Boolean(report)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Download saved report</DialogTitle>
          <DialogDescription>
            Select a format for {report?.name || "this report"}.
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
                <span className="text-xs font-normal text-muted-foreground">{item.description}</span>
              </Button>
            )
          })}
        </div>
        {error ? <p className="text-sm text-destructive">Download failed: {error}</p> : null}
      </DialogContent>
    </Dialog>
  )
}
