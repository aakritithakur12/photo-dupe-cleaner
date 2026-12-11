import { readFile } from 'fs/promises'
import { extname } from 'path'
import sharp from 'sharp'

/**
 * iPhone photos (.heic) can't be read by Sharp on Windows (no HEVC decoder),
 * so they're decoded here with libheif compiled to WebAssembly instead.
 * Decoding is memory-hungry (a 12 MP photo is ~48 MB of pixels), so only two
 * run at a time.
 */

const HEIC_EXT = new Set(['.heic', '.heif', '.hif'])

export function isHeic(filePath: string): boolean {
  return HEIC_EXT.has(extname(filePath).toLowerCase())
}

type Decoded = { width: number; height: number; data: Uint8ClampedArray }
type DecodeFn = (opts: { buffer: Buffer }) => Promise<Decoded>
let decodeFn: DecodeFn | null = null

function loadDecoder(): DecodeFn {
  if (!decodeFn) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    decodeFn = require('heic-decode') as DecodeFn
  }
  return decodeFn
}

let running = 0
const waiting: (() => void)[] = []
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => waiting.push(r))
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

/** The HEIC photo as a Sharp pipeline (already the right way up), or null. */
export async function heicToSharp(filePath: string): Promise<sharp.Sharp | null> {
  try {
    const img = await slot(async () => loadDecoder()({ buffer: await readFile(filePath) }))
    if (!img?.width || !img?.height) return null
    return sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), {
      raw: { width: img.width, height: img.height, channels: 4 }
    })
  } catch {
    return null
  }
}

/** HEIC -> JPEG, shrunk to fit maxEdge (or full size). */
export async function heicToJpeg(
  filePath: string,
  opts: { maxEdge?: number; width?: number; height?: number; cover?: boolean; quality?: number } = {}
): Promise<Buffer | null> {
  const pipe = await heicToSharp(filePath)
  if (!pipe) return null
  const w = opts.width ?? opts.maxEdge
  const h = opts.height ?? opts.maxEdge
  if (w && h) {
    pipe.resize({
      width: w,
      height: h,
      fit: opts.cover ? 'cover' : 'inside',
      position: 'centre',
      withoutEnlargement: !opts.cover
    })
  }
  return pipe.removeAlpha().jpeg({ quality: opts.quality ?? 85, mozjpeg: true }).toBuffer()
}
