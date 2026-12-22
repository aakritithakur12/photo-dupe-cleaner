export const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
  '.webp',
  '.heic',
  '.heif',
  '.ico',
  '.jfif'
])

export const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.avi',
  '.mkv',
  '.webm',
  '.3gp',
  '.mpg',
  '.mpeg',
  '.wmv',
  '.mts',
  '.m2ts'
])

export const MEDIA_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS])

export type MediaKind = 'image' | 'video'

export function mediaKindFromPath(filePath: string): MediaKind {
  const ext = filePath.includes('.') ? filePath.slice(filePath.lastIndexOf('.')).toLowerCase() : ''
  return VIDEO_EXTENSIONS.has(ext) ? 'video' : 'image'
}

/** Normalized extension for duplicate matching (.jpeg → .jpg, etc.). */
export function extensionKey(filePath: string): string {
  const raw = filePath.includes('.') ? filePath.slice(filePath.lastIndexOf('.')).toLowerCase() : ''
  if (raw === '.jpeg' || raw === '.jfif') return '.jpg'
  if (raw === '.tiff') return '.tif'
  if (raw === '.heif') return '.heic'
  return raw
}

export function isMediaPath(filePath: string): boolean {
  const ext = filePath.includes('.') ? filePath.slice(filePath.lastIndexOf('.')).toLowerCase() : ''
  return MEDIA_EXTENSIONS.has(ext)
}

export type MatchMode = 'exact' | 'similar'

export interface ScanOptions {
  folders: string[]
  /**
   * Extra roots to fingerprint for matching only (e.g. an already-organized library).
   * Prefer keeping files under these paths when they collide with `folders`.
   */
  referenceFolders?: string[]
  /**
   * Match against fingerprints from earlier scans.
   * Flags files in the current folders that were already seen elsewhere.
   */
  matchPriorScans?: boolean
  similarity: number // 0-100, higher = stricter for similar mode
  findRotated: boolean
  findFlipped: boolean
  sameResolution: boolean
  sameAspectRatio: boolean
  minWidth: number
  minHeight: number
  includeExact: boolean
  includeSimilar: boolean
  /** Same filename + exact same size in different folders (classic subfolder copy) */
  includeSameName: boolean
  /** Empty files + dead/fake videos (corrupt or photo saved as .mp4). */
  includeBroken: boolean
}

export interface ImageRecord {
  path: string
  name: string
  folder: string
  size: number
  width: number
  height: number
  mtimeMs: number
  ctimeMs: number
  sha256: string
  phash: string
  phashVariants: string[]
  aspectBucket: string
  pixels: number
  mediaKind: MediaKind
  /** e.g. dead-video - corrupt / photo saved with a video extension */
  issue?: 'dead-video' | 'unreadable'
}

export interface DuplicateMember {
  path: string
  name: string
  folder: string
  size: number
  width: number
  height: number
  mtimeMs: number
  ctimeMs: number
  sha256: string
  selected: boolean
  isKeep: boolean
  mediaKind: MediaKind
}

export interface DuplicateGroup {
  id: string
  confidence: number
  matchType: 'exact' | 'similar'
  reason: string
  members: DuplicateMember[]
  wastedBytes: number
}

export interface ScanProgress {
  phase: 'enumerate' | 'hash' | 'cluster' | 'exact-ready' | 'done' | 'paused' | 'error'
  message: string
  scanned: number
  total: number
  groupsFound: number
  filesFound: number
  /** Exact groups discovered so far (streamed during fingerprinting) */
  partialGroups?: DuplicateGroup[]
}

export interface ScanResult {
  groups: DuplicateGroup[]
  paused?: boolean
  stats: {
    filesScanned: number
    groups: number
    duplicateFiles: number
    wastedBytes: number
    durationMs: number
  }
}

export interface DeleteProgress {
  done: number
  total: number
  deleted: number
  failed: number
  lastPath?: string
  /** Path successfully moved to Recycle Bin (for live UI removal) */
  lastDeleted?: string
}

export interface CacheEntry {
  path: string
  size: number
  mtimeMs: number
  width: number
  height: number
  sha256: string
  phash: string
  phashVariants: string[]
  issue?: 'dead-video' | 'unreadable'
  /** Which photo decoders were available when this was made (see DECODER_VERSION) */
  decoderV?: number
}

export type SelectionRule =
  | 'keep-largest-file'
  | 'keep-highest-res'
  | 'keep-newest'
  | 'keep-oldest'
  | 'keep-shortest-path'
  | 'select-all-but-first'
  /** Prefer originals; mark Windows-style "name (2).jpg" / " - Copy" clones for delete */
  | 'delete-copy-suffixes'

/**
 * region-year-places (recommended):
 *   US → `Oregon 2023\Portland`
 *   else → `France 2019\Île-de-France\Paris`
 * No nested year-only folders.
 */
export type OrganizePattern =
  | 'region-year-places'
  | 'date'
  | 'place'
  | 'date-place'
  | 'place-date'
export type DateGranularity = 'year' | 'month' | 'day'
export type LocationSourceMode = 'auto' | 'gps' | 'folder'
/** How deep place folders go - city creates the most folders */
export type PlaceDepth = 'country' | 'state' | 'city'
export type ScreenshotLayout = 'year' | 'app-year'

export interface OrganizeOptions {
  folders: string[]
  destination: string
  pattern: OrganizePattern
  dateGranularity: DateGranularity
  fallbackFileDate: boolean
  mode: 'copy' | 'move'
  /** auto = GPS with East/West fix + folder fallback when GPS conflicts */
  locationMode: LocationSourceMode
  /** Put screenshots under Screenshots/… instead of place folders */
  separateScreenshots: boolean
  /** Screenshots\Year vs Screenshots\App\Year */
  screenshotLayout: ScreenshotLayout
  /** Country only vs Country/State vs Country/State/City */
  placeDepth: PlaceDepth
  /** @deprecated Non-hub towns always snap to nearest hub; kept for API compat */
  minPhotosForCity: number
  /** Categories with fewer photos are omitted */
  minPhotosForCategory: number
  /** Add scene category subfolders (Coffee, Food, Beach, …) */
  senseCategories: boolean
  /** Use on-device vision (CLIP) when filename/path doesn’t hint a category */
  useVisionCategories: boolean
  /** Rename files to clean dated names on organize */
  renameFiles: boolean
}

export interface OrganizePlanItem {
  sourcePath: string
  destPath: string
  relativeDir: string
  fileName: string
  /** Original name before clean rename */
  originalFileName?: string
  takenAt: string | null
  city: string | null
  state: string | null
  country: string | null
  lat: number | null
  lon: number | null
  distanceKm: number | null
  size: number
  skipped: boolean
  mediaKind?: MediaKind
  isScreenshot?: boolean
  screenshotApp?: string
  category?: string | null
  categoryScore?: number
  categorySource?: 'keyword' | 'vision' | 'manual'
  placeSource?: 'gps' | 'gps-fixed' | 'folder' | 'manual' | 'none'
  reason?: string
}

export interface OrganizeAudit {
  found: number
  readable: number
  unreadable: number
  planned: number
  alreadyAtDest: number
  screenshots: number
  categorized: number
  withPlace: number
  withoutPlace: number
  renamed: number
  folderCount: number
  rolledUpCities: number
  rolledUpCategories: number
  balanced: boolean
  messages: string[]
}

export interface OrganizePlanResult {
  items: OrganizePlanItem[]
  audit: OrganizeAudit
}

export interface OrganizeProgress {
  phase: 'enumerate' | 'analyze' | 'apply' | 'done' | 'error'
  message: string
  scanned: number
  total: number
  planned: number
}

export interface OrganizeApplyAudit {
  attempted: number
  succeeded: number
  failed: number
  skipped: number
  bytesSource: number
  bytesVerified: number
  sizeMismatches: number
  missingAfterWrite: number
  balanced: boolean
  messages: string[]
}

export interface OrganizeResult {
  moved: number
  copied: number
  skipped: number
  errors: { path: string; error: string }[]
  audit: OrganizeApplyAudit
}

/** Space / clutter cleanup (not duplicates) */
export interface CleanupOptions {
  folders: string[]
  /** Videos this short or shorter are candidates (default 2.5s) */
  shortVideoMaxSec?: number
  /** How many largest files to list (default 150) */
  topLargest?: number
}

export interface CleanupCandidate {
  path: string
  name: string
  folder: string
  size: number
  mtimeMs: number
  mediaKind: MediaKind
  durationSec: number | null
  selected: boolean
  reason: string
}

export interface CleanupProgress {
  phase: 'enumerate' | 'analyze' | 'done' | 'error'
  message: string
  scanned: number
  total: number
}

export interface CleanupResult {
  largest: CleanupCandidate[]
  shortVideos: CleanupCandidate[]
  empty: CleanupCandidate[]
  stats: {
    filesChecked: number
    largestCount: number
    shortCount: number
    emptyCount: number
    bytesLargest: number
    bytesShort: number
  }
}

/** Search photos by what's in them (on-device CLIP) */
export interface PhotoSearchOptions {
  folders: string[]
  /** What to look for. Commas mean "any of these", e.g. "apples, flowers". */
  query: string
  /** Re-list the folders even if they were listed recently. */
  refresh?: boolean
  /** Set by the UI; echoed on progress/results so stale events can be ignored. */
  runId?: string
  /** "More like this": find photos that look like this one instead of using words. */
  likePath?: string
}

export interface PhotoSearchHit {
  path: string
  fileName: string
  size: number
  /** Raw image-text similarity (cosine). Higher is a closer match. */
  score: number
  /** Which search term matched best (relevant when the query has commas). */
  term: string
  /** File modified time (the date taken is looked up separately). */
  mtimeMs: number
}

export interface PhotoSearchResult {
  query: string
  /** 'image' for "More like this" searches (scores run higher than for words). */
  kind?: 'text' | 'image'
  likePath?: string
  terms: string[]
  hits: PhotoSearchHit[]
  /** Photos checked so far (all of them once fingerprinting is finished) */
  photosSearched: number
  /** Photos found in these folders */
  totalPhotos: number
  /** Photos that could not be read (corrupt, unsupported) */
  unreadable: number
  /** Photos fingerprinted for the first time during this search */
  newlyIndexed: number
  cancelled: boolean
  durationMs: number
  runId?: string
}

/** Sent when a search ends, whichever window started it. */
export interface PhotoSearchDone {
  runId?: string
  result?: PhotoSearchResult
  error?: string
}

export interface PhotoSearchStatus {
  running: boolean
  options?: PhotoSearchOptions
}

export interface PhotoSearchProgress {
  phase: 'model' | 'listing' | 'indexing' | 'searching'
  done: number
  total: number
  message: string
}

export interface PhotoSearchCopyOptions {
  paths: string[]
  destination: string
  folderName: string
  /** 'move' takes the photos out of where they were. Default 'copy'. */
  mode?: 'copy' | 'move'
  /** Shown in History, e.g. "People: Sam" (default "Search: <folder name>") */
  note?: string
}

export interface PhotoSearchCopyResult {
  folder: string
  copied: number
  /** Same file was already in the folder (copied by an earlier search) */
  alreadyThere: number
  mode?: 'copy' | 'move'
  /** Photos that are no longer where they were (moved) */
  moved?: string[]
  failed: { path: string; error: string }[]
}

/* ---------- People (faces) ---------- */

/** x, y, width, height as fractions (0-1) of the photo, the right way up */
export type FaceBox = [number, number, number, number]

export interface FaceScanOptions {
  folders: string[]
  refresh?: boolean
  runId?: string
}

export interface PersonSummary {
  id: number
  name?: string
  photoCount: number
  /** Best face to show for this person */
  cover: { path: string; box: FaceBox }
  latestMs: number
}

export interface PersonPhoto {
  path: string
  fileName: string
  size: number
  mtimeMs: number
  box: FaceBox
  /** This person's face(s) in the photo - used for "Not this person" */
  faceKeys: string[]
}

export interface FaceScanResult {
  people: PersonSummary[]
  photosScanned: number
  totalPhotos: number
  facesFound: number
  unreadable: number
  newlyScanned: number
  cancelled: boolean
  durationMs: number
  runId?: string
}

export interface FaceScanDone {
  runId?: string
  result?: FaceScanResult
  error?: string
}

export interface FaceScanStatus {
  running: boolean
  options?: FaceScanOptions
}

/** Self-update (git checkouts only) */
export interface UpdateCheckResult {
  status: 'available' | 'ready' | 'up-to-date' | 'unsupported' | 'error'
  behind: number
  branch?: string
  /** Short descriptions of what's new (latest first) */
  changes?: string[]
  message: string
}

export interface UpdateInstallResult {
  ok: boolean
  changed?: boolean
  message: string
}

/** Persisted cleanup / scan / organize history for the Activity dashboard */
export type ActivityEvent =
  | {
      id: string
      at: string
      kind: 'scan'
      folders: string[]
      filesScanned: number
      groupsFound: number
      duplicateFiles: number
      reclaimableBytes: number
      durationMs: number
      note?: string
    }
  | {
      id: string
      at: string
      kind: 'trash'
      attempted: number
      succeeded: number
      failed: number
      bytes: number
      groupsRemaining: number
      duplicateFilesRemaining: number
      reclaimableBytesRemaining: number
      note?: string
    }
  | {
      id: string
      at: string
      kind: 'organize'
      mode: 'copy' | 'move'
      attempted: number
      succeeded: number
      failed: number
      destination: string
      note?: string
    }

export interface ActivitySummary {
  scans: number
  filesScanned: number
  groupsFound: number
  trashAttempted: number
  trashSucceeded: number
  trashFailed: number
  bytesReclaimed: number
  organizeSucceeded: number
  organizeFailed: number
  eventCount: number
}

/** New event payload - id/at assigned when saved */
export type ActivityInput = ActivityEvent extends infer E
  ? E extends ActivityEvent
    ? Omit<E, 'id' | 'at'> & { id?: string; at?: string }
    : never
  : never
