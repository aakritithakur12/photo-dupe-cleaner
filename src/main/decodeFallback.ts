import { readFile } from 'fs/promises'
import { extname } from 'path'
import sharp from 'sharp'
import { heicToSharp, isHeic } from './heic'

/**
 * Photo types Sharp can't read on Windows, decoded another way:
 *  - .heic / .heif (iPhone) via libheif (WebAssembly)
 *  - .bmp via a small JavaScript decoder
 */

export function needsFallbackDecoder(filePath: string): boolean {
  return isHeic(filePath) || extname(filePath).toLowerCase() === '.bmp'
}

type BmpDecoded = { width: number; height: number; data: Buffer }
let bmpDecode: ((buf: Buffer) => BmpDecoded) | null = null

async function bmpToSharp(filePath: string): Promise<sharp.Sharp | null> {
  try {
    if (!bmpDecode) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      bmpDecode = (require('bmp-js') as { decode: (b: Buffer) => BmpDecoded }).decode
    }
    const img = bmpDecode(await readFile(filePath))
    if (!img?.width || !img?.height) return null
    // bmp-js gives ABGR; Sharp wants RGB
    const px = img.width * img.height
    const rgb = Buffer.alloc(px * 3)
    for (let i = 0; i < px; i++) {
      rgb[i * 3] = img.data[i * 4 + 3]
      rgb[i * 3 + 1] = img.data[i * 4 + 2]
      rgb[i * 3 + 2] = img.data[i * 4 + 1]
    }
    return sharp(rgb, { raw: { width: img.width, height: img.height, channels: 3 } })
  } catch {
    return null
  }
}

/** A Sharp pipeline for a photo Sharp can't open by itself, or null. */
export async function fallbackSharp(filePath: string): Promise<sharp.Sharp | null> {
  if (isHeic(filePath)) return heicToSharp(filePath)
  if (extname(filePath).toLowerCase() === '.bmp') return bmpToSharp(filePath)
  return null
}

/** Decoded photo as a PNG/JPEG buffer Sharp can read, shrunk to fit maxEdge. */
export async function fallbackBuffer(
  filePath: string,
  maxEdge = 512
): Promise<{ buffer: Buffer; width: number; height: number } | null> {
  const pipe = await fallbackSharp(filePath)
  if (!pipe) return null
  try {
    const meta = await pipe.metadata()
    const buffer = await pipe
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .png({ compressionLevel: 1 })
      .toBuffer()
    return { buffer, width: meta.width ?? 0, height: meta.height ?? 0 }
  } catch {
    return null
  }
}

/** Decoded photo as JPEG (thumbnails / previews). */
export async function fallbackJpeg(
  filePath: string,
  opts: { width: number; height: number; cover?: boolean; quality?: number }
): Promise<Buffer | null> {
  const pipe = await fallbackSharp(filePath)
  if (!pipe) return null
  try {
    return await pipe
      .resize({
        width: opts.width,
        height: opts.height,
        fit: opts.cover ? 'cover' : 'inside',
        position: 'centre',
        withoutEnlargement: !opts.cover
      })
      .removeAlpha()
      .jpeg({ quality: opts.quality ?? 85, mozjpeg: true })
      .toBuffer()
  } catch {
    return null
  }
}
