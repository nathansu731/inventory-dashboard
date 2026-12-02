// Converts item-level sales exports from Xero and MYOB into ARK's canonical
// sales-history CSV (date, sku, [store], quantity, price) in the browser, so the
// existing CSV upload, validation and forecast pipeline can be reused unchanged.
//
// Supported exports:
// - Xero: Business > Invoices > Export (Invoices.csv). One row per invoice line.
// - MYOB AccountRight: File > Import/Export Assistant > Export data > Sales >
//   Item Sales (.txt, tab or comma separated, optional "{}" first line, blank line
//   between sales).

export type AccountingExportSource = "xero_invoices" | "myob_item_sales"

export const ACCOUNTING_EXPORT_LABELS: Record<AccountingExportSource, string> = {
  xero_invoices: "Xero sales invoices export",
  myob_item_sales: "MYOB AccountRight item sales export",
}

/** Short source names for badges, e.g. "From Xero". */
export const ACCOUNTING_EXPORT_SHORT_LABELS: Record<AccountingExportSource, string> = {
  xero_invoices: "Xero",
  myob_item_sales: "MYOB",
}

/** Column names and date format of the converted CSV. */
export const ACCOUNTING_EXPORT_OUTPUT = {
  dateFormat: "yyyy-mm-dd",
  dateColumn: "date",
  skuColumn: "sku",
  storeColumn: "store",
  quantityColumn: "quantity",
  priceColumn: "price",
} as const

export type AccountingExportOptions = {
  /** undefined = choose automatically, null = no store, otherwise a value from storeOptions. */
  storeField?: string | null
  /** Use the line description as the SKU when a line has no item code. */
  useDescriptionWhenNoItemCode?: boolean
}

export type AccountingExportStoreOption = {
  value: string
  label: string
  /** True when ARK would pick this option automatically. */
  suggested: boolean
}

export type AccountingExportStats = {
  source: AccountingExportSource
  sourceLabel: string
  files: number
  linesRead: number
  linesUsed: number
  eligibleNetUnits: number
  forecastUnits: number
  creditLines: number
  descriptionSkuLines: number
  skippedNoItemCode: number
  skippedNoItemCodeWithDescription: number
  skippedStatus: number
  skippedNotSale: number
  skippedBadDate: number
  skippedBadQuantity: number
  duplicateInvoicesSkipped: number
  negativeDaysClamped: number
  paddedSeries: number
  outputRows: number
  skuCount: number
  storeCount: number
  storeSource: string | null
  firstDate: string | null
  lastDate: string | null
}

export type AccountingExportResult =
  | {
      ok: true
      csv: string
      hasStore: boolean
      stats: AccountingExportStats
      warnings: string[]
      storeOptions: AccountingExportStoreOption[]
      storeField: string | null
    }
  | { ok: false; message: string; canUseDescriptions?: boolean }

export type AccountingExportFile = { name: string; text: string }

type Row = string[]

type ParsedFile = { name: string; header: Row; body: Row[] }

type SaleLine = {
  fromDescription: boolean
  date: string
  sku: string
  store: string
  quantity: number
  unitPrice: number | null
}

const STORE_NAME_PATTERN = /location|store|branch|site|outlet|shop|warehouse|region/i
const MAX_DESCRIPTION_SKU_LENGTH = 100

const headerKey = (value: string) =>
  value
    .replace(/^﻿/, "")
    .trim()
    .replace(/^\*+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")

const stripBom = (raw: string) => raw.replace(/^﻿/, "")

/**
 * RFC 4180-style scanner that keeps quoted delimiters and newlines inside a cell. Calls onRow once per
 * record, with [] for a blank line. Rows are handed over one at a time so callers can keep only the
 * columns they need, which keeps memory flat on large exports.
 */
const scanDelimited = (raw: string, delimiter: string, onRow: (row: Row) => void) => {
  const text = stripBom(raw)
  const length = text.length
  const isLineEnd = (char: string) => char === "\n" || char === "\r"
  // Index of the next delimiter or line break at or after `from`.
  const cellEnd = (from: number) => {
    let end = from
    while (end < length && text[end] !== delimiter && !isLineEnd(text[end])) end += 1
    return end
  }

  let index = 0
  while (index < length) {
    const row: string[] = []
    let hasStructure = false
    for (;;) {
      let probe = index
      while (probe < length && (text[probe] === " " || (text[probe] === "\t" && delimiter !== "\t"))) probe += 1
      if (probe < length && text[probe] === '"') {
        hasStructure = true
        let value = ""
        let cursor = probe + 1
        for (;;) {
          const close = text.indexOf('"', cursor)
          if (close < 0) {
            value += text.slice(cursor)
            cursor = length
            break
          }
          value += text.slice(cursor, close)
          if (text[close + 1] === '"') {
            value += '"'
            cursor = close + 2
            continue
          }
          cursor = close + 1
          break
        }
        const end = cellEnd(cursor)
        row.push(value + text.slice(cursor, end))
        index = end
      } else {
        const end = cellEnd(index)
        row.push(text.slice(index, end))
        index = end
      }
      if (index < length && text[index] === delimiter) {
        hasStructure = true
        index += 1
        continue
      }
      if (text[index] === "\r") index += 1
      if (text[index] === "\n") index += 1
      break
    }
    const isBlank = !hasStructure && row.every((value) => value.trim() === "")
    onRow(isBlank ? [] : row)
  }
}

/** Parses delimited text into rows. Blank lines become []; trailing blank lines are dropped. */
export const parseDelimitedRows = (raw: string, delimiter: string): Row[] => {
  const rows: Row[] = []
  scanDelimited(raw, delimiter, (row) => rows.push(row))
  while (rows.length > 0 && rows[rows.length - 1].length === 0) rows.pop()
  return rows
}

const isBracesLine = (line: string) => line.trim() === "{}"

const firstMeaningfulLine = (raw: string) => {
  const lines = stripBom(raw).split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || isBracesLine(trimmed)) continue
    return line
  }
  return ""
}

const startsWithBraces = (raw: string) => {
  const lines = stripBom(raw).split(/\r?\n/)
  const first = lines.find((line) => line.trim() !== "")
  return first !== undefined && isBracesLine(first)
}

const hasAll = (keys: Set<string>, required: string[]) => required.every((key) => keys.has(key))
const hasAny = (keys: Set<string>, options: string[]) => options.some((key) => keys.has(key))

const XERO_REQUIRED = ["invoicenumber", "invoicedate", "inventoryitemcode", "quantity", "unitamount"]
const XERO_EXPORT_MARKERS = ["lineamount", "trackingname1", "type", "status", "invoiceamountdue"]
const MYOB_INVOICE_KEYS = ["invoice", "invoiceno", "invoicenumber"]
const MYOB_DATE_KEYS = ["date", "invoicedate", "saledate"]
const MYOB_ITEM_KEYS = ["itemnumber", "itemno"]
// Column names that only MYOB's export uses, so a generic CSV isn't mistaken for MYOB.
const MYOB_MARKERS = [
  "colastname",
  "inctaxprice",
  "inctaxtotal",
  "salestatus",
  "salesstatus",
  "journalmemo",
  "cardid",
  "recordid",
  "deliverystatus",
  "shipvia",
  "nongstamount",
  "gstamount",
]

/** Identifies a Xero or MYOB sales export from its header row. Returns null for any other file. */
export const detectAccountingExport = (raw: string): AccountingExportSource | null => {
  const headerLine = firstMeaningfulLine(raw)
  if (!headerLine) return null
  const delimiter = headerLine.includes("\t") ? "\t" : ","
  const headerRow = parseDelimitedRows(headerLine, delimiter)[0] || []
  const keys = new Set(headerRow.map(headerKey).filter(Boolean))
  if (delimiter === "," && hasAll(keys, XERO_REQUIRED) && hasAny(keys, XERO_EXPORT_MARKERS)) {
    return "xero_invoices"
  }
  if (
    hasAny(keys, MYOB_ITEM_KEYS) &&
    keys.has("quantity") &&
    hasAny(keys, MYOB_DATE_KEYS) &&
    (hasAny(keys, MYOB_MARKERS) || startsWithBraces(raw))
  ) {
    return "myob_item_sales"
  }
  return null
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

const toIsoDate = (year: number, month: number, day: number) => {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  const fullYear = year < 100 ? 2000 + year : year
  if (fullYear < 1990 || fullYear > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const date = new Date(Date.UTC(fullYear, month - 1, day))
  if (date.getUTCFullYear() !== fullYear || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return `${String(fullYear).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

/** Looks at numeric dates and decides whether they are day-first (AU default) or month-first. */
export const inferDayFirst = (values: string[]) => {
  let dayFirstEvidence = 0
  let monthFirstEvidence = 0
  for (const value of values) {
    const match = value.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/)
    if (!match) continue
    const first = Number(match[1])
    const second = Number(match[2])
    if (first > 12 && second <= 12) dayFirstEvidence += 1
    if (second > 12 && first <= 12) monthFirstEvidence += 1
  }
  return !(monthFirstEvidence > 0 && dayFirstEvidence === 0)
}

/** Parses the date formats Xero and MYOB produce. Returns an ISO date (yyyy-mm-dd) or null. */
export const parseExportDate = (value: string, dayFirst = true): string | null => {
  const trimmed = value.trim()
  if (!trimmed) return null

  let match = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/)
  if (match) return toIsoDate(Number(match[1]), Number(match[2]), Number(match[3]))

  match = trimmed.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:$|\s)/)
  if (match) {
    const first = Number(match[1])
    const second = Number(match[2])
    const year = Number(match[3])
    return dayFirst ? toIsoDate(year, second, first) : toIsoDate(year, first, second)
  }

  match = trimmed.match(/^(\d{1,2})[\s-]([A-Za-z]{3,9})\.?[\s,-]+(\d{2,4})(?:$|\s)/)
  if (match) {
    const month = MONTHS[match[2].toLowerCase().slice(0, 3)]
    return month ? toIsoDate(Number(match[3]), month, Number(match[1])) : null
  }

  match = trimmed.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?:$|\s)/)
  if (match) {
    const month = MONTHS[match[1].toLowerCase().slice(0, 3)]
    return month ? toIsoDate(Number(match[3]), month, Number(match[2])) : null
  }
  return null
}

/** Parses numbers such as "1,234.50", "$12.00", "-5" and accounting-style "(5.00)". */
export const parseExportNumber = (value: string): number | null => {
  let text = value.trim()
  if (!text) return null
  let negative = false
  if (/^\(.*\)$/.test(text)) {
    negative = true
    text = text.slice(1, -1)
  }
  text = text.replace(/[$,\s]/g, "").replace(/^AUD|^NZD/i, "")
  if (text.endsWith("-")) {
    negative = !negative
    text = text.slice(0, -1)
  }
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(text)) return null
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) return null
  return negative ? -parsed : parsed
}

const columnIndex = (header: Row, candidates: string[]) => {
  const keys = header.map(headerKey)
  for (const candidate of candidates) {
    const index = keys.indexOf(candidate)
    if (index >= 0) return index
  }
  return -1
}

const cellAt = (row: Row, index: number) => (index >= 0 ? (row[index] ?? "").trim() : "")

const descriptionAsSku = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, MAX_DESCRIPTION_SKU_LENGTH)

const emptyStats = (source: AccountingExportSource, files: number): AccountingExportStats => ({
  source,
  sourceLabel: ACCOUNTING_EXPORT_LABELS[source],
  files,
  linesRead: 0,
  linesUsed: 0,
  eligibleNetUnits: 0,
  forecastUnits: 0,
  creditLines: 0,
  descriptionSkuLines: 0,
  skippedNoItemCode: 0,
  skippedNoItemCodeWithDescription: 0,
  skippedStatus: 0,
  skippedNotSale: 0,
  skippedBadDate: 0,
  skippedBadQuantity: 0,
  duplicateInvoicesSkipped: 0,
  negativeDaysClamped: 0,
  paddedSeries: 0,
  outputRows: 0,
  skuCount: 0,
  storeCount: 0,
  storeSource: null,
  firstDate: null,
  lastDate: null,
})

const unitPriceFrom = (lineTotal: number | null, unitAmount: number | null, quantity: number) => {
  if (lineTotal !== null && quantity !== 0) return Math.abs(lineTotal) / Math.abs(quantity)
  if (unitAmount !== null) return Math.abs(unitAmount)
  return null
}

/** Resolves the item code, or the description when allowed. Updates the no-item-code counters. */
const resolveSku = (
  itemCode: string,
  description: string,
  options: AccountingExportOptions,
  stats: AccountingExportStats,
) => {
  if (itemCode) return itemCode
  const fallback = descriptionAsSku(description)
  if (fallback && options.useDescriptionWhenNoItemCode) {
    stats.descriptionSkuLines += 1
    return fallback
  }
  stats.skippedNoItemCode += 1
  if (fallback) stats.skippedNoItemCodeWithDescription += 1
  return ""
}

const XERO_COLUMNS = [
  "invoicenumber", "invoicedate", "inventoryitemcode", "description", "quantity", "unitamount", "lineamount",
  "type", "status", "trackingname1", "trackingoption1", "trackingname2", "trackingoption2",
]
const MYOB_STORE_COLUMNS = ["locationid", "location", "job", "category"]
const MYOB_COLUMNS = [
  ...MYOB_INVOICE_KEYS, ...MYOB_DATE_KEYS, ...MYOB_ITEM_KEYS, "description", "quantity", "price", "inctaxprice",
  "total", "inctaxtotal", "salestatus", "salesstatus", "status", ...MYOB_STORE_COLUMNS,
]

/** Parses each file, keeping only the columns the converter reads. */
const parseFiles = (files: AccountingExportFile[], source: AccountingExportSource): ParsedFile[] =>
  files.map((file) => {
    const delimiter = source === "myob_item_sales" && firstMeaningfulLine(file.text).includes("\t") ? "\t" : ","
    const wanted = new Set(source === "xero_invoices" ? XERO_COLUMNS : MYOB_COLUMNS)
    let header: Row | null = null
    let keep: number[] = []
    const body: Row[] = []
    scanDelimited(file.text, delimiter, (row) => {
      const isBraces = row.length === 1 && isBracesLine(row[0])
      if (header === null) {
        if (row.length === 0 || isBraces) return
        keep = row.map((cell, index) => (wanted.has(headerKey(cell)) ? index : -1)).filter((index) => index >= 0)
        header = keep.map((index) => row[index])
        return
      }
      if (isBraces) return
      if (row.length === 0) {
        // MYOB separates one sale from the next with a blank line.
        if (source === "myob_item_sales") body.push([])
        return
      }
      body.push(keep.map((index) => row[index] ?? ""))
    })
    return { name: file.name, header: header ?? [], body }
  })

/** Given a file, returns a function that reads the store for one of its rows. Column lookups happen once per file. */
type StoreResolver = (file: ParsedFile) => (row: Row) => string

const resolveStoreChoice = (
  options: AccountingExportStoreOption[],
  requested: string | null | undefined,
) => {
  if (requested === null) return null
  if (requested !== undefined && options.some((option) => option.value === requested)) return requested
  return options.find((option) => option.suggested)?.value ?? null
}

const xeroStores = (files: ParsedFile[], requested: string | null | undefined) => {
  const counts = new Map<string, number>()
  for (const file of files) {
    const name1 = columnIndex(file.header, ["trackingname1"])
    const name2 = columnIndex(file.header, ["trackingname2"])
    for (const row of file.body) {
      for (const name of [cellAt(row, name1), cellAt(row, name2)]) {
        if (name) counts.set(name, (counts.get(name) || 0) + 1)
      }
    }
  }
  const names = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
  const suggestedName = names.find((name) => STORE_NAME_PATTERN.test(name))
  const options: AccountingExportStoreOption[] = names.map((name) => ({
    value: `tracking:${name}`,
    label: `Tracking category "${name}"`,
    suggested: name === suggestedName,
  }))
  const chosen = resolveStoreChoice(options, requested)
  const chosenName = chosen ? chosen.slice("tracking:".length) : ""
  const resolver: StoreResolver | null = chosen
    ? (file) => {
        const name1 = columnIndex(file.header, ["trackingname1"])
        const option1 = columnIndex(file.header, ["trackingoption1"])
        const name2 = columnIndex(file.header, ["trackingname2"])
        const option2 = columnIndex(file.header, ["trackingoption2"])
        return (row) => {
          if (cellAt(row, name1) === chosenName) return cellAt(row, option1) || "Unassigned"
          if (cellAt(row, name2) === chosenName) return cellAt(row, option2) || "Unassigned"
          return "Unassigned"
        }
      }
    : null
  return { options, chosen, resolver, label: chosen ? options.find((option) => option.value === chosen)?.label ?? null : null }
}

const myobStores = (files: ParsedFile[], requested: string | null | undefined) => {
  const labels = new Map<string, string>()
  for (const key of MYOB_STORE_COLUMNS) {
    for (const file of files) {
      const index = columnIndex(file.header, [key])
      if (index >= 0 && file.body.some((row) => row.length > 0 && cellAt(row, index) !== "")) {
        labels.set(key, file.header[index].trim())
        break
      }
    }
  }
  const options: AccountingExportStoreOption[] = MYOB_STORE_COLUMNS.filter((key) => labels.has(key)).map((key) => ({
    value: `column:${key}`,
    label: `MYOB ${labels.get(key)}`,
    suggested: key === "locationid" || (key === "location" && !labels.has("locationid")),
  }))
  const chosen = resolveStoreChoice(options, requested)
  const chosenKey = chosen ? chosen.slice("column:".length) : ""
  const resolver: StoreResolver | null = chosen
    ? (file) => {
        const index = columnIndex(file.header, [chosenKey])
        return (row) => cellAt(row, index) || "Unassigned"
      }
    : null
  return { options, chosen, resolver, label: chosen ? options.find((option) => option.value === chosen)?.label ?? null : null }
}

// Compare all eligible lines of each invoice before accepting overlapping exports.
class InvoiceOverlapError extends Error {}

const collectFileSales = (
  invoices: Map<string, SaleLine[]>, seen: Map<string, string>, lines: SaleLine[],
  stats: AccountingExportStats, multipleFiles: boolean,
) => {
  for (const [key, sales] of invoices) {
    if (!key && multipleFiles) throw new InvoiceOverlapError("Some sales have no invoice number. Upload one complete file or include invoice numbers in every export.")
    const signature = multipleFiles ? JSON.stringify(sales.map((line) => JSON.stringify(line)).sort()) : ""
    const previous = seen.get(key)
    if (previous !== undefined) {
      if (previous !== signature) throw new InvoiceOverlapError("The exports contain different sales lines for the same invoice. Export non-overlapping ranges or select one complete current copy.")
      stats.duplicateInvoicesSkipped += 1
      stats.descriptionSkuLines -= sales.filter((line) => line.fromDescription).length
      continue
    }
    if (key && multipleFiles) seen.set(key, signature)
    for (const line of sales) {
      lines.push(line)
      stats.linesUsed += 1
      stats.eligibleNetUnits += line.quantity
      if (line.quantity < 0) stats.creditLines += 1
    }
  }
}

const extractXeroLines = (
  files: ParsedFile[],
  storeResolver: StoreResolver | null,
  options: AccountingExportOptions,
  stats: AccountingExportStats,
  warnings: string[],
): SaleLine[] => {
  const lines: SaleLine[] = []
  const seenInvoices = new Map<string, string>()

  for (const file of files) {
    const { header, body } = file
    const col = {
      invoice: columnIndex(header, ["invoicenumber"]),
      date: columnIndex(header, ["invoicedate"]),
      item: columnIndex(header, ["inventoryitemcode"]),
      description: columnIndex(header, ["description"]),
      quantity: columnIndex(header, ["quantity"]),
      unitAmount: columnIndex(header, ["unitamount"]),
      lineAmount: columnIndex(header, ["lineamount"]),
      type: columnIndex(header, ["type"]),
      status: columnIndex(header, ["status"]),
    }
    const dayFirst = inferDayFirst(body.map((row) => cellAt(row, col.date)))
    const storeOf = storeResolver ? storeResolver(file) : null
    const invoicesInFile = new Map<string, SaleLine[]>()

    const exportedInvoices = new Set<string>()
    for (const row of body) {
      stats.linesRead += 1
      const type = cellAt(row, col.type)
      const invoiceNumber = cellAt(row, col.invoice)
      const invoiceKey = invoiceNumber ? `${type.toLowerCase()}|${invoiceNumber}` : ""
      if (invoiceKey) exportedInvoices.add(invoiceKey)

      if (/bill|purchase|payable/i.test(type)) {
        stats.skippedNotSale += 1
        continue
      }
      if (/draft|void|delet/i.test(cellAt(row, col.status))) {
        stats.skippedStatus += 1
        continue
      }
      const date = parseExportDate(cellAt(row, col.date), dayFirst)
      if (!date) {
        stats.skippedBadDate += 1
        continue
      }
      const rawQuantity = parseExportNumber(cellAt(row, col.quantity))
      if (rawQuantity === null || rawQuantity === 0) {
        stats.skippedBadQuantity += 1
        continue
      }
      const sku = resolveSku(cellAt(row, col.item), cellAt(row, col.description), options, stats)
      if (!sku) continue
      const quantity = /credit/i.test(type) ? -Math.abs(rawQuantity) : rawQuantity
      const invoiceLines = invoicesInFile.get(invoiceKey) ?? []
      invoicesInFile.set(invoiceKey, invoiceLines)
      invoiceLines.push({
        fromDescription: !cellAt(row, col.item),
        date,
        sku,
        store: storeOf ? storeOf(row) : "",
        quantity,
        unitPrice: unitPriceFrom(
          parseExportNumber(cellAt(row, col.lineAmount)),
          parseExportNumber(cellAt(row, col.unitAmount)),
          rawQuantity,
        ),
      })
    }

    collectFileSales(invoicesInFile, seenInvoices, lines, stats, files.length > 1)
    if (exportedInvoices.size === 500) {
      warnings.push(
        `${file.name} contains exactly 500 invoices. Xero may limit each export, so export the remaining date ranges and upload all the files together.`,
      )
    }
  }
  return lines
}

const extractMyobLines = (
  files: ParsedFile[],
  storeResolver: StoreResolver | null,
  options: AccountingExportOptions,
  stats: AccountingExportStats,
): SaleLine[] => {
  const lines: SaleLine[] = []
  const seenInvoices = new Map<string, string>()

  for (const file of files) {
    const { header, body } = file
    const col = {
      invoice: columnIndex(header, MYOB_INVOICE_KEYS),
      date: columnIndex(header, MYOB_DATE_KEYS),
      item: columnIndex(header, MYOB_ITEM_KEYS),
      description: columnIndex(header, ["description"]),
      quantity: columnIndex(header, ["quantity"]),
      price: columnIndex(header, ["price"]),
      incTaxPrice: columnIndex(header, ["inctaxprice"]),
      total: columnIndex(header, ["total"]),
      incTaxTotal: columnIndex(header, ["inctaxtotal"]),
      status: columnIndex(header, ["salestatus", "salesstatus", "status"]),
    }
    const dayFirst = inferDayFirst(body.map((row) => cellAt(row, col.date)))
    const storeOf = storeResolver ? storeResolver(file) : null
    const invoicesInFile = new Map<string, SaleLine[]>()
    let blockDate = ""
    let blockInvoice = ""
    let blockStatus = ""

    for (const row of body) {
      if (row.length === 0) {
        blockDate = ""
        blockInvoice = ""
        blockStatus = ""
        continue
      }
      if (row.length === 1 && isBracesLine(row[0])) continue
      stats.linesRead += 1

      const lineInvoice = cellAt(row, col.invoice)
      if (lineInvoice && lineInvoice !== blockInvoice) {
        blockStatus = ""
        blockDate = ""
      }
      const invoiceNumber = lineInvoice || blockInvoice
      const rawDate = cellAt(row, col.date) || blockDate
      blockDate = rawDate
      blockInvoice = invoiceNumber
      blockStatus = cellAt(row, col.status) || blockStatus
      if (/^(q|o)$|quote|order/i.test(blockStatus)) {
        stats.skippedStatus += 1
        continue
      }
      const date = parseExportDate(rawDate, dayFirst)
      if (!date) {
        stats.skippedBadDate += 1
        continue
      }
      const quantity = parseExportNumber(cellAt(row, col.quantity))
      if (quantity === null || quantity === 0) {
        stats.skippedBadQuantity += 1
        continue
      }
      const sku = resolveSku(cellAt(row, col.item), cellAt(row, col.description), options, stats)
      if (!sku) continue
      const lineTotal = parseExportNumber(cellAt(row, col.total)) ?? parseExportNumber(cellAt(row, col.incTaxTotal))
      const unitAmount = parseExportNumber(cellAt(row, col.price)) ?? parseExportNumber(cellAt(row, col.incTaxPrice))
      const invoiceLines = invoicesInFile.get(invoiceNumber) ?? []
      invoicesInFile.set(invoiceNumber, invoiceLines)
      invoiceLines.push({
        fromDescription: !cellAt(row, col.item),
        date,
        sku,
        store: storeOf ? storeOf(row) : "",
        quantity,
        unitPrice: unitPriceFrom(lineTotal, unitAmount, quantity),
      })
    }
    collectFileSales(invoicesInFile, seenInvoices, lines, stats, files.length > 1)
  }
  return lines
}

const csvCell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)

const formatNumber = (value: number) => String(Math.round(value * 10000) / 10000)

const buildCanonicalCsv = (lines: SaleLine[], hasStore: boolean, stats: AccountingExportStats) => {
  type Bucket = { date: string; sku: string; store: string; quantity: number; salesValue: number; salesUnits: number }
  const buckets = new Map<string, Bucket>()
  let exportLastDate = ""
  for (const line of lines) {
    if (line.date > exportLastDate) exportLastDate = line.date
    const key = `${line.date}\u0000${line.sku}\u0000${line.store}`
    const bucket = buckets.get(key) || { date: line.date, sku: line.sku, store: line.store, quantity: 0, salesValue: 0, salesUnits: 0 }
    bucket.quantity += line.quantity
    if (line.quantity > 0 && line.unitPrice !== null) {
      bucket.salesValue += line.unitPrice * line.quantity
      bucket.salesUnits += line.quantity
    }
    buckets.set(key, bucket)
  }

  const bySeries = new Map<string, Bucket[]>()
  for (const bucket of buckets.values()) {
    if (bucket.quantity < 0) {
      bucket.quantity = 0
      stats.negativeDaysClamped += 1
    }
    const seriesKey = `${bucket.sku}\u0000${bucket.store}`
    const series = bySeries.get(seriesKey) || []
    series.push(bucket)
    bySeries.set(seriesKey, series)
  }

  type OutputRow = { date: string; sku: string; store: string; quantity: number; price: number | null }
  const output: OutputRow[] = []
  const skus = new Set<string>()
  const stores = new Set<string>()
  for (const series of bySeries.values()) {
    const totalQuantity = series.reduce((sum, bucket) => sum + bucket.quantity, 0)
    if (totalQuantity <= 0) continue
    series.sort((a, b) => a.date.localeCompare(b.date))
    const prices = series.map((bucket) => (bucket.salesUnits > 0 ? bucket.salesValue / bucket.salesUnits : null))
    let lastPrice: number | null = null
    for (let index = 0; index < prices.length; index += 1) {
      if (prices[index] === null) prices[index] = lastPrice
      else lastPrice = prices[index]
    }
    const firstKnown = prices.find((price) => price !== null) ?? null
    series.forEach((bucket, index) => {
      output.push({ date: bucket.date, sku: bucket.sku, store: bucket.store, quantity: bucket.quantity, price: prices[index] ?? firstKnown })
    })
    // The forecaster only fills missing days between a series' first and last row. A zero row on the
    // export's last date makes it see the quiet weeks after an item's last sale.
    const last = series[series.length - 1]
    if (last.date < exportLastDate) {
      output.push({ date: exportLastDate, sku: last.sku, store: last.store, quantity: 0, price: lastPrice ?? firstKnown })
      stats.paddedSeries += 1
    }
    skus.add(last.sku)
    if (hasStore) stores.add(last.store)
  }

  output.sort((a, b) => a.date.localeCompare(b.date) || a.sku.localeCompare(b.sku) || a.store.localeCompare(b.store))
  const header = hasStore
    ? [ACCOUNTING_EXPORT_OUTPUT.dateColumn, ACCOUNTING_EXPORT_OUTPUT.skuColumn, ACCOUNTING_EXPORT_OUTPUT.storeColumn, ACCOUNTING_EXPORT_OUTPUT.quantityColumn, ACCOUNTING_EXPORT_OUTPUT.priceColumn]
    : [ACCOUNTING_EXPORT_OUTPUT.dateColumn, ACCOUNTING_EXPORT_OUTPUT.skuColumn, ACCOUNTING_EXPORT_OUTPUT.quantityColumn, ACCOUNTING_EXPORT_OUTPUT.priceColumn]
  const body = output.map((row) => {
    const price = row.price === null ? "" : row.price.toFixed(2)
    const quantity = formatNumber(row.quantity)
    stats.forecastUnits += Number(quantity)
    const cells = hasStore
      ? [row.date, csvCell(row.sku), csvCell(row.store), quantity, price]
      : [row.date, csvCell(row.sku), quantity, price]
    return cells.join(",")
  })

  stats.outputRows = output.length
  stats.skuCount = skus.size
  stats.storeCount = stores.size
  stats.firstDate = output[0]?.date ?? null
  stats.lastDate = output[output.length - 1]?.date ?? null
  return [header.join(","), ...body].join("\n") + "\n"
}

const daysBetween = (fromIso: string, toIso: string) =>
  Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000)

/**
 * Converts one or more Xero or MYOB export files (all from the same system) into the canonical CSV.
 * Invoices that appear in more than one file are counted once.
 */
export const convertAccountingExports = (
  files: AccountingExportFile[],
  options: AccountingExportOptions = {},
): AccountingExportResult => {
  if (files.length === 0) return { ok: false, message: "No files were selected." }
  const sources = files.map((file) => detectAccountingExport(file.text))
  const unknownIndex = sources.findIndex((source) => source === null)
  if (unknownIndex >= 0) {
    return {
      ok: false,
      message: `${files[unknownIndex].name} isn't a recognised Xero or MYOB sales export. Upload the export without editing it, or use a standard CSV.`,
    }
  }
  const source = sources[0] as AccountingExportSource
  if (sources.some((value) => value !== source)) {
    return { ok: false, message: "Upload exports from one system at a time: all Xero or all MYOB." }
  }

  const parsed = parseFiles(files, source)
  const stores = source === "xero_invoices" ? xeroStores(parsed, options.storeField) : myobStores(parsed, options.storeField)
  const stats = emptyStats(source, files.length)
  stats.storeSource = stores.label
  const warnings: string[] = []
  let lines: SaleLine[]
  try {
    lines = source === "xero_invoices"
      ? extractXeroLines(parsed, stores.resolver, options, stats, warnings)
      : extractMyobLines(parsed, stores.resolver, options, stats)
  } catch (error) {
    if (error instanceof InvoiceOverlapError) return { ok: false, message: error.message }
    throw error
  }

  if (lines.length === 0) {
    const reasons: string[] = []
    if (stats.skippedNoItemCode > 0) reasons.push(`${stats.skippedNoItemCode} lines had no item code`)
    if (stats.skippedStatus > 0) reasons.push(`${stats.skippedStatus} were drafts, voided, quotes or orders`)
    if (stats.skippedBadDate > 0) reasons.push(`${stats.skippedBadDate} had unreadable dates`)
    if (stats.skippedNotSale > 0) reasons.push(`${stats.skippedNotSale} were bills, not sales`)
    const hint =
      stats.skippedNoItemCodeWithDescription > 0 && !options.useDescriptionWhenNoItemCode
        ? " If your sales lines use descriptions instead of item codes, turn on \"Use descriptions as SKUs\"."
        : ""
    return {
      ok: false,
      canUseDescriptions: Boolean(hint),
      message: `No usable item sales were found in ${ACCOUNTING_EXPORT_LABELS[source]}${reasons.length ? ` (${reasons.join("; ")})` : ""}. Forecasting needs sales lines that use inventory item codes.${hint}`,
    }
  }

  const hasStore = stores.resolver !== null
  const csv = buildCanonicalCsv(lines, hasStore, stats)
  if (stats.outputRows === 0) {
    return { ok: false, message: "The export only contained returns or zero quantities, so there is no sales history to forecast." }
  }

  if (stats.linesRead > 0 && stats.skippedNoItemCode / stats.linesRead > 0.5) {
    warnings.push(
      `${stats.skippedNoItemCode} of ${stats.linesRead} lines have no item code and were left out. Forecasts only cover sales recorded against inventory items.`,
    )
  }
  if (stats.firstDate && stats.lastDate) {
    const spanDays = daysBetween(stats.firstDate, stats.lastDate)
    if (spanDays < 180) {
      warnings.push(`The export covers ${spanDays + 1} days. Forecasts are more reliable with at least 12 months, ideally 2 years, of history.`)
    }
  }
  if (stats.negativeDaysClamped > 0) {
    warnings.push(`${stats.negativeDaysClamped} SKU-days had more returns than sales and were set to zero.`)
  }
  if (stats.skippedBadDate > 0) {
    warnings.push(`${stats.skippedBadDate} lines had dates that couldn't be read and were left out.`)
  }
  return { ok: true, csv, hasStore, stats, warnings, storeOptions: stores.options, storeField: stores.chosen }
}
