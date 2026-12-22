import { constants as fsConstants } from 'fs'
import {
  appendFile,
  copyFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  utimes,
  writeFile
} from 'fs/promises'
import { createHash } from 'crypto'
import path from 'path'
import sharp from 'sharp'
import exifr from 'exifr'
import {
  IMAGE_EXTENSIONS,
  type PhotoSearchCopyOptions,
  type PhotoSearchCopyResult,
  type PhotoSearchHit,
  type PhotoSearchOptions,
  type PhotoSearchProgress,
  type PhotoSearchResult
} from '../shared/types'
import { parseSearchTerms, safeFolderName } from '../shared/photoSearchText'
import { fallbackJpeg, needsFallbackDecoder } from './decodeFallback'

export { parseSearchTerms, safeFolderName }

/**
 * Search photos by what is in them ("apples", "flowers") using image/text
 * embeddings. Every photo is fingerprinted once (an embedding vector, cached on
 * disk by path + size + modified time); each search then only embeds the text
 * and compares it against the cached vectors, so repeat searches are instant.
 *
 * The model itself lives behind the `Embedder` interface (see clipEmbedder.ts)
 * so this file has no Electron or model dependency and can be tested directly.
 */

export interface DecodedImage {
  /** Raw RGB bytes, width * height * 3 */
  data: Buffer
  width: number
  height: number
}

export interface Embedder {
  modelId: string
  dim: number
  embedImages(images: DecodedImage[]): Promise<Float32Array[]>
  embedTexts(texts: string[]): Promise<Float32Array[]>
}

/** Scores below this are never returned - the UI slider filters above it. */
export const RESULT_FLOOR = 0.18
/** Same for "More like this" (photo-to-photo scores run higher). */
export const IMAGE_RESULT_FLOOR = 0.6
const MAX_RESULTS = 2000
const BATCH = 8
/** Icons are not photos and only add noise to results. */
const SEARCHABLE_EXT = new Set([...IMAGE_EXTENSIONS].filter((e) => e !== '.ico'))
const HEIC_EXT = new Set(['.heic', '.heif'])
const SKIP_DIRS = new Set(['$RECYCLE.BIN', 'System Volume Information'])

/* ------------------------------------------------------------------ */
/* Query parsing                                                       */
/* ------------------------------------------------------------------ */

/** Several phrasings per term, averaged - steadier than a single prompt. */
export function promptsForTerm(term: string): string[] {
  return [`a photo of ${term}.`, `a close-up photo of ${term}.`, `a picture of ${term}.`, term]
}

/* ------------------------------------------------------------------ */
/* Vector helpers                                                      */
/* ------------------------------------------------------------------ */

export function normalize(vec: Float32Array): Float32Array {
  let sum = 0
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i]
  const len = Math.sqrt(sum) || 1
  const out = new Float32Array(vec.length)
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / len
  return out
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

function meanNormalized(vectors: Float32Array[]): Float32Array {
  const dim = vectors[0].length
  const acc = new Float32Array(dim)
  for (const v of vectors) {
    const n = normalize(v)
    for (let i = 0; i < dim; i++) acc[i] += n[i]
  }
  return normalize(acc)
}

/* ------------------------------------------------------------------ */
/* On-disk index                                                       */
/* ------------------------------------------------------------------ */

type IndexEntry = { size: number; mtimeMs: number; vec: Float32Array | null }

/**
 * Storage is an append-only log so big libraries (tens of thousands of photos)
 * never rewrite the whole index: each save appends just the new fingerprints.
 * Record: u32 pathLen | path utf8 | f64 size | f64 mtimeMs | u8 ok | f32 x dim
 * A half-written record at the end (crash, power loss) is ignored on load.
 * The log is compacted when it holds many superseded records.
 */
type IndexHeader = { version: 2; modelId: string; dim: number }

export class SearchIndex {
  private entries = new Map<string, IndexEntry>()
  private pending = new Map<string, IndexEntry>()
  private loaded = false
  private records = 0
  private readonly headerPath: string
  private readonly logPath: string

  constructor(
    dir: string,
    private readonly modelId: string,
    private readonly dim: number
  ) {
    this.headerPath = path.join(dir, 'index-header.json')
    this.logPath = path.join(dir, 'index.log')
  }

  get size(): number {
    return this.entries.size
  }

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const header = JSON.parse(await readFile(this.headerPath, 'utf8')) as IndexHeader
      if (header.version !== 2 || header.modelId !== this.modelId || header.dim !== this.dim) {
        await this.resetFiles()
        return
      }
      const buf = await readFile(this.logPath)
      let off = 0
      const vecBytes = this.dim * 4
      while (off + 4 <= buf.length) {
        const pathLen = buf.readUInt32LE(off)
        const fixed = 4 + pathLen + 8 + 8 + 1
        if (off + fixed > buf.length) break
        const p = buf.toString('utf8', off + 4, off + 4 + pathLen)
        let o = off + 4 + pathLen
        const size = buf.readDoubleLE(o)
        const mtimeMs = buf.readDoubleLE(o + 8)
        const ok = buf[o + 16] === 1
        o += 17
        let vec: Float32Array | null = null
        if (ok) {
          if (o + vecBytes > buf.length) break
          vec = new Float32Array(this.dim)
          for (let i = 0; i < this.dim; i++) vec[i] = buf.readFloatLE(o + i * 4)
          o += vecBytes
        }
        this.entries.set(p, { size, mtimeMs, vec })
        this.records++
        off = o
      }
      if (off < buf.length || this.records > this.entries.size * 1.5 + 1000) {
        await this.compact()
      }
    } catch {
      this.entries.clear()
      this.records = 0
    }
  }

  /** Cached entry, or undefined if missing / the file has changed since. */
  get(filePath: string, size: number, mtimeMs: number): IndexEntry | undefined {
    const e = this.entries.get(filePath)
    if (!e || e.size !== size || Math.abs(e.mtimeMs - mtimeMs) > 1) return undefined
    return e
  }

  set(filePath: string, size: number, mtimeMs: number, vec: Float32Array | null): void {
    const entry = { size, mtimeMs, vec }
    this.entries.set(filePath, entry)
    this.pending.set(filePath, entry)
  }

  private encode(list: Iterable<[string, IndexEntry]>): Buffer {
    const parts: Buffer[] = []
    for (const [p, e] of list) {
      const pathBuf = Buffer.from(p, 'utf8')
      const rec = Buffer.alloc(4 + pathBuf.length + 17 + (e.vec ? this.dim * 4 : 0))
      rec.writeUInt32LE(pathBuf.length, 0)
      pathBuf.copy(rec, 4)
      let o = 4 + pathBuf.length
      rec.writeDoubleLE(e.size, o)
      rec.writeDoubleLE(e.mtimeMs, o + 8)
      rec[o + 16] = e.vec ? 1 : 0
      o += 17
      if (e.vec) for (let i = 0; i < this.dim; i++) rec.writeFloatLE(e.vec[i], o + i * 4)
      parts.push(rec)
    }
    return Buffer.concat(parts)
  }

  private async writeHeader(): Promise<void> {
    await mkdir(path.dirname(this.headerPath), { recursive: true })
    const header: IndexHeader = { version: 2, modelId: this.modelId, dim: this.dim }
    await writeFile(this.headerPath, JSON.stringify(header))
  }

  private async resetFiles(): Promise<void> {
    await this.writeHeader()
    await writeFile(this.logPath, Buffer.alloc(0))
    this.records = 0
  }

  private async compact(): Promise<void> {
    await this.writeHeader()
    await writeFile(this.logPath + '.tmp', this.encode(this.entries.entries()))
    await rename(this.logPath + '.tmp', this.logPath)
    this.records = this.entries.size
  }

  /** Append fingerprints added since the last save. */
  async save(): Promise<void> {
    if (!this.pending.size) return
    const list = [...this.pending.entries()]
    this.pending.clear()
    try {
      await stat(this.headerPath)
    } catch {
      await this.writeHeader()
    }
    await appendFile(this.logPath, this.encode(list))
    this.records += list.length
  }
}

/* ------------------------------------------------------------------ */
/* Listing + decoding                                                  */
/* ------------------------------------------------------------------ */

export type ListedPhoto = { path: string; size: number; mtimeMs: number }

/** Session cache so a second search in the same folders skips the folder walk. */
const listingCache = new Map<string, ListedPhoto[]>()

function foldersKey(folders: string[]): string {
  return [...new Set(folders.map((f) => path.resolve(f)))].sort().join('\n')
}

export function forgetListing(): void {
  listingCache.clear()
}

/**
 * The folder listing is also kept on disk, so after a restart (or the laptop
 * sleeping) a search can pick up straight away instead of walking 80k files
 * again first. A listing older than this is refreshed.
 */
export const LISTING_MAX_AGE_MS = 12 * 60 * 60 * 1000

type SavedListing = { savedAt: number; key: string; photos: Array<[string, number, number]> }

function listingFile(dir: string, key: string): string {
  return path.join(dir, `listing-${createHash('sha1').update(key).digest('hex').slice(0, 16)}.json`)
}

async function loadListing(dir: string, key: string): Promise<ListedPhoto[] | null> {
  try {
    const saved = JSON.parse(await readFile(listingFile(dir, key), 'utf8')) as SavedListing
    if (saved.key !== key || Date.now() - saved.savedAt > LISTING_MAX_AGE_MS) return null
    return saved.photos.map(([p, size, mtimeMs]) => ({ path: p, size, mtimeMs }))
  } catch {
    return null
  }
}

async function saveListing(dir: string, key: string, photos: ListedPhoto[]): Promise<void> {
  try {
    await mkdir(dir, { recursive: true })
    const saved: SavedListing = {
      savedAt: Date.now(),
      key,
      photos: photos.map((p) => [p.path, p.size, p.mtimeMs])
    }
    const file = listingFile(dir, key)
    await writeFile(file + '.tmp', JSON.stringify(saved))
    await rename(file + '.tmp', file)
  } catch {
    /* only a speed-up */
  }
}

export function dirKey(p: string): string {
  const r = path.resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

async function listPhotos(
  folders: string[],
  onFound: (n: number) => void,
  isCancelled: () => boolean,
  skipDirs: Set<string> = new Set()
): Promise<ListedPhoto[]> {
  const seen = new Set<string>()
  const out: ListedPhoto[] = []
  const stack = [...new Set(folders.map((f) => path.resolve(f)))]
  while (stack.length && !isCancelled()) {
    const dir = stack.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        // Skip system folders and the folders this app made from search results
        if (!SKIP_DIRS.has(entry.name) && !skipDirs.has(dirKey(full))) stack.push(full)
        continue
      }
      if (!entry.isFile()) continue
      if (!SEARCHABLE_EXT.has(path.extname(entry.name).toLowerCase())) continue
      const key = process.platform === 'win32' ? full.toLowerCase() : full
      if (seen.has(key)) continue
      seen.add(key)
      try {
        const st = await stat(full)
        if (st.size < 64) continue // empty files
        out.push({ path: full, size: st.size, mtimeMs: st.mtimeMs })
        if (out.length % 100 === 0) onFound(out.length)
      } catch {
        /* vanished or unreadable */
      }
    }
  }
  return out
}

const DECODE_EDGE = 256

export async function toRgb(input: string | Buffer): Promise<DecodedImage> {
  const { data, info } = await sharp(input, {
    failOn: 'none',
    animated: false,
    limitInputPixels: false
  })
    .rotate()
    .resize(DECODE_EDGE, DECODE_EDGE, { fit: 'cover', position: 'centre' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

/** Decode a photo to a small RGB square; null if it cannot be read. */
export async function decodeForSearch(filePath: string): Promise<DecodedImage | null> {
  const ext = path.extname(filePath).toLowerCase()
  if (!HEIC_EXT.has(ext)) {
    try {
      return await toRgb(filePath)
    } catch {
      /* fall through to the embedded preview */
    }
  }
  // HEIC (often unsupported by sharp) and damaged files: use the EXIF preview
  try {
    const thumb = await exifr.thumbnail(filePath)
    if (thumb && thumb.byteLength > 32) return await toRgb(Buffer.from(thumb))
  } catch {
    /* no embedded preview */
  }
  if (HEIC_EXT.has(ext)) {
    try {
      return await toRgb(filePath)
    } catch {
      /* Sharp can't read it - decoded another way below */
    }
  }
  // HEIC and BMP: Sharp can't decode these on Windows
  if (needsFallbackDecoder(filePath)) {
    try {
      const jpeg = await fallbackJpeg(filePath, { width: DECODE_EDGE, height: DECODE_EDGE, cover: true, quality: 92 })
      if (jpeg) return await toRgb(jpeg)
    } catch {
      /* give up */
    }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

/** Every photo in these folders (cached in memory and on disk between runs). */
export async function getPhotoListing(
  options: { folders: string[]; refresh?: boolean },
  deps: {
    onProgress: (p: PhotoSearchProgress) => void
    isCancelled: () => boolean
    listingDir?: string
    skipDirs?: string[]
  }
): Promise<ListedPhoto[]> {
  const { onProgress, isCancelled } = deps
  // Skip app-made folders only when they sit inside what's being searched -
  // searching such a folder directly (or one inside it) still works.
  const roots = options.folders.map(dirKey)
  const skipDirs = (deps.skipDirs ?? []).filter((d) => {
    const k = dirKey(d)
    return !roots.some((r) => r === k || r.startsWith(k + path.sep))
  })
  const key = foldersKey(options.folders)
  let photos = options.refresh ? undefined : listingCache.get(key)
  if (!photos && !options.refresh && deps.listingDir) {
    photos = (await loadListing(deps.listingDir, key)) ?? undefined
    if (photos) listingCache.set(key, photos)
  }
  if (!photos) {
    onProgress({ phase: 'listing', done: 0, total: 0, message: 'Looking through your folders…' })
    photos = await listPhotos(
      options.folders,
      (n) =>
        onProgress({
          phase: 'listing',
          done: n,
          total: 0,
          message: `Found ${n.toLocaleString()} photos so far…`
        }),
      isCancelled,
      new Set(skipDirs.map(dirKey))
    )
    if (!isCancelled()) {
      listingCache.set(key, photos)
      if (deps.listingDir) await saveListing(deps.listingDir, key, photos)
    }
  }
  const skip = skipDirs.map((d) => dirKey(d) + path.sep)
  const allPhotos = skip.length
    ? photos.filter((p) => !skip.some((d) => dirKey(p.path).startsWith(d)))
    : photos

  return allPhotos
}

export interface SearchDeps {
  getEmbedder: (onProgress: (p: PhotoSearchProgress) => void) => Promise<Embedder>
  getIndex: (embedder: Embedder) => Promise<SearchIndex>
  onProgress: (p: PhotoSearchProgress) => void
  /** Matches so far - sent after every chunk of new photos is fingerprinted. */
  onPartial?: (partial: PhotoSearchResult) => void
  isCancelled: () => boolean
  decode?: (filePath: string) => Promise<DecodedImage | null>
  /** Where to keep folder listings between app restarts (optional). */
  listingDir?: string
  /** Folders to leave out (e.g. ones created by "Copy to new folder"). */
  skipDirs?: string[]
}

/** Photos fingerprinted between result updates (and disk saves). */
export const CHUNK = 500

export function formatTimeLeft(ms: number): string {
  const min = Math.round(ms / 60000)
  if (min < 1) return 'less than a minute left'
  if (min < 60) return `about ${min} min left`
  const h = Math.floor(min / 60)
  const m = min % 60
  return `about ${h} hr${m ? ` ${m} min` : ''} left`
}

function scorePhotos(
  photos: ListedPhoto[],
  index: SearchIndex,
  terms: string[],
  termVecs: Float32Array[],
  floor = RESULT_FLOOR,
  exclude?: string
): { hits: PhotoSearchHit[]; considered: number; unreadable: number } {
  const hits: PhotoSearchHit[] = []
  let unreadable = 0
  let considered = 0
  const excludeKey = exclude ? dirKey(exclude) : null
  for (const p of photos) {
    const entry = index.get(p.path, p.size, p.mtimeMs)
    if (!entry) continue // not fingerprinted yet
    considered++
    if (!entry.vec) {
      unreadable++
      continue
    }
    let best = -1
    let bestTerm = terms[0]
    termVecs.forEach((tv, t) => {
      const s = dot(entry.vec!, tv)
      if (s > best) {
        best = s
        bestTerm = terms[t]
      }
    })
    if (best >= floor && !(excludeKey && dirKey(p.path) === excludeKey)) {
      hits.push({
        path: p.path,
        fileName: path.basename(p.path),
        size: p.size,
        score: Math.round(best * 10000) / 10000,
        term: bestTerm,
        mtimeMs: p.mtimeMs
      })
    }
  }
  hits.sort((a, b) => b.score - a.score)
  return { hits: hits.slice(0, MAX_RESULTS), considered, unreadable }
}

export async function searchPhotos(
  options: PhotoSearchOptions,
  deps: SearchDeps
): Promise<PhotoSearchResult> {
  const started = Date.now()
  const likePath = options.likePath ? path.resolve(options.likePath) : undefined
  const terms = likePath
    ? [`photos like ${path.basename(likePath)}`]
    : parseSearchTerms(options.query)
  if (!terms.length) throw new Error('Type what you are looking for, like "apples" or "flowers".')
  if (!options.folders.length) throw new Error('Add at least one folder to search.')
  const decode = deps.decode ?? decodeForSearch
  const { onProgress, isCancelled } = deps

  // 1) Model (downloads once, then loads from disk) and the words to look for
  const embedder = await deps.getEmbedder(onProgress)
  const index = await deps.getIndex(embedder)
  const termVecs: Float32Array[] = []
  if (!likePath) {
    for (const term of terms) {
      termVecs.push(meanNormalized(await embedder.embedTexts(promptsForTerm(term))))
    }
  }

  // 2) Which photos are in these folders?
  const allPhotos = await getPhotoListing(options, deps)

  // "More like this": the photo's own fingerprint is what we look for
  if (likePath) {
    let vec: Float32Array | null | undefined
    try {
      const st = await stat(likePath)
      vec = index.get(likePath, st.size, st.mtimeMs)?.vec
      if (vec === undefined) {
        const img = await decode(likePath)
        if (img) {
          const [v] = await embedder.embedImages([img])
          vec = v && v.length ? normalize(v) : null
          index.set(likePath, st.size, st.mtimeMs, vec)
        }
      }
    } catch {
      vec = null
    }
    if (!vec) throw new Error("Couldn't read that photo, so there's nothing to compare with.")
    termVecs.push(vec)
  }
  const kind = likePath ? 'image' : 'text'
  const floor = likePath ? IMAGE_RESULT_FLOOR : RESULT_FLOOR

  const build = (newlyIndexed: number): PhotoSearchResult => {
    const scored = scorePhotos(allPhotos, index, terms, termVecs, floor, likePath)
    return {
      query: likePath ? terms[0] : options.query.trim(),
      kind,
      likePath,
      terms,
      hits: scored.hits,
      photosSearched: scored.considered,
      totalPhotos: allPhotos.length,
      unreadable: scored.unreadable,
      newlyIndexed,
      cancelled: isCancelled(),
      durationMs: Date.now() - started,
      runId: options.runId
    }
  }

  // 3) Fingerprint photos not seen before (or changed since), 500 at a time.
  //    After each chunk: save to disk and send the matches found so far.
  // HEIC/BMP photos marked unreadable by older versions (before those decoders)
  // get one more try.
  const retryFlag = deps.listingDir ? path.join(deps.listingDir, 'heic-retry-v1.done') : null
  const retryHeic = retryFlag ? !(await exists(retryFlag)) : false
  const todo = allPhotos.filter((p) => {
    const e = index.get(p.path, p.size, p.mtimeMs)
    if (!e) return true
    return retryHeic && !e.vec && needsFallbackDecoder(p.path)
  })
  let newlyIndexed = 0
  if (todo.length) {
    const total = todo.length
    const already = allPhotos.length - total
    const indexStart = Date.now()
    if (already > 0) deps.onPartial?.(build(0)) // show what's already known right away
    const report = (): void => {
      const elapsed = Date.now() - indexStart
      const left =
        newlyIndexed >= BATCH * 4 ? ` · ${formatTimeLeft((elapsed / newlyIndexed) * (total - newlyIndexed))}` : ''
      onProgress({
        phase: 'indexing',
        done: newlyIndexed,
        total,
        message: `Checked ${(already + newlyIndexed).toLocaleString()} of ${allPhotos.length.toLocaleString()} photos${left}`
      })
    }
    report()
    try {
      for (let c = 0; c < todo.length && !isCancelled(); c += CHUNK) {
        const chunk = todo.slice(c, c + CHUNK)
        for (let i = 0; i < chunk.length && !isCancelled(); i += BATCH) {
          const batch = chunk.slice(i, i + BATCH)
          const decoded = await Promise.all(batch.map((p) => decode(p.path).catch(() => null)))
          const okIdx: number[] = []
          const images: DecodedImage[] = []
          decoded.forEach((img, j) => {
            if (img) {
              okIdx.push(j)
              images.push(img)
            } else {
              index.set(batch[j].path, batch[j].size, batch[j].mtimeMs, null)
            }
          })
          if (images.length) {
            let vecs: Float32Array[]
            try {
              vecs = await embedder.embedImages(images)
            } catch {
              // One bad image can fail a whole batch - retry one at a time
              vecs = []
              for (const img of images) {
                try {
                  vecs.push((await embedder.embedImages([img]))[0])
                } catch {
                  vecs.push(new Float32Array(0))
                }
              }
            }
            okIdx.forEach((j, k) => {
              const p = batch[j]
              const v = vecs[k]
              index.set(p.path, p.size, p.mtimeMs, v && v.length ? normalize(v) : null)
            })
          }
          newlyIndexed += batch.length
          report()
        }
        await index.save().catch(() => undefined)
        if (c + CHUNK < todo.length && !isCancelled()) deps.onPartial?.(build(newlyIndexed))
      }
    } finally {
      await index.save().catch(() => undefined)
    }
  }

  if (retryFlag && retryHeic && !isCancelled()) {
    await writeFile(retryFlag, String(Date.now())).catch(() => undefined)
  }

  // 4) Final results
  onProgress({ phase: 'searching', done: 0, total: allPhotos.length, message: 'Searching…' })
  return build(newlyIndexed)
}

/* ------------------------------------------------------------------ */
/* Copy matches into a new folder                                      */
/* ------------------------------------------------------------------ */

/** Remember folders made by "Copy to new folder" so searches skip them. */
export async function loadCreatedFolders(dir: string): Promise<string[]> {
  try {
    const v = JSON.parse(await readFile(path.join(dir, 'created-folders.json'), 'utf8')) as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export async function rememberCreatedFolder(dir: string, folder: string): Promise<void> {
  const list = await loadCreatedFolders(dir)
  if (list.some((f) => dirKey(f) === dirKey(folder))) return
  list.push(folder)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'created-folders.json'), JSON.stringify(list.slice(-500)))
}

async function sameFile(a: string, b: string, size: number): Promise<boolean> {
  try {
    const st = await stat(b)
    if (st.size !== size) return false
    const len = Math.min(size, 65536)
    const read = async (p: string): Promise<Buffer> => {
      const fh = await open(p, 'r')
      try {
        const buf = Buffer.alloc(len)
        await fh.read(buf, 0, len, 0)
        return buf
      } finally {
        await fh.close()
      }
    }
    const [x, y] = await Promise.all([read(a), read(b)])
    return x.equals(y)
  } catch {
    return false
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

export async function copyMatchesToFolder(
  options: PhotoSearchCopyOptions,
  onProgress?: (done: number, total: number) => void
): Promise<PhotoSearchCopyResult> {
  if (!options.destination) throw new Error('Choose where to put the new folder.')
  const mode = options.mode === 'move' ? 'move' : 'copy'
  if (!options.paths.length) throw new Error(`Tick at least one photo to ${mode}.`)
  const folder = path.join(options.destination, safeFolderName(options.folderName))
  await mkdir(folder, { recursive: true })

  let copied = 0
  let alreadyThere = 0
  const moved: string[] = []
  const failed: PhotoSearchCopyResult['failed'] = []
  const paths = [...new Set(options.paths)]

  for (let i = 0; i < paths.length; i++) {
    const src = paths[i]
    try {
      const st = await stat(src)
      const ext = path.extname(src)
      const base = path.basename(src, ext)
      let target = path.join(folder, base + ext)
      let n = 2
      let skip = false
      while (await exists(target)) {
        if (await sameFile(src, target, st.size)) {
          skip = true
          break
        }
        target = path.join(folder, `${base} (${n++})${ext}`)
      }
      if (dirKey(path.dirname(src)) === dirKey(folder)) {
        alreadyThere++ // it's already in this folder
      } else if (skip) {
        // Moving, and the same photo is already there: don't delete anything
        alreadyThere++
      } else if (mode === 'move') {
        try {
          await rename(src, target)
        } catch {
          // Different drive: copy, check, then remove the original
          await copyFile(src, target, fsConstants.COPYFILE_EXCL)
          await utimes(target, st.atime, st.mtime).catch(() => undefined)
          const copiedSt = await stat(target)
          if (copiedSt.size !== st.size) throw new Error('Copy came out a different size')
          await unlink(src)
        }
        moved.push(src)
        copied++
      } else {
        await copyFile(src, target, fsConstants.COPYFILE_EXCL)
        // Keep the original dates so the copy sorts the same way
        await utimes(target, st.atime, st.mtime).catch(() => undefined)
        copied++
      }
    } catch (error) {
      failed.push({ path: src, error: error instanceof Error ? error.message : String(error) })
    }
    onProgress?.(i + 1, paths.length)
  }

  return { folder, copied, alreadyThere, failed, mode, moved }
}

/** Saved folder listings are out of date after photos are moved. */
export async function clearSavedListings(dir: string): Promise<void> {
  listingCache.clear()
  try {
    for (const name of await readdir(dir)) {
      if (/^listing-.*\.json$/.test(name)) await unlink(path.join(dir, name)).catch(() => undefined)
    }
  } catch {
    /* nothing saved */
  }
}

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

const takenCache = new Map<string, number | null>()

/** When each photo was taken (from the camera's EXIF data); null if unknown. */
export async function readTakenDates(paths: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {}
  const todo = paths.filter((p) => {
    if (takenCache.has(p)) {
      out[p] = takenCache.get(p)!
      return false
    }
    return true
  })
  const LIMIT = 8
  for (let i = 0; i < todo.length; i += LIMIT) {
    await Promise.all(
      todo.slice(i, i + LIMIT).map(async (p) => {
        let ms: number | null = null
        try {
          const data = await exifr.parse(p, { pick: ['DateTimeOriginal', 'CreateDate'] })
          const raw = data?.DateTimeOriginal ?? data?.CreateDate
          const d = raw instanceof Date ? raw : raw ? new Date(raw) : null
          if (d && !Number.isNaN(d.getTime()) && d.getFullYear() > 1970) ms = d.getTime()
        } catch {
          /* no EXIF */
        }
        takenCache.set(p, ms)
        out[p] = ms
      })
    )
  }
  return out
}
