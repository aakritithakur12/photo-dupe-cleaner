/** "When" filter shared by Search and People: last N days/months/years, between two dates, or a year. */

export type DateUnit = 'days' | 'weeks' | 'months' | 'years'

export type DateRange =
  | { kind: 'any' }
  | { kind: 'last'; n: number; unit: DateUnit }
  | { kind: 'between'; from: string; to: string } // YYYY-MM-DD, either may be ''
  | { kind: 'year'; year: number }

export const ANY_TIME: DateRange = { kind: 'any' }

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function parseDay(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

/** [from, to) in ms; null bound = open. */
export function rangeBounds(r: DateRange, now = new Date()): [number | null, number | null] {
  switch (r.kind) {
    case 'any':
      return [null, null]
    case 'year':
      return [new Date(r.year, 0, 1).getTime(), new Date(r.year + 1, 0, 1).getTime()]
    case 'between': {
      const a = parseDay(r.from)
      const b = parseDay(r.to)
      let from = a ? startOfDay(a) : null
      let to = b ? startOfDay(b) + 86400000 : null // include the whole last day
      if (from != null && to != null && from >= to) [from, to] = [to - 86400000, from + 86400000]
      return [from, to]
    }
    case 'last': {
      const n = Math.max(1, Math.floor(r.n) || 1)
      const d = new Date(now)
      if (r.unit === 'days') d.setDate(d.getDate() - n)
      else if (r.unit === 'weeks') d.setDate(d.getDate() - n * 7)
      else if (r.unit === 'months') d.setMonth(d.getMonth() - n)
      else d.setFullYear(d.getFullYear() - n)
      return [startOfDay(d), null]
    }
  }
}

export function inRange(ms: number | undefined | null, r: DateRange, now = new Date()): boolean {
  if (r.kind === 'any') return true
  if (!ms) return false
  const [from, to] = rangeBounds(r, now)
  return (from == null || ms >= from) && (to == null || ms < to)
}

export function describeRange(r: DateRange): string {
  switch (r.kind) {
    case 'any':
      return 'any time'
    case 'year':
      return String(r.year)
    case 'last': {
      const unit = r.n === 1 ? r.unit.replace(/s$/, '') : r.unit
      return `the last ${r.n} ${unit}`
    }
    case 'between':
      if (r.from && r.to) return `${r.from} to ${r.to}`
      if (r.from) return `since ${r.from}`
      if (r.to) return `up to ${r.to}`
      return 'any time'
  }
}

export function parseRange(v: unknown): DateRange {
  const r = v as DateRange | null
  if (r && typeof r === 'object') {
    if (r.kind === 'last' && Number(r.n) > 0 && ['days', 'weeks', 'months', 'years'].includes(r.unit))
      return { kind: 'last', n: Math.floor(Number(r.n)), unit: r.unit }
    if (r.kind === 'between' && typeof r.from === 'string' && typeof r.to === 'string') return r
    if (r.kind === 'year' && Number.isInteger(r.year)) return r
  }
  return ANY_TIME
}
