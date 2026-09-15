import { readdir } from 'fs/promises'
import path from 'path'

/** Normalize for matching existing folders (case / accents / light aliases). */
export function normalizeFolderKey(name: string): string {
  const raw = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  // Strip trailing year so "New York 2023" matches "New York"
  const noYear = raw.replace(/\s+(19|20)\d{2}$/g, '').trim()

  const aliases: Record<string, string> = {
    usa: 'united states',
    'u.s.': 'united states',
    'u.s.a.': 'united states',
    'united states of america': 'united states',
    uk: 'united kingdom',
    'great britain': 'united kingdom',
    britain: 'united kingdom',
    fr: 'france',
    de: 'germany',
    deutschland: 'germany',
    es: 'spain',
    it: 'italy',
    jp: 'japan',
    ca: 'canada',
    mx: 'mexico',
    aus: 'australia',
    nz: 'new zealand',
    uae: 'united arab emirates',
    korea: 'south korea',
    'republic of korea': 'south korea',
    ny: 'new york',
    nyc: 'new york city',
    'new york city': 'new york city',
    la: 'los angeles',
    sf: 'san francisco',
    pt: 'portugal',
    eu: 'europe'
  }

  return aliases[noYear] ?? noYear
}

async function childDirs(dir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (e.name === '$RECYCLE.BIN' || e.name === 'System Volume Information') continue
      map.set(normalizeFolderKey(e.name), e.name)
    }
  } catch {
    // destination may not exist yet
  }
  return map
}

export type LibraryFolderHit = {
  /** Path relative to destination root */
  relativePath: string
  /** Final folder name on disk */
  name: string
  depth: number
}

/**
 * Index destination folders (shallow) so new plans can nest under what you already have.
 * e.g. find existing "New York" / "NY" and put "NYC 2026" inside it.
 */
export async function indexLibraryFolders(
  destinationRoot: string,
  maxDepth = 4
): Promise<Map<string, LibraryFolderHit[]>> {
  const index = new Map<string, LibraryFolderHit[]>()
  const queue: { abs: string; rel: string; depth: number }[] = [
    { abs: destinationRoot, rel: '', depth: 0 }
  ]

  while (queue.length) {
    const cur = queue.shift()!
    if (cur.depth >= maxDepth) continue
    let entries
    try {
      entries = await readdir(cur.abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      if (e.name === '$RECYCLE.BIN' || e.name === 'System Volume Information') continue
      const rel = cur.rel ? path.join(cur.rel, e.name) : e.name
      const key = normalizeFolderKey(e.name)
      const hit: LibraryFolderHit = { relativePath: rel, name: e.name, depth: cur.depth + 1 }
      const list = index.get(key) ?? []
      list.push(hit)
      index.set(key, list)
      queue.push({ abs: path.join(cur.abs, e.name), rel, depth: cur.depth + 1 })
    }
  }
  return index
}

function bestHit(hits: LibraryFolderHit[] | undefined): LibraryFolderHit | null {
  if (!hits?.length) return null
  return [...hits].sort((a, b) => a.depth - b.depth || a.relativePath.length - b.relativePath.length)[0]
}

const EUROPE_COUNTRIES = new Set(
  [
    'france',
    'portugal',
    'spain',
    'italy',
    'germany',
    'netherlands',
    'belgium',
    'switzerland',
    'austria',
    'united kingdom',
    'ireland',
    'greece',
    'croatia',
    'czech republic',
    'poland',
    'sweden',
    'norway',
    'denmark',
    'finland',
    'hungary',
    'romania',
    'iceland'
  ].map((s) => s)
)

function isEuropeCountry(country: string | null): boolean {
  if (!country) return false
  return EUROPE_COUNTRIES.has(normalizeFolderKey(country))
}

/**
 * Prefer nesting under folders you already keep (NY, Portugal, Europe…):
 * planned `New York\New York City 2026` + existing `NY` → `NY\New York City 2026`
 * planned `Portugal\Lisbon 2024` + existing `EU` → `EU\Portugal\Lisbon 2024`
 */
export function smartAlignToLibraryWithIndex(
  index: Map<string, LibraryFolderHit[]>,
  plannedRelativeDir: string,
  meta: {
    city: string | null
    state: string | null
    country: string | null
    year: string
  }
): { relativeDir: string; reusedExisting: boolean; reason?: string } {
  const segments = plannedRelativeDir.split(/[\\/]+/).filter(Boolean)
  if (!segments.length) return { relativeDir: plannedRelativeDir, reusedExisting: false }

  const year = meta.year && meta.year !== 'Unknown date' ? meta.year : null
  const city = meta.city
  const state = meta.state
  const country = meta.country

  const stateHit = state ? bestHit(index.get(normalizeFolderKey(state))) : null
  const countryHit = country ? bestHit(index.get(normalizeFolderKey(country))) : null
  const europeHit =
    isEuropeCountry(country) && !isUnitedStates(country)
      ? bestHit(index.get('europe'))
      : null

  const parentHit = stateHit ?? countryHit

  if (parentHit && city) {
    const leaf = year ? `${city} ${year}` : city
    return {
      relativeDir: path.join(parentHit.relativePath, sanitizeSeg(leaf)),
      reusedExisting: true,
      reason: `Nested under existing “${parentHit.name}”`
    }
  }

  if (parentHit && !city) {
    const leaf = year ? year : null
    return {
      relativeDir: leaf
        ? path.join(parentHit.relativePath, sanitizeSeg(leaf))
        : parentHit.relativePath,
      reusedExisting: true,
      reason: `Merged into existing “${parentHit.name}”`
    }
  }

  // EU / Europe root already on disk → Europe\Portugal\Lisbon 2024
  if (europeHit && country) {
    const countrySeg = sanitizeSeg(country)
    if (city) {
      const leaf = year ? `${city} ${year}` : city
      return {
        relativeDir: path.join(europeHit.relativePath, countrySeg, sanitizeSeg(leaf)),
        reusedExisting: true,
        reason: `Nested under existing “${europeHit.name}” → ${country}`
      }
    }
    return {
      relativeDir: year
        ? path.join(europeHit.relativePath, countrySeg, sanitizeSeg(year))
        : path.join(europeHit.relativePath, countrySeg),
      reusedExisting: true,
      reason: `Nested under existing “${europeHit.name}”`
    }
  }

  return { relativeDir: plannedRelativeDir, reusedExisting: false }
}

function isUnitedStates(country: string | null): boolean {
  if (!country) return false
  const n = normalizeFolderKey(country)
  return (
    n === 'united states' ||
    n === 'united states of america' ||
    n === 'usa' ||
    n === 'us' ||
    n === 'u.s.' ||
    n === 'u.s.a.'
  )
}

export async function smartAlignToLibrary(
  destinationRoot: string,
  plannedRelativeDir: string,
  meta: {
    city: string | null
    state: string | null
    country: string | null
    year: string
  }
): Promise<{ relativeDir: string; reusedExisting: boolean; reason?: string }> {
  const index = await indexLibraryFolders(destinationRoot)
  const smart = smartAlignToLibraryWithIndex(index, plannedRelativeDir, meta)
  if (smart.reusedExisting) return smart
  return alignRelativeDirToExisting(destinationRoot, plannedRelativeDir)
}

function sanitizeSeg(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '')
      .slice(0, 80) || 'Unknown'
  )
}

/**
 * Reuse existing destination folder names so new runs merge into the same tree.
 * Example: planned "france" → existing "France"; "USA" → existing "United States".
 */
export async function alignRelativeDirToExisting(
  destinationRoot: string,
  relativeDir: string
): Promise<{ relativeDir: string; reusedExisting: boolean }> {
  const segments = relativeDir.split(/[\\/]+/).filter(Boolean)
  if (!segments.length) return { relativeDir, reusedExisting: false }

  let current = destinationRoot
  const aligned: string[] = []
  let reusedExisting = false

  for (const seg of segments) {
    const children = await childDirs(current)
    const key = normalizeFolderKey(seg)
    const existing = children.get(key)
    if (existing) {
      aligned.push(existing)
      current = path.join(current, existing)
      reusedExisting = true
    } else {
      aligned.push(seg)
      current = path.join(current, seg)
    }
  }

  return {
    relativeDir: aligned.join(path.sep),
    reusedExisting
  }
}
