import { constants as fsConstants } from 'fs'
import { copyFile, mkdir, open, readdir, readFile, rename, stat, utimes, writeFile } from 'fs/promises'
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
const MAX_RESULTS = 2000
const BATCH = 8
const SAVE_EVERY = 256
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

type IndexMeta = {
  version: 1
  modelId: string
  dim: number
  /** [path, size, mtimeMs, ok(1) | unreadable(0)] - row i owns vector slot i */
  rows: Array<[string, number, number, 0 | 1]>
}

const MAX_INDEX_ROWS = 400_000

export class SearchIndex {
  private entries = new Map<string, IndexEntry>()
  private dirty = false
  private loaded = false
  private readonly metaPath: string
  private readonly vecPath: string

  constructor(
    dir: string,
    private readonly modelId: string,
    private readonly dim: number
  ) {
    this.metaPath = path.join(dir, 'index.json')
    this.vecPath = path.join(dir, 'vectors.bin')
  }

  get size(): number {
    return this.entries.size
  }

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const meta = JSON.parse(await readFile(this.metaPath, 'utf8')) as IndexMeta
      if (meta.version !== 1 || meta.modelId !== this.modelId || meta.dim !== this.dim) return
      const buf = await readFile(this.vecPath)
      const all = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4))
      if (all.length < meta.rows.length * this.dim) return
      meta.rows.forEach(([p, size, mtimeMs, ok], i) => {
        const vec = ok ? all.slice(i * this.dim, (i + 1) * this.dim) : null
        this.entries.set(p, { size, mtimeMs, vec })
      })
    } catch {
      this.entries.clear()
    }
  }

  /** Cached entry, or undefined if missing / the file has changed since. */
  get(filePath: string, size: number, mtimeMs: number): IndexEntry | undefined {
    const e = this.entries.get(filePath)
    if (!e || e.size !== size || Math.abs(e.mtimeMs - mtimeMs) > 1) return undefined
    return e
  }

  set(filePath: string, size: number, mtimeMs: number, vec: Float32Array | null): void {
    this.entries.delete(filePath) // re-insert so newest entries survive trimming
    this.entries.set(filePath, { size, mtimeMs, vec })
    this.dirty = true
  }

  async save(): Promise<void> {
    if (!this.dirty) return
    let list = [...this.entries.entries()]
    if (list.length > MAX_INDEX_ROWS) list = list.slice(list.length - MAX_INDEX_ROWS)
    const vectors = new Float32Array(list.length * this.dim)
    const rows: IndexMeta['rows'] = list.map(([p, e], i) => {
      if (e.vec) vectors.set(e.vec, i * this.dim)
      return [p, e.size, e.mtimeMs, e.vec ? 1 : 0]
    })
    const meta: IndexMeta = { version: 1, modelId: this.modelId, dim: this.dim, rows }
    await mkdir(path.dirname(this.metaPath), { recursive: true })
    // Write vectors first, then meta: a crash in between leaves meta pointing at
    // a longer-or-equal vector file, which load() tolerates.
    await writeFile(this.vecPath + '.tmp', Buffer.from(vectors.buffer))
    await rename(this.vecPath + '.tmp', this.vecPath)
    await writeFile(this.metaPath + '.tmp', JSON.stringify(meta))
    await rename(this.metaPath + '.tmp', this.metaPath)
    this.dirty = false
  }
}

/* ------------------------------------------------------------------ */
/* Listing + decoding                                                  */
/* ------------------------------------------------------------------ */

type ListedPhoto = { path: string; size: number; mtimeMs: number }

/** Session cache so a second search in the same folders skips the folder walk. */
const listingCache = new Map<string, ListedPhoto[]>()

function foldersKey(folders: string[]): string {
  return [...new Set(folders.map((f) => path.resolve(f)))].sort().join('\n')
}

export function forgetListing(): void {
  listingCache.clear()
}

async function listPhotos(
  folders: string[],
  onFound: (n: number) => void,
  isCancelled: () => boolean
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
        if (!SKIP_DIRS.has(entry.name)) stack.push(full)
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

async function toRgb(input: string | Buffer): Promise<DecodedImage> {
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
      /* give up */
    }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export interface SearchDeps {
  getEmbedder: (onProgress: (p: PhotoSearchProgress) => void) => Promise<Embedder>
  getIndex: (embedder: Embedder) => Promise<SearchIndex>
  onProgress: (p: PhotoSearchProgress) => void
  isCancelled: () => boolean
  decode?: (filePath: string) => Promise<DecodedImage | null>
}

export async function searchPhotos(
  options: PhotoSearchOptions,
  deps: SearchDeps
): Promise<PhotoSearchResult> {
  const started = Date.now()
  const terms = parseSearchTerms(options.query)
  if (!terms.length) throw new Error('Type what you are looking for, like "apples" or "flowers".')
  if (!options.folders.length) throw new Error('Add at least one folder to search.')
  const decode = deps.decode ?? decodeForSearch
  const { onProgress, isCancelled } = deps

  // 1) Model (downloads once, then loads from disk)
  const embedder = await deps.getEmbedder(onProgress)
  const index = await deps.getIndex(embedder)

  // 2) Which photos are in these folders?
  const key = foldersKey(options.folders)
  let photos = options.refresh ? undefined : listingCache.get(key)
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
      isCancelled
    )
    if (!isCancelled()) listingCache.set(key, photos)
  }

  // 3) Fingerprint photos not seen before (or changed since)
  const todo = photos.filter((p) => !index.get(p.path, p.size, p.mtimeMs))
  let newlyIndexed = 0
  let sinceSave = 0
  if (todo.length) {
    const total = todo.length
    const report = (): void =>
      onProgress({
        phase: 'indexing',
        done: newlyIndexed,
        total,
        message:
          photos!.length === total
            ? `Getting to know your photos… ${newlyIndexed.toLocaleString()} of ${total.toLocaleString()}`
            : `Getting to know ${total.toLocaleString()} new photos… ${newlyIndexed.toLocaleString()} done`
      })
    report()
    try {
      for (let i = 0; i < todo.length && !isCancelled(); i += BATCH) {
        const batch = todo.slice(i, i + BATCH)
        const decoded = await Promise.all(batch.map((p) => decode(p.path).catch(() => null)))
        const okIdx: number[] = []
        const images: DecodedImage[] = []
        decoded.forEach((img, j) => {
          if (img) {
            okIdx.push(j)
            images.push(img)
          } else {
            batch[j] && index.set(batch[j].path, batch[j].size, batch[j].mtimeMs, null)
          }
        })
        if (images.length) {
          let vecs: Float32Array[] | null = null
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
            const v = vecs![k]
            index.set(p.path, p.size, p.mtimeMs, v && v.length ? normalize(v) : null)
          })
        }
        newlyIndexed += batch.length
        sinceSave += batch.length
        if (sinceSave >= SAVE_EVERY) {
          sinceSave = 0
          await index.save().catch(() => undefined)
        }
        report()
      }
    } finally {
      await index.save().catch(() => undefined)
    }
  }

  // 4) Compare the words against every fingerprint
  onProgress({ phase: 'searching', done: 0, total: photos.length, message: 'Searching…' })
  const termVecs: Float32Array[] = []
  for (const term of terms) {
    termVecs.push(meanNormalized(await embedder.embedTexts(promptsForTerm(term))))
  }

  const hits: PhotoSearchHit[] = []
  let unreadable = 0
  let considered = 0
  for (const p of photos) {
    const entry = index.get(p.path, p.size, p.mtimeMs)
    if (!entry) continue // not reached before a stop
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
    if (best >= RESULT_FLOOR) {
      hits.push({
        path: p.path,
        fileName: path.basename(p.path),
        size: p.size,
        score: Math.round(best * 10000) / 10000,
        term: bestTerm
      })
    }
  }
  hits.sort((a, b) => b.score - a.score)

  return {
    query: options.query.trim(),
    terms,
    hits: hits.slice(0, MAX_RESULTS),
    photosSearched: considered,
    unreadable,
    newlyIndexed,
    cancelled: isCancelled(),
    durationMs: Date.now() - started
  }
}

/* ------------------------------------------------------------------ */
/* Copy matches into a new folder                                      */
/* ------------------------------------------------------------------ */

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
  if (!options.paths.length) throw new Error('Tick at least one photo to copy.')
  const folder = path.join(options.destination, safeFolderName(options.folderName))
  await mkdir(folder, { recursive: true })

  let copied = 0
  let alreadyThere = 0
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
      if (skip) {
        alreadyThere++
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

  return { folder, copied, alreadyThere, failed }
}
