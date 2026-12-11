import { createHash } from 'crypto'
import { extname, join } from 'path'
import { mkdir, readFile, stat, writeFile } from 'fs/promises'
import sharp from 'sharp'
import exifr from 'exifr'
import { app } from 'electron'
import { fallbackJpeg, needsFallbackDecoder } from './decodeFallback'

const HEIC_EXT = new Set(['.heic', '.heif'])
const DIRECT_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'])

type Job<T> = {
  run: () => Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
}

let active = 0
const queue: Job<unknown>[] = []
const MAX_CONCURRENT = 4

function enqueue<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push({ run, resolve: resolve as (v: unknown) => void, reject })
    pump()
  })
}

function pump(): void {
  while (active < MAX_CONCURRENT && queue.length) {
    const job = queue.shift()!
    active++
    Promise.resolve()
      .then(() => job.run())
      .then(job.resolve, job.reject)
      .finally(() => {
        active--
        pump()
      })
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('thumbnail timeout')), ms)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

function cacheKey(
  filePath: string,
  size: number,
  mtimeMs: number,
  width: number,
  height: number,
  focus: string
): string {
  return createHash('sha1')
    .update(`${filePath}|${size}|${mtimeMs}|${width}x${height}|${focus}`)
    .digest('hex')
}

function cacheDir(): string {
  return join(app.getPath('userData'), 'thumb-cache')
}

async function readThumbCache(key: string): Promise<Buffer | null> {
  try {
    return await readFile(join(cacheDir(), `${key}.jpg`))
  } catch {
    return null
  }
}

async function writeThumbCache(key: string, data: Buffer): Promise<void> {
  try {
    await mkdir(cacheDir(), { recursive: true })
    await writeFile(join(cacheDir(), `${key}.jpg`), data)
  } catch {
    /* ignore cache write errors */
  }
}

async function embeddedJpeg(filePath: string): Promise<Buffer | null> {
  try {
    const thumb = await exifr.thumbnail(filePath)
    if (thumb && thumb.byteLength > 32) return Buffer.from(thumb)
  } catch {
    /* no embedded thumb */
  }
  return null
}

async function sharpJpeg(
  filePath: string,
  opts: { width: number; height: number; focus: 'contain' | 'center'; quality: number }
): Promise<Buffer> {
  let pipeline = sharp(filePath, {
    failOn: 'none',
    animated: false,
    unlimited: true,
    sequentialRead: true
  }).rotate()
  if (opts.focus === 'center') {
    pipeline = pipeline.resize({
      width: opts.width,
      height: opts.height,
      fit: 'cover',
      position: 'centre'
    })
  } else {
    pipeline = pipeline.resize({
      width: opts.width,
      height: opts.height,
      fit: 'inside',
      withoutEnlargement: true
    })
  }
  return pipeline.jpeg({ quality: opts.quality, mozjpeg: true }).toBuffer()
}

async function resizeBuffer(
  input: Buffer,
  opts: { width: number; height: number; focus: 'contain' | 'center'; quality: number }
): Promise<Buffer> {
  let pipeline = sharp(input, { failOn: 'none', animated: false }).rotate()
  if (opts.focus === 'center') {
    pipeline = pipeline.resize({
      width: opts.width,
      height: opts.height,
      fit: 'cover',
      position: 'centre'
    })
  } else {
    pipeline = pipeline.resize({
      width: opts.width,
      height: opts.height,
      fit: 'inside',
      withoutEnlargement: true
    })
  }
  return pipeline.jpeg({ quality: opts.quality, mozjpeg: true }).toBuffer()
}

/** Last-resort: shrink a normal JPEG/PNG from disk without fancy HEIC decode. */
async function directFileThumb(
  filePath: string,
  opts: { width: number; height: number; focus: 'contain' | 'center'; quality: number }
): Promise<Buffer | null> {
  const ext = extname(filePath).toLowerCase()
  if (!DIRECT_EXT.has(ext)) return null
  try {
    return await sharpJpeg(filePath, opts)
  } catch {
    try {
      const raw = await readFile(filePath)
      if (ext === '.jpg' || ext === '.jpeg') {
        // Cap huge originals for UI - prefer resize, else first 2MB still often displays
        try {
          return await resizeBuffer(raw, opts)
        } catch {
          return raw.byteLength < 2_500_000 ? raw : null
        }
      }
      return await resizeBuffer(raw, opts)
    } catch {
      return null
    }
  }
}

async function buildThumbnail(
  filePath: string,
  opts: { width: number; height: number; focus: 'contain' | 'center' }
): Promise<Buffer | null> {
  const quality = 82
  const ext = extname(filePath).toLowerCase()

  // 1) Embedded EXIF/HEIC preview (fast, works when Sharp can't decode HEIC)
  const embedded = await embeddedJpeg(filePath)
  if (embedded) {
    try {
      return await resizeBuffer(embedded, { ...opts, quality })
    } catch {
      return embedded
    }
  }

  // 2) Sharp decode
  try {
    return await sharpJpeg(filePath, { ...opts, quality })
  } catch {
    /* continue */
  }

  // 3) Direct raster fallback
  const direct = await directFileThumb(filePath, { ...opts, quality })
  if (direct) return direct

  // iPhone HEIC and BMP: Sharp can't decode them on Windows - decode another way
  if (needsFallbackDecoder(filePath) || HEIC_EXT.has(ext)) {
    return fallbackJpeg(filePath, {
      width: opts.width,
      height: opts.height,
      cover: opts.focus === 'center',
      quality
    })
  }
  return null
}

export async function makeThumbnailJpeg(
  filePath: string,
  opts?: { width?: number; height?: number; focus?: 'contain' | 'center' }
): Promise<Buffer | null> {
  const width = opts?.width ?? 360
  const height = opts?.height ?? 360
  const focus = opts?.focus ?? 'contain'

  return enqueue(async () => {
    try {
      const st = await stat(filePath)
      const key = cacheKey(filePath, st.size, st.mtimeMs, width, height, focus)
      const cached = await readThumbCache(key)
      if (cached && cached.byteLength > 32) return cached

      const data = await withTimeout(
        buildThumbnail(filePath, { width, height, focus }),
        HEIC_EXT.has(extname(filePath).toLowerCase()) ? 20000 : 12000
      )
      if (data && data.byteLength > 32) {
        void writeThumbCache(key, data)
        return data
      }
      return null
    } catch {
      return null
    }
  })
}

export async function makePreviewJpeg(filePath: string, maxEdge = 1600): Promise<Buffer | null> {
  return enqueue(async () => {
    try {
      const st = await stat(filePath)
      const key = cacheKey(filePath, st.size, st.mtimeMs, maxEdge, maxEdge, 'preview')
      const cached = await readThumbCache(key)
      if (cached && cached.byteLength > 32) return cached

      const data = await withTimeout(
        buildThumbnail(filePath, { width: maxEdge, height: maxEdge, focus: 'contain' }),
        25000
      )
      if (data && data.byteLength > 32) {
        void writeThumbCache(key, data)
        return data
      }
      return null
    } catch {
      return null
    }
  })
}
