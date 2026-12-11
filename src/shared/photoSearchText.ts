/** Pure text helpers for photo search, shared by the main process and the UI. */

/** "Apples, red flowers ,apples" -> ["apples", "red flowers"] */
export function parseSearchTerms(query: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of query.split(/[,;\n]+/)) {
    const term = raw.trim().replace(/\s+/g, ' ').toLowerCase()
    if (!term || seen.has(term)) continue
    seen.add(term)
    out.push(term)
  }
  return out.slice(0, 8)
}

/** Make a safe Windows folder name from what the user typed. */
export function safeFolderName(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 80)
    .trim()
  if (!cleaned) return 'Search results'
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned)) return `${cleaned} photos`
  return cleaned
}

/** "Apples" for "apples"; "Apples & Flowers" for "apples, flowers". */
export function suggestFolderName(query: string): string {
  const terms = parseSearchTerms(query)
  if (!terms.length) return ''
  const title = (t: string): string => t.replace(/(^|\s)\S/g, (c) => c.toUpperCase())
  return safeFolderName(terms.slice(0, 3).map(title).join(' & '))
}

/**
 * Match strictness slider (0 = loose, 100 = strict) -> minimum similarity.
 * CLIP ViT-B/32 puts a real match around 0.26-0.33 and unrelated photos
 * around 0.15-0.22.
 */
export const STRICTNESS_DEFAULT = 45
export type SearchKind = 'text' | 'image'

/**
 * Photo-to-photo scores ("More like this") run much higher than words-to-photo:
 * near-identical shots are ~0.95, the same kind of scene ~0.80-0.90.
 */
export function strictnessToThreshold(strictness: number, kind: SearchKind = 'text'): number {
  const s = Math.min(100, Math.max(0, strictness))
  if (kind === 'image') return 0.7 + (s / 100) * 0.2
  return 0.2 + (s / 100) * 0.1
}

export type MatchStrength = 'strong' | 'good' | 'possible'
export function matchStrength(score: number, kind: SearchKind = 'text'): MatchStrength {
  if (kind === 'image') {
    if (score >= 0.88) return 'strong'
    if (score >= 0.8) return 'good'
    return 'possible'
  }
  if (score >= 0.29) return 'strong'
  if (score >= 0.26) return 'good'
  return 'possible'
}

/** Best photo date: when it was taken if known, else when the file last changed. */
export function photoYear(ms: number): number {
  return new Date(ms).getFullYear()
}
