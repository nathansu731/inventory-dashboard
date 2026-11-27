import type { SavedReportDefinition } from "@/lib/saved-reports"

export type SavedReportDownloadFormat = "json" | "csv" | "pdf"

const safeFilename = (value: string) => {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return normalized || "saved-report"
}

const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

const csvCell = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`

const buildSavedReportCsv = (report: SavedReportDefinition) => {
  const fields: Array<[string, unknown]> = [
    ["Report ID", report.id],
    ["Name", report.name],
    ["Created At", report.createdAt],
    ["Updated At", report.updatedAt],
    ["Search", report.criteria.searchText],
    ["Status", report.criteria.status],
    ["Model", report.criteria.model],
    ["Date From", report.criteria.dateFrom],
    ["Date To", report.criteria.dateTo],
    ["Run Count", report.snapshot?.runCount],
    ["Completed Runs", report.snapshot?.doneCount],
    ["Failed Runs", report.snapshot?.failedCount],
    ["Scenario Runs", report.snapshot?.scenarioCount],
    ["Average wMAPE", report.snapshot?.averageWmape],
    ["Average SKUs", report.snapshot?.averageTotalSkus],
    ["Total Series", report.snapshot?.totalSeries],
    ["High Error Series", report.snapshot?.highErrorSeries],
    ["Assumption Points", report.snapshot?.assumptionsAffected],
    ["Assumption Delta", report.snapshot?.assumptionDelta],
    ["Best Run", report.snapshot?.bestRunId],
    ["Worst Run", report.snapshot?.worstRunId],
    ["Period Start", report.snapshot?.periodStart],
    ["Period End", report.snapshot?.periodEnd],
    ["Generated At", report.snapshot?.generatedAt],
  ]
  return `${fields.map(([label]) => csvCell(label)).join(",")}\n${fields.map(([, value]) => csvCell(value)).join(",")}\n`
}

const formatPdfValue = (value: unknown) => {
  if (value === null || value === undefined || value === "") return "Not available"
  if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 })
  return String(value)
}

const downloadSavedReportPdf = async (report: SavedReportDefinition, filename: string) => {
  const { jsPDF } = await import("jspdf")
  const document = new jsPDF({ unit: "pt", format: "a4" })
  const left = 48
  const pageWidth = document.internal.pageSize.getWidth()
  const pageHeight = document.internal.pageSize.getHeight()
  const contentWidth = pageWidth - left * 2
  let y = 54

  const ensureSpace = (height: number) => {
    if (y + height <= pageHeight - 48) return
    document.addPage()
    y = 54
  }
  const heading = (value: string) => {
    ensureSpace(30)
    document.setFont("helvetica", "bold")
    document.setFontSize(13)
    document.text(value, left, y)
    y += 22
  }
  const detail = (label: string, value: unknown) => {
    document.setFont("helvetica", "normal")
    document.setFontSize(10)
    const lines = document.splitTextToSize(`${label}: ${formatPdfValue(value)}`, contentWidth) as string[]
    ensureSpace(lines.length * 14 + 4)
    document.text(lines, left, y)
    y += lines.length * 14 + 4
  }

  document.setFont("helvetica", "bold")
  document.setFontSize(20)
  document.text(report.name, left, y)
  y += 22
  document.setFont("helvetica", "normal")
  document.setFontSize(9)
  document.setTextColor(90)
  document.text(`Saved report ${report.id}`, left, y)
  document.setTextColor(0)
  y += 28

  heading("Report definition")
  detail("Created", report.createdAt)
  detail("Last updated", report.updatedAt)
  detail("Search", report.criteria.searchText || "Any")
  detail("Status", report.criteria.status === "all" ? "Any" : report.criteria.status)
  detail("Model", report.criteria.model === "all" ? "Any" : report.criteria.model)
  detail("Date range", report.criteria.dateFrom || report.criteria.dateTo ? `${report.criteria.dateFrom || "..."} to ${report.criteria.dateTo || "..."}` : "Any")

  heading("Captured snapshot")
  detail("Runs", report.snapshot?.runCount)
  detail("Completed / failed", report.snapshot ? `${report.snapshot.doneCount} / ${report.snapshot.failedCount}` : null)
  detail("Scenarios", report.snapshot?.scenarioCount)
  detail("Average wMAPE", typeof report.snapshot?.averageWmape === "number" ? `${report.snapshot.averageWmape.toFixed(1)}%` : null)
  detail("Average SKUs", report.snapshot?.averageTotalSkus)
  detail("Series", report.snapshot?.totalSeries)
  detail("High-error series", report.snapshot?.highErrorSeries)
  detail("Assumption points", report.snapshot?.assumptionsAffected)
  detail("Assumption delta", report.snapshot?.assumptionDelta)
  detail("Best run", report.snapshot?.bestRunId)
  detail("Worst run", report.snapshot?.worstRunId)
  detail("Snapshot period", report.snapshot?.periodStart || report.snapshot?.periodEnd ? `${report.snapshot?.periodStart || "..."} to ${report.snapshot?.periodEnd || "..."}` : null)
  detail("Generated", report.snapshot?.generatedAt)

  document.save(`${filename}.pdf`)
}

export const downloadSavedReport = async (report: SavedReportDefinition, format: SavedReportDownloadFormat) => {
  const filename = safeFilename(report.name)
  if (format === "json") {
    downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: "application/json;charset=utf-8" }), `${filename}.json`)
    return
  }
  if (format === "csv") {
    downloadBlob(new Blob([buildSavedReportCsv(report)], { type: "text/csv;charset=utf-8" }), `${filename}.csv`)
    return
  }
  await downloadSavedReportPdf(report, filename)
}
