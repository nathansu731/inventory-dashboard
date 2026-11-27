type ForecastItem = {
  sku: string
  store?: string
  periods?: string[]
  demand?: Record<string, number | null>
  actualDailyDemand?: Record<string, number | null>
  actualRevenue?: Record<string, number | null>
  actualUnitPrice?: Record<string, number | null>
  priceAvailable?: boolean
  forecastBaseline?: Record<string, number | null>
  forecastAdjustment?: Record<string, number | null>
  originalForecastBaseline?: Record<string, number | null>
  scenarioBaseline?: Record<string, number | null>
  baselineForecastRevenue?: Record<string, number | null>
  scenarioForecastRevenue?: Record<string, number | null>
  lower80?: Record<string, number | null>
  upper80?: Record<string, number | null>
  lower95?: Record<string, number | null>
  upper95?: Record<string, number | null>
}

export type ForecastValuesPayload = {
  items?: ForecastItem[]
}

export type DailyForecastRow = {
  sku: string
  store?: string
  date: string
  forecast: number
  baselineForecast: number
  forecastAdjustment: number
  lower80?: number
  upper80?: number
  lower95?: number
  upper95?: number
}

export type ScenarioForecastTotals = {
  baselineQuantity: number
  scenarioQuantity: number
  quantityDelta: number
  baselineRevenue: number | null
  scenarioRevenue: number | null
  revenueDelta: number | null
  adjustedSeriesCount: number
  horizonDays: number
}

type MonthlyForecasts = Record<string, Record<string, number>>

type ReportSummary = {
  totalSkus: number
  rows: number
  dateStart: string
  dateEnd: string
}

type MonthlyMetric = {
  value: number | null
  variance: number
  status: "positive" | "negative" | "stable"
}

type MonthlyTotals = {
  totalRevenue: MonthlyMetric
  stockoutRiskSkus: MonthlyMetric
  forecastWmape: MonthlyMetric
  growthRate: MonthlyMetric
}

const asNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

const isIsoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)

const hasRevenueHistory = (item: ForecastItem) => item.priceAvailable !== false &&
  Object.entries(item.actualRevenue ?? {}).some(([period, value]) => isIsoDate(period) && asNumber(value) !== null)

const toMonthKey = (isoDate: string) => {
  const date = new Date(`${isoDate}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return null
  return `${String(date.getUTCMonth() + 1).padStart(2, "0")}-${date.getUTCFullYear()}`
}

const sortIsoDates = (a: string, b: string) => a.localeCompare(b)

const sortMonthKeys = (a: string, b: string) => {
  const [ma, ya] = a.split("-").map(Number)
  const [mb, yb] = b.split("-").map(Number)
  if (!Number.isFinite(ma) || !Number.isFinite(ya) || !Number.isFinite(mb) || !Number.isFinite(yb)) return a.localeCompare(b)
  if (ya !== yb) return ya - yb
  return ma - mb
}

const getForecastWindowDates = (item: ForecastItem, horizonDays: number) => {
  const actualDates = new Set<string>()
  const forecastDates = new Set<string>()

  for (const period of item.periods ?? []) {
    if (!isIsoDate(period)) continue
    if (asNumber(item.demand?.[period]) !== null) actualDates.add(period)
    if (
      asNumber(item.forecastBaseline?.[period]) !== null ||
      asNumber(item.scenarioBaseline?.[period]) !== null ||
      asNumber(item.originalForecastBaseline?.[period]) !== null
    ) {
      forecastDates.add(period)
    }
  }

  const maxActualDate = Array.from(actualDates).sort(sortIsoDates).at(-1) ?? null
  return Array.from(forecastDates)
    .sort(sortIsoDates)
    .filter((date) => (maxActualDate ? date > maxActualDate : true))
    .slice(0, Math.max(1, horizonDays))
}

const forecastValuesForPeriod = (item: ForecastItem, period: string) => {
  const modelForecast = asNumber(item.forecastBaseline?.[period])
  const originalForecast =
    asNumber(item.scenarioBaseline?.[period]) ??
    asNumber(item.originalForecastBaseline?.[period]) ??
    modelForecast
  const adjustment = asNumber(item.forecastAdjustment?.[period]) ?? 0
  const scenarioForecast = modelForecast === null ? null : Math.max(0, modelForecast + adjustment)

  return {
    baselineForecast: originalForecast,
    scenarioForecast,
    adjustment,
  }
}

export const buildMergedDailyForecasts = (payload: ForecastValuesPayload, horizonDays = 30): DailyForecastRow[] => {
  const items = payload.items ?? []
  if (items.length === 0) return []

  const rows: DailyForecastRow[] = []
  for (const item of items) {
    const selectedDates = getForecastWindowDates(item, horizonDays)
    for (const date of selectedDates) {
      const values = forecastValuesForPeriod(item, date)
      if (values.scenarioForecast === null) continue
      rows.push({
        sku: item.sku,
        store: item.store,
        date,
        forecast: values.scenarioForecast,
        baselineForecast: values.baselineForecast ?? values.scenarioForecast,
        forecastAdjustment: values.adjustment,
        lower80: asNumber(item.lower80?.[date]) ?? undefined,
        upper80: asNumber(item.upper80?.[date]) ?? undefined,
        lower95: asNumber(item.lower95?.[date]) ?? undefined,
        upper95: asNumber(item.upper95?.[date]) ?? undefined,
      })
    }
  }

  return rows.sort((a, b) =>
    a.date === b.date
      ? `${a.sku}::${a.store || ""}`.localeCompare(`${b.sku}::${b.store || ""}`)
      : a.date.localeCompare(b.date)
  )
}

export const buildScenarioForecastTotals = (
  payload: ForecastValuesPayload,
  horizonDays = 30
): ScenarioForecastTotals => {
  const items = payload.items ?? []
  let baselineQuantity = 0
  let scenarioQuantity = 0
  let baselineRevenue = 0
  let scenarioRevenue = 0
  let revenuePointCount = 0
  let selectedHorizonDays = 0
  const adjustedSeries = new Set<string>()

  for (const item of items) {
    const selectedDates = getForecastWindowDates(item, horizonDays)
    selectedHorizonDays = Math.max(selectedHorizonDays, selectedDates.length)
    for (const date of selectedDates) {
      const values = forecastValuesForPeriod(item, date)
      if (values.scenarioForecast === null) continue
      const baseline = values.baselineForecast ?? values.scenarioForecast
      baselineQuantity += baseline
      scenarioQuantity += values.scenarioForecast
      if (Math.abs(values.scenarioForecast - baseline) > 0.000001) {
        adjustedSeries.add(`${item.sku}::${item.store || "Unknown"}`)
      }

      const baselineRevenueValue = asNumber(item.baselineForecastRevenue?.[date])
      const scenarioRevenueValue = asNumber(item.scenarioForecastRevenue?.[date])
      if (baselineRevenueValue !== null && scenarioRevenueValue !== null) {
        baselineRevenue += baselineRevenueValue
        // Manual quantity overrides keep the scenario unit price encoded in the
        // artifact; newer runtimes publish the recalculated revenue directly.
        scenarioRevenue += scenarioRevenueValue
        revenuePointCount += 1
      }
    }
  }

  return {
    baselineQuantity,
    scenarioQuantity,
    quantityDelta: scenarioQuantity - baselineQuantity,
    baselineRevenue: revenuePointCount > 0 ? baselineRevenue : null,
    scenarioRevenue: revenuePointCount > 0 ? scenarioRevenue : null,
    revenueDelta: revenuePointCount > 0 ? scenarioRevenue - baselineRevenue : null,
    adjustedSeriesCount: adjustedSeries.size,
    horizonDays: selectedHorizonDays,
  }
}

export const buildMergedMonthlyForecasts = (payload: ForecastValuesPayload, monthLimit = 12): MonthlyForecasts => {
  const demandByMonth: Record<string, number> = {}
  const forecastByMonth: Record<string, number> = {}
  const forecastAdjustmentByMonth: Record<string, number> = {}
  const allMonths = new Set<string>()

  for (const item of payload.items ?? []) {
    const actualDemand = item.actualDailyDemand && Object.keys(item.actualDailyDemand).length > 0
      ? item.actualDailyDemand
      : item.demand
    for (const [period, rawDemand] of Object.entries(actualDemand ?? {})) {
      if (!isIsoDate(period)) continue
      const monthKey = toMonthKey(period)
      const demand = asNumber(rawDemand)
      if (!monthKey || demand === null) continue
      allMonths.add(monthKey)
      demandByMonth[monthKey] = (demandByMonth[monthKey] ?? 0) + demand
    }
    for (const period of item.periods ?? []) {
      if (!isIsoDate(period)) continue
      const monthKey = toMonthKey(period)
      if (!monthKey) continue
      allMonths.add(monthKey)
      const forecast = asNumber(item.forecastBaseline?.[period])
      const forecastAdjustment = asNumber(item.forecastAdjustment?.[period])
      if (forecast !== null) forecastByMonth[monthKey] = (forecastByMonth[monthKey] ?? 0) + forecast
      if (forecastAdjustment !== null) {
        forecastAdjustmentByMonth[monthKey] = (forecastAdjustmentByMonth[monthKey] ?? 0) + forecastAdjustment
      }
    }
  }

  const monthKeys = Array.from(allMonths).sort(sortMonthKeys).slice(-monthLimit)
  const pick = (map: Record<string, number>) =>
    monthKeys.reduce<Record<string, number>>((acc, key) => {
      acc[key] = Number((map[key] ?? 0).toFixed(2))
      return acc
    }, {})

  const demand = pick(demandByMonth)
  const forecastBaseline = pick(forecastByMonth)
  const forecastAdjustment = pick(forecastAdjustmentByMonth)
  const revenueByMonth: Record<string, number> = {}
  const hasCompleteRevenueCoverage = (payload.items?.length ?? 0) > 0 && (payload.items ?? []).every(hasRevenueHistory)
  for (const item of payload.items ?? []) {
    if (item.priceAvailable === false) continue
    for (const [period, rawRevenue] of Object.entries(item.actualRevenue ?? {})) {
      if (!isIsoDate(period)) continue
      const key = toMonthKey(period)
      const revenueValue = asNumber(rawRevenue)
      if (!key || revenueValue === null) continue
      revenueByMonth[key] = (revenueByMonth[key] ?? 0) + revenueValue
    }
  }
  const variance = monthKeys.reduce<Record<string, number>>((acc, key) => {
    acc[key] = Number(((forecastBaseline[key] ?? 0) + (forecastAdjustment[key] ?? 0) - (demand[key] ?? 0)).toFixed(2))
    return acc
  }, {})
  const zeros = monthKeys.reduce<Record<string, number>>((acc, key) => {
    acc[key] = 0
    return acc
  }, {})

  return {
    demand,
    forecastBaseline,
    demandAdjustment: zeros,
    forecastAdjustment,
    previousForecasts: forecastBaseline,
    variance,
    revenue: hasCompleteRevenueCoverage ? pick(revenueByMonth) : {},
    budget: zeros,
  }
}

export const buildMergedReportSummary = (payload: ForecastValuesPayload): ReportSummary => {
  const skuSet = new Set<string>()
  const actualDates: string[] = []
  let rowCount = 0

  for (const item of payload.items ?? []) {
    if (item.sku) skuSet.add(item.sku)
    const actualDemand = item.actualDailyDemand && Object.keys(item.actualDailyDemand).length > 0
      ? item.actualDailyDemand
      : item.demand
    for (const period of Object.keys(actualDemand ?? {})) {
      if (!isIsoDate(period)) continue
      const demand = asNumber(actualDemand?.[period])
      if (demand !== null) {
        actualDates.push(period)
        rowCount += 1
      }
    }
  }

  actualDates.sort(sortIsoDates)
  return {
    totalSkus: skuSet.size,
    rows: rowCount,
    dateStart: actualDates[0] ?? "",
    dateEnd: actualDates[actualDates.length - 1] ?? "",
  }
}

const statusFromVariance = (variance: number): "positive" | "negative" | "stable" => {
  if (variance > 0.001) return "positive"
  if (variance < -0.001) return "negative"
  return "stable"
}

export const buildMergedMonthlyTotals = (payload: ForecastValuesPayload): MonthlyTotals => {
  const observedDemandByMonth: Record<string, number> = {}
  let totalRevenue = 0
  let revenueAvailable = false
  const hasCompleteRevenueCoverage = (payload.items?.length ?? 0) > 0 && (payload.items ?? []).every(hasRevenueHistory)
  const revenueByMonth: Record<string, number> = {}
  for (const item of payload.items ?? []) {
    const actualDemand = item.actualDailyDemand && Object.keys(item.actualDailyDemand).length > 0
      ? item.actualDailyDemand
      : item.demand
    for (const [period, rawDemand] of Object.entries(actualDemand ?? {})) {
      if (!isIsoDate(period)) continue
      const demand = asNumber(rawDemand)
      const monthKey = toMonthKey(period)
      if (demand === null || !monthKey) continue
      observedDemandByMonth[monthKey] = (observedDemandByMonth[monthKey] ?? 0) + demand
    }
    if (item.priceAvailable !== false) {
      const latestRevenueDates = Object.keys(item.actualRevenue ?? {})
        .filter((period) => isIsoDate(period) && asNumber(item.actualRevenue?.[period]) !== null)
        .sort(sortIsoDates)
        .slice(-30)
      if (latestRevenueDates.length > 0) revenueAvailable = true
      totalRevenue += latestRevenueDates.reduce((sum, period) => sum + (asNumber(item.actualRevenue?.[period]) ?? 0), 0)
      for (const [period, rawRevenue] of Object.entries(item.actualRevenue ?? {})) {
        const key = isIsoDate(period) ? toMonthKey(period) : null
        const revenue = asNumber(rawRevenue)
        if (!key || revenue === null) continue
        revenueByMonth[key] = (revenueByMonth[key] ?? 0) + revenue
      }
    }
  }
  const monthKeys = Object.keys(observedDemandByMonth).sort(sortMonthKeys)
  const latestMonth = monthKeys[monthKeys.length - 1]
  const prevMonth = monthKeys.length > 1 ? monthKeys[monthKeys.length - 2] : null

  const latestDemand = latestMonth ? Number(observedDemandByMonth[latestMonth] ?? 0) : 0
  const prevDemand = prevMonth ? Number(observedDemandByMonth[prevMonth] ?? 0) : 0
  const growthVariance = prevDemand !== 0 ? (latestDemand - prevDemand) / Math.abs(prevDemand) : 0
  const revenueMonths = Object.keys(revenueByMonth).sort(sortMonthKeys)
  const latestMonthRevenue = revenueByMonth[revenueMonths.at(-1) ?? ""] ?? 0
  const previousMonthRevenue = revenueByMonth[revenueMonths.at(-2) ?? ""] ?? 0
  const revenueGrowth = previousMonthRevenue !== 0
    ? (latestMonthRevenue - previousMonthRevenue) / Math.abs(previousMonthRevenue)
    : 0

  let absoluteError = 0
  let actualVolume = 0
  for (const item of payload.items ?? []) {
    for (const period of item.periods ?? []) {
      if (!isIsoDate(period)) continue
      const demand = asNumber(item.demand?.[period])
      const baseline = asNumber(item.forecastBaseline?.[period])
      if (demand === null || baseline === null) continue
      absoluteError += Math.abs(baseline - demand)
      actualVolume += Math.abs(demand)
    }
  }
  const forecastWmape = actualVolume > 0 ? Number(((absoluteError / actualVolume) * 100).toFixed(2)) : 0

  return {
    totalRevenue: {
      value: hasCompleteRevenueCoverage && revenueAvailable ? Number(totalRevenue.toFixed(2)) : null,
      variance: hasCompleteRevenueCoverage ? Number(revenueGrowth.toFixed(3)) : 0,
      status: hasCompleteRevenueCoverage ? statusFromVariance(revenueGrowth) : "stable",
    },
    stockoutRiskSkus: {
      value: 0,
      variance: 0,
      status: "stable",
    },
    forecastWmape: {
      value: forecastWmape,
      variance: 0,
      status: "stable",
    },
    growthRate: {
      value: Number((growthVariance * 100).toFixed(2)),
      variance: Number(growthVariance.toFixed(3)),
      status: statusFromVariance(growthVariance),
    },
  }
}
