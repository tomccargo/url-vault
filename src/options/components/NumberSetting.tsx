import React, { useEffect, useState } from 'react'
import { clampNumberInput, type NumberRange } from '../utils/numberInput'

interface NumberSettingProps extends NumberRange {
  id: string
  value: number
  step?: number
  className?: string
  onCommit: (value: number) => void
}

/**
 * Number input for a preference. Typing only edits a draft; the value is
 * clamped and saved on blur or Enter, so half-typed values (an empty field,
 * "0" on the way to "05") never reach the settings store.
 */
export function NumberSetting({
  id,
  value,
  min,
  max,
  integer,
  step,
  className,
  onCommit,
}: NumberSettingProps) {
  const [draft, setDraft] = useState(String(value))

  useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = () => {
    const next = clampNumberInput(draft, { min, max, integer }, value)
    setDraft(String(next))
    if (next !== value) onCommit(next)
  }

  return (
    <input
      type="number"
      id={id}
      min={min}
      max={max}
      step={step ?? (integer ? 1 : undefined)}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
      }}
      className={className}
    />
  )
}
