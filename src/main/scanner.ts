import { createHash } from 'crypto'
import { cpus } from 'os'
import { access, readdir, stat } from 'fs/promises'
import path from 'path'
import { app } from 'electron'
import { FingerprintCache } from './cache'
import { isDeadOrFakeVideo } from './mediaSniff'
import {
  aspectBucket,
  bestVariantDistance,
  basename,
  computeImageFingerprints,
  computeSha256,
  dirname
} from './fingerprint'
import type {
  CacheEntry,
  DuplicateGroup,
  DuplicateMember,
  ImageRecord,
  ScanOptions,
  ScanProgress,
  ScanResult
} from '../shared/types'
import { MEDIA_EXTENSIONS, mediaKindFromPath, extensionKey } from '../shared/types'

type ProgressCb = (progress: ScanProgress) => void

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

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  onEach?: (done: number) => void,
  shouldAbort?: () => boolean
): Promise<{ results: R[]; aborted: boolean; done: number }> {
  const results = new Array<R>(items.length)
  let next = 0
  let done = 0
  let aborted = false

  async function worker(): Promise<void> {
    while (true) {
      if (shouldAbort?.()) {
        aborted = true
        return
      }
      const i = next++
      if (i >= items.length) return
      results[i] = await fn(items[i], i)
      done++
      onEach?.(done)
      if (shouldAbort?.()) {
        aborted = true
        return
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length || 1) }, () => worker())
  await Promise.all(workers)
  return { results, aborted, done }
}

function confidenceFromDistance(distance: number, maxBits = 64): number {
  const score = Math.max(0, 1 - distance / maxBits)
  return Math.round(score * 1000) / 10
}

function buildMember(record: ImageRecord, selected = false, isKeep = false): DuplicateMember {
  return {
    path: record.path,
    name: record.name,
    folder: record.folder,
    size: record.size,
    width: record.width,
    height: record.height,
    mtimeMs: record.mtimeMs,
    ctimeMs: record.ctimeMs,
    sha256: record.sha256,
    selected,
    isKeep,
    mediaKind: record.mediaKind
  }
}

function wastedBytes(members: DuplicateMember[]): number {
  if (members.length < 2) return 0
  const keep = [...members].sort(
    (a, b) => b.width * b.height - a.width * a.height || b.size - a.size
  )[0]
  return members.reduce((sum, m) => sum + (m.path === keep.path ? 0 : m.size), 0)
}

function normalizeRoot(p: string): string {
  return p.replace(/\//g, '\\').replace(/[\\/]+$/, '').toLowerCase()
}

function underRoots(filePath: string, roots: string[]): boolean {
  if (!roots.length) return false
  const p = normalizeRoot(filePath)
  return roots.some((root) => {
    const r = normalizeRoot(root)
    return p === r || p.startsWith(r + '\\')
  })
}

function uniqueRoots(paths: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of paths) {
    const key = normalizeRoot(p)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
}

function mediaUsability(m: { size: number; width: number; height: number; mediaKind: string }): number {
  if (m.size <= 0) return -1000
  const pixels = m.width * m.height
  // Prefer files we can actually decode / preview
  if (pixels > 0) return 200 + Math.min(50, Math.log10(pixels + 1) * 10)
  // Undecoded video labeled .mp4 but often a misnamed still - worst keep candidate
  if (m.mediaKind === 'video') return -80
  return 0
}

function applyDefaultSelection(
  groups: DuplicateGroup[],
  opts: { referenceFolders?: string[]; dumpFolders?: string[] } = {}
): DuplicateGroup[] {
  const referenceFolders = opts.referenceFolders ?? []
  const dumpFolders = opts.dumpFolders ?? []

  for (const group of groups) {
    // Empty / broken / dead video: mark everything for delete
    if (group.id.startsWith('broken-') || group.id.startsWith('dead-video')) {
      for (const m of group.members) {
        m.isKeep = false
        m.selected = true
      }
      group.wastedBytes = group.members.reduce((sum, m) => sum + m.size, 0)
      continue
    }

    // Prefer: openable/decoded media, then library roots, then shallower path, then resolution
    const ranked = [...group.members].sort((a, b) => {
      const use = mediaUsability(b) - mediaUsability(a)
      if (use !== 0) return use

      const aRef = underRoots(a.path, referenceFolders)
      const bRef = underRoots(b.path, referenceFolders)
      if (aRef !== bRef) return aRef ? -1 : 1
      if (dumpFolders.length) {
        const aDump = underRoots(a.path, dumpFolders)
        const bDump = underRoots(b.path, dumpFolders)
        if (aDump !== bDump) return aDump ? 1 : -1
      }
      const depthA = a.folder.split(/[/\\]/).length
      const depthB = b.folder.split(/[/\\]/).length
      if (a.size === 0 && b.size !== 0) return 1
      if (b.size === 0 && a.size !== 0) return -1
      if (depthA !== depthB) return depthA - depthB
      return b.width * b.height - a.width * a.height || b.size - a.size || a.mtimeMs - b.mtimeMs
    })
    const keepPath = ranked[0].path
    for (const m of group.members) {
      m.isKeep = m.path === keepPath
      // 0-byte copies are never the keeper
      m.selected = m.path !== keepPath || m.size === 0
      if (m.size === 0) {
        m.isKeep = false
        m.selected = true
      }
    }
    // Ensure at least one keep when any usable file exists
    if (!group.members.some((m) => m.isKeep) && group.members.some((m) => m.size > 0)) {
      const usable = group.members.filter((m) => m.size > 0)
      const best = [...usable].sort((a, b) => {
        const use = mediaUsability(b) - mediaUsability(a)
        if (use !== 0) return use
        const aRef = underRoots(a.path, referenceFolders)
        const bRef = underRoots(b.path, referenceFolders)
        if (aRef !== bRef) return aRef ? -1 : 1
        if (dumpFolders.length) {
          const aDump = underRoots(a.path, dumpFolders)
          const bDump = underRoots(b.path, dumpFolders)
          if (aDump !== bDump) return aDump ? 1 : -1
        }
        return b.width * b.height - a.width * a.height || b.size - a.size
      })[0]
      for (const m of group.members) {
        m.isKeep = m.path === best.path
        m.selected = m.path !== best.path
      }
    }
    group.wastedBytes = wastedBytes(group.members)
  }
  return groups
}

function memberFromCache(entry: CacheEntry): DuplicateMember {
  return {
    path: entry.path,
    name: basename(entry.path),
    folder: dirname(entry.path),
    size: entry.size,
    width: entry.width,
    height: entry.height,
    mtimeMs: entry.mtimeMs,
    ctimeMs: entry.mtimeMs,
    sha256: entry.sha256,
    selected: false,
    isKeep: true,
    mediaKind: mediaKindFromPath(entry.path)
  }
}

/** Same bytes as a photo but named like a video → treat as unplayable, not a duplicate pair. */
function markVideosThatMatchImageHashes(records: ImageRecord[]): void {
  const imageHashes = new Set(
    records.filter((r) => r.mediaKind === 'image' && r.sha256).map((r) => r.sha256)
  )
  for (const r of records) {
    if (r.mediaKind === 'video' && r.sha256 && imageHashes.has(r.sha256)) {
      r.issue = 'dead-video'
    }
  }
}

/** Never leave mismatched types (photo+video, or different extensions) in one group. */
function rejectMixedMediaGroups(groups: DuplicateGroup[]): DuplicateGroup[] {
  const out: DuplicateGroup[] = []
  for (const group of groups) {
    if (group.id.startsWith('broken-') || group.id.startsWith('dead-video')) {
      out.push(group)
      continue
    }
    const byKey = new Map<string, DuplicateMember[]>()
    for (const m of group.members) {
      const key = `${m.mediaKind}|${extensionKey(m.path)}`
      const list = byKey.get(key) ?? []
      list.push(m)
      byKey.set(key, list)
    }
    if (byKey.size <= 1) {
      out.push(group)
      continue
    }
    for (const [key, members] of byKey) {
      if (members.length < 2) continue
      const kind = key.split('|')[0]
      out.push({
        ...group,
        id: `${group.id}-${key.replace('|', '-')}`,
        reason: kind === 'video' ? group.reason : group.reason,
        members,
        wastedBytes: wastedBytes(members)
      })
    }
  }
  return out
}

/**
 * Pair current-scan files with the same hash seen in earlier scans (still on disk).
 * Prefer keeping the previously scanned copy; mark the new scan’s copy for recycle.
 * Never pair a photo with a video (or vice versa).
 */
async function matchPriorScanHistory(
  groups: DuplicateGroup[],
  records: ImageRecord[],
  cache: FingerprintCache,
  dumpFolders: string[]
): Promise<DuplicateGroup[]> {
  const scanPaths = new Set(records.map((r) => r.path.toLowerCase()))
  const inExact = new Set(
    groups.filter((g) => g.matchType === 'exact').flatMap((g) => g.members.map((m) => m.path.toLowerCase()))
  )

  for (const group of groups) {
    if (group.matchType !== 'exact') continue
    const hash = group.members.find((m) => m.sha256)?.sha256
    const kind = group.members[0]?.mediaKind
    if (!hash || !kind) continue
    let added = 0
    for (const priorPath of cache.pathsForHash(hash)) {
      const key = priorPath.toLowerCase()
      if (scanPaths.has(key)) continue
      if (group.members.some((m) => m.path.toLowerCase() === key)) continue
      if (underRoots(priorPath, dumpFolders)) continue
      if (mediaKindFromPath(priorPath) !== kind) continue
      if (extensionKey(priorPath) !== extensionKey(group.members[0].path)) continue
      try {
        await access(priorPath)
      } catch {
        continue
      }
      const entry = cache.peek(priorPath)
      if (!entry?.sha256) continue
      if (entry.issue === 'dead-video') continue
      group.members.push(memberFromCache(entry))
      added++
    }
    if (added) {
      group.reason = group.reason.includes('earlier scan')
        ? group.reason
        : `${group.reason} · also in an earlier scan`
    }
  }

  const out = [...groups]
  for (const rec of records) {
    if (!rec.sha256 || rec.issue === 'dead-video') continue
    if (inExact.has(rec.path.toLowerCase())) continue
    const priors: CacheEntry[] = []
    for (const priorPath of cache.pathsForHash(rec.sha256)) {
      const key = priorPath.toLowerCase()
      if (scanPaths.has(key)) continue
      if (underRoots(priorPath, dumpFolders)) continue
      if (mediaKindFromPath(priorPath) !== rec.mediaKind) continue
      if (extensionKey(priorPath) !== extensionKey(rec.path)) continue
      try {
        await access(priorPath)
      } catch {
        continue
      }
      const entry = cache.peek(priorPath)
      if (!entry?.sha256 || entry.issue === 'dead-video') continue
      priors.push(entry)
    }
    if (!priors.length) continue
    priors.sort(
      (a, b) =>
        a.path.split(/[/\\]/).length - b.path.split(/[/\\]/).length || b.size - a.size
    )
    const keep = priors[0]
    out.push({
      id: `prior-${rec.sha256.slice(0, 12)}-${createHash('md5').update(rec.path).digest('hex').slice(0, 6)}`,
      confidence: 100,
      matchType: 'exact',
      reason: 'Same file as one from an earlier scan',
      members: [memberFromCache(keep), buildMember(rec, true, false)],
      wastedBytes: rec.size
    })
  }
  return rejectMixedMediaGroups(out)
}

function clusterExact(records: ImageRecord[]): DuplicateGroup[] {
  const byHash = new Map<string, ImageRecord[]>()
  for (const r of records) {
    if (!r.sha256) continue
    // Dead/fake videos are flagged separately - never pair with real photos
    if (r.issue === 'dead-video') continue
    const list = byHash.get(r.sha256) ?? []
    list.push(r)
    byHash.set(r.sha256, list)
  }

  const groups: DuplicateGroup[] = []
  for (const [hash, list] of byHash) {
    // Same bytes only count as duplicates when the extension family matches
    // (.jpg/.jpeg ok together; .mp4 vs .jpg never)
    const byExt = new Map<string, ImageRecord[]>()
    for (const r of list) {
      const key = `${r.mediaKind}|${extensionKey(r.path)}`
      const bucket = byExt.get(key) ?? []
      bucket.push(r)
      byExt.set(key, bucket)
    }
    for (const [key, extList] of byExt) {
      if (extList.length < 2) continue
      const kind = key.split('|')[0]
      const members = extList.map((r, i) => buildMember(r, i > 0, i === 0))
      groups.push({
        id: `exact-${kind}-${hash.slice(0, 12)}`,
        confidence: 100,
        matchType: 'exact',
        reason: kind === 'video' ? 'Same video file' : 'Same file',
        members,
        wastedBytes: wastedBytes(members)
      })
    }
  }
  return groups
}

/** Same filename + exact same size in different folders (typical subfolder copy). */
function clusterSameName(records: ImageRecord[], alreadyGrouped: Set<string>): DuplicateGroup[] {
  const byName = new Map<string, ImageRecord[]>()
  for (const r of records) {
    if (alreadyGrouped.has(r.path)) continue
    const key = r.name.toLowerCase()
    const list = byName.get(key) ?? []
    list.push(r)
    byName.set(key, list)
  }

  const groups: DuplicateGroup[] = []
  for (const [name, list] of byName) {
    if (list.length < 2) continue

    // Only match when byte size is identical - same name alone is not enough
    const bySize = new Map<number, ImageRecord[]>()
    for (const r of list) {
      const bucket = bySize.get(r.size) ?? []
      bucket.push(r)
      bySize.set(r.size, bucket)
    }

    for (const [size, sized] of bySize) {
      if (sized.length < 2) continue
      // Never pair a photo with a video on name/size alone
      if (new Set(sized.map((r) => r.mediaKind)).size > 1) continue
      const folders = new Set(sized.map((r) => r.folder.toLowerCase()))
      if (folders.size < 2) continue

      const hashes = sized.map((r) => r.sha256).filter(Boolean)
      const sameHash = hashes.length === sized.length && hashes.every((h) => h === hashes[0])

      const members = [...sized]
        .sort((a, b) => a.folder.split(/[/\\]/).length - b.folder.split(/[/\\]/).length)
        .map((r, i) => buildMember(r, i > 0, i === 0))

      groups.push({
        id: `name-${name}-${size}-${sized.length}`,
        confidence: sameHash ? 100 : 96,
        matchType: sameHash ? 'exact' : 'similar',
        reason: sameHash
          ? `Same name and file in different folders (“${name}”)`
          : `Same name and size in different folders (“${name}”)`,
        members,
        wastedBytes: wastedBytes(members)
      })
    }
  }
  return groups
}

function clusterBroken(records: ImageRecord[]): DuplicateGroup[] {
  const groups: DuplicateGroup[] = []

  // Only truly empty files - NOT “0×0 pixels” (HEIC often can’t be decoded by Sharp but still opens fine)
  const empty = records.filter((r) => r.size === 0)
  if (empty.length) {
    groups.push({
      id: `broken-empty-${empty.length}`,
      confidence: 100,
      matchType: 'exact',
      reason: empty.length === 1 ? 'Empty file (0 bytes)' : `${empty.length} empty files (0 bytes)`,
      members: empty.map((r) => buildMember(r, true, false)),
      wastedBytes: empty.reduce((s, r) => s + r.size, 0)
    })
  }

  // Corrupt videos or photos saved with a .mp4/.mov extension
  const deadVideos = records.filter((r) => r.issue === 'dead-video')
  for (const r of deadVideos) {
    groups.push({
      id: `dead-video-${createHash('md5').update(r.path).digest('hex').slice(0, 10)}`,
      confidence: 100,
      matchType: 'exact',
      reason: 'Unplayable video - corrupt file or a photo saved with a video extension',
      members: [buildMember(r, true, false)],
      wastedBytes: r.size
    })
  }

  return groups
}

function passesGeometry(
  a: ImageRecord,
  b: ImageRecord,
  options: ScanOptions
): boolean {
  if (options.sameResolution && (a.width !== b.width || a.height !== b.height)) return false
  if (options.sameAspectRatio && a.aspectBucket !== b.aspectBucket) return false
  return true
}

function clusterSimilar(records: ImageRecord[], options: ScanOptions): DuplicateGroup[] {
  // Videos are exact-hash only - skip perceptual matching
  records = records.filter((r) => r.mediaKind === 'image' && r.phash)
  // similarity 100 => distance 0 only; 90 => distance <= ~6; 70 => <= ~19
  const maxDistance = Math.round(((100 - options.similarity) / 100) * 64)
  const parent = new Map<string, string>()
  const rank = new Map<string, number>()

  const find = (x: string): string => {
    const p = parent.get(x) ?? x
    if (p !== x) {
      const root = find(p)
      parent.set(x, root)
      return root
    }
    return x
  }

  const union = (a: string, b: string): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    const rankA = rank.get(ra) ?? 0
    const rankB = rank.get(rb) ?? 0
    if (rankA < rankB) parent.set(ra, rb)
    else if (rankA > rankB) parent.set(rb, ra)
    else {
      parent.set(rb, ra)
      rank.set(ra, rankA + 1)
    }
  }

  for (const r of records) {
    parent.set(r.path, r.path)
    rank.set(r.path, 0)
  }

  const buckets = new Map<string, ImageRecord[]>()
  for (const r of records) {
    for (const variant of r.phashVariants.length ? r.phashVariants : [r.phash]) {
      const key = variant.slice(0, 3)
      const list = buckets.get(key) ?? []
      list.push(r)
      buckets.set(key, list)
    }
  }

  const edgeDist = new Map<string, number>()
  const edgeKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)

  for (const list of buckets.values()) {
    const slice = list.length > 500 ? list.slice(0, 500) : list
    for (let i = 0; i < slice.length; i++) {
      for (let j = i + 1; j < slice.length; j++) {
        const a = slice[i]
        const b = slice[j]
        if (a.path === b.path) continue
        if (a.sha256 && a.sha256 === b.sha256) continue
        if (!passesGeometry(a, b, options)) continue
        const dist = bestVariantDistance(a.phashVariants, b.phashVariants)
        if (dist <= maxDistance) {
          union(a.path, b.path)
          const key = edgeKey(a.path, b.path)
          const prev = edgeDist.get(key)
          if (prev === undefined || dist < prev) edgeDist.set(key, dist)
        }
      }
    }
  }

  const clusters = new Map<string, ImageRecord[]>()
  for (const r of records) {
    const root = find(r.path)
    const list = clusters.get(root) ?? []
    list.push(r)
    clusters.set(root, list)
  }

  const groups: DuplicateGroup[] = []
  for (const cluster of clusters.values()) {
    if (cluster.length < 2) continue

    let worst = 0
    for (let i = 0; i < cluster.length; i++) {
      for (let j = i + 1; j < cluster.length; j++) {
        const key = edgeKey(cluster[i].path, cluster[j].path)
        const known = edgeDist.get(key)
        const dist =
          known ?? bestVariantDistance(cluster[i].phashVariants, cluster[j].phashVariants)
        worst = Math.max(worst, dist)
      }
    }

    let conf = confidenceFromDistance(Math.min(worst, maxDistance || worst))
    const sameRes = cluster.every(
      (c) => c.width === cluster[0].width && c.height === cluster[0].height
    )
    const sizes = cluster.map((c) => c.size)
    const sizeSpread = (Math.max(...sizes) - Math.min(...sizes)) / Math.max(...sizes, 1)
    if (sameRes) conf = Math.min(99.9, conf + 3)
    if (sizeSpread < 0.05) conf = Math.min(99.9, conf + 2)

    const members = cluster
      .sort((a, b) => b.pixels - a.pixels || b.size - a.size)
      .map((r, i) => buildMember(r, i > 0, i === 0))

    groups.push({
      id: `sim-${createHash('md5')
        .update(cluster.map((c) => c.path).sort().join('|'))
        .digest('hex')
        .slice(0, 12)}`,
      confidence: Math.min(99.9, conf),
      matchType: 'similar',
      reason:
        worst === 0
          ? 'Looks identical'
          : 'Looks very similar',
      members,
      wastedBytes: wastedBytes(members)
    })
  }

  return groups
}

export async function runScan(
  options: ScanOptions,
  onProgress: ProgressCb,
  shouldAbort?: () => boolean
): Promise<ScanResult> {
  const started = Date.now()
  const cache = new FingerprintCache(app.getPath('userData'))

  // Resume floor: never report 0% after a matching checkpoint
  let resumeFloor = 0
  let resumeTotal = 0
  let resumeGroups = 0
  try {
    const { loadScanCheckpoint, foldersMatch } = await import('./scanCheckpoint')
    const cp = await loadScanCheckpoint()
    if (cp && foldersMatch(cp.folders, options.folders) && cp.filesChecked > 0) {
      resumeFloor = cp.filesChecked
      resumeTotal = cp.filesTotal
      resumeGroups = cp.groupsFound
    }
  } catch {
    /* no checkpoint */
  }
  const resuming = resumeFloor > 0

  const emitBoot = (message: string, filesFound = 0): void => {
    const total = Math.max(resumeTotal, filesFound, resumeFloor)
    onProgress({
      phase: 'enumerate',
      message,
      scanned: resuming ? resumeFloor : 0,
      total: resuming ? total : filesFound,
      groupsFound: resumeGroups,
      filesFound
    })
  }

  emitBoot(resuming ? 'Resuming - loading saved fingerprints…' : 'Loading saved fingerprints…')

  await cache.load((message) => {
    emitBoot(resuming ? `Resuming - ${message}` : message)
  })

  if (shouldAbort?.()) {
    await cache.compact()
    onProgress({
      phase: 'paused',
      message: 'Paused while loading cache. Hit Resume when ready.',
      scanned: resumeFloor,
      total: Math.max(resumeTotal, resumeFloor),
      groupsFound: resumeGroups,
      filesFound: resumeTotal
    })
    return {
      groups: [],
      paused: true,
      stats: {
        filesScanned: resumeFloor,
        groups: resumeGroups,
        duplicateFiles: 0,
        wastedBytes: 0,
        durationMs: Date.now() - started
      }
    }
  }

  emitBoot(resuming ? 'Resuming - finding photos and videos…' : 'Finding photos and videos…')

  const referenceFolders = uniqueRoots(options.referenceFolders ?? [])
  const dumpFolders = uniqueRoots(options.folders)
  const scanFolders = uniqueRoots([...dumpFolders, ...referenceFolders])
  const selectOpts = { referenceFolders, dumpFolders }

  const files = await enumerateMedia(scanFolders, (n) => {
    emitBoot(
      resuming
        ? `Resuming - listing files ${n.toLocaleString()}… (will skip already-fingerprinted)`
        : referenceFolders.length > 0
          ? `Found ${n.toLocaleString()} files (including library)…`
          : `Found ${n.toLocaleString()} files…`,
      n
    )
  })

  if (shouldAbort?.()) {
    await cache.compact()
    onProgress({
      phase: 'paused',
      message: 'Paused - progress saved. Scan again tomorrow; cached files will be fast.',
      scanned: resumeFloor,
      total: Math.max(files.length, resumeTotal, resumeFloor),
      groupsFound: resumeGroups,
      filesFound: files.length
    })
    return {
      groups: [],
      paused: true,
      stats: {
        filesScanned: resumeFloor,
        groups: resumeGroups,
        duplicateFiles: 0,
        wastedBytes: 0,
        durationMs: Date.now() - started
      }
    }
  }

  const concurrency = Math.max(2, Math.min(6, Math.max(1, cpus().length - 1)))
  const records: ImageRecord[] = []
  /** Progress ticks often; expensive recluster + cache flush far less often. */
  const PROGRESS_EVERY = 25
  const CLUSTER_EVERY = 2000
  const CACHE_FLUSH_EVERY = 2000
  let cacheHits = 0
  let cacheMisses = 0

  function acceptRecord(
    filePath: string,
    st: { size: number; mtimeMs: number; ctimeMs: number },
    kind: ReturnType<typeof mediaKindFromPath>,
    width: number,
    height: number,
    sha256: string,
    phash: string,
    phashVariants: string[],
    issue: ImageRecord['issue']
  ): ImageRecord | null {
    const isEmpty = st.size === 0
    if (
      kind === 'image' &&
      !isEmpty &&
      width > 0 &&
      height > 0 &&
      (width < options.minWidth || height < options.minHeight)
    ) {
      return null
    }
    if (isEmpty && !options.includeBroken) return null
    if (issue === 'dead-video' && !options.includeBroken) return null
    return {
      path: filePath,
      name: basename(filePath),
      folder: dirname(filePath),
      size: st.size,
      width,
      height,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      sha256,
      phash,
      phashVariants: phashVariants.length ? phashVariants : phash ? [phash] : [],
      aspectBucket: aspectBucket(width, height),
      pixels: width * height,
      mediaKind: kind,
      issue
    }
  }

  // --- Fast resume: pull every cache hit into records, only fingerprint the rest ---
  const pending: string[] = []
  onProgress({
    phase: 'hash',
    message: resuming
      ? `Resuming - applying ${resumeFloor.toLocaleString()} cached fingerprints…`
      : 'Checking cache…',
    scanned: resuming ? resumeFloor : 0,
    total: files.length,
    groupsFound: resumeGroups,
    filesFound: files.length
  })

  for (let i = 0; i < files.length; i++) {
    if (shouldAbort?.()) break
    const filePath = files[i]
    try {
      const st = await stat(filePath)
      const kind = mediaKindFromPath(filePath)
      const cached = cache.get(filePath, st.size, st.mtimeMs)
      if (cached) {
        cacheHits++
        const rec = acceptRecord(
          filePath,
          st,
          kind,
          cached.width,
          cached.height,
          cached.sha256,
          cached.phash,
          cached.phashVariants ?? [],
          cached.issue
        )
        if (rec) records.push(rec)
      } else {
        pending.push(filePath)
      }
    } catch {
      /* unreadable path - skip */
    }

    if (i % 200 === 0 || i === files.length - 1) {
      const examined = i + 1
      onProgress({
        phase: 'hash',
        message: pending.length
          ? `Resume hydrate ${examined.toLocaleString()} / ${files.length.toLocaleString()} · ${cacheHits.toLocaleString()} cached · ${pending.length.toLocaleString()} left to fingerprint`
          : `Loaded ${cacheHits.toLocaleString()} cached fingerprints…`,
        scanned: Math.max(resuming ? resumeFloor : 0, examined),
        total: files.length,
        groupsFound: resumeGroups,
        filesFound: files.length
      })
      if (i % 2000 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
  }

  if (shouldAbort?.()) {
    await cache.compact()
    // fall through to paused return below via empty pending + aborted flag
  }

  const hydratedFiles = files.length - pending.length
  let partialGroupsSeed: DuplicateGroup[] = []
  if (records.length && options.includeExact) {
    markVideosThatMatchImageHashes(records)
    const exact = clusterExact(records)
    const covered = new Set(exact.flatMap((g) => g.members.map((m) => m.path)))
    const named = options.includeSameName ? clusterSameName(records, covered) : []
    const broken = options.includeBroken ? clusterBroken(records) : []
    partialGroupsSeed = applyDefaultSelection(
      rejectMixedMediaGroups([...exact, ...named, ...broken]),
      selectOpts
    )
  }

  onProgress({
    phase: 'hash',
    message: pending.length
      ? `Continuing - ${hydratedFiles.toLocaleString()} done · ${pending.length.toLocaleString()} left to fingerprint`
      : `All ${hydratedFiles.toLocaleString()} files were cached - clustering…`,
    scanned: hydratedFiles,
    total: files.length,
    groupsFound: partialGroupsSeed.length || resumeGroups,
    filesFound: files.length,
    partialGroups: partialGroupsSeed.length ? partialGroupsSeed : undefined
  })

  const pool = await mapPool(
    pending,
    concurrency,
    async (filePath) => {
      try {
        const st = await stat(filePath)
        const kind = mediaKindFromPath(filePath)
        const cached = cache.get(filePath, st.size, st.mtimeMs)
        let width = cached?.width ?? 0
        let height = cached?.height ?? 0
        let sha256 = cached?.sha256 ?? ''
        let phash = cached?.phash ?? ''
        let phashVariants = cached?.phashVariants ?? []
        let issue: ImageRecord['issue'] = cached?.issue

        if (cached) {
          cacheHits++
        } else {
          cacheMisses++
          if (kind === 'video') {
            sha256 = await computeSha256(filePath)
            width = 0
            height = 0
            phash = ''
            phashVariants = []
            if (await isDeadOrFakeVideo(filePath, st.size)) {
              issue = 'dead-video'
            }
          } else if (st.size === 0) {
            sha256 = ''
            width = 0
            height = 0
            phash = ''
            phashVariants = []
          } else {
            try {
              const result = await computeImageFingerprints(filePath, {
                findRotated: options.findRotated,
                findFlipped: options.findFlipped
              })
              width = result.width
              height = result.height
              sha256 = result.sha256
              phash = result.phash
              phashVariants = result.phashVariants
            } catch {
              // Unreadable / corrupt - still track when includeBroken is on
              sha256 = await computeSha256(filePath).catch(() => '')
              width = 0
              height = 0
              phash = ''
              phashVariants = []
              issue = 'unreadable'
            }
          }
          cache.set({
            path: filePath,
            size: st.size,
            mtimeMs: st.mtimeMs,
            width,
            height,
            sha256,
            phash,
            phashVariants,
            issue,
            decoderV: 2
          })
        }

        // Re-sniff videos cached before dead-video detection existed
        if (kind === 'video' && !issue) {
          if (await isDeadOrFakeVideo(filePath, st.size)) {
            issue = 'dead-video'
            cache.set({
              path: filePath,
              size: st.size,
              mtimeMs: st.mtimeMs,
              width,
              height,
              sha256,
              phash,
              phashVariants,
              issue
            })
          }
        }

        const record = acceptRecord(
          filePath,
          st,
          kind,
          width,
          height,
          sha256,
          phash,
          phashVariants,
          issue
        )
        if (record) records.push(record)
        return record
      } catch {
        return null
      }
    },
    (done) => {
      const scanned = hydratedFiles + done
      const tick = done % PROGRESS_EVERY === 0 || done === pending.length
      if (!tick) return

      const doCluster = done % CLUSTER_EVERY === 0 || done === pending.length
      const doCache = done % CACHE_FLUSH_EVERY === 0 || done === pending.length

      let partialGroups: DuplicateGroup[] | undefined
      let groupsFound = 0
      if (doCluster && options.includeExact) {
        markVideosThatMatchImageHashes(records)
        const exact = clusterExact(records)
        const covered = new Set(exact.flatMap((g) => g.members.map((m) => m.path)))
        const named = options.includeSameName ? clusterSameName(records, covered) : []
        const broken = options.includeBroken ? clusterBroken(records) : []
        partialGroups = applyDefaultSelection(
          rejectMixedMediaGroups([...exact, ...named, ...broken]),
          selectOpts
        )
        groupsFound = partialGroups.length

        void import('./scanCheckpoint')
          .then(({ saveScanCheckpoint }) =>
            saveScanCheckpoint({
              updatedAt: new Date().toISOString(),
              folders: options.folders,
              filesTotal: files.length,
              filesChecked: scanned,
              groupsFound,
              groups: partialGroups ?? [],
              note: 'Auto-saved mid-scan. Resume anytime - cached fingerprints are kept.'
            })
          )
          .catch(() => undefined)

        // Full group list for UI restore (checkpoint preview may be capped)
        if (partialGroups?.length) {
          const duplicateFiles = partialGroups.reduce(
            (sum, g) => sum + Math.max(0, g.members.length - 1),
            0
          )
          const wastedBytes = partialGroups.reduce((sum, g) => sum + g.wastedBytes, 0)
          void import('./lastScanResults')
            .then(({ saveLastScanResults }) =>
              saveLastScanResults({
                updatedAt: new Date().toISOString(),
                folders: options.folders,
                status: 'paused',
                filesScanned: scanned,
                groupsFound,
                duplicateFiles,
                wastedBytes,
                groups: partialGroups
              })
            )
            .catch(() => undefined)
        }
      }

      if (doCache) {
        void cache.saveIncremental()
      }

      const cacheNote =
        cacheHits + cacheMisses > 0
          ? ` · ${cacheHits.toLocaleString()} cached / ${cacheMisses.toLocaleString()} new`
          : ''

      onProgress({
        phase: 'hash',
        message: groupsFound
          ? `Checking ${scanned.toLocaleString()} / ${files.length.toLocaleString()} · ${groupsFound.toLocaleString()} groups${cacheNote}`
          : `Checking ${scanned.toLocaleString()} / ${files.length.toLocaleString()}${cacheNote}`,
        scanned,
        total: files.length,
        groupsFound,
        filesFound: files.length,
        partialGroups
      })
    },
    shouldAbort
  )

  await cache.compact()

  const paused = pool.aborted || !!shouldAbort?.()

  markVideosThatMatchImageHashes(records)

  let exactGroups = options.includeExact ? clusterExact(records) : []
  if (options.matchPriorScans !== false && options.includeExact && exactGroups.length + records.length) {
    exactGroups = await matchPriorScanHistory(exactGroups, records, cache, dumpFolders)
  }
  exactGroups = options.includeExact ? applyDefaultSelection(exactGroups, selectOpts) : []
  const coveredExact = new Set(exactGroups.flatMap((g) => g.members.map((m) => m.path)))
  const nameGroups = options.includeSameName
    ? applyDefaultSelection(clusterSameName(records, coveredExact), selectOpts)
    : []
  const brokenGroups = options.includeBroken
    ? applyDefaultSelection(clusterBroken(records), selectOpts)
    : []

  let groups: DuplicateGroup[] = rejectMixedMediaGroups([
    ...exactGroups,
    ...nameGroups,
    ...brokenGroups
  ])

  if (paused) {
    applyDefaultSelection(groups, selectOpts)
    const duplicateFiles = groups.reduce((sum, g) => sum + Math.max(0, g.members.length - 1), 0)
    const wasted = groups.reduce((sum, g) => sum + g.wastedBytes, 0)
    try {
      const { saveScanCheckpoint } = await import('./scanCheckpoint')
      await saveScanCheckpoint({
        updatedAt: new Date().toISOString(),
        folders: options.folders,
        filesTotal: files.length,
        filesChecked: records.length,
        groupsFound: groups.length,
        groups,
        note: 'Paused - fingerprints saved. Scan again tomorrow to continue.'
      })
    } catch {
      /* non-fatal */
    }
    onProgress({
      phase: 'paused',
      message: `Paused at ${records.length.toLocaleString()} / ${files.length.toLocaleString()} - fingerprints saved. Close the app if you want. Tomorrow: Scan again on the same folders (cached files skip the slow work).`,
      scanned: records.length,
      total: files.length,
      groupsFound: groups.length,
      filesFound: files.length,
      partialGroups: groups
    })
    return {
      groups,
      paused: true,
      stats: {
        filesScanned: records.length,
        groups: groups.length,
        duplicateFiles,
        wastedBytes: wasted,
        durationMs: Date.now() - started
      }
    }
  }

  // Unlock the UI here - exact / same-name results are usable even if similar takes a while
  onProgress({
    phase: 'exact-ready',
    message: `Ready - ${groups.length.toLocaleString()} groups. You can review and delete now.`,
    scanned: records.length,
    total: files.length,
    groupsFound: groups.length,
    filesFound: files.length,
    partialGroups: groups
  })

  // Similar matching: always run when enabled (including 100% = identical look, different file bytes)
  const runSimilar = options.includeSimilar

  if (runSimilar) {
    onProgress({
      phase: 'cluster',
      message: 'Finding look-alike photos…',
      scanned: records.length,
      total: files.length,
      groupsFound: groups.length,
      filesFound: files.length,
      partialGroups: groups
    })

    const exactPaths = new Set(groups.flatMap((g) => g.members.map((m) => m.path)))
    const similar = clusterSimilar(records, options).filter((g) => {
      const hashes = new Set(g.members.map((m) => m.sha256))
      return !(hashes.size === 1 && g.members.length >= 2)
    })
    for (const g of similar) {
      const allExactCovered = g.members.every((m) => exactPaths.has(m.path))
      if (allExactCovered) continue
      groups.push(g)
    }
  }

  groups.sort((a, b) => b.confidence - a.confidence || b.wastedBytes - a.wastedBytes)
  applyDefaultSelection(groups, selectOpts)

  const duplicateFiles = groups.reduce((sum, g) => sum + Math.max(0, g.members.length - 1), 0)
  const wasted = groups.reduce((sum, g) => sum + g.wastedBytes, 0)

  const result: ScanResult = {
    groups,
    stats: {
      filesScanned: records.length,
      groups: groups.length,
      duplicateFiles,
      wastedBytes: wasted,
      durationMs: Date.now() - started
    }
  }

  onProgress({
    phase: 'done',
    message: `Done - ${groups.length.toLocaleString()} groups · ${duplicateFiles.toLocaleString()} extra copies · ${formatBytesSafe(wasted)} you could free`,
    scanned: records.length,
    total: files.length,
    groupsFound: groups.length,
    filesFound: files.length,
    partialGroups: groups
  })

  return result
}

function formatBytesSafe(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[i]}`
}
