import { format as formatDate } from "date-fns"
import type { SavedReportDefinition } from "@/lib/saved-reports"

export type ReportRow = {
  runId: string
  status: string
  createdAt: string
  createdAtRaw?: string
  updatedAt: string
  totalSkus: number | null
  totalSeries: number | null
  rowCount: number | null
  period: string
  model: string
  mode: string
  frequency: string
  wmape: number | null
  mae: number | null
  rmse: number | null
  validationWindows: number | null
  highErrorSeries: number | null
  worstSeriesWmape: number | null
  assumptionsAffected: number | null
  assumptionDelta: number | null
  assumptionRevenueDelta: number | null
  isScenario: boolean
  parentRunId: string | null
  scenarioLabel: string | null
  editedCellCount: number | null
}

export type ReportFormat = "json" | "csv" | "pdf"

export type ReportDownloadTarget =
  | { kind: "runs"; rows: ReportRow[] }
  | { kind: "saved"; report: SavedReportDefinition }
  | { kind: "selection"; reports: SavedReportDefinition[] }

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

type ReportSection = {
  title: string
  fields: Record<string, string | number | null | undefined>
}

type ReportPage = { title: string; sections: ReportSection[] }

const savedPage = (report: SavedReportDefinition): ReportPage => ({
  title: report.name,
  sections: [
    { title: "Report definition", fields: {
      "Report ID": report.id,
      Name: report.name,
      "Created At": report.createdAt,
      "Updated At": report.updatedAt,
      Search: report.criteria.searchText,
      Status: report.criteria.status,
      Model: report.criteria.model,
      "Date From": report.criteria.dateFrom,
      "Date To": report.criteria.dateTo,
    } },
    { title: "Captured snapshot", fields: {
      "Run Count": report.snapshot?.runCount,
      "Completed Runs": report.snapshot?.doneCount,
      "Failed Runs": report.snapshot?.failedCount,
      "Scenario Runs": report.snapshot?.scenarioCount,
      "Average wMAPE": report.snapshot?.averageWmape,
      "Average SKUs": report.snapshot?.averageTotalSkus,
      "Total Series": report.snapshot?.totalSeries,
      "High Error Series": report.snapshot?.highErrorSeries,
      "Assumption Points": report.snapshot?.assumptionsAffected,
      "Assumption Delta": report.snapshot?.assumptionDelta,
      "Best Run": report.snapshot?.bestRunId,
      "Worst Run": report.snapshot?.worstRunId,
      "Period Start": report.snapshot?.periodStart,
      "Period End": report.snapshot?.periodEnd,
      "Generated At": report.snapshot?.generatedAt,
    } },
  ],
})

const runPage = (row: ReportRow): ReportPage => ({
  title: row.runId,
  sections: [
    { title: "Forecast run", fields: {
      "Run ID": row.runId,
      Status: row.status,
      "Created At": row.createdAt,
      "Updated At": row.updatedAt,
      Scenario: row.isScenario ? "yes" : "no",
      "Parent Run": row.parentRunId,
      "Edited Cells": row.editedCellCount,
      "Total SKUs": row.totalSkus,
      "Total Series": row.totalSeries,
      Rows: row.rowCount,
      "Data Period": row.period,
      Model: row.model,
      Mode: row.mode,
      Frequency: row.frequency,
    } },
    { title: "Forecast performance", fields: {
      WMAPE: row.wmape,
      MAE: row.mae,
      RMSE: row.rmse,
      "High Error Series": row.highErrorSeries,
      "Assumption Points": row.assumptionsAffected,
      "Assumption Delta": row.assumptionDelta,
      "Assumption Revenue Delta": row.assumptionRevenueDelta,
    } },
  ],
})

const reportsCsv = (pages: ReportPage[]) => {
  const rows = pages.map(page => page.sections.flatMap(section => Object.entries(section.fields)))
  const header = rows[0].map(([key]) => csvCell(key)).join(",")
  const lines = rows.map(row => row.map(([, value]) => csvCell(value)).join(","))
  return [header, ...lines, ""].join("\n")
}

const downloadPdf = async (pages: ReportPage[], filename: string) => {
  const { jsPDF } = await import("jspdf")
  const pdf = new jsPDF({ unit: "pt", format: "a4" })
  const margin = 44
  const width = pdf.internal.pageSize.getWidth() - 2 * margin
  const bottom = pdf.internal.pageSize.getHeight() - margin
  let y = margin

  const write = (text: string, size: number, bold = false) => {
    pdf.setFont("helvetica", bold ? "bold" : "normal")
    pdf.setFontSize(size)
    for (const line of pdf.splitTextToSize(text, width) as string[]) {
      if (y + size > bottom) {
        pdf.addPage()
        y = margin
      }
      pdf.text(line, margin, y)
      y += size + 5
    }
  }

  for (const [index, page] of pages.entries()) {
    if (index > 0) pdf.addPage()
    y = margin
    write(page.title, 18, true)
    for (const section of page.sections) {
      y += 12
      write(section.title, 13, true)
      for (const [key, value] of Object.entries(section.fields)) {
        const isAnyCriterion = section.title === "Report definition" && (
          (["Model", "Status"].includes(key) && value === "all") ||
          (["Search", "Date From", "Date To"].includes(key) && value === "")
        )
        const isPercentage = key === "WMAPE" || key === "Average wMAPE"
        const display = isAnyCriterion ? "Any"
          : value == null || value === "" ? "Not available"
          : isPercentage && typeof value === "number" ? `${value}%` : value
        write(`${key}: ${display}`, 10)
      }
    }
  }
  downloadBlob(pdf.output("blob"), filename + ".pdf")
}

export const downloadReport = async (target: ReportDownloadTarget, format: ReportFormat) => {
  const now = new Date()
  const data = target.kind === "runs" ? target.rows : target.kind === "saved" ? target.report : target.reports
  if (Array.isArray(data) && !data.length) return
  const filename = target.kind === "saved" ? safeFilename(target.report.name)
    : target.kind === "selection" ? `saved-report-criteria-${now.toISOString().slice(0, 10)}`
    : `forecast-run-report-${formatDate(now, "yyyy-MM-dd")}`

  if (format === "json") {
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }), filename + ".json")
    return
  }
  const pages = target.kind === "runs" ? target.rows.map(runPage)
    : target.kind === "selection" ? target.reports.map(savedPage) : [savedPage(target.report)]
  if (format === "csv") {
    downloadBlob(new Blob([reportsCsv(pages)], { type: "text/csv;charset=utf-8" }), filename + ".csv")
    return
  }
  await downloadPdf(pages, filename)
}
