import { open } from 'fs/promises'
import { extname } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

const ISO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.m4a'])

function readUInt64BE(buf: Buffer, offset: number): number {
  const hi = buf.readUInt32BE(offset)
  const lo = buf.readUInt32BE(offset + 4)
  return hi * 2 ** 32 + lo
}

/**
 * Walk ISO BMFF boxes and read mvhd duration (MP4 / MOV / M4V).
 */
async function durationFromIsoBmff(filePath: string): Promise<number | null> {
  const fh = await open(filePath, 'r')
  try {
    const st = await fh.stat()
    type Range = { start: number; end: number }
    const stack: Range[] = [{ start: 0, end: st.size }]
    const header = Buffer.alloc(16)

    while (stack.length) {
      const range = stack.pop()!
      let offset = range.start

      while (offset + 8 <= range.end) {
        await fh.read(header, 0, 8, offset)
        let size = header.readUInt32BE(0)
        const type = header.toString('ascii', 4, 8)
        let headerLen = 8

        if (size === 1) {
          if (offset + 16 > range.end) break
          await fh.read(header, 0, 8, offset + 8)
          size = readUInt64BE(header, 0)
          headerLen = 16
        } else if (size === 0) {
          size = range.end - offset
        }

        if (size < headerLen || offset + size > range.end + 1) break

        const contentStart = offset + headerLen
        const contentEnd = offset + size

        if (type === 'mvhd') {
          const bodyLen = Math.min(contentEnd - contentStart, 120)
          const body = Buffer.alloc(bodyLen)
          await fh.read(body, 0, bodyLen, contentStart)
          const version = body[0]
          let timescale: number
          let duration: number
          if (version === 1) {
            timescale = body.readUInt32BE(20)
            duration = readUInt64BE(body, 24)
          } else {
            timescale = body.readUInt32BE(12)
            duration = body.readUInt32BE(16)
          }
          if (timescale > 0 && duration >= 0) return duration / timescale
          return null
        }

        if (type === 'moov' || type === 'trak' || type === 'mdia') {
          stack.push({ start: contentStart, end: contentEnd })
        }

        offset = contentEnd
      }
    }
    return null
  } finally {
    await fh.close()
  }
}

async function durationFromFfprobe(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath
      ],
      { timeout: 8000, windowsHide: true }
    )
    const n = Number.parseFloat(String(stdout).trim())
    return Number.isFinite(n) && n >= 0 ? n : null
  } catch {
    return null
  }
}

/** Best-effort video length in seconds. */
export async function readVideoDurationSeconds(filePath: string): Promise<number | null> {
  const ext = extname(filePath).toLowerCase()
  if (ISO_EXTS.has(ext)) {
    try {
      const d = await durationFromIsoBmff(filePath)
      if (d != null) return d
    } catch {
      /* fall through */
    }
  }
  return durationFromFfprobe(filePath)
}
