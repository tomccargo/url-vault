/** Range and rounding for a numeric preference. */
export interface NumberRange {
  min: number
  max?: number
  /** Round to a whole number (minutes, pixels). */
  integer?: boolean
}

/**
 * Parses a typed value and clamps it into `range`. Text that is not a number
 * returns `fallback` (the last saved value), so a cleared field never saves 0.
 */
export function clampNumberInput(raw: string, range: NumberRange, fallback: number): number {
  const parsed = parseFloat(raw)
  if (!Number.isFinite(parsed)) return fallback
  let value = range.integer ? Math.round(parsed) : parsed
  value = Math.max(range.min, value)
  if (range.max !== undefined) value = Math.min(range.max, value)
  return value
}
