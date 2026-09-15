import path from 'path'
import type { OrganizePlanItem } from '../shared/types'

export function slugPart(value: string, max = 32): string {
  return (
    value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/&/g, ' and ')
      .replace(/[^\w]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-')
      .slice(0, max) || 'item'
  )
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Date + time from EXIF/takenAt for Explorer-friendly chronological sort. */
export function dateTimeStamp(takenAt: string | null | undefined): string {
  if (!takenAt) return 'undated'
  // Keep the timestamp digits as stored (avoids TZ shifting camera local time)
  const m = takenAt.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}_${m[4]}${m[5]}${m[6]}`
  const d = new Date(takenAt)
  if (Number.isNaN(d.getTime())) return 'undated'
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  )
}

/**
 * Clean archive names that sort by capture time in File Explorer:
 * 2026-03-15_143022_Banff.jpg
 */
export function buildCleanFileName(item: OrganizePlanItem, sequence: number): string {
  const ext = path.extname(item.fileName).toLowerCase() || '.jpg'
  const parts: string[] = [dateTimeStamp(item.takenAt)]

  if (item.isScreenshot) {
    parts.push('Screenshot')
    if (item.screenshotApp) parts.push(slugPart(item.screenshotApp))
  } else {
    if (item.city) parts.push(slugPart(item.city))
    else if (item.country) parts.push(slugPart(item.country))
    if (item.category) parts.push(slugPart(item.category))
  }

  // Sequence only when needed for same-second collisions (caller may pass 0 to omit)
  if (sequence > 0) parts.push(String(sequence).padStart(2, '0'))
  return `${parts.join('_')}${ext}`
}

function takenMs(item: OrganizePlanItem): number {
  if (!item.takenAt) return Number.POSITIVE_INFINITY
  const t = Date.parse(item.takenAt)
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t
}

/** Rename in capture-time order so folders sort chronologically by filename. */
export function assignCleanNames(items: OrganizePlanItem[]): OrganizePlanItem[] {
  const byDir = new Map<string, OrganizePlanItem[]>()
  const passthrough: OrganizePlanItem[] = []

  for (const item of items) {
    if (item.skipped) {
      passthrough.push(item)
      continue
    }
    const key = item.relativeDir.toLowerCase()
    const list = byDir.get(key) ?? []
    list.push(item)
    byDir.set(key, list)
  }

  const renamed: OrganizePlanItem[] = [...passthrough]

  for (const group of byDir.values()) {
    group.sort((a, b) => {
      const dt = takenMs(a) - takenMs(b)
      if (dt !== 0) return dt
      return a.sourcePath.localeCompare(b.sourcePath)
    })

    // Detect same-second collisions → add _01, _02
    const stampCount = new Map<string, number>()
    const stampIndex = new Map<string, number>()
    for (const item of group) {
      const stamp = dateTimeStamp(item.takenAt)
      stampCount.set(stamp, (stampCount.get(stamp) ?? 0) + 1)
    }

    for (const item of group) {
      const stamp = dateTimeStamp(item.takenAt)
      const total = stampCount.get(stamp) ?? 1
      let seq = 0
      if (total > 1) {
        const next = (stampIndex.get(stamp) ?? 0) + 1
        stampIndex.set(stamp, next)
        seq = next
      }
      const cleanName = buildCleanFileName(item, seq)
      const destPath = item.destPath.replace(/[^\\/]+$/, cleanName)
      renamed.push({
        ...item,
        fileName: cleanName,
        destPath,
        originalFileName: path.basename(item.sourcePath)
      })
    }
  }

  // Preserve overall plan order loosely: by dest folder then time
  return renamed.sort((a, b) => {
    const dir = a.relativeDir.localeCompare(b.relativeDir)
    if (dir !== 0) return dir
    return takenMs(a) - takenMs(b) || a.fileName.localeCompare(b.fileName)
  })
}
