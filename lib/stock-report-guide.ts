export const stockReportLabels = {
  xero: "Xero",
  myob_business: "MYOB Business",
  myob_accountright: "MYOB AccountRight",
}
export type StockReportProvider = keyof typeof stockReportLabels

export function reportProviderForFile(filename?: string | null): StockReportProvider | null {
  if (/^myob[-_ ]business(?:\b|_)/i.test(filename || "")) return "myob_business"
  if (/^xero-.+-sales-history\.csv$/i.test(filename || "")) return "xero"
  if (/^myob-.+-sales-history\.csv$/i.test(filename || "")) return "myob_accountright"
  return null
}

// Prepared spreadsheets can have any filename. Keep the submitter's choice with its run.
export function rememberStockReport(runId: string, provider: StockReportProvider | null) {
  try { sessionStorage.setItem("ark.stock-report.source." + runId, provider ?? "none") } catch { /* Optional browser storage. */ }
}

export function rememberedStockReport(runId: string): StockReportProvider | null | undefined {
  try {
    const value = sessionStorage.getItem("ark.stock-report.source." + runId)
    if (value === "none") return null
    return value && Object.hasOwn(stockReportLabels, value) ? value as StockReportProvider : undefined
  } catch { return undefined }
}

export function stockReportForRun(runId: string, filename?: string | null) {
  const remembered = rememberedStockReport(runId)
  return remembered === undefined ? reportProviderForFile(filename) : remembered
}
