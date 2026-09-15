import { readdir, stat } from 'fs/promises'
import path from 'path'
import { readVideoDurationSeconds } from './videoDuration'
import type {
  CleanupCandidate,
  CleanupOptions,
  CleanupProgress,
  CleanupResult,
  MediaKind
} from '../shared/types'
import { MEDIA_EXTENSIONS, mediaKindFromPath } from '../shared/types'

type ProgressCb = (p: CleanupProgress) => void

async function enumerateMedia(folders: string[], onFound: (n: number) => void): Promise<string[]> {
  const results: string[] = []
  const stack = [...folders]

  while (stack.length) {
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
        if (entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') continue
        stack.push(full)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (MEDIA_EXTENSIONS.has(ext)) {
          results.push(full)
          if (results.length % 50 === 0) onFound(results.length)
        }
      }
    }
  }
  return results
}

function reasonFor(c: {
  size: number
  mediaKind: MediaKind
  durationSec: number | null
  shortMaxSec: number
}): string {
  if (c.size === 0) return 'Empty file (0 bytes)'
  if (c.mediaKind === 'video' && c.durationSec != null && c.durationSec <= c.shortMaxSec) {
    return `Very short video (${c.durationSec.toFixed(1)}s)`
  }
  return 'Large file'
}

export async function runCleanupScan(
  options: CleanupOptions,
  onProgress: ProgressCb
): Promise<CleanupResult> {
  const shortMaxSec = options.shortVideoMaxSec ?? 2.5
  const topN = options.topLargest ?? 150

  onProgress({
    phase: 'enumerate',
    message: 'Finding photos and videos…',
    scanned: 0,
    total: 0
  })

  const files = await enumerateMedia(options.folders, (n) => {
    onProgress({
      phase: 'enumerate',
      message: `Found ${n.toLocaleString()} files…`,
      scanned: 0,
      total: 0
    })
  })

  onProgress({
    phase: 'analyze',
    message: 'Checking sizes and short videos…',
    scanned: 0,
    total: files.length
  })

  const all: CleanupCandidate[] = []
  for (let i = 0; i < files.length; i++) {
    const filePath = files[i]
    try {
      const st = await stat(filePath)
      const mediaKind = mediaKindFromPath(filePath)
      let durationSec: number | null = null
      if (mediaKind === 'video' && st.size > 0) {
        durationSec = await readVideoDurationSeconds(filePath)
      }
      all.push({
        path: filePath,
        name: path.basename(filePath),
        folder: path.dirname(filePath),
        size: st.size,
        mtimeMs: st.mtimeMs,
        mediaKind,
        durationSec,
        selected: false,
        reason: reasonFor({
          size: st.size,
          mediaKind,
          durationSec,
          shortMaxSec
        })
      })
    } catch {
      /* skip unreadable */
    }

    if (i % 25 === 0 || i + 1 === files.length) {
      onProgress({
        phase: 'analyze',
        message: `Checked ${Math.min(i + 1, files.length).toLocaleString()} / ${files.length.toLocaleString()}`,
        scanned: i + 1,
        total: files.length
      })
    }
  }

  const empty = all.filter((c) => c.size === 0)
  const shortVideos = all
    .filter(
      (c) =>
        c.mediaKind === 'video' &&
        c.durationSec != null &&
        c.durationSec > 0 &&
        c.durationSec <= shortMaxSec
    )
    .sort((a, b) => (a.durationSec ?? 0) - (b.durationSec ?? 0) || b.size - a.size)

  const shortPaths = new Set(shortVideos.map((c) => c.path))
  const largest = all
    .filter((c) => c.size > 0 && !shortPaths.has(c.path))
    .sort((a, b) => b.size - a.size)
    .slice(0, topN)
    .map((c) => ({ ...c, reason: 'Large file' }))

  // Default: mark short videos + empty; leave large files unmarked until user chooses
  for (const c of shortVideos) c.selected = true
  for (const c of empty) c.selected = true

  const result: CleanupResult = {
    largest,
    shortVideos,
    empty,
    stats: {
      filesChecked: all.length,
      largestCount: largest.length,
      shortCount: shortVideos.length,
      emptyCount: empty.length,
      bytesLargest: largest.reduce((s, c) => s + c.size, 0),
      bytesShort: shortVideos.reduce((s, c) => s + c.size, 0)
    }
  }

  onProgress({
    phase: 'done',
    message: `Done - ${largest.length} large · ${shortVideos.length} short clips · ${empty.length} empty`,
    scanned: files.length,
    total: files.length
  })

  return result
}
