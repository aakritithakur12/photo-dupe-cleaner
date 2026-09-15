import { copyFile, mkdir, readdir, rename, stat, unlink } from 'fs/promises'
import path from 'path'
import { app } from 'electron'
import { placeFolderParts, sanitizeFolderName, isMajorHub, nearestCity } from './geo'
import { readPhotoMeta, resolvePlace } from './location'
import { detectScreenshot, screenshotRelativeDir } from './screenshot'
import { CategoryCache, resolveCategory } from './categories'
import { alignRelativeDirToExisting, indexLibraryFolders, smartAlignToLibraryWithIndex } from './folderMerge'
import { assignCleanNames } from './naming'
import { FingerprintCache } from './cache'
import { MEDIA_EXTENSIONS, mediaKindFromPath } from '../shared/types'
import type {
  OrganizeApplyAudit,
  OrganizeAudit,
  OrganizeOptions,
  OrganizePlanItem,
  OrganizePlanResult,
  OrganizeProgress,
  OrganizeResult
} from '../shared/types'
import { saveOrganizeThought } from './planStore'

const ORGANIZE_BATCH = 5000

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
          if (results.length % 40 === 0) onFound(results.length)
        }
      }
    }
  }
  return results
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function dateParts(d: Date): { yyyy: string; mm: string; dd: string; monthName: string } {
  const monthName = d.toLocaleString('en-US', { month: 'long' })
  return {
    yyyy: String(d.getFullYear()),
    mm: pad(d.getMonth() + 1),
    dd: pad(d.getDate()),
    monthName
  }
}

async function readMeta(filePath: string): Promise<{
  takenAt: Date | null
  lat: number | null
  lon: number | null
  latRef: string | null
  lonRef: string | null
  software: string | null
}> {
  return readPhotoMeta(filePath)
}

function buildPlaceParts(
  depth: OrganizeOptions['placeDepth'],
  country: string | null,
  state: string | null,
  city: string | null
): string[] {
  if (depth === 'country') {
    return country ? [sanitizeFolderName(country)] : ['Unknown location']
  }
  if (depth === 'state') {
    const parts: string[] = []
    if (country) parts.push(sanitizeFolderName(country))
    if (state) parts.push(sanitizeFolderName(state))
    else if (city) parts.push(sanitizeFolderName(city))
    return parts.length ? parts : ['Unknown location']
  }
  return placeFolderParts(country, state, city)
}

/** True for United States / USA / US variants. */
export function isUnitedStates(country: string | null | undefined): boolean {
  if (!country) return false
  const n = country.trim().toLowerCase()
  return (
    n === 'united states' ||
    n === 'united states of america' ||
    n === 'usa' ||
    n === 'us' ||
    n === 'u.s.' ||
    n === 'u.s.a.'
  )
}

function yearToken(takenAt: Date | null): string {
  return takenAt ? String(takenAt.getFullYear()) : 'Unknown date'
}

/**
 * Recommended tree (fewer year-fragmented roots):
 * - US: `Oregon\Portland 2023` (nests under existing Oregon/NY as `NY\NYC 2026`)
 * - else: `France\Paris 2019` - country → city year (no admin / "Other places" wrappers)
 * - if library already has Europe/EU: `Europe\Portugal\Lisbon 2024`
 * - no place: `Unsorted\2023`
 */
function buildRegionYearPlaces(
  depth: OrganizeOptions['placeDepth'],
  takenAt: Date | null,
  city: string | null,
  state: string | null,
  country: string | null
): string {
  const year = yearToken(takenAt)
  const leaf = (name: string) =>
    year === 'Unknown date' ? sanitizeFolderName(name) : sanitizeFolderName(`${name} ${year}`)

  if (isUnitedStates(country)) {
    if (state) {
      const root = sanitizeFolderName(state)
      if (depth === 'city' && city) return path.join(root, leaf(city))
      return path.join(root, year)
    }
    const root = 'United States'
    if (depth === 'city' && city) return path.join(root, leaf(city))
    return path.join(root, year)
  }

  if (country) {
    const root = sanitizeFolderName(country)
    if (depth === 'country') return path.join(root, year)
    if (depth === 'city' && city) return path.join(root, leaf(city))
    if (depth === 'state' && state) return path.join(root, leaf(state))
    if (city) return path.join(root, leaf(city))
    return path.join(root, year)
  }

  return path.join('Unsorted', year)
}

function buildRelativeDir(
  options: OrganizeOptions,
  takenAt: Date | null,
  city: string | null,
  state: string | null,
  country: string | null
): string {
  const unknownDate = 'Unknown date'
  const placePath = path.join(...buildPlaceParts(options.placeDepth, country, state, city))

  const datePath = (d: Date): string => {
    const { yyyy, mm, dd, monthName } = dateParts(d)
    const dayFolder = `${yyyy}-${mm}-${dd}`
    const monthFolder = `${yyyy}-${mm} ${monthName}`
    if (options.dateGranularity === 'day') return path.join(yyyy, dayFolder)
    if (options.dateGranularity === 'month') return path.join(yyyy, monthFolder)
    return yyyy
  }

  if (options.pattern === 'region-year-places') {
    return buildRegionYearPlaces(options.placeDepth, takenAt, city, state, country)
  }

  if (!takenAt) {
    if (options.pattern === 'date') return unknownDate
    if (options.pattern === 'place') return placePath
    if (options.pattern === 'date-place') return path.join(unknownDate, placePath)
    return path.join(placePath, unknownDate)
  }

  switch (options.pattern) {
    case 'date':
      return datePath(takenAt)
    case 'place':
      return placePath
    case 'date-place':
      return path.join(datePath(takenAt), placePath)
    case 'place-date':
      return path.join(placePath, datePath(takenAt))
    default:
      return placePath
  }
}

/** Collapse non-hub towns into the nearest major hub; roll up categories that are too sparse. */
function simplifyPlan(
  items: OrganizePlanItem[],
  options: OrganizeOptions
): { items: OrganizePlanItem[]; rolledUpCities: number; rolledUpCategories: number } {
  let rolledUpCities = 0
  let rolledUpCategories = 0

  let next = items.map((item) => {
    if (item.isScreenshot || options.placeDepth !== 'city' || !item.city) return item
    // Already on a major / tourism hub - keep
    if (isMajorHub(item.city, item.country, item.state)) return item

    rolledUpCities++
    // Always move to the closest major hub when we have GPS
    if (item.lat != null && item.lon != null) {
      const hub = nearestCity(item.lat, item.lon, 200)
      if (hub) {
        const relativeDir = buildRelativeDir(
          options,
          item.takenAt ? new Date(item.takenAt) : null,
          hub.city,
          hub.state,
          hub.country
        )
        const withCat = item.category ? path.join(relativeDir, item.category) : relativeDir
        return {
          ...item,
          city: hub.city,
          state: hub.state,
          country: hub.country,
          relativeDir: withCat,
          reason: item.reason
            ? `${item.reason} · moved to nearest hub ${hub.city}`
            : `Moved to nearest hub ${hub.city}`
        }
      }
    }

    // No GPS - drop city, keep country/state
    const relativeDir = buildRelativeDir(
      options,
      item.takenAt ? new Date(item.takenAt) : null,
      null,
      item.state,
      item.country
    )
    const withCat = item.category ? path.join(relativeDir, item.category) : relativeDir
    return {
      ...item,
      city: null,
      relativeDir: withCat,
      reason: item.reason
        ? `${item.reason} · non-hub town rolled to state/country (no GPS)`
        : 'Non-hub town rolled to state/country (no GPS)'
    }
  })

  // Count categories under each parent path (without category segment)
  const catCounts = new Map<string, number>()
  for (const item of next) {
    if (item.isScreenshot || !item.category) continue
    const parent = item.relativeDir.endsWith(item.category)
      ? item.relativeDir.slice(0, -(item.category.length + 1))
      : item.relativeDir
    const key = `${parent}|${item.category}`
    catCounts.set(key, (catCounts.get(key) ?? 0) + 1)
  }

  next = next.map((item) => {
    if (item.isScreenshot || !item.category) return item
    const parent = item.relativeDir.endsWith(path.sep + item.category) ||
      item.relativeDir.endsWith('/' + item.category) ||
      item.relativeDir.endsWith('\\' + item.category)
      ? item.relativeDir.slice(0, -(item.category.length + 1))
      : item.relativeDir.replace(new RegExp(`[\\\\/]${escapeRegExp(item.category)}$`), '')
    const key = `${parent}|${item.category}`
    const count = catCounts.get(key) ?? 0
    if (count >= options.minPhotosForCategory) {
      // Ensure path still includes category
      const dir = item.relativeDir.includes(item.category)
        ? item.relativeDir
        : path.join(parent, item.category)
      return { ...item, relativeDir: dir }
    }
    rolledUpCategories++
    return {
      ...item,
      category: null,
      categorySource: undefined,
      categoryScore: undefined,
      relativeDir: parent,
      reason: item.reason
        ? `${item.reason} · category rolled up (<${options.minPhotosForCategory})`
        : `Category rolled up (<${options.minPhotosForCategory})`
    }
  })

  return { items: next, rolledUpCities, rolledUpCategories }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function uniqueDest(destPath: string): Promise<string> {
  try {
    await stat(destPath)
  } catch {
    return destPath
  }
  const ext = path.extname(destPath)
  const base = destPath.slice(0, destPath.length - ext.length)
  for (let i = 2; i < 10000; i++) {
    const candidate = `${base}_${i}${ext}`
    try {
      await stat(candidate)
    } catch {
      return candidate
    }
  }
  return `${base}_${Date.now()}${ext}`
}

async function moveOrCopy(src: string, dest: string, mode: 'copy' | 'move'): Promise<void> {
  await mkdir(path.dirname(dest), { recursive: true })
  if (mode === 'copy') {
    await copyFile(src, dest)
    return
  }
  try {
    await rename(src, dest)
  } catch {
    await copyFile(src, dest)
    await unlink(src)
  }
}

export async function buildOrganizePlan(
  options: OrganizeOptions,
  onProgress: (p: OrganizeProgress) => void
): Promise<OrganizePlanResult> {
  onProgress({
    phase: 'enumerate',
    message: 'Finding photos…',
    scanned: 0,
    total: 0,
    planned: 0
  })

  const files = await enumerateMedia(options.folders, (n) => {
    onProgress({
      phase: 'enumerate',
      message: `Found ${n.toLocaleString()} photos & videos…`,
      scanned: 0,
      total: 0,
      planned: 0
    })
  })

  let items: OrganizePlanItem[] = []
  const categoryCache = new CategoryCache(app.getPath('userData'))
  await categoryCache.load()
  let unreadable = 0
  const unreadablePaths: string[] = []

  const totalBatches = Math.max(1, Math.ceil(files.length / ORGANIZE_BATCH))
  const libraryIndex = await indexLibraryFolders(options.destination)

  for (let batch = 0; batch < totalBatches; batch++) {
    const start = batch * ORGANIZE_BATCH
    const end = Math.min(start + ORGANIZE_BATCH, files.length)

    onProgress({
      phase: 'analyze',
      message:
        files.length > ORGANIZE_BATCH
          ? `Filing batch ${batch + 1}/${totalBatches} · files ${(start + 1).toLocaleString()}-${end.toLocaleString()} of ${files.length.toLocaleString()} (merges into the same folders)`
          : options.useVisionCategories
            ? `Categorizing…`
            : `Reading dates & places…`,
      scanned: start,
      total: files.length,
      planned: items.length
    })

    for (let i = start; i < end; i++) {
      const filePath = files[i]
      const st = await stat(filePath).catch(() => null)
      if (!st) {
        unreadable++
        unreadablePaths.push(filePath)
        continue
      }

      const meta = await readMeta(filePath)
      let takenAt = meta.takenAt
      if (!takenAt && options.fallbackFileDate) {
        takenAt = new Date(st.mtimeMs)
      }

      const shot = detectScreenshot(filePath, { software: meta.software })
      // If not already flagged, check common phone-screenshot pixel sizes (cheap EXIF/sharp)
      let shotFinal = shot
      if (!shot.isScreenshot && options.separateScreenshots) {
        try {
          const sharp = (await import('sharp')).default
          const dim = await sharp(filePath, { failOn: 'none' }).metadata()
          if (dim.width && dim.height) {
            shotFinal = detectScreenshot(filePath, {
              software: meta.software,
              width: dim.width,
              height: dim.height
            })
          }
        } catch {
          /* ignore - keep path/name detection only */
        }
      }
      const place = resolvePlace(filePath, meta, options.locationMode)
      let city = place.city
      let state = place.state
      let country = place.country
      const lat = place.lat
      const lon = place.lon
      const distanceKm = place.distanceKm

      let relativeDir: string
      let reason = place.note
      let placeSource = place.placeSource
      let category: string | null = null
      let categoryScore: number | undefined
      let categorySource: 'keyword' | 'vision' | 'manual' | undefined

      if (options.separateScreenshots && shotFinal.isScreenshot) {
        relativeDir = screenshotRelativeDir(
          shotFinal.app,
          takenAt,
          options.dateGranularity,
          options.screenshotLayout
        )
        city = null
        state = null
        country = null
        placeSource = 'folder'
        reason = `${shotFinal.reason} → Review later`
      } else {
        relativeDir = buildRelativeDir(options, takenAt, city, state, country)
        const cat = await resolveCategory(
          filePath,
          st.size,
          st.mtimeMs,
          {
            senseCategories: options.senseCategories,
            useVision: options.useVisionCategories
          },
          categoryCache
        )
        if (cat) {
          category = cat.folder
          categoryScore = cat.score
          categorySource = cat.source
          relativeDir = path.join(relativeDir, cat.folder)
          reason = reason
            ? `${reason} · ${cat.source}: ${cat.folder}`
            : `${cat.source} category: ${cat.folder}`
        }
      }

      // Prefer nesting under folders you already have (e.g. existing NY → NYC 2026)
      const smart = smartAlignToLibraryWithIndex(libraryIndex, relativeDir, {
        city,
        state,
        country,
        year: yearToken(takenAt)
      })
      if (smart.reusedExisting) {
        relativeDir = smart.relativeDir
        reason = reason
          ? `${reason} · ${smart.reason ?? 'merged into existing folder'}`
          : smart.reason ?? 'Merged into existing folder'
      } else {
        const aligned = await alignRelativeDirToExisting(options.destination, relativeDir)
        relativeDir = aligned.relativeDir
        if (aligned.reusedExisting) {
          reason = reason ? `${reason} · merged into existing folder` : 'Merged into existing folder'
        }
      }

      const originalName = path.basename(filePath)
      const destPath = path.join(options.destination, relativeDir, originalName)

      items.push({
        sourcePath: filePath,
        destPath,
        relativeDir,
        fileName: originalName,
        originalFileName: originalName,
        takenAt: takenAt ? takenAt.toISOString() : null,
        city,
        state,
        country,
        lat,
        lon,
        distanceKm,
        size: st.size,
        skipped: path.normalize(filePath) === path.normalize(destPath),
        mediaKind: mediaKindFromPath(filePath),
        isScreenshot: shot.isScreenshot,
        screenshotApp: shot.isScreenshot ? shot.app : undefined,
        category,
        categoryScore,
        categorySource,
        placeSource,
        reason
      })

      if (i % 25 === 0 || i === end - 1) {
        onProgress({
          phase: 'analyze',
          message:
            files.length > ORGANIZE_BATCH
              ? `Batch ${batch + 1}/${totalBatches} · ${i + 1}/${files.length} filed`
              : options.useVisionCategories
                ? `Categorizing ${i + 1}/${files.length}`
                : `Reading dates & places ${i + 1}/${files.length}`,
          scanned: i + 1,
          total: files.length,
          planned: items.length
        })
      }
    }

    // Save “thought” after each 5k so overnight work isn’t lost and next batch merges in
    try {
      await saveOrganizeThought({
        updatedAt: new Date().toISOString(),
        destination: options.destination,
        folders: options.folders,
        pattern: options.pattern,
        placeDepth: options.placeDepth,
        plannedThrough: end,
        totalFiles: files.length,
        batchSize: ORGANIZE_BATCH,
        items
      })
    } catch {
      /* non-fatal */
    }

    // Let the UI breathe between batches
    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  await categoryCache.save()

  const simplified = simplifyPlan(items, options)
  items = simplified.items

  // Re-align + refresh dest paths after rollups
  const refreshed: OrganizePlanItem[] = []
  for (const item of items) {
    const aligned = await alignRelativeDirToExisting(options.destination, item.relativeDir)
    const relativeDir = aligned.relativeDir
    const fileName = item.fileName
    refreshed.push({
      ...item,
      relativeDir,
      destPath: path.join(options.destination, relativeDir, fileName),
      skipped: path.normalize(item.sourcePath) === path.normalize(path.join(options.destination, relativeDir, fileName)),
      reason:
        aligned.reusedExisting && item.reason && !item.reason.includes('merged')
          ? `${item.reason} · merged into existing folder`
          : item.reason
    })
  }
  items = refreshed

  let renamed = 0
  if (options.renameFiles) {
    items = assignCleanNames(items)
    renamed = items.filter((i) => !i.skipped && i.fileName !== i.originalFileName).length
  }

  const readable = items.length
  const alreadyAtDest = items.filter((i) => i.skipped).length
  const screenshots = items.filter((i) => i.isScreenshot).length
  const categorized = items.filter((i) => !!i.category).length
  const withPlace = items.filter((i) => !!i.country || !!i.city || !!i.state).length
  const withoutPlace = items.filter((i) => !i.isScreenshot && !i.country && !i.city && !i.state).length
  const folderCount = new Set(items.map((i) => i.relativeDir)).size
  const balanced = files.length === readable + unreadable && readable === items.length

  const messages: string[] = []
  messages.push(`Found ${files.length} media files in source folders.`)
  messages.push(`Readable: ${readable}. Unreadable/missing: ${unreadable}.`)
  if (unreadablePaths.length) {
    messages.push(
      `Unreadable examples: ${unreadablePaths.slice(0, 3).map((p) => path.basename(p)).join(', ')}`
    )
  }
  messages.push(`This plan creates ${folderCount} folders.`)
  if (folderCount > 40) {
    messages.push(
      `WARNING: ${folderCount} folders is a lot. Prefer Simple (Country/Year) or raise city/category minimums.`
    )
  }
  if (simplified.rolledUpCities) {
    messages.push(
      `Moved ${simplified.rolledUpCities} photos from non-hub towns into the nearest major hub.`
    )
  }
  if (simplified.rolledUpCategories) {
    messages.push(
      `Dropped ${simplified.rolledUpCategories} sparse category folders (min ${options.minPhotosForCategory}/category).`
    )
  }
  messages.push(
    `Plan rows: ${items.length} (already at destination: ${alreadyAtDest}, to write: ${items.length - alreadyAtDest}).`
  )
  if (options.renameFiles) messages.push(`Clean rename queued for ${renamed} files.`)
  messages.push(
    balanced
      ? 'Validation OK: found = readable + unreadable, and every readable file has a plan row.'
      : 'VALIDATION FAILED: counts do not reconcile - do not apply until this is fixed.'
  )

  const audit: OrganizeAudit = {
    found: files.length,
    readable,
    unreadable,
    planned: items.length,
    alreadyAtDest,
    screenshots,
    categorized,
    withPlace,
    withoutPlace,
    renamed,
    folderCount,
    rolledUpCities: simplified.rolledUpCities,
    rolledUpCategories: simplified.rolledUpCategories,
    balanced,
    messages
  }

  onProgress({
    phase: 'done',
    message: balanced
      ? `Validated · ${items.length} files · ${folderCount} folders`
      : `Plan count mismatch - check validation`,
    scanned: files.length,
    total: files.length,
    planned: items.length
  })

  return { items, audit }
}

export async function applyOrganizePlan(
  items: OrganizePlanItem[],
  mode: 'copy' | 'move',
  onProgress: (p: OrganizeProgress) => void
): Promise<OrganizeResult> {
  let moved = 0
  let copied = 0
  let skipped = 0
  let bytesSource = 0
  let bytesVerified = 0
  let sizeMismatches = 0
  let missingAfterWrite = 0
  const errors: { path: string; error: string }[] = []

  const actionable = items.filter((i) => !i.skipped)
  const fpCache = new FingerprintCache(app.getPath('userData'))
  await fpCache.load()

  for (let i = 0; i < actionable.length; i++) {
    const item = actionable[i]
    bytesSource += item.size
    try {
      const dest = await uniqueDest(item.destPath)
      await moveOrCopy(item.sourcePath, dest, mode)
      const destStat = await stat(dest).catch(() => null)
      if (!destStat) {
        missingAfterWrite++
        throw new Error('File missing after write')
      }
      bytesVerified += destStat.size
      if (destStat.size !== item.size) {
        sizeMismatches++
        throw new Error(
          `Size mismatch after write (source ${item.size} vs dest ${destStat.size})`
        )
      }
      // Remember destination fingerprint so a later Misc dump can match this file
      fpCache.rememberCopyOrMove(item.sourcePath, dest, destStat.size, destStat.mtimeMs)
      if (mode === 'copy') copied++
      else moved++
    } catch (error) {
      skipped++
      errors.push({
        path: item.sourcePath,
        error: error instanceof Error ? error.message : String(error)
      })
    }
    if (i % 5 === 0 || i === actionable.length - 1) {
      onProgress({
        phase: 'apply',
        message: `${mode === 'copy' ? 'Copying' : 'Moving'} ${i + 1}/${actionable.length}`,
        scanned: i + 1,
        total: actionable.length,
        planned: actionable.length
      })
    }
  }

  try {
    await fpCache.compact()
  } catch {
    /* non-fatal */
  }

  const succeeded = moved + copied
  const attempted = actionable.length
  const balanced =
    attempted === succeeded + skipped &&
    missingAfterWrite === 0 &&
    sizeMismatches === 0

  const messages = [
    `Attempted ${attempted}. Succeeded ${succeeded}. Failed ${skipped}.`,
    `Source bytes: ${bytesSource}. Verified dest bytes: ${bytesVerified}.`,
    sizeMismatches
      ? `Size mismatches: ${sizeMismatches}.`
      : 'All successful writes matched source file size.',
    missingAfterWrite
      ? `Missing after write: ${missingAfterWrite}.`
      : 'No missing files after write.',
    balanced
      ? 'Validation OK: attempted = succeeded + failed, sizes verified.'
      : 'VALIDATION WARNING: reconcile failed/succeeded counts before deleting sources.'
  ]

  const audit: OrganizeApplyAudit = {
    attempted,
    succeeded,
    failed: errors.length,
    skipped,
    bytesSource,
    bytesVerified,
    sizeMismatches,
    missingAfterWrite,
    balanced,
    messages
  }

  onProgress({
    phase: 'done',
    message: balanced ? 'Organize complete · validated' : 'Organize finished with validation warnings',
    scanned: actionable.length,
    total: actionable.length,
    planned: actionable.length
  })

  return { moved, copied, skipped, errors, audit }
}
