type ForecastMetricItem = {
  periods?: string[]
  demand?: Record<string, number | null | undefined>
  forecastBaseline?: Record<string, number | null | undefined>
}

const toFiniteNumber = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Weighted mean absolute percentage error. Uses only periods with both an
 * observed demand value and a forecast, so legacy output can be measured
 * when its validation artifact did not persist wMAPE.
 */
export const calculateWmape = (actual: unknown[], forecast: unknown[]): number | null => {
  if (actual.length !== forecast.length || actual.length === 0) return null

  let absoluteError = 0
  let actualVolume = 0
  let pairedValues = 0

  actual.forEach((actualValue, index) => {
    const observed = toFiniteNumber(actualValue)
    const predicted = toFiniteNumber(forecast[index])
    if (observed === null || predicted === null) return

    absoluteError += Math.abs(predicted - observed)
    actualVolume += Math.abs(observed)
    pairedValues += 1
  })

  if (pairedValues === 0 || actualVolume === 0) return null
  return (absoluteError / actualVolume) * 100
}

export const calculateWmapeFromForecastItems = (items: ForecastMetricItem[] | undefined): number | null => {
  const actual: number[] = []
  const forecast: number[] = []

  for (const item of items ?? []) {
    const periods = new Set([
      ...(item.periods ?? []),
      ...Object.keys(item.demand ?? {}),
      ...Object.keys(item.forecastBaseline ?? {}),
    ])
    for (const period of periods) {
      actual.push(item.demand?.[period] ?? Number.NaN)
      forecast.push(item.forecastBaseline?.[period] ?? Number.NaN)
    }
  }

  return calculateWmape(actual, forecast)
}

export const resolveWmape = (persistedWmape: unknown, items?: ForecastMetricItem[]): number | null => {
  const persisted = toFiniteNumber(persistedWmape)
  return persisted === null ? calculateWmapeFromForecastItems(items) : persisted
}
