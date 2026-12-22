import { useState } from 'react'
import { type DateRange, type DateUnit, ANY_TIME } from '../../shared/dateRange'

/** "When" picker: Any time / Last 30 days / Last 3 months / Last [N] [unit] / Between dates / a year. */

const PRESETS: Array<{ label: string; n: number; unit: DateUnit }> = [
  { label: 'Last 7 days', n: 7, unit: 'days' },
  { label: 'Last 30 days', n: 30, unit: 'days' },
  { label: 'Last 3 months', n: 3, unit: 'months' },
  { label: 'Last 6 months', n: 6, unit: 'months' },
  { label: 'Last 12 months', n: 12, unit: 'months' }
]

function today(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function selectValue(r: DateRange, customLast: boolean): string {
  if (r.kind === 'any') return 'any'
  if (r.kind === 'year') return `year:${r.year}`
  if (r.kind === 'between') return 'between'
  if (!customLast && PRESETS.some((p) => p.n === r.n && p.unit === r.unit)) return `last:${r.n}:${r.unit}`
  return 'custom-last'
}

export default function DateRangePicker({
  value,
  onChange,
  years = []
}: {
  value: DateRange
  onChange: (r: DateRange) => void
  /** [year, number of photos] - newest first */
  years?: Array<[number, number]>
}): JSX.Element {
  const [customLast, setCustomLast] = useState(
    () => value.kind === 'last' && !PRESETS.some((p) => p.n === value.n && p.unit === value.unit)
  )
  const sel = selectValue(value, customLast)

  function pick(v: string): void {
    setCustomLast(v === 'custom-last')
    if (v === 'any') onChange(ANY_TIME)
    else if (v === 'custom-last') onChange(value.kind === 'last' ? value : { kind: 'last', n: 3, unit: 'months' })
    else if (v === 'between') {
      onChange(value.kind === 'between' ? value : { kind: 'between', from: '', to: today() })
    } else if (v.startsWith('year:')) onChange({ kind: 'year', year: Number(v.slice(5)) })
    else {
      const [, n, unit] = v.split(':')
      onChange({ kind: 'last', n: Number(n), unit: unit as DateUnit })
    }
  }

  return (
    <span className="when-picker">
      <select
        className={`search-select${value.kind !== 'any' ? ' active' : ''}`}
        aria-label="When"
        title="Only show photos from this time"
        value={sel}
        onChange={(e) => pick(e.target.value)}
      >
        <option value="any">Any time</option>
        {PRESETS.map((p) => (
          <option key={p.label} value={`last:${p.n}:${p.unit}`}>
            {p.label}
          </option>
        ))}
        <option value="custom-last">Last… (choose)</option>
        <option value="between">Between dates…</option>
        {years.length ? (
          <optgroup label="Year">
            {years.map(([y, n]) => (
              <option key={y} value={`year:${y}`}>
                {y} ({n.toLocaleString()})
              </option>
            ))}
          </optgroup>
        ) : null}
        {value.kind === 'year' && !years.some(([y]) => y === value.year) ? (
          <option value={`year:${value.year}`}>{value.year}</option>
        ) : null}
      </select>
      {value.kind === 'last' && sel === 'custom-last' ? (
        <span className="when-extra">
          <span>Last</span>
          <input
            type="number"
            min={1}
            max={999}
            className="when-number"
            aria-label="How many"
            value={value.n}
            onChange={(e) => onChange({ ...value, n: Math.max(1, Math.min(999, Number(e.target.value) || 1)) })}
          />
          <select
            className="search-select"
            aria-label="Days, weeks, months or years"
            value={value.unit}
            onChange={(e) => onChange({ ...value, unit: e.target.value as DateUnit })}
          >
            <option value="days">days</option>
            <option value="weeks">weeks</option>
            <option value="months">months</option>
            <option value="years">years</option>
          </select>
        </span>
      ) : null}
      {value.kind === 'between' ? (
        <span className="when-extra">
          <input
            type="date"
            className="when-date"
            aria-label="From"
            value={value.from}
            max={value.to || undefined}
            onChange={(e) => onChange({ ...value, from: e.target.value })}
          />
          <span>to</span>
          <input
            type="date"
            className="when-date"
            aria-label="To"
            value={value.to}
            min={value.from || undefined}
            onChange={(e) => onChange({ ...value, to: e.target.value })}
          />
        </span>
      ) : null}
    </span>
  )
}
