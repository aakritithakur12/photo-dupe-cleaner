import { open } from 'fs/promises'

/**
 * True when a file with a video extension is not a real/playable video
 * (corrupt, truncated, or a still photo saved as .mp4 / .mov).
 */
export async function isDeadOrFakeVideo(filePath: string, size: number): Promise<boolean> {
  if (size <= 0) return true
  let fh
  try {
    fh = await open(filePath, 'r')
    const buf = Buffer.alloc(16)
    const { bytesRead } = await fh.read(buf, 0, 16, 0)
    if (bytesRead < 8) return true

    // Still-image magics commonly mislabeled as video
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true // JPEG
    if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return true
    if (buf.toString('ascii', 0, 3) === 'GIF') return true
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return true
    // HEIC / HEIF often starts with ftyp + heic/heif/mif1 - treat as not a playable movie
    const boxType = buf.toString('ascii', 4, 8)
    if (boxType === 'ftyp') {
      const brand = (await peekFtypBrand(fh)).toLowerCase()
      if (
        brand.startsWith('heic') ||
        brand.startsWith('heif') ||
        brand.startsWith('mif1') ||
        brand.startsWith('msf1') ||
        brand.startsWith('avif')
      ) {
        return true
      }
      // isom / mp41 / mp42 / qt / M4V etc. → looks like a real movie container
      return false
    }

    // AVI
    if (buf.toString('ascii', 0, 4) === 'RIFF') return false
    // MPEG-PS / MPEG-TS rough check
    if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01) return false
    if (buf[0] === 0x47) return false

    // .mp4/.mov with no recognizable container header
    return true
  } catch {
    return true
  } finally {
    await fh?.close().catch(() => undefined)
  }
}

async function peekFtypBrand(fh: Awaited<ReturnType<typeof open>>): Promise<string> {
  const buf = Buffer.alloc(12)
  await fh.read(buf, 0, 12, 0)
  // [size:4][ftyp:4][major_brand:4]
  return buf.toString('ascii', 8, 12)
}
