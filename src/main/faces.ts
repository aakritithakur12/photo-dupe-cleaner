import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import type {
  FaceBox,
  FaceScanOptions,
  FaceScanResult,
  PersonPhoto,
  PersonSummary,
  PhotoSearchProgress
} from '../shared/types'
import {
  CHUNK,
  formatTimeLeft,
  getPhotoListing,
  type DecodedImage,
  type ListedPhoto
} from './photoSearch'
import { fallbackSharp, needsFallbackDecoder } from './decodeFallback'

/**
 * People: find faces in photos and group the same person together.
 *
 * - Every photo is checked once; its faces (position + a 128-number "face
 *   fingerprint") go into an append-only log, like the search index.
 * - Faces are grouped into people incrementally: a new face joins the person
 *   whose average fingerprint is closest (if close enough), otherwise it starts
 *   a new person. Groups, names, merges and "not this person" are saved, so
 *   nothing is recomputed on the next run.
 *
 * The model is behind `FaceDetector`, so this file can be tested without it.
 */

export interface StoredFace {
  box: FaceBox
  score: number
  desc: Float32Array
}

export interface FaceDetector {
  modelId: string
  detect(img: DecodedImage): Promise<StoredFace[]>
}

const DIM = 128
/** Same person when fingerprints are closer than this (face-api suggests 0.6; stricter = fewer mix-ups). */
export const SAME_PERSON = 0.5
/** People seen in fewer photos than this are left out of the list (strangers in the background). */
export const MIN_PHOTOS = 2

/* ------------------------------------------------------------------ */
/* Face log                                                            */
/* ------------------------------------------------------------------ */

type FaceEntry = { size: number; mtimeMs: number; faces: StoredFace[] | null }

/**
 * Record: u32 pathLen | path | f64 size | f64 mtimeMs | u8 status (0 unreadable, 1 ok)
 *         | u8 faceCount | per face: f32 x y w h score | f32 x 128
 */
export class FaceIndex {
  private entries = new Map<string, FaceEntry>()
  private pending = new Map<string, FaceEntry>()
  private loaded = false
  private records = 0
  private readonly headerPath: string
  private readonly logPath: string

  constructor(
    dir: string,
    private readonly modelId: string
  ) {
    this.headerPath = path.join(dir, 'faces-header.json')
    this.logPath = path.join(dir, 'faces.log')
  }

  get size(): number {
    return this.entries.size
  }

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const header = JSON.parse(await readFile(this.headerPath, 'utf8')) as { version: number; modelId: string }
      if (header.version !== 1 || header.modelId !== this.modelId) {
        await this.writeHeader()
        await writeFile(this.logPath, Buffer.alloc(0))
        return
      }
      const buf = await readFile(this.logPath)
      let off = 0
      const faceBytes = 5 * 4 + DIM * 4
      while (off + 4 <= buf.length) {
        const pathLen = buf.readUInt32LE(off)
        const fixed = 4 + pathLen + 18
        if (off + fixed > buf.length) break
        const p = buf.toString('utf8', off + 4, off + 4 + pathLen)
        let o = off + 4 + pathLen
        const size = buf.readDoubleLE(o)
        const mtimeMs = buf.readDoubleLE(o + 8)
        const ok = buf[o + 16] === 1
        const n = buf[o + 17]
        o += 18
        if (o + n * faceBytes > buf.length) break
        const faces: StoredFace[] = []
        for (let i = 0; i < n; i++) {
          const box: FaceBox = [buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8), buf.readFloatLE(o + 12)]
          const score = buf.readFloatLE(o + 16)
          o += 20
          const desc = new Float32Array(DIM)
          for (let k = 0; k < DIM; k++) desc[k] = buf.readFloatLE(o + k * 4)
          o += DIM * 4
          faces.push({ box, score, desc })
        }
        this.entries.set(p, { size, mtimeMs, faces: ok ? faces : null })
        this.records++
        off = o
      }
      if (off < buf.length || this.records > this.entries.size * 1.5 + 1000) await this.compact()
    } catch {
      this.entries.clear()
      this.records = 0
    }
  }

  get(filePath: string, size: number, mtimeMs: number): FaceEntry | undefined {
    const e = this.entries.get(filePath)
    if (!e || e.size !== size || Math.abs(e.mtimeMs - mtimeMs) > 1) return undefined
    return e
  }

  set(filePath: string, size: number, mtimeMs: number, faces: StoredFace[] | null): void {
    const entry = { size, mtimeMs, faces: faces ? faces.slice(0, 255) : null }
    this.entries.set(filePath, entry)
    this.pending.set(filePath, entry)
  }

  private encode(list: Iterable<[string, FaceEntry]>): Buffer {
    const parts: Buffer[] = []
    for (const [p, e] of list) {
      const pathBuf = Buffer.from(p, 'utf8')
      const faces = e.faces ?? []
      const rec = Buffer.alloc(4 + pathBuf.length + 18 + faces.length * (20 + DIM * 4))
      rec.writeUInt32LE(pathBuf.length, 0)
      pathBuf.copy(rec, 4)
      let o = 4 + pathBuf.length
      rec.writeDoubleLE(e.size, o)
      rec.writeDoubleLE(e.mtimeMs, o + 8)
      rec[o + 16] = e.faces ? 1 : 0
      rec[o + 17] = faces.length
      o += 18
      for (const f of faces) {
        for (let k = 0; k < 4; k++) rec.writeFloatLE(f.box[k], o + k * 4)
        rec.writeFloatLE(f.score, o + 16)
        o += 20
        for (let k = 0; k < DIM; k++) rec.writeFloatLE(f.desc[k] ?? 0, o + k * 4)
        o += DIM * 4
      }
      parts.push(rec)
    }
    return Buffer.concat(parts)
  }

  private async writeHeader(): Promise<void> {
    await mkdir(path.dirname(this.headerPath), { recursive: true })
    await writeFile(this.headerPath, JSON.stringify({ version: 1, modelId: this.modelId }))
  }

  private async compact(): Promise<void> {
    await this.writeHeader()
    await writeFile(this.logPath + '.tmp', this.encode(this.entries.entries()))
    await rename(this.logPath + '.tmp', this.logPath)
    this.records = this.entries.size
  }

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
/* People (groups of faces)                                            */
/* ------------------------------------------------------------------ */

/** Identifies one face in one version of one photo. */
export function faceKey(filePath: string, size: number, mtimeMs: number, i: number): string {
  return `${filePath}|${size}|${Math.round(mtimeMs)}|${i}`
}

function splitKey(key: string): { path: string; i: number } {
  const parts = key.split('|')
  return { path: parts.slice(0, -3).join('|'), i: Number(parts[parts.length - 1]) }
}

type Cluster = {
  id: number
  name?: string
  hidden?: boolean
  centroid: Float32Array
  members: Set<string>
  /** Faces the user said aren't this person */
  rejected: Set<string>
}

type SavedPeople = {
  version: 1
  modelId: string
  nextId: number
  clusters: Array<{
    id: number
    name?: string
    hidden?: boolean
    centroid: number[]
    members: string[]
    rejected?: string[]
  }>
}

function distSq(a: Float32Array, b: Float32Array, limit: number): number {
  let s = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i]
    s += d * d
    if (s > limit) return s // can't be the closest - stop early
  }
  return s
}

export class PeopleStore {
  private clusters = new Map<number, Cluster>()
  private assigned = new Map<string, number>()
  private nextId = 1
  private loaded = false
  private readonly file: string

  constructor(
    dir: string,
    private readonly modelId: string
  ) {
    this.file = path.join(dir, 'people.json')
  }

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8')) as SavedPeople
      if (saved.version !== 1 || saved.modelId !== this.modelId) return
      this.nextId = saved.nextId
      for (const c of saved.clusters) {
        const cluster: Cluster = {
          id: c.id,
          name: c.name,
          hidden: c.hidden,
          centroid: Float32Array.from(c.centroid),
          members: new Set(c.members),
          rejected: new Set(c.rejected ?? [])
        }
        this.clusters.set(c.id, cluster)
        for (const m of cluster.members) this.assigned.set(m, c.id)
      }
    } catch {
      /* first run */
    }
  }

  async save(): Promise<void> {
    const data: SavedPeople = {
      version: 1,
      modelId: this.modelId,
      nextId: this.nextId,
      clusters: [...this.clusters.values()].map((c) => ({
        id: c.id,
        name: c.name,
        hidden: c.hidden || undefined,
        centroid: Array.from(c.centroid, (v) => Math.round(v * 1e5) / 1e5),
        members: [...c.members],
        rejected: c.rejected.size ? [...c.rejected] : undefined
      }))
    }
    await mkdir(path.dirname(this.file), { recursive: true })
    await writeFile(this.file + '.tmp', JSON.stringify(data))
    await rename(this.file + '.tmp', this.file)
  }

  /** Put faces that aren't in a group yet into the closest group (or a new one). */
  assign(faces: Array<{ key: string; desc: Float32Array }>): number {
    const limit = SAME_PERSON * SAME_PERSON
    // Bigger groups first: most faces belong to the people seen most often
    let order = [...this.clusters.values()].sort((a, b) => b.members.size - a.members.size)
    let added = 0
    for (const f of faces) {
      if (this.assigned.has(f.key)) continue
      let best: Cluster | null = null
      let bestD = limit
      for (const c of order) {
        if (c.rejected.has(f.key)) continue
        const d = distSq(f.desc, c.centroid, bestD)
        if (d < bestD) {
          bestD = d
          best = c
        }
      }
      if (best) {
        const n = best.members.size
        for (let k = 0; k < DIM; k++) best.centroid[k] = (best.centroid[k] * n + f.desc[k]) / (n + 1)
        best.members.add(f.key)
      } else {
        best = {
          id: this.nextId++,
          centroid: Float32Array.from(f.desc),
          members: new Set([f.key]),
          rejected: new Set()
        }
        this.clusters.set(best.id, best)
        order.push(best)
      }
      this.assigned.set(f.key, best.id)
      added++
      if (added % 2000 === 0) order = [...this.clusters.values()].sort((a, b) => b.members.size - a.members.size)
    }
    return added
  }

  get(id: number): Cluster | undefined {
    return this.clusters.get(id)
  }

  all(): Cluster[] {
    return [...this.clusters.values()]
  }

  rename(id: number, name: string): void {
    const c = this.clusters.get(id)
    if (c) c.name = name.trim().slice(0, 60) || undefined
  }

  setHidden(id: number, hidden: boolean): void {
    const c = this.clusters.get(id)
    if (c) c.hidden = hidden || undefined
  }

  /** "These are the same person": everything goes into the first one (or the named one). */
  merge(ids: number[], descOf: (key: string) => Float32Array | undefined): number | null {
    const list = ids.map((id) => this.clusters.get(id)).filter((c): c is Cluster => !!c)
    if (list.length < 2) return list[0]?.id ?? null
    const target = list.find((c) => c.name) ?? list.sort((a, b) => b.members.size - a.members.size)[0]
    for (const c of list) {
      if (c === target) continue
      for (const m of c.members) {
        target.members.add(m)
        this.assigned.set(m, target.id)
      }
      for (const r of c.rejected) target.rejected.add(r)
      if (!target.name && c.name) target.name = c.name
      this.clusters.delete(c.id)
    }
    this.recentre(target, descOf)
    return target.id
  }

  /** "Not this person": take these faces out; they won't be put back here. */
  reject(id: number, keys: string[], descOf: (key: string) => Float32Array | undefined): void {
    const c = this.clusters.get(id)
    if (!c) return
    for (const k of keys) {
      if (c.members.delete(k)) this.assigned.delete(k)
      c.rejected.add(k)
    }
    if (!c.members.size) {
      this.clusters.delete(id)
      return
    }
    this.recentre(c, descOf)
  }

  private recentre(c: Cluster, descOf: (key: string) => Float32Array | undefined): void {
    const acc = new Float64Array(DIM)
    let n = 0
    for (const m of c.members) {
      const d = descOf(m)
      if (!d) continue
      for (let k = 0; k < DIM; k++) acc[k] += d[k]
      n++
    }
    if (n) c.centroid = Float32Array.from(acc, (v) => v / n)
  }
}

/* ------------------------------------------------------------------ */
/* Decoding                                                            */
/* ------------------------------------------------------------------ */

const FACE_EDGE = 800

async function toFaceRgb(pipe: sharp.Sharp): Promise<DecodedImage> {
  const { data, info } = await pipe
    .resize(FACE_EDGE, FACE_EDGE, { fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

/** Photo the right way up, at most 800 px, as RGB. */
export async function decodeForFaces(filePath: string): Promise<DecodedImage | null> {
  try {
    return await toFaceRgb(sharp(filePath, { failOn: 'none', animated: false, limitInputPixels: false }).rotate())
  } catch {
    /* try another decoder */
  }
  if (needsFallbackDecoder(filePath)) {
    try {
      const pipe = await fallbackSharp(filePath)
      if (pipe) return await toFaceRgb(pipe)
    } catch {
      /* unreadable */
    }
  }
  return null
}

/** A square crop around one face, for the People list. */
export async function makeFaceCrop(filePath: string, box: FaceBox, size = 160): Promise<Buffer | null> {
  let pipe: sharp.Sharp | null = null
  try {
    pipe = sharp(filePath, { failOn: 'none', animated: false, limitInputPixels: false }).rotate()
    await pipe.clone().metadata()
  } catch {
    pipe = null
  }
  for (const make of [() => pipe, () => (needsFallbackDecoder(filePath) ? fallbackSharp(filePath) : null)]) {
    try {
      const p = await make()
      if (!p) continue
      const { data, info } = await p
        .resize(1400, 1400, { fit: 'inside', withoutEnlargement: true })
        .removeAlpha()
        .jpeg({ quality: 92 })
        .toBuffer({ resolveWithObject: true })
      const W = info.width
      const H = info.height
      const cx = (box[0] + box[2] / 2) * W
      const cy = (box[1] + box[3] / 2) * H
      const side = Math.min(Math.max(box[2] * W, box[3] * H) * 1.7, W, H)
      const left = Math.round(Math.min(Math.max(0, cx - side / 2), W - side))
      const top = Math.round(Math.min(Math.max(0, cy - side / 2), H - side))
      const s = Math.max(1, Math.floor(side))
      return await sharp(data)
        .extract({ left, top, width: Math.min(s, W - left), height: Math.min(s, H - top) })
        .resize(size, size, { fit: 'cover' })
        .jpeg({ quality: 85 })
        .toBuffer()
    } catch {
      /* next */
    }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Scan + results                                                      */
/* ------------------------------------------------------------------ */

export interface FaceDeps {
  getDetector: () => Promise<FaceDetector>
  getIndex: () => Promise<FaceIndex>
  getPeople: () => Promise<PeopleStore>
  onProgress: (p: PhotoSearchProgress) => void
  onPartial?: (r: FaceScanResult) => void
  isCancelled: () => boolean
  decode?: (filePath: string) => Promise<DecodedImage | null>
  listingDir?: string
  skipDirs?: string[]
}

const BATCH = 4

/** Faces in these photos that already have fingerprints, keyed. */
function collectFaces(photos: ListedPhoto[], index: FaceIndex): Array<{ key: string; desc: Float32Array }> {
  const out: Array<{ key: string; desc: Float32Array }> = []
  for (const p of photos) {
    const e = index.get(p.path, p.size, p.mtimeMs)
    if (!e?.faces) continue
    e.faces.forEach((f, i) => out.push({ key: faceKey(p.path, p.size, p.mtimeMs, i), desc: f.desc }))
  }
  return out
}

type Live = { photo: ListedPhoto; face: StoredFace; key: string }

/** Faces that belong to photos in these folders, as they are now. */
function liveFaces(photos: ListedPhoto[], index: FaceIndex): Map<string, Live> {
  const live = new Map<string, Live>()
  for (const p of photos) {
    const e = index.get(p.path, p.size, p.mtimeMs)
    if (!e?.faces) continue
    e.faces.forEach((face, i) => {
      const key = faceKey(p.path, p.size, p.mtimeMs, i)
      live.set(key, { photo: p, face, key })
    })
  }
  return live
}

export function summarizePeople(photos: ListedPhoto[], index: FaceIndex, people: PeopleStore): PersonSummary[] {
  const live = liveFaces(photos, index)
  const out: PersonSummary[] = []
  for (const c of people.all()) {
    if (c.hidden) continue
    const paths = new Set<string>()
    let cover: Live | null = null
    let coverScore = -1
    let latest = 0
    for (const m of c.members) {
      const f = live.get(m)
      if (!f) continue
      paths.add(f.photo.path)
      latest = Math.max(latest, f.photo.mtimeMs)
      // Biggest, clearest face makes the best picture
      const q = f.face.box[2] * f.face.box[3] * f.face.score
      if (q > coverScore) {
        coverScore = q
        cover = f
      }
    }
    if (!cover || (paths.size < MIN_PHOTOS && !c.name)) continue
    out.push({
      id: c.id,
      name: c.name,
      photoCount: paths.size,
      cover: { path: cover.photo.path, box: cover.face.box },
      latestMs: latest
    })
  }
  out.sort((a, b) => Number(!!b.name) - Number(!!a.name) || b.photoCount - a.photoCount)
  return out
}

export function personPhotos(id: number, photos: ListedPhoto[], index: FaceIndex, people: PeopleStore): PersonPhoto[] {
  const c = people.get(id)
  if (!c) return []
  const live = liveFaces(photos, index)
  const byPath = new Map<string, PersonPhoto>()
  for (const m of c.members) {
    const f = live.get(m)
    if (!f) continue
    const prev = byPath.get(f.photo.path)
    if (prev) {
      prev.faceKeys.push(m)
      continue
    }
    byPath.set(f.photo.path, {
      path: f.photo.path,
      fileName: path.basename(f.photo.path),
      size: f.photo.size,
      mtimeMs: f.photo.mtimeMs,
      box: f.face.box,
      faceKeys: [m]
    })
  }
  return [...byPath.values()].sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/** Look up a stored face fingerprint by key. */
export function faceDescOf(index: FaceIndex): (key: string) => Float32Array | undefined {
  return (key) => {
    const { path: p, i } = splitKey(key)
    const parts = key.split('|')
    const e = index.get(p, Number(parts[parts.length - 3]), Number(parts[parts.length - 2]))
    return e?.faces?.[i]?.desc
  }
}

export async function scanFaces(options: FaceScanOptions, deps: FaceDeps): Promise<FaceScanResult> {
  const started = Date.now()
  if (!options.folders.length) throw new Error('Add at least one folder to look in.')
  const { onProgress, isCancelled } = deps
  const decode = deps.decode ?? decodeForFaces

  const index = await deps.getIndex()
  const people = await deps.getPeople()
  const allPhotos = await getPhotoListing(options, deps)

  // Faces found before but not grouped yet (e.g. the app closed mid-way)
  if (people.assign(collectFaces(allPhotos, index))) await people.save().catch(() => undefined)

  const build = (newlyScanned: number): FaceScanResult => {
    let scanned = 0
    let unreadable = 0
    let faces = 0
    for (const p of allPhotos) {
      const e = index.get(p.path, p.size, p.mtimeMs)
      if (!e) continue
      scanned++
      if (!e.faces) unreadable++
      else faces += e.faces.length
    }
    return {
      people: summarizePeople(allPhotos, index, people),
      photosScanned: scanned,
      totalPhotos: allPhotos.length,
      facesFound: faces,
      unreadable,
      newlyScanned,
      cancelled: isCancelled(),
      durationMs: Date.now() - started,
      runId: options.runId
    }
  }

  const todo = allPhotos.filter((p) => !index.get(p.path, p.size, p.mtimeMs))
  let newlyScanned = 0
  let failures = 0
  if (todo.length) {
    onProgress({ phase: 'model', done: 0, total: 0, message: 'Getting face recognition ready…' })
    const detector = await deps.getDetector()
    const total = todo.length
    const already = allPhotos.length - total
    const t0 = Date.now()
    if (already > 0) deps.onPartial?.(build(0))
    const report = (): void => {
      const elapsed = Date.now() - t0
      const left = newlyScanned >= 20 ? ` · ${formatTimeLeft((elapsed / newlyScanned) * (total - newlyScanned))}` : ''
      onProgress({
        phase: 'indexing',
        done: newlyScanned,
        total,
        message: `Looked at ${(already + newlyScanned).toLocaleString()} of ${allPhotos.length.toLocaleString()} photos${left}`
      })
    }
    report()
    try {
      for (let c = 0; c < todo.length && !isCancelled(); c += CHUNK) {
        const chunk = todo.slice(c, c + CHUNK)
        const fresh: Array<{ key: string; desc: Float32Array }> = []
        for (let i = 0; i < chunk.length && !isCancelled(); i += BATCH) {
          const batch = chunk.slice(i, i + BATCH)
          // Decode the next few while faces are being found in these
          const decoded = await Promise.all(batch.map((p) => decode(p.path).catch(() => null)))
          for (let j = 0; j < batch.length; j++) {
            const p = batch[j]
            const img = decoded[j]
            let faces: StoredFace[] | null = null
            if (img) {
              try {
                faces = await detector.detect(img)
                failures = 0
              } catch (error) {
                // Don't remember this photo as "no faces" - try it again next time
                if (++failures >= 5) {
                  throw new Error(
                    `Face recognition stopped working: ${error instanceof Error ? error.message : String(error)}`
                  )
                }
                newlyScanned++
                continue
              }
            }
            index.set(p.path, p.size, p.mtimeMs, faces)
            faces?.forEach((f, k) => fresh.push({ key: faceKey(p.path, p.size, p.mtimeMs, k), desc: f.desc }))
            newlyScanned++
          }
          report()
        }
        await index.save().catch(() => undefined)
        people.assign(fresh)
        await people.save().catch(() => undefined)
        if (c + CHUNK < todo.length && !isCancelled()) deps.onPartial?.(build(newlyScanned))
      }
    } finally {
      await index.save().catch(() => undefined)
      await people.save().catch(() => undefined)
    }
  }

  return build(newlyScanned)
}
