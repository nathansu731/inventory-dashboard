import { rememberStockReport, reportProviderForFile, type StockReportProvider } from "@/lib/stock-report-guide"
import type React from "react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useProfile } from "@/hooks/use-profile"
import type { AdapterTemplate, DataSourceAdapterConfig } from "@/lib/data-source-adapters"
import type { ConnectorProvider, ConnectorState } from "@/components/data-input-page/data-source-selection"
import { useRunStatusStream, type StreamRunSummary } from "@/components/data-input-page/use-run-status-stream"
import type { ForecastRunListItem } from "@/components/data-input-page/active-forecast-runs-panel"
import type { HealthProviderRow, HealthSummary } from "@/components/data-input-page/source-ops-health-section"
import type { DataSourceDiagnostics, DataSourceImportArtifact } from "@/lib/data-sources"
import type { ForecastUsage } from "@/lib/forecast-usage"
import {
  defaultProviderSetupConfig,
  type ProviderBlueprint,
  type ProviderSetupConfig,
} from "@/lib/provider-source-config"
import {
  buildRestrictionErrorPayload,
  getPlanFileGuardrailLimits,
  HELP_CENTER_HREF,
  MAX_CELL_CHARACTERS,
  MAX_FORECAST_HISTORY_DAYS,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_COLUMNS,
  normalizeTenantPlan,
  type RestrictionErrorPayload,
  type TenantPlan,
} from "@/lib/upload-guardrails"
import {
  ACCOUNTING_EXPORT_OUTPUT,
  ACCOUNTING_EXPORT_SHORT_LABELS,
  convertAccountingExports,
  detectAccountingExport,
  type AccountingExportFile,
  type AccountingExportOptions,
  type AccountingExportResult,
  type AccountingExportStats,
  type AccountingExportStoreOption,
} from "@/lib/accounting-exports"

type ImportSummary = {
  status: "idle" | "running" | "success" | "error"
  message: string
}

export type AccountingExportImport = {
  originalFileNames: string[]
  stats: AccountingExportStats
  warnings: string[]
  storeOptions: AccountingExportStoreOption[]
  storeField: string | null
  useDescriptionWhenNoItemCode: boolean
}

// Column mappings a tenant saves as defaults. An export upload uses fixed columns for that upload only,
// so the mapping in place before it is kept and saved instead.
type ColumnMappingSettings = {
  dateFormat: string
  skuColumnName: string
  storeColumnName: string
  targetVariable: string
  onHandColumnName: string
  priceColumnName: string
  holidayColumnName: string
  promotionColumnName: string
  openStatusColumnName: string
}

type SalesCsvSource = { file: File; text: string; headers: string[] }

const DATE_COLUMN_CANDIDATES = [
  "date", "day", "transactiondate", "invoicedate", "orderdate", "saledate", "salesdate", "datetime", "timestamp",
  "period", "weekstart", "week", "month",
]

/** Picks the most likely date column of a standard CSV, or "" when none looks like a date. */
const guessDateColumn = (headers: string[]) => {
  const keys = headers.map((header) => header.trim().toLowerCase().replace(/[^a-z0-9]+/g, ""))
  for (const candidate of DATE_COLUMN_CANDIDATES) {
    const index = keys.indexOf(candidate)
    if (index >= 0) return headers[index]
  }
  const index = keys.findIndex((key) => key.includes("date"))
  return index >= 0 ? headers[index] : ""
}

// Xero and MYOB exports carry many unused columns, so the raw file may be larger than the
// converted sales history. The converted CSV is still held to MAX_UPLOAD_BYTES.
const MAX_ACCOUNTING_EXPORT_BYTES = 50 * 1024 * 1024

type DataSourceItem = {
  id: string
  provider: ConnectorProvider
  accountName: string
  accountId?: string
  state: ConnectorState
  connectedAt: string | null
  availableTables: string[]
  selectedTables: string[]
  syncMode: "manual" | "every-6h" | "daily" | "weekly"
  syncStartDate: string
  lastImportAt: string | null
  nextImportAt: string | null
  retryCount: number
  lastError: string | null
  sourceConfig?: ProviderSetupConfig
  diagnostics?: DataSourceDiagnostics
  latestImport?: DataSourceImportArtifact
}

type DataSourceAuditEvent = {
  id: string
  type: string
  actor: string
  actorType: "user" | "system"
  sourceId?: string
  provider?: string
  message: string
  createdAt: string
}

type AdapterMap = Record<string, DataSourceAdapterConfig>

type ProviderCatalogEntry = {
  objects: string[]
  defaultSelected: string[]
}

type ProviderCatalog = Partial<Record<ConnectorProvider, ProviderCatalogEntry>>
type ProviderBlueprintCatalog = Partial<Record<ConnectorProvider, ProviderBlueprint>>

type ParsedCsvRecord = Record<string, string>

type InventorySnapshotStatus = {
  hasSnapshot: boolean
  metadata: {
    uploadedAt?: string | null
    rowCount?: number
    asOfDate?: string | null
    sourceType?: string | null
  } | null
  rowCount: number
}

type InventorySnapshotRow = {
  sku: string
  store: string
  onHand: number
  asOfDate?: string | null
}

type FutureDateRange = {
  startDate: string
  endDate: string
}

type PageErrorDetails = RestrictionErrorPayload & {
  title: string
}

export type ForecastFutureAssumptions = {
  storeState: string
  closedWeekdays: number[]
  holidayRanges: FutureDateRange[]
  promotionRanges: FutureDateRange[]
}

export type ForecastClosedWeekdaySuggestion = {
  weekday: number
  label: string
  sampleCount: number
  averageSales: number
  lowSalesShare: number
  closedShare: number
  reason: string
}

export type ForecastRunAssumptionsPrompt = {
  forecastWindowStart: string | null
  forecastWindowEnd: string | null
  detectedClosedWeekdays: ForecastClosedWeekdaySuggestion[]
  askHolidayRanges: boolean
  askPromotionRanges: boolean
  askStoreState: boolean
  stateCandidates: string[]
}

export type LocalSeriesEstimate = {
  count: number
  skuCount: number
  skuColumn: string | null
  storeColumn: string | null
}

export type TargetColumnValidationSummary = {
  targetColumn: string | null
  totalRows: number
  validRows: number
  invalidRowCount: number
  exampleInvalidRows: Array<{
    rowNumber: number
    rawValue: string
    sku: string | null
    store: string | null
    reason: string
  }>
}

const WEEKDAY_LABELS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const

const normalizeColumnKey = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "")

const parseCsvLine = (line: string) => {
  const values: string[] = []
  let current = ""
  let inQuotes = false

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"'
        index += 1
      } else {
        inQuotes = !inQuotes
      }
      continue
    }
    if (char === "," && !inQuotes) {
      values.push(current.trim())
      current = ""
      continue
    }
    current += char
  }

  values.push(current.trim())
  return values
}

const parseCsvHeaderLine = (line: string) => parseCsvLine(line).filter((value) => value.length > 0)

const parseCsvRecords = (raw: string) => {
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0)
  if (lines.length === 0) {
    return { headers: [] as string[], records: [] as ParsedCsvRecord[] }
  }

  const headers = parseCsvHeaderLine(lines[0])
  const records = lines.slice(1).map((line) => {
    const values = parseCsvLine(line)
    return headers.reduce<ParsedCsvRecord>((acc, header, index) => {
      acc[header] = values[index]?.trim() ?? ""
      return acc
    }, {})
  })

  return { headers, records }
}

const hasUnsafeControlCharacters = (raw: string) => /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(raw)

const titleForPageError = (code?: string) => {
  if (code?.includes("RATE_LIMITED")) return "Please wait before retrying"
  if (code === "SKU_RUN_LIMIT_REACHED") return "Monthly SKU allowance reached"
  if (code?.includes("TOO_LARGE")) return "File too large"
  if (code?.includes("UNSAFE") || code?.includes("NOT_ALLOWED")) return "Upload blocked"
  return "Data upload issue"
}

const buildPageErrorDetails = ({
  code,
  message,
  details,
  retryAfterSeconds,
}: {
  code?: string
  message: string
  details?: Record<string, unknown>
  retryAfterSeconds?: number
}): PageErrorDetails => ({
  ...buildRestrictionErrorPayload({
    code: code || "UPLOAD_KEY_NOT_ALLOWED",
    error: message,
    details,
    retryAfterSeconds,
  }),
  title: titleForPageError(code),
})

const validateCsvStructure = (raw: string, plan: TenantPlan, { enforceRowLimit = true } = {}) => {
  const limits = getPlanFileGuardrailLimits(plan)
  if (!raw.trim()) {
    return { ok: false as const, code: "EMPTY_UPLOAD", message: "The uploaded CSV is empty." }
  }
  if (hasUnsafeControlCharacters(raw)) {
    return { ok: false as const, code: "UNSAFE_CONTROL_CHARACTERS", message: "The uploaded file contains unsupported control characters or binary content." }
  }

  const { headers, records } = parseCsvRecords(raw)
  if (headers.length === 0 || records.length === 0) {
    return { ok: false as const, code: "CSV_HEADERS_OR_ROWS_MISSING", message: "The uploaded CSV must include a header row and at least one data row." }
  }
  if (headers.length > MAX_UPLOAD_COLUMNS) {
    return { ok: false as const, code: "UPLOAD_COLUMNS_LIMIT_EXCEEDED", message: `The uploaded CSV has ${headers.length} columns. Limit uploads to ${MAX_UPLOAD_COLUMNS} columns or fewer.` }
  }
  if (enforceRowLimit && records.length > limits.maxRows) {
    return {
      ok: false as const,
      code: "UPLOAD_ROWS_LIMIT_EXCEEDED",
      message: `This ${plan} plan supports up to ${limits.maxRows.toLocaleString("en-US")} rows per upload. Reduce the file and try again.`,
    }
  }
  if (headers.some((header) => header.length > 120)) {
    return { ok: false as const, code: "UPLOAD_HEADER_LENGTH_EXCEEDED", message: "One or more column headers are unusually long. Clean the file before uploading." }
  }

  for (const record of records) {
    for (const value of Object.values(record)) {
      if (String(value || "").length > MAX_CELL_CHARACTERS) {
        return {
          ok: false as const,
          code: "UPLOAD_CELL_LENGTH_EXCEEDED",
          message: `The uploaded CSV contains cell values longer than ${MAX_CELL_CHARACTERS} characters. Remove unrelated text fields before uploading.`,
        }
      }
    }
  }

  return { ok: true as const, headers, records }
}

const parseDateByFormat = (value: string, format: string) => {
  const trimmed = value.trim()
  if (!trimmed) return null

  const normalized = normalizeColumnKey(format || "dd/mm/yyyy")
  const parts = trimmed.split(/[/-]/)
  if (normalized === "ddmmyyyy" && parts.length === 3) {
    const [day, month, year] = parts.map((part) => Number(part))
    const date = new Date(Date.UTC(year, month - 1, day))
    return Number.isNaN(date.getTime()) ? null : date
  }
  if (normalized === "mmddyyyy" && parts.length === 3) {
    const [month, day, year] = parts.map((part) => Number(part))
    const date = new Date(Date.UTC(year, month - 1, day))
    return Number.isNaN(date.getTime()) ? null : date
  }
  if (normalized === "yyyymmdd" && parts.length === 3) {
    const [year, month, day] = parts.map((part) => Number(part))
    const date = new Date(Date.UTC(year, month - 1, day))
    return Number.isNaN(date.getTime()) ? null : date
  }

  const fallback = new Date(trimmed)
  return Number.isNaN(fallback.getTime()) ? null : fallback
}

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10)

const addDaysUtc = (date: Date, days: number) => {
  const next = new Date(date)
  next.setUTCDate(next.getUTCDate() + days)
  return next
}

const toNumberOrNull = (value: string | number | null | undefined) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const toBooleanFlag = (value: string | number | null | undefined) => {
  const normalized = String(value ?? "")
    .trim()
    .toLowerCase()
  if (!normalized) return null
  return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "y"
}

const median = (values: number[]) => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

const coerceIsoDate = (value: string) => {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().slice(0, 10)
}

const getSnapshotAsOfDate = (rows: InventorySnapshotRow[]) => {
  const dates = rows.map((row) => row.asOfDate).filter((value): value is string => Boolean(value)).sort()
  return dates.length > 0 ? dates[dates.length - 1] : null
}

const validateSalesCsvScope = ({
  raw,
  dateFormat,
  skuColumnName,
  storeColumnName,
  plan,
}: {
  raw: string
  dateFormat: string
  skuColumnName: string
  storeColumnName: string
  plan: TenantPlan
}) => {
  const structural = validateCsvStructure(raw, plan)
  if (!structural.ok) return structural

  const limits = getPlanFileGuardrailLimits(plan)
  const { headers, records } = structural
  const dateHeader = findMatchingHeader(headers, ["date"])
  if (!dateHeader) {
    return { ok: false as const, code: "DATE_COLUMN_MISSING", message: "The uploaded CSV must include a date column for forecasting history." }
  }

  const skuHeader = resolvePreferredHeader(headers, skuColumnName, ["sku", "sku_id", "skuid", "product", "productid", "product_id", "item", "itemid", "item_id"])
  const storeHeader = resolvePreferredHeader(headers, storeColumnName, ["location", "store", "storeid", "store_id", "storename", "store_name", "shop", "shopid", "shop_id", "outlet", "outletid", "outlet_id", "branch", "branchid", "branch_id"])

  let validDateCount = 0
  const seriesCounts = new Map<string, number>()
  const seriesDateRanges = new Map<string, { min: number; max: number }>()
  const stores = new Set<string>()

  records.forEach((record) => {
    const storeValue = storeHeader ? String(record[storeHeader] || "").trim() || "location-1" : "location-1"
    stores.add(storeValue)
    const parsedDate = parseDateByFormat(String(record[dateHeader] || ""), dateFormat)
    if (!parsedDate) return
    const timestamp = parsedDate.getTime()
    validDateCount += 1
    const skuValue = skuHeader ? String(record[skuHeader] || "").trim() || "SKU-1" : "SKU-1"
    const seriesKey = `${skuValue}::${storeValue}`
    seriesCounts.set(seriesKey, (seriesCounts.get(seriesKey) || 0) + 1)
    const range = seriesDateRanges.get(seriesKey) ?? { min: timestamp, max: timestamp }
    range.min = Math.min(range.min, timestamp)
    range.max = Math.max(range.max, timestamp)
    seriesDateRanges.set(seriesKey, range)
  })

  if (validDateCount === 0) {
    return { ok: false as const, code: "NO_VALID_DATES", message: `No valid dates were found using the selected ${dateFormat} format.` }
  }

  const historySpanDays = Array.from(seriesDateRanges.values()).reduce(
    (longest, range) => Math.max(longest, Math.floor((range.max - range.min) / 86400000)),
    0
  )
  if (historySpanDays > limits.maxHistoryDays) {
    return {
      ok: false as const,
      code: "HISTORY_WINDOW_EXCEEDED",
      message: `At least one SKU-location series spans ${historySpanDays} days. Only the most recent ${limits.maxHistoryDays} days per series can be processed.`,
    }
  }

  if (seriesCounts.size > limits.maxSeries) {
    return {
      ok: false as const,
      code: "PLAN_SERIES_LIMIT_EXCEEDED",
      message: `This ${plan} plan supports up to ${limits.maxSeries.toLocaleString("en-US")} SKU-location series per run. Reduce the file scope and try again.`,
    }
  }

  if (limits.maxStores !== null && stores.size > limits.maxStores) {
    return {
      ok: false as const,
      code: "STORE_LIMIT_EXCEEDED",
      message: `This ${plan} plan supports ${limits.maxStores === 1 ? "a single store" : `up to ${limits.maxStores} stores`}. This file contains ${stores.size}. Reduce the store scope or upgrade your plan.`,
    }
  }

  const maxSeriesPoints = Array.from(seriesCounts.values()).reduce((max, count) => Math.max(max, count), 0)
  if (maxSeriesPoints > limits.maxSeriesPoints) {
    return {
      ok: false as const,
      code: "SERIES_POINTS_LIMIT_EXCEEDED",
      message: `At least one SKU-location series contains ${maxSeriesPoints} data points. Limit each series to ${limits.maxSeriesPoints} rows or fewer for the ${plan} plan.`,
    }
  }

  return { ok: true as const }
}

const parseInventoryRowsFromSnapshotCsv = (
  raw: string,
  preferredSkuColumn: string,
  preferredStoreColumn: string,
  preferredOnHandColumn: string,
) => {
  const { headers, records } = parseCsvRecords(raw)
  if (headers.length === 0 || records.length === 0) {
    return { rows: [] as InventorySnapshotRow[], error: "Inventory CSV is empty." }
  }

  const skuHeader = resolvePreferredHeader(headers, preferredSkuColumn, ["sku", "sku_id", "item", "product"])
  const storeHeader = resolvePreferredHeader(headers, preferredStoreColumn, ["store", "location", "warehouse", "shop", "branch"])
  const onHandHeader = resolvePreferredHeader(headers, preferredOnHandColumn, ["on_hand", "onhand", "on_hand_qty", "onhandqty", "quantity_on_hand", "qty_on_hand", "remaining_stock", "remainingstocks", "stock_on_hand", "inventory", "inventory_on_hand"])
  const asOfHeader = findMatchingHeader(headers, ["as_of_date", "snapshot_date", "date", "updated_at"])

  if (!skuHeader || !onHandHeader) {
    return { rows: [] as InventorySnapshotRow[], error: "Inventory CSV must include SKU and on-hand columns.",
      matchedSkuHeader: skuHeader, matchedStoreHeader: storeHeader, matchedOnHandHeader: onHandHeader }
  }

  const deduped = new Map<string, { row: InventorySnapshotRow; rank: number; rowNumber: number }>()
  records.forEach((record, index) => {
    const sku = String(record[skuHeader] || "").trim()
    const store = storeHeader ? String(record[storeHeader] || "").trim() || "Unknown" : "Unknown"
    const rawOnHand = String(record[onHandHeader] ?? "").trim()
    const onHand = rawOnHand === "" ? NaN : Number(rawOnHand)
    const asOfDate = asOfHeader ? coerceIsoDate(String(record[asOfHeader] || "").trim()) : null
    if (!sku || !Number.isFinite(onHand) || onHand < 0) return

    const seriesKey = `${sku}::${store}`
    const rank = asOfDate ? new Date(asOfDate).getTime() : 0
    const current = deduped.get(seriesKey)
    if (!current || rank > current.rank || (rank === current.rank && index > current.rowNumber)) {
      deduped.set(seriesKey, {
        rank,
        rowNumber: index,
        row: { sku, store, onHand, asOfDate },
      })
    }
  })

  return {
    rows: Array.from(deduped.values()).map((entry) => entry.row),
    error: Array.from(deduped.values()).length > 0 ? null : "No valid inventory rows were found in the inventory CSV.",
    matchedOnHandHeader: onHandHeader,
    matchedSkuHeader: skuHeader,
    matchedStoreHeader: storeHeader || null,
    matchedDateHeader: asOfHeader || null,
  }
}

const extractInventoryRowsFromSalesCsv = ({
  raw,
  dateFormat,
  skuColumnName,
  storeColumnName,
  onHandColumnName,
}: {
  raw: string
  dateFormat: string
  skuColumnName: string
  storeColumnName: string
  onHandColumnName: string
}) => {
  const { headers, records } = parseCsvRecords(raw)
  if (headers.length === 0 || records.length === 0) return []

  const skuHeader = resolvePreferredHeader(headers, skuColumnName, ["sku", "sku_id", "item", "product"])
  const storeHeader = resolvePreferredHeader(headers, storeColumnName, ["store", "location", "warehouse", "shop", "branch"])
  const dateHeader = findMatchingHeader(headers, ["date"])
  const onHandHeader = resolvePreferredHeader(headers, onHandColumnName, [
    "on_hand",
    "onhand",
    "remaining_stock",
    "remainingstocks",
    "stock_on_hand",
    "inventory",
    "inventory_on_hand",
  ])

  if (!skuHeader || !dateHeader || !onHandHeader) return []

  const latestBySeries = new Map<string, { row: InventorySnapshotRow; rank: number; rowNumber: number }>()
  records.forEach((record, index) => {
    const sku = String(record[skuHeader] || "").trim()
    const store = storeHeader ? String(record[storeHeader] || "").trim() || "Unknown" : "Unknown"
    const rawOnHand = String(record[onHandHeader] ?? "").trim()
    const onHand = rawOnHand === "" ? NaN : Number(rawOnHand)
    const parsedDate = parseDateByFormat(String(record[dateHeader] || "").trim(), dateFormat)
    if (!sku || !Number.isFinite(onHand) || onHand < 0 || !parsedDate) return

    const rank = parsedDate.getTime()
    const row = {
      sku,
      store,
      onHand,
      asOfDate: toIsoDate(parsedDate),
    } satisfies InventorySnapshotRow
    const seriesKey = `${sku}::${store}`
    const current = latestBySeries.get(seriesKey)
    if (!current || rank > current.rank || (rank === current.rank && index > current.rowNumber)) {
      latestBySeries.set(seriesKey, { row, rank, rowNumber: index })
    }
  })

  return Array.from(latestBySeries.values()).map((entry) => entry.row)
}

const findMatchingHeader = (headers: string[], candidates: string[]) => {
  const headerMap = new Map(headers.map((header) => [normalizeColumnKey(header), header]))
  for (const candidate of candidates) {
    const match = headerMap.get(normalizeColumnKey(candidate))
    if (match) return match
  }
  return ""
}

const resolvePreferredHeader = (headers: string[], explicitValue: string, candidates: string[]) => {
  if (explicitValue && headers.includes(explicitValue)) return explicitValue
  return findMatchingHeader(headers, [explicitValue, ...candidates].filter(Boolean))
}

const csvEscapeValue = (value: string) => {
  if (!/[",\r\n]/.test(value)) return value
  return `"${value.replace(/"/g, '""')}"`
}

const capSalesCsvHistory = ({
  raw,
  dateFormat,
  skuColumnName,
  storeColumnName,
}: {
  raw: string
  dateFormat: string
  skuColumnName: string
  storeColumnName: string
}) => {
  const { headers, records } = parseCsvRecords(raw)
  const dateHeader = findMatchingHeader(headers, ["date"])
  if (!dateHeader || records.length === 0) {
    return { raw, removedRows: 0 }
  }

  const skuHeader = resolvePreferredHeader(headers, skuColumnName, ["sku", "sku_id", "item", "product"])
  const storeHeader = resolvePreferredHeader(headers, storeColumnName, ["store", "location", "warehouse", "shop", "branch"])
  const latestBySeries = new Map<string, number>()

  records.forEach((record) => {
    const parsedDate = parseDateByFormat(String(record[dateHeader] || ""), dateFormat)
    if (!parsedDate) return
    const sku = skuHeader ? String(record[skuHeader] || "").trim() || "SKU-1" : "SKU-1"
    const store = storeHeader ? String(record[storeHeader] || "").trim() || "location-1" : "location-1"
    const seriesKey = `${sku}::${store}`
    latestBySeries.set(seriesKey, Math.max(latestBySeries.get(seriesKey) ?? Number.NEGATIVE_INFINITY, parsedDate.getTime()))
  })

  const retainedRecords = records.filter((record) => {
    const parsedDate = parseDateByFormat(String(record[dateHeader] || ""), dateFormat)
    if (!parsedDate) return true
    const sku = skuHeader ? String(record[skuHeader] || "").trim() || "SKU-1" : "SKU-1"
    const store = storeHeader ? String(record[storeHeader] || "").trim() || "location-1" : "location-1"
    const latest = latestBySeries.get(`${sku}::${store}`)
    return latest === undefined || parsedDate.getTime() >= latest - MAX_FORECAST_HISTORY_DAYS * 86400000
  })

  const removedRows = records.length - retainedRecords.length
  if (removedRows === 0) return { raw, removedRows }

  const lines = [
    headers.map(csvEscapeValue).join(","),
    ...retainedRecords.map((record) => headers.map((header) => csvEscapeValue(String(record[header] ?? ""))).join(",")),
  ]
  return { raw: `${lines.join("\n")}\n`, removedRows }
}

const readApiError = async (res: Response) => {
  try {
    const payload = (await res.json()) as RestrictionErrorPayload
    return {
      code: payload.code,
      details: payload.details,
      helpCenterHref: payload.helpCenterHref || HELP_CENTER_HREF,
      message: payload.error || `request_failed_${res.status}`,
      retryAfterSeconds: payload.retryAfterSeconds,
    }
  } catch {
    return {
      code: `request_failed_${res.status}`,
      details: undefined,
      helpCenterHref: HELP_CENTER_HREF,
      message: `request_failed_${res.status}`,
      retryAfterSeconds: undefined,
    }
  }
}

const providerStatusMessage = (provider: ConnectorProvider, status: string) => {
  const label = provider === "bigcommerce" ? "BigCommerce" : provider.charAt(0).toUpperCase() + provider.slice(1)
  if (status === "missing_shop_parameter") return `${label} connection requires a store domain before redirecting.`
  if (status === "missing_code") return `${label} did not return an authorization code. The provider consent flow was not completed.`
  if (status === "missing_realm") return `${label} connected, but company access was not granted. Reconnect and choose a QuickBooks company.`
  if (status === "missing_context") return `${label} connected, but store context was not returned. Reinstall the app and try again.`
  if (status === "missing_credentials") return `${label} connected, but the app is missing required client credentials on the server.`
  if (status === "missing_spapi_config") return `${label} consent succeeded, but SP-API AWS signing credentials are not configured.`
  if (status === "csrf_mismatch") return `${label} rejected the callback because the security state token did not match. Restart the connection flow.`
  if (status === "token_exchange_failed") return `${label} authorization succeeded, but token exchange failed. Check app credentials and granted scopes.`
  if (status === "connected") return `${label} connected successfully.`
  return `${label} connection failed: ${status.replaceAll("_", " ")}.`
}

const connectorProviderToSourceProvider = (provider: ConnectorProvider) => (provider === "csv" ? "other" : provider)

const fetchForecastUsage = async () => {
  const res = await fetch("/api/forecast/usage", { cache: "no-store" })
  if (!res.ok) throw new Error("forecast_usage_unavailable")
  return (await res.json()) as ForecastUsage
}

export const useDataInputController = () => {
  const searchParams = useSearchParams()
  const { profile } = useProfile()

  const [provider, setProvider] = useState<ConnectorProvider>("csv")
  const [sources, setSources] = useState<DataSourceItem[]>([])
  const [auditEvents, setAuditEvents] = useState<DataSourceAuditEvent[]>([])
  const [healthSummary, setHealthSummary] = useState<HealthSummary | null>(null)
  const [healthProviders, setHealthProviders] = useState<HealthProviderRow[]>([])
  const [canManageSources, setCanManageSources] = useState(true)
  const [adaptersBySourceId, setAdaptersBySourceId] = useState<AdapterMap>({})
  const [adapterTemplates, setAdapterTemplates] = useState<AdapterTemplate[]>([])
  const [providerCatalog, setProviderCatalog] = useState<ProviderCatalog>({})
  const [providerBlueprints, setProviderBlueprints] = useState<ProviderBlueprintCatalog>({})

  const [selectedTables, setSelectedTables] = useState<string[]>([])
  const [syncMode, setSyncMode] = useState("manual")
  const [sourceConfig, setSourceConfig] = useState<ProviderSetupConfig>(defaultProviderSetupConfig("other"))

  const [importSummary, setImportSummary] = useState<ImportSummary>({ status: "idle", message: "" })

  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadedFile, setUploadedFile] = useState<File | null>(null)
  const [uploadedColumns, setUploadedColumns] = useState<string[]>([])
  const [uploadedFileText, setUploadedFileText] = useState("")
  const [preparedReportChoice, setPreparedReportChoice] = useState<StockReportProvider | null>()
  const [accountingExportImport, setAccountingExportImport] = useState<AccountingExportImport | null>(null)
  const pendingStart = useRef<{ file: File | null; config: string; id: string } | null>(null)
  const accountingExportFilesRef = useRef<AccountingExportFile[]>([])
  const fileSelectionVersion = useRef(0)
  const [mappingBeforeExport, setMappingBeforeExport] = useState<ColumnMappingSettings | null>(null)
  const [salesCsvSource, setSalesCsvSource] = useState<SalesCsvSource | null>(null)
  const [dateColumnName, setDateColumnName] = useState("")
  const [inventoryFile, setInventoryFile] = useState<File | null>(null)
  const [inventoryUploadedColumns, setInventoryUploadedColumns] = useState<string[]>([])
  const [inventoryCsv, setInventoryCsv] = useState<{ text: string } | null>(null)
  const [inventoryStatus, setInventoryStatus] = useState<InventorySnapshotStatus | null>(null)
  const [inventoryActionMessage, setInventoryActionMessage] = useState<string | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [isSubmittingForecast, setIsSubmittingForecast] = useState(false)
  const [runStatus, setRunStatus] = useState<StreamRunSummary | null>(null)
  const [latestRunId, setLatestRunId] = useState<string | null>(null)
  const [recentRuns, setRecentRuns] = useState<ForecastRunListItem[]>([])
  const [isRecentRunsLoading, setIsRecentRunsLoading] = useState(true)
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null)
  const [runActionMessage, setRunActionMessage] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [pageErrorDetails, setPageErrorDetails] = useState<PageErrorDetails | null>(null)
  const [isSavingForecastDefaults, setIsSavingForecastDefaults] = useState(false)
  const [forecastDefaultsMessage, setForecastDefaultsMessage] = useState<string | null>(null)
  const [forecastDefaultsIsError, setForecastDefaultsIsError] = useState(false)
  const [forecastUsage, setForecastUsage] = useState<ForecastUsage | null>(null)
  const [isForecastUsageLoading, setIsForecastUsageLoading] = useState(true)

  const [model, setModel] = useState("xgboost")
  const [mode, setMode] = useState("global")
  const [seasonality, setSeasonality] = useState("auto")
  const [dateFormat, setDateFormat] = useState("dd/mm/yyyy")
  const [skuColumnName, setSkuColumnName] = useState("")
  const [storeColumnName, setStoreColumnName] = useState("")
  const [targetVariable, setTargetVariable] = useState("quantity")
  const [onHandColumnName, setOnHandColumnName] = useState("")
  const [inventorySkuColumnName, setInventorySkuColumnName] = useState("")
  const [inventoryStoreColumnName, setInventoryStoreColumnName] = useState("")
  const [inventoryOnHandColumnName, setInventoryOnHandColumnName] = useState("")
  const [priceColumnName, setPriceColumnName] = useState("price")
  const [holidayColumnName, setHolidayColumnName] = useState("")
  const [promotionColumnName, setPromotionColumnName] = useState("")
  const [openStatusColumnName, setOpenStatusColumnName] = useState("")
  const [forecastHorizon, setForecastHorizon] = useState("30")
  const [portfolioUpdateMode, setPortfolioUpdateMode] = useState<"merge" | "replace">("merge")

  const currentColumnMapping = (): ColumnMappingSettings => ({
    dateFormat,
    skuColumnName,
    storeColumnName,
    targetVariable,
    onHandColumnName,
    priceColumnName,
    holidayColumnName,
    promotionColumnName,
    openStatusColumnName,
  })

  const applyColumnMapping = (mapping: ColumnMappingSettings) => {
    setDateFormat(mapping.dateFormat)
    setSkuColumnName(mapping.skuColumnName)
    setStoreColumnName(mapping.storeColumnName)
    setTargetVariable(mapping.targetVariable)
    setOnHandColumnName(mapping.onHandColumnName)
    setPriceColumnName(mapping.priceColumnName)
    setHolidayColumnName(mapping.holidayColumnName)
    setPromotionColumnName(mapping.promotionColumnName)
    setOpenStatusColumnName(mapping.openStatusColumnName)
  }

  /** The column mapping to save as tenant defaults: never the fixed columns of an export upload. */
  const columnMappingToPersist = () => mappingBeforeExport ?? currentColumnMapping()

  const rawPlan = String(profile?.tenant_plan || profile?.["custom:plan"] || "free").toLowerCase()
  const plan = (() => {
    if (rawPlan === "enterprise") return "enterprise"
    if (rawPlan === "professional" || rawPlan === "core" || rawPlan === "pro") return "professional"
    if (rawPlan === "launch") return "launch"
    return "free"
  })()
  const normalizedPlan = normalizeTenantPlan(plan)
  const availableLocalModels = useMemo(() => ["arima"], [])

  const availableGlobalModels = useMemo(() => ["xgboost"], [])

  const allowGlobal = availableGlobalModels.length > 0

  const availableModels = useMemo(() => {
    return mode === "global" ? availableGlobalModels : availableLocalModels
  }, [availableGlobalModels, availableLocalModels, mode])

  const activeSource = useMemo(() => sources.find((source) => source.provider === provider) || null, [sources, provider])
  const activeAdapter = activeSource?.id ? adaptersBySourceId[activeSource.id] || null : null
  const connectionState: ConnectorState = activeSource?.state || "not_connected"
  const connectedAccount = activeSource?.accountName || ""
  const connectedAt = activeSource?.connectedAt || null
  const activeDiagnostics = activeSource?.diagnostics || null
  const activeBlueprint = providerBlueprints[provider] || null
  const availableObjects = useMemo(() => {
    const catalogObjects = providerCatalog[provider]?.objects || []
    const savedObjects = activeSource?.availableTables || []
    return Array.from(new Set([...savedObjects, ...catalogObjects]))
  }, [activeSource?.availableTables, provider, providerCatalog])
  const defaultSelectedObjects = providerCatalog[provider]?.defaultSelected || []
  const effectiveSelectedTables = useMemo(
    () =>
      Array.from(
        new Set(
          [...selectedTables, sourceConfig.salesEntity, sourceConfig.catalogEntity, sourceConfig.inventoryEntity]
            .map((item) => item.trim())
            .filter(Boolean)
        )
      ),
    [selectedTables, sourceConfig.catalogEntity, sourceConfig.inventoryEntity, sourceConfig.salesEntity]
  )

  const loadConnectorState = async () => {
    const res = await fetch("/api/data-sources", { cache: "no-store" })
    if (!res.ok) throw new Error((await readApiError(res)).message)
    const payload = (await res.json()) as {
      canManageSources?: boolean
      items?: DataSourceItem[]
      audit?: DataSourceAuditEvent[]
      adapters?: AdapterMap
    }
    setSources(Array.isArray(payload.items) ? payload.items : [])
    setAuditEvents(Array.isArray(payload.audit) ? payload.audit : [])
    setCanManageSources(payload.canManageSources !== false)
    setAdaptersBySourceId(payload.adapters && typeof payload.adapters === "object" ? payload.adapters : {})
  }

  const loadAdapterTemplates = async () => {
    const res = await fetch("/api/data-sources/adapters/templates", { cache: "no-store" })
    if (!res.ok) throw new Error((await readApiError(res)).message)
    const payload = (await res.json()) as { items?: AdapterTemplate[] }
    setAdapterTemplates(Array.isArray(payload.items) ? payload.items : [])
  }

  const loadProviderCatalog = async () => {
    const res = await fetch("/api/data-sources/catalog", { cache: "no-store" })
    if (!res.ok) throw new Error((await readApiError(res)).message)
    const payload = (await res.json()) as { providers?: ProviderCatalog; blueprints?: ProviderBlueprintCatalog }
    setProviderCatalog(payload.providers && typeof payload.providers === "object" ? payload.providers : {})
    setProviderBlueprints(payload.blueprints && typeof payload.blueprints === "object" ? payload.blueprints : {})
  }

  const loadHealth = async () => {
    const res = await fetch("/api/data-sources/health", { cache: "no-store" })
    if (!res.ok) throw new Error((await readApiError(res)).message)
    const payload = (await res.json()) as { summary?: HealthSummary; providers?: HealthProviderRow[] }
    setHealthSummary(payload.summary || null)
    setHealthProviders(Array.isArray(payload.providers) ? payload.providers : [])
  }

  const loadRecentRuns = useCallback(async () => {
    setIsRecentRunsLoading(true)
    try {
      const recentRequest = fetch("/api/list-forecast-runs?limit=10", { cache: "no-store" })
      const activeItems: ForecastRunListItem[] = []
      let nextToken: string | null = null
      do {
        const params = new URLSearchParams({ limit: "100", activeOnly: "true" })
        if (nextToken) params.set("nextToken", nextToken)
        const activeRes = await fetch(`/api/list-forecast-runs?${params.toString()}`, { cache: "no-store" })
        if (!activeRes.ok) break
        const activePayload = (await activeRes.json()) as { items?: ForecastRunListItem[]; nextToken?: string | null }
        activeItems.push(...(Array.isArray(activePayload.items) ? activePayload.items : []))
        nextToken = typeof activePayload.nextToken === "string" && activePayload.nextToken ? activePayload.nextToken : null
      } while (nextToken)

      const recentRes = await recentRequest
      if (!recentRes.ok && activeItems.length === 0) return
      const recentPayload = recentRes.ok
        ? await recentRes.json() as { items?: ForecastRunListItem[] }
        : { items: [] as ForecastRunListItem[] }
      const recentItems = Array.isArray(recentPayload.items) ? recentPayload.items : []
      const items = Array.from(
        new Map([...activeItems, ...recentItems].map((run) => [run.runId, run])).values()
      ).sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))
      setRecentRuns(items)
      setLatestRunId(items[0]?.runId || null)
    } finally {
      setIsRecentRunsLoading(false)
    }
  }, [])

  const cancelStaleRun = useCallback(async (runId: string) => {
    setCancellingRunId(runId)
    setRunActionMessage(null)
    try {
      const res = await fetch(`/api/forecast/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" })
      const payload = await res.json() as { message?: string; error?: string; run?: ForecastRunListItem }
      if (!res.ok) throw new Error(payload.error || payload.message || "The run could not be cancelled.")
      setRunActionMessage(payload.message || "The stale run was cancelled. Completed forecast data was not changed.")
      if (runStatus?.runId === runId) {
        setRunStatus((previous) => ({ ...(previous || {}), ...(payload.run || {}), status: "CANCELLED" }))
      }
      await loadRecentRuns()
    } catch (error) {
      setRunActionMessage(error instanceof Error ? error.message : "The run could not be cancelled.")
    } finally {
      setCancellingRunId(null)
    }
  }, [loadRecentRuns, runStatus?.runId])

  const loadForecastUsage = useCallback(async () => {
    setIsForecastUsageLoading(true)
    try {
      setForecastUsage(await fetchForecastUsage())
    } catch {
      setForecastUsage(null)
    } finally {
      setIsForecastUsageLoading(false)
    }
  }, [])

  const loadInventoryStatus = async () => {
    const res = await fetch("/api/inventory-snapshot", { cache: "no-store" })
    if (!res.ok) throw new Error((await readApiError(res)).message)
    const payload = (await res.json()) as InventorySnapshotStatus
    setInventoryStatus(payload)
  }

  useEffect(() => {
    if (!availableModels.includes(model)) setModel(availableModels[0])
    if (!allowGlobal && mode === "global") setMode("local")
  }, [allowGlobal, availableModels, model, mode])

  useEffect(() => {
    if (!uploadedFileText) return
    const { headers, records } = parseCsvRecords(uploadedFileText)
    const dateHeader = resolvePreferredHeader(headers, "", ["date", "day", "transaction_date"])
    const sampleDate = dateHeader ? String(records.find((record) => record[dateHeader])?.[dateHeader] || "") : ""
    if (/^\d{4}-\d{1,2}-\d{1,2}/.test(sampleDate)) setDateFormat("yyyy-mm-dd")
    else if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(sampleDate)) setDateFormat("dd/mm/yyyy")

    const skuHeader = resolvePreferredHeader(headers, skuColumnName, ["sku", "sku_id", "item", "product"])
    const storeHeader = resolvePreferredHeader(headers, storeColumnName, ["store", "location", "warehouse"])
    const series = new Set(records.map((record) => `${record[skuHeader] || ""}::${storeHeader ? record[storeHeader] || "Unknown" : "Unknown"}`).filter((key) => !key.startsWith("::")))
    if (series.size >= 3 && allowGlobal) {
      setMode("global")
      setModel("xgboost")
    } else {
      setMode("local")
      setModel("arima")
    }
  }, [allowGlobal, skuColumnName, storeColumnName, uploadedFileText])

  useEffect(() => {
    const loadDefaults = async () => {
      try {
        const [settingsRes] = await Promise.all([
          fetch("/api/tenant-settings"),
          loadConnectorState(),
          loadAdapterTemplates(),
          loadProviderCatalog(),
          loadRecentRuns(),
          loadInventoryStatus(),
          loadForecastUsage(),
        ])
        await loadHealth()
        if (settingsRes.ok) {
          const data = await settingsRes.json()
          if (data?.model) setModel(String(data.model))
          if (data?.mode) setMode(String(data.mode))
          if (data?.seasonality) setSeasonality(String(data.seasonality))
          if (data?.dateFormat) setDateFormat(String(data.dateFormat))
          if (Object.prototype.hasOwnProperty.call(data || {}, "skuColumnName")) setSkuColumnName(String(data.skuColumnName || ""))
          if (Object.prototype.hasOwnProperty.call(data || {}, "storeColumnName")) setStoreColumnName(String(data.storeColumnName || ""))
          if (data?.targetVariable) setTargetVariable(String(data.targetVariable))
          if (Object.prototype.hasOwnProperty.call(data || {}, "onHandColumnName")) setOnHandColumnName(String(data.onHandColumnName || ""))
          if (data?.priceColumnName) setPriceColumnName(String(data.priceColumnName))
          if (data?.holidayColumnName) setHolidayColumnName(String(data.holidayColumnName))
          if (data?.promotionColumnName) setPromotionColumnName(String(data.promotionColumnName))
          if (data?.openStatusColumnName) setOpenStatusColumnName(String(data.openStatusColumnName))
          const parsedHorizon = Number(data?.forecastHorizon)
          if (Number.isFinite(parsedHorizon) && parsedHorizon > 0) {
            setForecastHorizon(String(Math.floor(parsedHorizon)))
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "failed_to_load_data_input"
        setPageError(message)
        setPageErrorDetails(buildPageErrorDetails({ message }))
      }
    }
    void loadDefaults()
  }, [loadForecastUsage, loadRecentRuns])

  useEffect(() => {
    const providers: ConnectorProvider[] = ["shopify", "quickbooks", "bigcommerce", "amazon"]
    for (const key of providers) {
      const status = searchParams.get(key)
      if (!status) continue
      if (status === "connected") {
        setImportSummary({ status: "success", message: providerStatusMessage(key, status) })
        void loadConnectorState()
        void loadHealth()
        void loadProviderCatalog()
        return
      }
      setImportSummary({ status: "error", message: providerStatusMessage(key, status) })
      return
    }
  }, [searchParams])

  useEffect(() => {
    if (activeSource) {
      setSelectedTables(activeSource.selectedTables || [])
      setSyncMode(activeSource.syncMode || "manual")
      setSourceConfig(activeSource.sourceConfig || defaultProviderSetupConfig(connectorProviderToSourceProvider(provider)))
      return
    }
    setSelectedTables([])
    setSyncMode("manual")
    setSourceConfig(defaultProviderSetupConfig(connectorProviderToSourceProvider(provider)))
  }, [activeSource, provider])

  useRunStatusStream(runStatus?.runId, setRunStatus)

  const hasActiveRuns = recentRuns.some((run) => ["QUEUED", "DISPATCHING", "RUNNING"].includes(String(run.status || "").toUpperCase()))
  useEffect(() => {
    if (!hasActiveRuns) return
    const timer = window.setInterval(() => void loadRecentRuns(), 10_000)
    return () => window.clearInterval(timer)
  }, [hasActiveRuns, loadRecentRuns])

  const failFileSelection = (message: string, code?: string) => {
    setPageError(message)
    setPageErrorDetails(buildPageErrorDetails({ code, message }))
  }

  const acceptSalesCsv = (file: File, raw: string) => {
    const structuralValidation = validateCsvStructure(raw, normalizedPlan, { enforceRowLimit: false })
    if (!structuralValidation.ok) {
      setUploadedColumns([])
      setUploadedFileText("")
      setUploadedFile(null)
      setAccountingExportImport(null)
      failFileSelection(structuralValidation.message, structuralValidation.code)
      setIsProcessing(false)
      return false
    }
    const headers = parseCsvHeaderLine(raw.split(/\r?\n/, 1)[0] || "")
    setUploadedColumns(headers)
    setUploadedFileText(raw)
    setPageError(null)
    setPageErrorDetails(null)
    setUploadedFile(file)
    return true
  }

  const csvHeaders = (raw: string) => parseCsvHeaderLine(raw.split(/\r?\n/, 1)[0] || "")

  /** Renames one header of a CSV, moving any existing column with the target name out of the way. */
  const renameCsvHeader = (raw: string, from: string, to: string) => {
    const newline = raw.search(/\r?\n/)
    const headerLine = newline >= 0 ? raw.slice(0, newline) : raw
    const rest = newline >= 0 ? raw.slice(newline) : ""
    const renamed = parseCsvLine(headerLine).map((cell) => {
      if (cell === from) return to
      if (normalizeColumnKey(cell) === normalizeColumnKey(to)) return `${cell}_original`
      return cell
    })
    return renamed.map(csvEscapeValue).join(",") + rest
  }

  // The forecast pipeline reads the column named "date", so a different chosen column is renamed to it.
  const applySalesCsvDateColumn = (source: SalesCsvSource, column: string) => {
    const existingDateHeader = source.headers.find((header) => normalizeColumnKey(header) === "date")
    if (!column || column === existingDateHeader) return { file: source.file, text: source.text }
    const text = renameCsvHeader(source.text, column, "date")
    return { file: new File([text], source.file.name, { type: source.file.type || "text/csv" }), text }
  }

  const selectDateColumn = (column: string) => {
    if (!salesCsvSource) return
    setDateColumnName(column)
    const applied = applySalesCsvDateColumn(salesCsvSource, column)
    acceptSalesCsv(applied.file, applied.text)
  }

  const applyAccountingConversion = (
    selected: AccountingExportFile[],
    options: AccountingExportOptions,
    originalFileNames: string[],
    precomputed?: AccountingExportResult,
  ) => {
    const conversion = precomputed ?? convertAccountingExports(selected, options)
    if (!conversion.ok) {
      setUploadedColumns([])
      setUploadedFileText("")
      setUploadedFile(null)
      setAccountingExportImport(null)
      accountingExportFilesRef.current = conversion.canUseDescriptions ? selected : []
      failFileSelection(conversion.message, conversion.canUseDescriptions ? "DESCRIPTION_SKUS_AVAILABLE" : "UPLOAD_EXPORT_NOT_RECOGNISED")
      setIsProcessing(false)
      return false
    }
    const prefix = conversion.stats.source === "xero_invoices" ? "xero" : "myob"
    const baseName = originalFileNames.length === 1 ? originalFileNames[0].replace(/\.(csv|txt)$/i, "") : `${originalFileNames.length}-files`
    const safeBaseName = baseName.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "export"
    const convertedFile = new File([conversion.csv], `${prefix}-${safeBaseName}-sales-history.csv`, { type: "text/csv" })
    if (convertedFile.size > MAX_UPLOAD_BYTES) {
      setAccountingExportImport(null)
      failFileSelection("The converted sales history is larger than 10MB. Export a shorter date range and try again.", "UPLOAD_FILE_TOO_LARGE")
      setIsProcessing(false)
      return false
    }
    // The converted file always uses these columns, like a connected-source import. They apply to this
    // upload only: the mapping in place before is kept for saving and restored on the next normal CSV.
    setMappingBeforeExport((previous) => previous ?? currentColumnMapping())
    setDateFormat(ACCOUNTING_EXPORT_OUTPUT.dateFormat)
    setSkuColumnName(ACCOUNTING_EXPORT_OUTPUT.skuColumn)
    setStoreColumnName(conversion.hasStore ? ACCOUNTING_EXPORT_OUTPUT.storeColumn : "")
    setTargetVariable(ACCOUNTING_EXPORT_OUTPUT.quantityColumn)
    setPriceColumnName(ACCOUNTING_EXPORT_OUTPUT.priceColumn)
    setOnHandColumnName("")
    setHolidayColumnName("")
    setPromotionColumnName("")
    setOpenStatusColumnName("")
    setSalesCsvSource(null)
    setDateColumnName("")
    if (!acceptSalesCsv(convertedFile, conversion.csv)) return false
    accountingExportFilesRef.current = selected
    setAccountingExportImport({
      originalFileNames,
      stats: conversion.stats,
      warnings: conversion.warnings,
      storeOptions: conversion.storeOptions,
      storeField: conversion.storeField,
      useDescriptionWhenNoItemCode: Boolean(options.useDescriptionWhenNoItemCode),
    })
    return true
  }

  /** Re-runs the export conversion with a different store or SKU choice. Keeps the current upload if it fails. */
  const updateAccountingExportOptions = (changes: AccountingExportOptions) => {
    const current = accountingExportImport
    const files = accountingExportFilesRef.current
    if (!current || files.length === 0) return
    const options: AccountingExportOptions = {
      storeField: current.storeField,
      useDescriptionWhenNoItemCode: current.useDescriptionWhenNoItemCode,
      ...changes,
    }
    const preview = convertAccountingExports(files, options)
    if (!preview.ok) {
      failFileSelection(preview.message, "UPLOAD_EXPORT_NOT_RECOGNISED")
      return
    }
    applyAccountingConversion(files, options, current.originalFileNames, preview)
  }

  const processSelectedFiles = async (files: File[]) => {
    if (files.length === 0) return
    const version = ++fileSelectionVersion.current
    setPreparedReportChoice(undefined)
    setIsProcessing(false)
    setUploadProgress(0)
    setUploadedFile(null)
    setUploadedColumns([])
    setUploadedFileText("")
    setSalesCsvSource(null)
    setAccountingExportImport(null)
    accountingExportFilesRef.current = []
    if (files.some((file) => !/\.(csv|txt)$/i.test(file.name))) {
      failFileSelection(
        "Only CSV files, or sales exports from Xero (.csv) and MYOB (.txt), are supported for the main forecast upload.",
        "UPLOAD_FILE_TYPE_NOT_ALLOWED",
      )
      return
    }
    if (files.reduce((bytes, file) => bytes + file.size, 0) > MAX_ACCOUNTING_EXPORT_BYTES) {
      failFileSelection("The selected file is too large. Limit CSVs to 10MB and the combined accounting files to 50MB.", "UPLOAD_FILE_TOO_LARGE")
      return
    }
    setIsProcessing(true)
    let selected: { name: string; text: string }[]
    try {
      selected = await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() })))
    } catch {
      if (version !== fileSelectionVersion.current) return
      setUploadedColumns([])
      setUploadedFileText("")
      failFileSelection("The uploaded CSV could not be read. Please download it again and retry.")
      setIsProcessing(false)
      return
    }

    if (version !== fileSelectionVersion.current) return
    const detectedSources = selected.map((file) => detectAccountingExport(file.text))
    if (files.length > 1 && detectedSources.every((source) => source === null)) {
      failFileSelection(
        "Select one CSV at a time. Several files can only be uploaded together when they're all Xero or all MYOB exports.",
        "UPLOAD_FILE_TYPE_NOT_ALLOWED",
      )
      setIsProcessing(false)
      return
    }
    const isAccountingExport = files.length > 1 || detectedSources.some((source) => source !== null)
    if (!isAccountingExport) {
      const [file] = files
      if (!file.name.toLowerCase().endsWith(".csv")) {
        failFileSelection(
          "This .txt file isn't a recognised MYOB item sales export. Upload a CSV, or the MYOB export without editing it.",
          "UPLOAD_FILE_TYPE_NOT_ALLOWED",
        )
        setIsProcessing(false)
        return
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        failFileSelection("The selected file is too large. Limit uploads to 10MB or less.", "UPLOAD_FILE_TOO_LARGE")
        setIsProcessing(false)
        return
      }
      setAccountingExportImport(null)
      accountingExportFilesRef.current = []
      if (mappingBeforeExport) {
        applyColumnMapping(mappingBeforeExport)
        setMappingBeforeExport(null)
      }
      const source: SalesCsvSource = { file, text: selected[0].text, headers: csvHeaders(selected[0].text) }
      const guessedDateColumn = guessDateColumn(source.headers)
      setSalesCsvSource(source)
      setDateColumnName(guessedDateColumn)
      const applied = applySalesCsvDateColumn(source, guessedDateColumn)
      if (!acceptSalesCsv(applied.file, applied.text)) {
        setSalesCsvSource(null)
        return
      }
    } else {
      if (!applyAccountingConversion(selected, {}, files.map((file) => file.name))) return
    }

    setUploadProgress(100)
    setIsProcessing(false)
  }

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ""
    if (files.length > 0) void processSelectedFiles(files)
  }

  const handleFileDrop = (files: File[]) => {
    void processSelectedFiles(files)
  }

  const saveInventoryRows = async (rows: InventorySnapshotRow[], sourceType: "sales_csv" | "inventory_csv") => {
    if (rows.length === 0) return false

    const res = await fetch("/api/inventory-snapshot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rows,
        sourceType,
        asOfDate: getSnapshotAsOfDate(rows),
      }),
    })
    if (!res.ok) {
      throw new Error((await readApiError(res)).message)
    }

    const payload = (await res.json()) as InventorySnapshotStatus & { rowCount?: number }
    setInventoryStatus({
      hasSnapshot: true,
      metadata: payload.metadata,
      rowCount: Number(payload.rowCount ?? rows.length),
    })
    return true
  }

  const handleInventoryFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    await processInventorySnapshotFile(file)
  }

  const handleInventoryFileDrop = async (file: File) => {
    await processInventorySnapshotFile(file)
  }

  const processInventorySnapshotFile = async (file: File) => {
    const lowerName = file.name.toLowerCase()
    if (!lowerName.endsWith(".csv")) {
      setInventoryActionMessage("Inventory snapshot must be uploaded as a CSV file.")
      return
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setInventoryActionMessage("Inventory snapshot file is too large. Maximum size is 10MB.")
      return
    }

    setInventoryActionMessage(null)
    setInventoryFile(file)
    try {
      const raw = await file.text()
      const structuralValidation = validateCsvStructure(raw, normalizedPlan)
      if (!structuralValidation.ok) {
        setInventoryActionMessage(structuralValidation.message)
        return
      }
      const { headers } = parseCsvRecords(raw)
      const parsed = parseInventoryRowsFromSnapshotCsv(raw, inventorySkuColumnName, inventoryStoreColumnName, inventoryOnHandColumnName)
      setInventoryUploadedColumns(headers)
      setInventoryCsv({ text: raw })
      setInventorySkuColumnName(parsed.matchedSkuHeader || "")
      setInventoryStoreColumnName(parsed.matchedStoreHeader || "")
      setInventoryOnHandColumnName(parsed.matchedOnHandHeader || "")
      if (parsed.error) setInventoryActionMessage(parsed.error)
    } catch (error) {
      setInventoryActionMessage(error instanceof Error ? error.message : "Failed to process inventory snapshot file.")
    }
  }

  const clearInventorySnapshot = async () => {
    setInventoryActionMessage(null)
    try {
      const res = await fetch("/api/inventory-snapshot", { method: "DELETE" })
      if (!res.ok) {
        throw new Error((await readApiError(res)).message)
      }
      setInventoryFile(null)
      setInventoryCsv(null)
      setInventoryUploadedColumns([])
      setInventoryStatus({ hasSnapshot: false, metadata: null, rowCount: 0 })
      setInventoryActionMessage("Inventory snapshot removed. Replenishment will fall back to estimated stock.")
    } catch (error) {
      setInventoryActionMessage(error instanceof Error ? error.message : "Failed to remove inventory snapshot.")
    }
  }

  useEffect(() => {
    if (uploadedColumns.length === 0) return
    setSkuColumnName((prev) =>
      uploadedColumns.includes(prev) ? prev : findMatchingHeader(uploadedColumns, ["sku", "sku_id", "skuid", "product", "productid", "product_id", "item", "itemid", "item_id"]) || prev
    )
    setStoreColumnName((prev) =>
      uploadedColumns.includes(prev) ? prev : findMatchingHeader(uploadedColumns, ["location", "store", "storeid", "store_id", "storename", "store_name", "shop", "shopid", "shop_id", "outlet", "outletid", "outlet_id", "branch", "branchid", "branch_id"]) || prev
    )
    setTargetVariable((prev) =>
      uploadedColumns.includes(prev) ? prev : findMatchingHeader(uploadedColumns, ["quantity", "qty", "demand", "sales", "units", "volume"]) || prev
    )
    setOnHandColumnName((prev) =>
      uploadedColumns.includes(prev)
        ? prev
        : findMatchingHeader(uploadedColumns, ["on_hand", "onhand", "remaining_stock", "remainingstocks", "stock_on_hand", "inventory", "inventory_on_hand"]) || prev
    )
    setPriceColumnName((prev) =>
      uploadedColumns.includes(prev) ? prev : findMatchingHeader(uploadedColumns, ["price", "unitprice", "sellingprice", "saleprice", "avgprice"]) || prev
    )
    setHolidayColumnName((prev) =>
      uploadedColumns.includes(prev) ? prev : findMatchingHeader(uploadedColumns, ["isholiday", "holiday", "holidayflag", "is_holiday"])
    )
    setPromotionColumnName((prev) =>
      uploadedColumns.includes(prev) ? prev : findMatchingHeader(uploadedColumns, ["promotion", "promo", "promotionflag", "is_promotion"])
    )
    setOpenStatusColumnName((prev) =>
      uploadedColumns.includes(prev) ? prev : findMatchingHeader(uploadedColumns, ["isshopopened", "isstoreopen", "isopen", "storeopen", "shopopen", "openflag"])
    )
  }, [uploadedColumns])

  useEffect(() => {
    if (!inventoryCsv || !inventorySkuColumnName || !inventoryOnHandColumnName) return
    const parsed = parseInventoryRowsFromSnapshotCsv(inventoryCsv.text, inventorySkuColumnName, inventoryStoreColumnName, inventoryOnHandColumnName)
    if (parsed.error || parsed.rows.length === 0) {
      setInventoryActionMessage(parsed.error || "No valid inventory rows were found.")
      return
    }
    void saveInventoryRows(parsed.rows, "inventory_csv").then(() => {
      setInventoryActionMessage(`Inventory snapshot mapped for ${parsed.rows.length} SKU-location pairs.`)
    }).catch((error) => {
      setInventoryActionMessage(error instanceof Error ? error.message : "Failed to apply inventory snapshot mapping.")
    })
  }, [inventoryCsv, inventoryOnHandColumnName, inventorySkuColumnName, inventoryStoreColumnName])

  const targetColumnValidation = useMemo<TargetColumnValidationSummary | null>(() => {
    if (!uploadedFileText || !targetVariable) return null

    const cappedHistory = capSalesCsvHistory({ raw: uploadedFileText, dateFormat, skuColumnName, storeColumnName })
    const { headers, records } = parseCsvRecords(cappedHistory.raw)
    if (headers.length === 0 || records.length === 0) return null

    const resolvedTargetColumn = resolvePreferredHeader(headers, targetVariable, [
      "quantity",
      "qty",
      "demand",
      "sales",
      "units",
      "volume",
    ])
    if (!resolvedTargetColumn) {
      return {
        targetColumn: null,
        totalRows: records.length,
        validRows: 0,
        invalidRowCount: records.length,
        exampleInvalidRows: [],
      }
    }

    const resolvedSkuColumn = resolvePreferredHeader(headers, skuColumnName, [
      "sku",
      "sku_id",
      "skuid",
      "product",
      "productid",
      "product_id",
      "item",
      "itemid",
      "item_id",
    ])
    const resolvedStoreColumn = resolvePreferredHeader(headers, storeColumnName, [
      "location",
      "store",
      "storeid",
      "store_id",
      "storename",
      "store_name",
      "shop",
      "shopid",
      "shop_id",
      "outlet",
      "outletid",
      "outlet_id",
      "branch",
      "branchid",
      "branch_id",
    ])

    let validRows = 0
    const exampleInvalidRows: TargetColumnValidationSummary["exampleInvalidRows"] = []

    records.forEach((record, index) => {
      const rawValue = String(record[resolvedTargetColumn] || "").trim()
      const parsedValue = Number(rawValue)
      if (rawValue && Number.isFinite(parsedValue)) {
        validRows += 1
        return
      }

      if (exampleInvalidRows.length < 5) {
        exampleInvalidRows.push({
          rowNumber: index + 2,
          rawValue,
          sku: resolvedSkuColumn ? String(record[resolvedSkuColumn] || "").trim() || null : null,
          store: resolvedStoreColumn ? String(record[resolvedStoreColumn] || "").trim() || null : null,
          reason: rawValue ? "non-numeric or infinite" : "blank",
        })
      }
    })

    return {
      targetColumn: resolvedTargetColumn,
      totalRows: records.length,
      validRows,
      invalidRowCount: records.length - validRows,
      exampleInvalidRows,
    }
  }, [dateFormat, uploadedFileText, targetVariable, skuColumnName, storeColumnName])

  const localSeriesEstimate = useMemo<LocalSeriesEstimate | null>(() => {
    if (!uploadedFileText) return null
    const cappedHistory = capSalesCsvHistory({ raw: uploadedFileText, dateFormat, skuColumnName, storeColumnName })
    const { headers, records } = parseCsvRecords(cappedHistory.raw)
    if (headers.length === 0 || records.length === 0) return null

    const resolvedSkuColumn = resolvePreferredHeader(headers, skuColumnName, [
      "sku",
      "sku_id",
      "skuid",
      "product",
      "productid",
      "product_id",
      "item",
      "itemid",
      "item_id",
    ])
    const resolvedStoreColumn = resolvePreferredHeader(headers, storeColumnName, [
      "location",
      "store",
      "storeid",
      "store_id",
      "storename",
      "store_name",
      "shop",
      "shopid",
      "shop_id",
      "outlet",
      "outletid",
      "outlet_id",
      "branch",
      "branchid",
      "branch_id",
    ])

    const skuKeys = new Set<string>()
    const seriesKeys = new Set<string>()
    records.forEach((record) => {
      const skuValue = resolvedSkuColumn ? String(record[resolvedSkuColumn] || "").trim() : ""
      const storeValue = resolvedStoreColumn ? String(record[resolvedStoreColumn] || "").trim() : ""
      const normalizedSku = skuValue || "SKU-1"
      skuKeys.add(normalizedSku)
      seriesKeys.add(`${normalizedSku}::${storeValue || "location-1"}`)
    })

    return {
      count: seriesKeys.size,
      skuCount: skuKeys.size,
      skuColumn: resolvedSkuColumn || null,
      storeColumn: resolvedStoreColumn || null,
    }
  }, [dateFormat, uploadedFileText, skuColumnName, storeColumnName])

  const pendingSkuRuns = useMemo<number | null>(() => {
    if (uploadedFile) return localSeriesEstimate?.skuCount ?? null
    const importedSkuCount = Number(activeSource?.latestImport?.uniqueSkus)
    return Number.isFinite(importedSkuCount) && importedSkuCount > 0 ? Math.floor(importedSkuCount) : null
  }, [activeSource?.latestImport?.uniqueSkus, localSeriesEstimate?.skuCount, uploadedFile])

  const retryingSelectedFile = Boolean(pendingStart.current && pendingStart.current.file === uploadedFile)
  const forecastQuotaExceeded = Boolean(
    !retryingSelectedFile && forecastUsage &&
    forecastUsage.skuRunsRemaining !== null &&
    pendingSkuRuns !== null &&
    pendingSkuRuns > forecastUsage.skuRunsRemaining
  )

  const handleConnect = async ({
    accountName,
    accountId,
    availableTables,
    selectedTables: selectedObjects,
  }: {
    accountName: string
    accountId: string
    availableTables: string[]
    selectedTables: string[]
  }) => {
    if (!canManageSources) return
    if (provider === "csv") {
      setImportSummary({ status: "success", message: "CSV upload mode selected. No external source connection required." })
      return
    }
    const tablesQuery = encodeURIComponent(selectedObjects.join(","))
    const allTablesQuery = encodeURIComponent(availableTables.join(","))
    if (provider === "shopify") {
      const shop = accountName.trim().toLowerCase()
      window.location.assign(`/api/data-sources/shopify/start?shop=${encodeURIComponent(shop)}&tables=${tablesQuery}&allTables=${allTablesQuery}`)
      return
    }
    if (provider === "quickbooks") {
      window.location.assign(`/api/data-sources/quickbooks/start?tables=${tablesQuery}&allTables=${allTablesQuery}`)
      return
    }
    if (provider === "bigcommerce") {
      window.location.assign(`/api/data-sources/bigcommerce/start?tables=${tablesQuery}&allTables=${allTablesQuery}`)
      return
    }
    if (provider === "amazon") {
      window.location.assign(`/api/data-sources/amazon/start?tables=${tablesQuery}&allTables=${allTablesQuery}`)
      return
    }
    setImportSummary({ status: "running", message: "Connecting source..." })
    try {
      const res = await fetch("/api/data-sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          accountName,
          accountId,
          availableTables,
          selectedTables: selectedObjects,
          sourceConfig,
        }),
      })
      if (!res.ok) throw new Error((await readApiError(res)).message)
      await loadConnectorState()
      await loadHealth()
      await loadProviderCatalog()
      setImportSummary({ status: "success", message: `${accountName} connected successfully.` })
    } catch (error) {
      setImportSummary({
        status: "error",
        message: error instanceof Error ? error.message : "failed_to_connect_source",
      })
    }
  }

  const handleDisconnect = async () => {
    if (!activeSource?.id || !canManageSources) return
    setImportSummary({ status: "running", message: "Disconnecting source..." })
    try {
      const res = await fetch(`/api/data-sources/${encodeURIComponent(activeSource.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: "not_connected", selectedTables: [] }),
      })
      if (!res.ok) throw new Error((await readApiError(res)).message)
      await loadConnectorState()
      await loadHealth()
      await loadProviderCatalog()
      setImportSummary({ status: "success", message: "Source disconnected." })
    } catch (error) {
      setImportSummary({
        status: "error",
        message: error instanceof Error ? error.message : "failed_to_disconnect_source",
      })
    }
  }

  const saveSourceConfiguration = async () => {
    if (!activeSource?.id || !canManageSources) return
    setImportSummary({ status: "running", message: "Saving source configuration..." })
    try {
      const res = await fetch(`/api/data-sources/${encodeURIComponent(activeSource.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          availableTables: availableObjects,
          selectedTables: effectiveSelectedTables,
          syncMode,
          sourceConfig,
          adapter: provider === "other" ? activeAdapter : undefined,
        }),
      })
      if (!res.ok) throw new Error((await readApiError(res)).message)
      await loadConnectorState()
      await loadHealth()
      setImportSummary({ status: "success", message: "Source configuration saved." })
    } catch (error) {
      setImportSummary({
        status: "error",
        message: error instanceof Error ? error.message : "failed_to_save_source_configuration",
      })
    }
  }

  const saveForecastDefaults = async () => {
    if (!canManageSources || isSavingForecastDefaults) return
    setIsSavingForecastDefaults(true)
    setForecastDefaultsMessage(null)
    setForecastDefaultsIsError(false)
    try {
      const res = await fetch("/api/tenant-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          mode,
          seasonality,
          ...columnMappingToPersist(),
          forecastHorizon: Number(forecastHorizon),
        }),
      })
      if (!res.ok) throw new Error((await readApiError(res)).message)
      setForecastDefaultsMessage(
        mappingBeforeExport
          ? "Forecast defaults saved. Column mappings from the export apply to this upload only."
          : "Forecast defaults saved.",
      )
    } catch (error) {
      setForecastDefaultsIsError(true)
      setForecastDefaultsMessage(error instanceof Error ? error.message : "failed_to_save_forecast_defaults")
    } finally {
      setIsSavingForecastDefaults(false)
    }
  }

  const runImportNow = async () => {
    if (!activeSource?.id) return
    if (effectiveSelectedTables.length === 0) {
      setImportSummary({ status: "error", message: "Choose at least one table/object before importing." })
      return
    }

    setImportSummary({ status: "running", message: "Import in progress..." })
    try {
      const saveRes = await fetch(`/api/data-sources/${encodeURIComponent(activeSource.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          availableTables: availableObjects,
          selectedTables: effectiveSelectedTables,
          syncMode,
          sourceConfig,
        }),
      })
      if (!saveRes.ok) throw new Error((await readApiError(saveRes)).message)

      const res = await fetch(`/api/data-sources/${encodeURIComponent(activeSource.id)}/sync`, { method: "POST" })
      if (!res.ok) throw new Error((await readApiError(res)).message)
      const payload = (await res.json()) as { run?: { message?: string } }

      await loadConnectorState()
      await loadHealth()
      setImportSummary({
        status: "success",
        message: payload?.run?.message || `Imported ${effectiveSelectedTables.length} table(s).`,
      })
    } catch (error) {
      setImportSummary({
        status: "error",
        message: error instanceof Error ? error.message : "failed_to_run_import",
      })
    }
  }

  const runDueImports = async () => {
    if (!canManageSources) return
    setImportSummary({ status: "running", message: "Running due imports..." })
    try {
      const res = await fetch("/api/data-sources/sync-due", { method: "POST" })
      if (!res.ok) throw new Error((await readApiError(res)).message)
      const payload = (await res.json()) as { processed?: number; success?: number; failed?: number }
      await loadConnectorState()
      await loadHealth()
      setImportSummary({
        status: payload.failed && payload.failed > 0 ? "error" : "success",
        message: `Processed ${payload.processed ?? 0} due source(s): ${payload.success ?? 0} succeeded, ${payload.failed ?? 0} failed.`,
      })
    } catch (error) {
      setImportSummary({
        status: "error",
        message: error instanceof Error ? error.message : "failed_to_run_due_imports",
      })
    }
  }

  const buildForecastRunAssumptionsPrompt = (): ForecastRunAssumptionsPrompt | null => {
    if (!uploadedFileText || !targetVariable) return null

    const cappedHistory = capSalesCsvHistory({ raw: uploadedFileText, dateFormat, skuColumnName, storeColumnName })
    const { headers, records } = parseCsvRecords(cappedHistory.raw)
    if (headers.length === 0 || records.length === 0) return null

    const dateHeader = findMatchingHeader(headers, ["date"])
    const targetHeader = headers.includes(targetVariable) ? targetVariable : findMatchingHeader(headers, [targetVariable])
    if (!dateHeader || !targetHeader) return null

    const parsedRows = records
      .map((record) => {
        const parsedDate = parseDateByFormat(record[dateHeader] || "", dateFormat)
        const targetValue = toNumberOrNull(record[targetHeader])
        return {
          record,
          date: parsedDate,
          targetValue,
        }
      })
      .filter((row) => row.date && row.targetValue !== null) as Array<{ record: ParsedCsvRecord; date: Date; targetValue: number }>

    if (parsedRows.length === 0) return null

    const lastObservedDate = parsedRows.reduce((latest, row) => (row.date > latest ? row.date : latest), parsedRows[0].date)
    const horizonDays = Math.max(1, Number.parseInt(forecastHorizon, 10) || 30)
    const forecastWindowStart = toIsoDate(addDaysUtc(lastObservedDate, 1))
    const forecastWindowEnd = toIsoDate(addDaysUtc(lastObservedDate, horizonDays))

    const stateHeader = findMatchingHeader(headers, ["state", "storestate", "regionstate"])
    const stateCandidates = stateHeader
      ? Array.from(new Set(parsedRows.map((row) => (row.record[stateHeader] || "").trim()).filter(Boolean))).sort()
      : []

    const positiveSales = parsedRows.map((row) => row.targetValue).filter((value) => value > 0)
    const baselineSales = median(positiveSales) ?? median(parsedRows.map((row) => row.targetValue)) ?? 0
    const lowSalesThreshold = baselineSales > 0 ? baselineSales * 0.05 : 0

    const detectedClosedWeekdays: ForecastClosedWeekdaySuggestion[] = []
    const openHeader = headers.includes(openStatusColumnName) ? openStatusColumnName : findMatchingHeader(headers, [openStatusColumnName])
    if (openStatusColumnName && openHeader) {
      for (let weekday = 1; weekday <= 7; weekday += 1) {
        const weekdayRows = parsedRows.filter((row) => row.date.getUTCDay() === (weekday % 7))
        if (weekdayRows.length < 3) continue

        const lowSalesRows = weekdayRows.filter((row) => row.targetValue <= lowSalesThreshold)
        const closedRows = weekdayRows.filter((row) => toBooleanFlag(row.record[openHeader]) === false)
        const lowSalesShare = lowSalesRows.length / weekdayRows.length
        const closedShare = closedRows.length / weekdayRows.length
        const averageSales = weekdayRows.reduce((sum, row) => sum + row.targetValue, 0) / weekdayRows.length
        const isStrongPattern =
          (closedShare >= 0.5 && lowSalesShare >= 0.5) ||
          (closedShare >= 0.75 && averageSales <= lowSalesThreshold) ||
          lowSalesShare >= 0.85

        if (!isStrongPattern) continue

        detectedClosedWeekdays.push({
          weekday,
          label: WEEKDAY_LABELS[weekday - 1],
          sampleCount: weekdayRows.length,
          averageSales: Number(averageSales.toFixed(2)),
          lowSalesShare: Number((lowSalesShare * 100).toFixed(1)),
          closedShare: Number((closedShare * 100).toFixed(1)),
          reason:
            closedShare >= 0.5
              ? `Store-open flag is off on ${Math.round(closedShare * 100)}% of ${WEEKDAY_LABELS[weekday - 1]} rows and sales stay at 5% or less of typical demand.`
              : `Sales stay at 5% or less of typical demand on ${Math.round(lowSalesShare * 100)}% of ${WEEKDAY_LABELS[weekday - 1]} rows.`,
        })
      }
    }

    const askHolidayRanges = Boolean(holidayColumnName && findMatchingHeader(headers, [holidayColumnName]))
    const askPromotionRanges = Boolean(promotionColumnName && findMatchingHeader(headers, [promotionColumnName]))
    const askStoreState = askHolidayRanges

    if (!detectedClosedWeekdays.length && !askHolidayRanges && !askPromotionRanges) {
      return null
    }

    return {
      forecastWindowStart,
      forecastWindowEnd,
      detectedClosedWeekdays,
      askHolidayRanges,
      askPromotionRanges,
      askStoreState,
      stateCandidates,
    }
  }

  const stockReportProvider = accountingExportImport
    ? accountingExportImport.stats.source === "xero_invoices" ? "xero" : "myob_accountright"
    : preparedReportChoice === undefined ? reportProviderForFile(uploadedFile?.name) : preparedReportChoice

  const startForecasting = async (futureAssumptions?: ForecastFutureAssumptions | null) => {
    const sourceImport = !uploadedFile ? activeSource?.latestImport || null : null
    if (!uploadedFile && !sourceImport) return
    setPageError(null)
    setPageErrorDetails(null)
    setIsProcessing(true)
    setIsSubmittingForecast(true)
    setRunStatus(null)

    try {
      // Refresh immediately before any upload so usage changed by another
      // workspace member cannot leave this preflight stale.
      const latestUsage = await fetchForecastUsage().catch(() => null)
      if (latestUsage) {
        setForecastUsage(latestUsage)
        const remaining = latestUsage.skuRunsRemaining
        if (!retryingSelectedFile && remaining !== null && pendingSkuRuns !== null && pendingSkuRuns > remaining) {
          const message = `This forecast needs ${pendingSkuRuns.toLocaleString()} SKU runs, but this workspace has ${remaining.toLocaleString()} remaining for ${latestUsage.monthKey}. Reduce the file scope or upgrade your plan.`
          setPageError(message)
          setPageErrorDetails(buildPageErrorDetails({
            code: "SKU_RUN_LIMIT_REACHED",
            message,
            details: {
              monthKey: latestUsage.monthKey,
              skuRunsUsed: latestUsage.skuRunsUsed,
              skuRunsRequested: pendingSkuRuns,
              skuRunsRemaining: remaining,
              skuRunsLimit: latestUsage.skuRunsLimit,
            },
          }))
          return
        }
      }

      let s3Key = sourceImport?.s3Key || ""
      let s3Bucket = sourceImport?.s3Bucket || ""
      const originalFilename = sourceImport ? `${activeSource?.provider || "source"}-normalized-import.csv` : uploadedFile?.name || "upload.csv"
      const resolvedDateFormat = sourceImport ? "yyyy-mm-dd" : dateFormat
      const resolvedSkuColumnName = sourceImport ? "sku" : skuColumnName
      const resolvedStoreColumnName = sourceImport ? "store" : storeColumnName
      const resolvedTargetVariable = sourceImport ? "sales" : targetVariable
      const resolvedOnHandColumnName = sourceImport ? (sourceImport.inventoryRowCount > 0 ? "on_hand" : "") : onHandColumnName
      const resolvedPriceColumnName = sourceImport ? "price" : priceColumnName
      const resolvedHolidayColumnName = sourceImport ? "" : holidayColumnName
      const resolvedPromotionColumnName = sourceImport ? "" : promotionColumnName
      const resolvedOpenStatusColumnName = sourceImport ? "" : openStatusColumnName
      const cappedHistory = sourceImport
        ? { raw: "", removedRows: 0 }
        : capSalesCsvHistory({ raw: uploadedFileText, dateFormat, skuColumnName, storeColumnName })
      const forecastUploadText = sourceImport ? "" : cappedHistory.raw
      const forecastUploadBody = !sourceImport && cappedHistory.removedRows > 0
        ? new Blob([forecastUploadText], { type: uploadedFile?.type || "text/csv" })
        : uploadedFile

      if (!sourceImport) {
        const scopeValidation = validateSalesCsvScope({
          raw: forecastUploadText,
          dateFormat,
          skuColumnName,
          storeColumnName,
          plan: normalizedPlan,
        })
        if (!scopeValidation.ok) {
          setPageError(scopeValidation.message)
          setPageErrorDetails(buildPageErrorDetails({ code: scopeValidation.code, message: scopeValidation.message }))
          setRunStatus({ message: scopeValidation.message })
          setIsProcessing(false)
          return
        }

        const uploadRes = await fetch("/api/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: uploadedFile!.name,
            contentType: uploadedFile!.type || "text/csv",
            fileSize: forecastUploadBody!.size,
          }),
        })

        if (!uploadRes.ok) {
          const uploadError = await readApiError(uploadRes)
          setPageError(uploadError.message)
          setPageErrorDetails(buildPageErrorDetails({
            code: uploadError.code,
            message: uploadError.message,
            details: uploadError.details,
            retryAfterSeconds: uploadError.retryAfterSeconds,
          }))
          setRunStatus({ message: uploadError.message })
          setIsProcessing(false)
          return
        }

        const uploadPayload = await uploadRes.json()
        s3Key = uploadPayload.s3Key
        s3Bucket = uploadPayload.s3Bucket

        const putRes = await fetch(uploadPayload.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": uploadedFile!.type || "text/csv" },
          body: forecastUploadBody!,
        })

        if (!putRes.ok) {
          setRunStatus({ message: `Upload failed: ${putRes.status}` })
          setIsProcessing(false)
          return
        }

        setUploadProgress(100)

        if (targetColumnValidation && !targetColumnValidation.targetColumn) {
          setRunStatus({ message: `Selected target column ${targetVariable} was not found in the uploaded CSV.` })
          setIsProcessing(false)
          return
        }

        if (targetColumnValidation && targetColumnValidation.invalidRowCount > 0) {
          const sample = targetColumnValidation.exampleInvalidRows[0]
          const sampleText = sample ? ` Example row ${sample.rowNumber}: ${sample.rawValue || "(blank)"}.` : ""
          setRunStatus({
            message: `${targetColumnValidation.targetColumn || targetVariable} contains ${targetColumnValidation.invalidRowCount} invalid value(s). Fix the target column before starting forecasting.${sampleText}`,
          })
          setIsProcessing(false)
          return
        }
      }

      const futureAssumptionsJson = futureAssumptions ? JSON.stringify(futureAssumptions) : null
      console.info("[forecast] submitting future assumptions", {
        futureAssumptions,
        futureAssumptionsJson,
      })

      // A dedicated inventory snapshot is the current source of truth. Only
      // infer stock from the sales file when no dedicated snapshot is active.
      const hasDedicatedInventorySnapshot = inventoryStatus?.metadata?.sourceType === "inventory_csv" || inventoryStatus?.metadata?.sourceType === "manual"
      const inferredInventoryRows = !sourceImport && !hasDedicatedInventorySnapshot && onHandColumnName
        ? extractInventoryRowsFromSalesCsv({
            raw: forecastUploadText,
            dateFormat,
            skuColumnName,
            storeColumnName,
            onHandColumnName,
          })
        : []
      if (inferredInventoryRows.length > 0) {
        try {
          await saveInventoryRows(inferredInventoryRows, "sales_csv")
          setInventoryActionMessage(`Updated inventory snapshot from the main CSV for ${inferredInventoryRows.length} SKU-location pairs.`)
        } catch (error) {
          setInventoryActionMessage(
            error instanceof Error ? `Forecast started, but inventory snapshot was not updated: ${error.message}` : "Forecast started, but inventory snapshot was not updated."
          )
        }
      }

      const configuration = {
        s3Bucket,
        s3Key,
        originalFilename,
        model,
        mode,
        seasonality,
        dateFormat: resolvedDateFormat,
        skuColumnName: resolvedSkuColumnName,
        storeColumnName: resolvedStoreColumnName,
        targetVariable: resolvedTargetVariable,
        onHandColumnName: resolvedOnHandColumnName,
        priceColumnName: resolvedPriceColumnName,
        holidayColumnName: resolvedHolidayColumnName,
        promotionColumnName: resolvedPromotionColumnName,
        openStatusColumnName: resolvedOpenStatusColumnName,
        forecastHorizon: Number(forecastHorizon),
        futureAssumptionsJson,
        portfolioUpdateMode,
      }
      const configKey = JSON.stringify({ ...configuration, s3Key: sourceImport?.s3Key ?? null })
      if (!pendingStart.current || pendingStart.current.file !== uploadedFile || pendingStart.current.config !== configKey) {
        pendingStart.current = { file: uploadedFile, config: configKey, id: crypto.randomUUID() }
      }
      const runRes = await fetch("/api/forecast/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...configuration, requestId: pendingStart.current.id }),
      })

      const runJson = await runRes.json()
      if (!runRes.ok || runJson?.status === "error") {
        const message = String(runJson?.message || runJson?.error || "Failed to start forecast run")
        setPageError(message)
        setPageErrorDetails(buildPageErrorDetails({
          code: String(runJson?.code || runJson?.result?.code || "UPLOAD_KEY_NOT_ALLOWED"),
          message,
          details: typeof runJson?.details === "object" && runJson?.details ? runJson.details : runJson?.result,
          retryAfterSeconds: typeof runJson?.retryAfterSeconds === "number" ? runJson.retryAfterSeconds : undefined,
        }))
        setRunStatus({ message })
        if (String(runJson?.code || runJson?.result?.code) === "SKU_RUN_LIMIT_REACHED") {
          pendingStart.current = null
          void loadForecastUsage()
        }
        setIsProcessing(false)
        return
      }

      pendingStart.current = null
      if (runJson?.run?.runId) rememberStockReport(runJson.run.runId, stockReportProvider)
      setRunStatus({
        stockReportProvider,
        runId: runJson?.run?.runId,
        status: runJson?.run?.status || runJson?.status,
        createdAt: runJson?.run?.createdAt,
        updatedAt: runJson?.run?.updatedAt,
        message: runJson?.message,
      })
      setLatestRunId(runJson?.run?.runId || null)
      void loadForecastUsage()
      void loadRecentRuns()
    } catch {
      const message = "Unexpected error starting forecast"
      setPageError(message)
      setPageErrorDetails(buildPageErrorDetails({ message }))
      setRunStatus({ message })
    } finally {
      setIsProcessing(false)
      setIsSubmittingForecast(false)
    }
  }

  const setActiveAdapter: React.Dispatch<React.SetStateAction<DataSourceAdapterConfig | null>> = (next) => {
    if (!activeSource?.id) return
    setAdaptersBySourceId((prev) => {
      const value = typeof next === "function" ? next(prev[activeSource.id] || null) : next
      return {
        ...prev,
        [activeSource.id]: value || {
          templateId: "csv-basic",
          kind: "csv",
          fileDelimiter: ",",
          authType: "none",
          columnMapping: {},
          updatedAt: new Date().toISOString(),
        },
      }
    })
  }

  return {
    provider,
    setProvider,
    availableObjects,
    defaultSelectedObjects,
    activeBlueprint,
    activeDiagnostics,
    connectionState,
    connectedAccount,
    connectedAt,
    canManageSources,
    canCancelStaleRuns: canManageSources && profile?.app_role === "admin",
    handleConnect,
    handleDisconnect,
    handleFileUpload,
    handleFileDrop,
    handleInventoryFileUpload,
    handleInventoryFileDrop,
    uploadedFile,
    accountingExportImport,
    stockReportProvider,
    selectStockReportProvider: setPreparedReportChoice,
    updateAccountingExportOptions,
    retryWithDescriptionSkus: () => {
      const files = accountingExportFilesRef.current
      if (files.length) applyAccountingConversion(files, { useDescriptionWhenNoItemCode: true }, files.map((file) => file.name))
    },
    columnMappingSource: accountingExportImport ? ACCOUNTING_EXPORT_SHORT_LABELS[accountingExportImport.stats.source] : null,
    dateColumnName,
    dateColumnOptions: salesCsvSource?.headers ?? [],
    selectDateColumn,
    inventoryFile,
    inventoryUploadedColumns,
    uploadedColumns,
    isProcessing,
    isSubmittingForecast,
    uploadProgress,
    inventoryStatus,
    inventoryActionMessage,
    runDueImports,
    runImportNow,
    startForecasting,
    clearInventorySnapshot,
    buildForecastRunAssumptionsPrompt,
    importSummary,
    activeSource,
    plan,
    model,
    setModel,
    mode,
    setMode,
    seasonality,
    setSeasonality,
    availableModels,
    allowGlobal,
    selectedTables,
    setSelectedTables,
    effectiveSelectedTables,
    syncMode,
    setSyncMode,
    sourceConfig,
    setSourceConfig,
    dateFormat,
    setDateFormat,
    skuColumnName,
    setSkuColumnName,
    storeColumnName,
    setStoreColumnName,
    targetVariable,
    setTargetVariable,
    onHandColumnName,
    setOnHandColumnName,
    inventorySkuColumnName,
    setInventorySkuColumnName,
    inventoryStoreColumnName,
    setInventoryStoreColumnName,
    inventoryOnHandColumnName,
    setInventoryOnHandColumnName,
    priceColumnName,
    setPriceColumnName,
    holidayColumnName,
    setHolidayColumnName,
    promotionColumnName,
    setPromotionColumnName,
    openStatusColumnName,
    setOpenStatusColumnName,
    forecastHorizon,
    setForecastHorizon,
    portfolioUpdateMode,
    setPortfolioUpdateMode,
    localSeriesEstimate,
    targetColumnValidation,
    saveSourceConfiguration,
    saveForecastDefaults,
    isSavingForecastDefaults,
    forecastDefaultsMessage,
    forecastDefaultsIsError,
    forecastUsage,
    isForecastUsageLoading,
    pendingSkuRuns,
    forecastQuotaExceeded,
    refreshForecastUsage: loadForecastUsage,
    adapterTemplates,
    activeAdapter,
    setActiveAdapter,
    healthSummary,
    healthProviders,
    auditEvents,
    runStatus,
    latestRunId,
    recentRuns,
    isRecentRunsLoading,
    cancellingRunId,
    runActionMessage,
    cancelStaleRun,
    pageError,
    pageErrorDetails,
    clearPageError: () => {
      setPageError(null)
      setPageErrorDetails(null)
    },
  }
}
