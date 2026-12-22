import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import { readFile } from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import exifr from 'exifr'
import type { CacheEntry } from '../shared/types'
import { fallbackBuffer, needsFallbackDecoder } from './decodeFallback'

/** Bumped when photos that used to be unreadable (HEIC, BMP) became readable. */
export const DECODER_VERSION = 2

function bitsToHex(bits: number[]): string {
  const bytes: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8 && i + j < bits.length; j++) {
      byte = (byte << 1) | bits[i + j]
    }
    bytes.push(byte)
  }
  return Buffer.from(bytes).toString('hex')
}

function dHashFromPixels(pixels: Buffer, width: number, height: number): string {
  const bits: number[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const left = pixels[y * width + x]
      const right = pixels[y * width + x + 1]
      bits.push(left < right ? 1 : 0)
    }
  }
  return bitsToHex(bits)
}

async function rawGreyscale(
  input: Buffer,
  width: number,
  height: number,
  rotateDeg?: number,
  flop = false,
  flip = false
): Promise<Buffer> {
  let pipeline = sharp(input, { failOn: 'none' }).greyscale()
  if (typeof rotateDeg === 'number') pipeline = pipeline.rotate(rotateDeg)
  if (flop) pipeline = pipeline.flop()
  if (flip) pipeline = pipeline.flip()
  return pipeline.resize(width, height, { fit: 'fill' }).raw().toBuffer()
}

export async function computeSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function readDimensionsFallback(filePath: string, fileBuffer: Buffer): Promise<{
  width: number
  height: number
}> {
  try {
    const meta = await sharp(fileBuffer, { failOn: 'none', animated: false }).metadata()
    if ((meta.width ?? 0) > 0 && (meta.height ?? 0) > 0) {
      return { width: meta.width!, height: meta.height! }
    }
  } catch {
    /* try exifr */
  }
  try {
    const exif = await exifr.parse(filePath, {
      pick: ['ImageWidth', 'ImageHeight', 'ExifImageWidth', 'ExifImageHeight', 'PixelXDimension', 'PixelYDimension']
    })
    const width =
      Number(exif?.ImageWidth ?? exif?.ExifImageWidth ?? exif?.PixelXDimension ?? 0) || 0
    const height =
      Number(exif?.ImageHeight ?? exif?.ExifImageHeight ?? exif?.PixelYDimension ?? 0) || 0
    if (width > 0 && height > 0) return { width, height }
  } catch {
    /* ignore */
  }
  return { width: 0, height: 0 }
}

export async function computeImageFingerprints(
  filePath: string,
  options: { findRotated: boolean; findFlipped: boolean }
): Promise<Omit<CacheEntry, 'path' | 'size' | 'mtimeMs'>> {
  const original = await readFile(filePath)
  const sha256 = createHash('sha256').update(original).digest('hex')
  let { width, height } = await readDimensionsFallback(filePath, original)
  let fileBuffer: Buffer = original

  // Sharp can't decode HEIC or BMP on Windows - decode those another way so
  // look-alike matching works too (not just exact copies)
  if (needsFallbackDecoder(filePath)) {
    let sharpOk = false
    try {
      await rawGreyscale(original, 9, 8)
      sharpOk = true
    } catch {
      /* use the fallback decoder */
    }
    if (!sharpOk) {
      const decoded = await fallbackBuffer(filePath)
      if (decoded) {
        fileBuffer = decoded.buffer
        if (!width || !height) {
          width = decoded.width
          height = decoded.height
        }
      }
    }
  }

  try {
    const basePixels = await rawGreyscale(fileBuffer, 9, 8)
    const phash = dHashFromPixels(basePixels, 9, 8)
    const variants = new Set<string>([phash])

    if (options.findRotated) {
      for (const deg of [90, 180, 270]) {
        const rotated = await rawGreyscale(fileBuffer, 9, 8, deg)
        variants.add(dHashFromPixels(rotated, 9, 8))
      }
    }

    if (options.findFlipped) {
      const flopped = await rawGreyscale(fileBuffer, 9, 8, undefined, true, false)
      variants.add(dHashFromPixels(flopped, 9, 8))
      const flipped = await rawGreyscale(fileBuffer, 9, 8, undefined, false, true)
      variants.add(dHashFromPixels(flipped, 9, 8))
    }

    return {
      width,
      height,
      sha256,
      phash,
      phashVariants: [...variants]
    }
  } catch {
    return {
      width,
      height,
      sha256,
      phash: '',
      phashVariants: []
    }
  }
}

export function hammingDistanceHex(a: string, b: string): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY
  const ba = Buffer.from(a, 'hex')
  const bb = Buffer.from(b, 'hex')
  let dist = 0
  for (let i = 0; i < ba.length; i++) {
    let x = ba[i] ^ bb[i]
    while (x) {
      dist += x & 1
      x >>= 1
    }
  }
  return dist
}

export function bestVariantDistance(aVariants: string[], bVariants: string[]): number {
  let best = Number.POSITIVE_INFINITY
  for (const a of aVariants) {
    for (const b of bVariants) {
      best = Math.min(best, hammingDistanceHex(a, b))
      if (best === 0) return 0
    }
  }
  return best
}

export function aspectBucket(width: number, height: number): string {
  if (!width || !height) return '0'
  const ratio = width / height
  return (Math.round(ratio * 20) / 20).toFixed(2)
}

export function basename(filePath: string): string {
  return path.basename(filePath)
}

export function dirname(filePath: string): string {
  return path.dirname(filePath)
}
