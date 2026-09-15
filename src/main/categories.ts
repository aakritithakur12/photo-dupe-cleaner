import { mkdir, readFile, writeFile } from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { app } from 'electron'
import { mediaKindFromPath } from '../shared/types'

export interface CategoryDef {
  folder: string
  /** CLIP zero-shot phrases */
  labels: string[]
  /** Path/filename hints */
  keywords: RegExp[]
}

/** Extensible scene taxonomy - folders nest under place/year. */
export const CATEGORY_DEFS: CategoryDef[] = [
  {
    folder: 'Coffee',
    labels: ['a coffee shop', 'a cafe interior', 'a cup of coffee', 'espresso on a table'],
    keywords: [/\b(coffee|café|cafe|starbucks|espresso|latte|cappuccino)\b/i]
  },
  {
    folder: 'Restaurants & Food',
    labels: [
      'a restaurant',
      'a plated meal',
      'food on a table',
      'dining at a restaurant',
      'street food'
    ],
    keywords: [
      /\b(restaurant|dinner|lunch|brunch|food|eats|kitchen|pizza|burger|sushi|bakery)\b/i
    ]
  },
  {
    folder: 'Bars & Nightlife',
    labels: ['a bar', 'a nightclub', 'cocktails', 'nightlife'],
    keywords: [/\b(bar|pub|nightlife|club|cocktail|brewery|wine\s*bar)\b/i]
  },
  {
    folder: 'Beach & Water',
    labels: ['a beach', 'the ocean', 'a lake shore', 'swimming in water'],
    keywords: [/\b(beach|ocean|lake|seaside|swim|pier|coast)\b/i]
  },
  {
    folder: 'Hiking & Nature',
    labels: ['a mountain trail', 'a forest hike', 'a scenic nature landscape', 'a waterfall'],
    keywords: [/\b(hike|hiking|trail|mountain|forest|nature|waterfall|national\s*park)\b/i]
  },
  {
    folder: 'City & Architecture',
    labels: ['a city skyline', 'a landmark building', 'urban architecture', 'a city street'],
    keywords: [/\b(skyline|downtown|architecture|landmark|museum|bridge)\b/i]
  },
  {
    folder: 'People & Portraits',
    labels: ['a portrait of a person', 'people posing for a photo', 'a selfie'],
    keywords: [/\b(selfie|portrait|friends|family|wedding|birthday)\b/i]
  },
  {
    folder: 'Pets & Animals',
    labels: ['a pet dog', 'a pet cat', 'an animal'],
    keywords: [/\b(dog|cat|pet|puppy|kitten|animal)\b/i]
  },
  {
    folder: 'Travel & Transit',
    labels: ['an airport', 'an airplane', 'a train station', 'a car on a road trip'],
    keywords: [/\b(airport|flight|airplane|train|hotel|road\s*trip|uber|taxi)\b/i]
  },
  {
    folder: 'Events & Concerts',
    labels: ['a concert', 'a festival crowd', 'a live performance', 'a sports stadium event'],
    keywords: [/\b(concert|festival|show|gig|stadium|game|parade)\b/i]
  },
  {
    folder: 'Sports & Fitness',
    labels: ['people playing sports', 'a gym workout', 'athletic activity'],
    keywords: [/\b(gym|workout|soccer|football|basketball|tennis|ski|snowboard|yoga)\b/i]
  },
  {
    folder: 'Shopping',
    labels: ['a shopping mall', 'a retail store', 'shopping bags'],
    keywords: [/\b(mall|shopping|store|market|boutique)\b/i]
  },
  {
    folder: 'Home & Everyday',
    labels: ['a living room at home', 'everyday indoor life'],
    keywords: [/\b(home|apartment|living\s*room|kitchen\s*home)\b/i]
  }
]

export interface CategoryHit {
  folder: string
  score: number
  source: 'keyword' | 'vision'
  label?: string
}

type CacheRow = {
  path: string
  size: number
  mtimeMs: number
  folder: string
  score: number
  source: 'keyword' | 'vision'
  label?: string
}

let visionPipeline: null | ((img: string, labels: string[]) => Promise<Array<{ score: number; label: string }>>) =
  null
let visionLoading: Promise<void> | null = null
const memoryCache = new Map<string, CategoryHit | null>()

function cacheKey(filePath: string, size: number, mtimeMs: number): string {
  return `${filePath}|${size}|${mtimeMs}`
}

function detectFromKeywords(filePath: string): CategoryHit | null {
  for (const def of CATEGORY_DEFS) {
    for (const re of def.keywords) {
      if (re.test(filePath)) {
        return { folder: def.folder, score: 1, source: 'keyword', label: re.source }
      }
    }
  }
  return null
}

async function ensureVision(): Promise<void> {
  if (visionPipeline) return
  if (visionLoading) return visionLoading
  visionLoading = (async () => {
    const { pipeline } = await import('@xenova/transformers')
    const clf = await pipeline('zero-shot-image-classification', 'Xenova/clip-vit-base-patch32')
    visionPipeline = async (imgPath, labels) => {
      const out = await clf(imgPath, labels)
      const list = (Array.isArray(out) ? out : [out]).flat() as Array<{
        score: number
        label: string
      }>
      return list.map((x) => ({
        score: Number(x.score) || 0,
        label: String(x.label)
      }))
    }
  })()
  await visionLoading
}

async function prepareThumb(filePath: string): Promise<string> {
  const dir = path.join(app.getPath('temp'), 'photo-dupe-cat')
  await mkdir(dir, { recursive: true })
  const out = path.join(dir, `${Buffer.from(filePath).toString('hex').slice(0, 32)}.jpg`)
  await sharp(filePath, { failOn: 'none', animated: false })
    .rotate()
    .resize({ width: 384, height: 384, fit: 'inside' })
    .jpeg({ quality: 85 })
    .toFile(out)
  return out
}

const ALL_LABELS = CATEGORY_DEFS.flatMap((d) => d.labels)
const LABEL_TO_FOLDER = new Map<string, string>()
for (const def of CATEGORY_DEFS) {
  for (const label of def.labels) LABEL_TO_FOLDER.set(label, def.folder)
}

async function detectFromVision(filePath: string): Promise<CategoryHit | null> {
  if (mediaKindFromPath(filePath) === 'video') return null
  try {
    await ensureVision()
    if (!visionPipeline) return null
    const thumb = await prepareThumb(filePath)
    const ranked = await visionPipeline(thumb, ALL_LABELS)
    ranked.sort((a, b) => b.score - a.score)
    const best = ranked[0]
    if (!best || best.score < 0.18) return null
    const folder = LABEL_TO_FOLDER.get(best.label)
    if (!folder) return null
    // Require clear winner vs runner-up
    const second = ranked[1]?.score ?? 0
    if (best.score - second < 0.03 && best.score < 0.28) return null
    return { folder, score: best.score, source: 'vision', label: best.label }
  } catch {
    return null
  }
}

export class CategoryCache {
  private map = new Map<string, CacheRow>()
  private dirty = false
  private filePath: string

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, 'category-cache.json')
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const rows = JSON.parse(raw) as CacheRow[]
      this.map.clear()
      for (const row of rows) this.map.set(cacheKey(row.path, row.size, row.mtimeMs), row)
    } catch {
      this.map.clear()
    }
  }

  get(filePath: string, size: number, mtimeMs: number): CategoryHit | null | undefined {
    const mem = memoryCache.get(cacheKey(filePath, size, mtimeMs))
    if (mem !== undefined) return mem
    const row = this.map.get(cacheKey(filePath, size, mtimeMs))
    if (!row) return undefined
    if (!row.folder) return null
    return {
      folder: row.folder,
      score: row.score,
      source: row.source,
      label: row.label
    }
  }

  set(filePath: string, size: number, mtimeMs: number, hit: CategoryHit | null): void {
    const key = cacheKey(filePath, size, mtimeMs)
    memoryCache.set(key, hit)
    this.map.set(key, {
      path: filePath,
      size,
      mtimeMs,
      folder: hit?.folder ?? '',
      score: hit?.score ?? 0,
      source: hit?.source ?? 'keyword',
      label: hit?.label
    })
    this.dirty = true
  }

  async save(): Promise<void> {
    if (!this.dirty) return
    await mkdir(path.dirname(this.filePath), { recursive: true })
    const values = [...this.map.values()]
    const capped = values.length > 200000 ? values.slice(-200000) : values
    await writeFile(this.filePath, JSON.stringify(capped))
    this.dirty = false
  }
}

export async function resolveCategory(
  filePath: string,
  size: number,
  mtimeMs: number,
  options: { senseCategories: boolean; useVision: boolean },
  cache: CategoryCache
): Promise<CategoryHit | null> {
  if (!options.senseCategories) return null

  const cached = cache.get(filePath, size, mtimeMs)
  if (cached !== undefined) return cached

  const fromKeywords = detectFromKeywords(filePath)
  if (fromKeywords) {
    cache.set(filePath, size, mtimeMs, fromKeywords)
    return fromKeywords
  }

  if (options.useVision) {
    const fromVision = await detectFromVision(filePath)
    cache.set(filePath, size, mtimeMs, fromVision)
    return fromVision
  }

  cache.set(filePath, size, mtimeMs, null)
  return null
}
