import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerSaveBlocker,
  protocol,
  shell
} from 'electron'
import { execFile } from 'child_process'
import { access } from 'fs/promises'
import { constants as fsConstants } from 'fs'
import { join, normalize } from 'path'
import sharp from 'sharp'
import { runScan } from './scanner'
import { applyOrganizePlan, buildOrganizePlan } from './organizer'
import { runCleanupScan } from './cleanupScan'
import { appendActivity, clearActivity, listActivity, fileSizeSafe, patchLatestTrash } from './activity'
import { makePreviewJpeg, makeThumbnailJpeg } from './thumbnails'
import {
  copyMatchesToFolder,
  loadCreatedFolders,
  rememberCreatedFolder,
  searchPhotos,
  SearchIndex,
  clearSavedListings,
  readTakenDates,
  getPhotoListing
} from './photoSearch'
import {
  FaceIndex,
  PeopleStore,
  faceDescOf,
  makeFaceCrop,
  personPhotos,
  scanFaces,
  summarizePeople,
  type FaceDetector
} from './faces'
import { FACE_MODEL_ID } from './faceModel'
import { startFaceWorker } from './faceClient'
import faceWorkerPath from './faceWorker?modulePath'
import { loadClipEmbedder } from './clipEmbedder'
import {
  checkForUpdates,
  detectUpdateContext,
  installUpdate,
  requestRestart,
  updateStaged
} from './updater'
import type {
  ActivityInput,
  FaceBox,
  FaceScanOptions,
  FaceScanResult,
  CleanupOptions,
  PhotoSearchCopyOptions,
  PhotoSearchOptions,
  PhotoSearchResult,
  OrganizeOptions,
  OrganizePlanItem,
  ScanOptions
} from '../shared/types'

async function assertReadable(filePath: string): Promise<string> {
  const normalized = normalize(filePath)
  await access(normalized, fsConstants.R_OK)
  return normalized
}

function revealInExplorer(filePath: string): void {
  if (process.platform === 'win32') {
    // explorer requires "/select,C:\path\file.jpg" as a single argument
    execFile('explorer.exe', [`/select,${filePath}`], () => undefined)
    return
  }
  shell.showItemInFolder(filePath)
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-image',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true
    }
  }
])

let mainWindow: BrowserWindow | null = null
let scanAbort = false
/** Synchronous lock - claimed before any await so overlapping IPC cannot race. */
let scanRunning = false

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: 'Photo Dupe Cleaner',
    backgroundColor: '#eef1f5',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  protocol.handle('local-image', async (request) => {
    try {
      const url = new URL(request.url)
      const raw = url.searchParams.get('p')
      if (!raw) return new Response('Missing path', { status: 400 })
      const filePath = await assertReadable(decodeURIComponent(raw))
      const data = await makeThumbnailJpeg(filePath, { width: 960, height: 960, focus: 'contain' })
      if (data) {
        return new Response(new Uint8Array(data), {
          headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }
        })
      }
      // Fallback: serve original bytes for formats Chromium can show (jpg/png/…)
      const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
      const types: Record<string, string> = {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        gif: 'image/gif',
        webp: 'image/webp',
        bmp: 'image/bmp'
      }
      const mime = types[ext]
      if (!mime) return new Response('Not found', { status: 404 })
      const { readFile } = await import('fs/promises')
      const file = await readFile(filePath)
      return new Response(new Uint8Array(file), {
        headers: { 'Content-Type': mime, 'Cache-Control': 'no-store' }
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })

  buildMenu()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

/** Default menus plus Help → Check for updates. */
function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'Check for updates…',
          click: () => mainWindow?.webContents.send('menu-check-updates')
        }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

const updateContext = detectUpdateContext(app.getAppPath())

ipcMain.handle('check-for-updates', async () => {
  const ctx = await updateContext
  if (updateStaged(ctx)) {
    return { status: 'ready', behind: 1, message: 'Update ready - restart to use it.' }
  }
  return checkForUpdates(ctx)
})
ipcMain.handle('install-update', async () => installUpdate(await updateContext))
ipcMain.handle('quit-app', () => {
  setTimeout(() => app.quit(), 150)
  return { ok: true }
})
/** Close and come straight back (the launcher applies a downloaded update first). */
ipcMain.handle('restart-app', async () => {
  const ok = await requestRestart(await updateContext)
  if (!ok) app.relaunch()
  setTimeout(() => app.quit(), 150)
  return { ok: true }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

ipcMain.handle('select-folders', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose folders',
    properties: ['openDirectory', 'multiSelections']
  })
  return result.canceled ? [] : result.filePaths
})

ipcMain.handle('select-destination', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose where to save organized photos',
    properties: ['openDirectory', 'createDirectory']
  })
  return result.canceled ? null : result.filePaths[0] ?? null
})

ipcMain.handle('select-search-destination', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose where to create the new folder',
    properties: ['openDirectory', 'createDirectory']
  })
  return result.canceled ? null : result.filePaths[0] ?? null
})

/* ---------- Photo search ---------- */

let searchIndex: SearchIndex | null = null
let searchCancel = false
let currentSearch: { options: PhotoSearchOptions; promise: Promise<PhotoSearchResult> } | null =
  null

async function runPhotoSearch(options: PhotoSearchOptions): Promise<PhotoSearchResult> {
  const dir = join(app.getPath('userData'), 'photo-search')
  const skipDirs = await loadCreatedFolders(dir)
  return searchPhotos(options, {
    skipDirs,
    getEmbedder: loadClipEmbedder,
    getIndex: async (embedder) => {
      if (!searchIndex) {
        searchIndex = new SearchIndex(dir, embedder.modelId, embedder.dim)
        await searchIndex.load()
      }
      return searchIndex
    },
    listingDir: dir,
    onProgress: (p) => mainWindow?.webContents.send('search-progress', p),
    onPartial: (r) => mainWindow?.webContents.send('search-partial', r),
    isCancelled: () => searchCancel
  })
}

ipcMain.handle('search-photos', async (_event, options: PhotoSearchOptions) => {
  // A newer request replaces a running one (e.g. the window reloaded mid-search)
  if (currentSearch) {
    searchCancel = true
    await currentSearch.promise.catch(() => undefined)
  }
  searchCancel = false
  // Keep the computer from going to sleep while photos are being checked
  const blocker = powerSaveBlocker.start('prevent-app-suspension')
  const promise = runPhotoSearch(options)
  currentSearch = { options, promise }
  try {
    const result = await promise
    mainWindow?.webContents.send('search-done', { runId: options.runId, result })
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    mainWindow?.webContents.send('search-done', { runId: options.runId, error: message })
    throw error
  } finally {
    if (powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker)
    if (currentSearch?.promise === promise) {
      currentSearch = null
      searchCancel = false
    }
  }
})

ipcMain.handle('search-status', () => ({
  running: !!currentSearch,
  options: currentSearch?.options
}))

ipcMain.handle('cancel-search', () => {
  if (currentSearch) searchCancel = true
  return { ok: !!currentSearch }
})

ipcMain.handle('copy-search-matches', async (_event, options: PhotoSearchCopyOptions) => {
  const moving = options.mode === 'move'
  const result = await copyMatchesToFolder(options, (done, total) => {
    mainWindow?.webContents.send('search-progress', {
      phase: 'searching',
      done,
      total,
      message: `${moving ? 'Moving' : 'Copying'} ${done.toLocaleString()} of ${total.toLocaleString()}…`
    })
  })
  const searchDir = join(app.getPath('userData'), 'photo-search')
  await rememberCreatedFolder(searchDir, result.folder).catch(() => undefined)
  if (moving && result.copied) await clearSavedListings(searchDir)
  await appendActivity({
    kind: 'organize',
    mode: moving ? 'move' : 'copy',
    attempted: options.paths.length,
    succeeded: result.copied,
    failed: result.failed.length,
    destination: result.folder,
    note: options.note ?? `Search: ${options.folderName}`
  })
  mainWindow?.webContents.send('activity-updated')
  return result
})

/* ---------- People (faces) ---------- */

const facesDir = (): string => join(app.getPath('userData'), 'faces')
let faceIndex: FaceIndex | null = null
let peopleStore: PeopleStore | null = null
let faceDetector: Promise<FaceDetector> | null = null
let faceCancel = false
let currentFaceScan: { options: FaceScanOptions; promise: Promise<FaceScanResult> } | null = null

async function getFaceIndex(): Promise<FaceIndex> {
  if (!faceIndex) {
    faceIndex = new FaceIndex(facesDir(), FACE_MODEL_ID)
    await faceIndex.load()
  }
  return faceIndex
}

async function getPeopleStore(): Promise<PeopleStore> {
  if (!peopleStore) {
    peopleStore = new PeopleStore(facesDir(), FACE_MODEL_ID)
    await peopleStore.load()
  }
  return peopleStore
}

function getFaceDetector(): Promise<FaceDetector> {
  if (!faceDetector) {
    faceDetector = startFaceWorker(faceWorkerPath).catch((error) => {
      faceDetector = null
      throw error
    })
  }
  return faceDetector
}

async function listingFor(folders: string[]) {
  const searchDir = join(app.getPath('userData'), 'photo-search')
  return getPhotoListing(
    { folders },
    {
      onProgress: (p) => mainWindow?.webContents.send('faces-progress', p),
      isCancelled: () => false,
      listingDir: searchDir,
      skipDirs: await loadCreatedFolders(searchDir)
    }
  )
}

ipcMain.handle('scan-faces', async (_event, options: FaceScanOptions) => {
  if (currentFaceScan) {
    faceCancel = true
    await currentFaceScan.promise.catch(() => undefined)
  }
  faceCancel = false
  const blocker = powerSaveBlocker.start('prevent-app-suspension')
  const searchDir = join(app.getPath('userData'), 'photo-search')
  const promise = (async () =>
    scanFaces(options, {
      getDetector: getFaceDetector,
      getIndex: getFaceIndex,
      getPeople: getPeopleStore,
      listingDir: searchDir,
      skipDirs: await loadCreatedFolders(searchDir),
      onProgress: (p) => mainWindow?.webContents.send('faces-progress', p),
      onPartial: (r) => mainWindow?.webContents.send('faces-partial', r),
      isCancelled: () => faceCancel
    }))()
  currentFaceScan = { options, promise }
  try {
    const result = await promise
    mainWindow?.webContents.send('faces-done', { runId: options.runId, result })
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    mainWindow?.webContents.send('faces-done', { runId: options.runId, error: message })
    throw error
  } finally {
    if (powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker)
    if (currentFaceScan?.promise === promise) {
      currentFaceScan = null
      faceCancel = false
    }
  }
})

ipcMain.handle('faces-status', () => ({ running: !!currentFaceScan, options: currentFaceScan?.options }))

ipcMain.handle('cancel-faces', () => {
  if (currentFaceScan) faceCancel = true
  return { ok: !!currentFaceScan }
})

ipcMain.handle('people-list', async (_event, folders: string[]) => {
  if (!folders?.length) return []
  const [photos, index, people] = await Promise.all([listingFor(folders), getFaceIndex(), getPeopleStore()])
  return summarizePeople(photos, index, people)
})

ipcMain.handle('person-photos', async (_event, id: number, folders: string[]) => {
  const [photos, index, people] = await Promise.all([listingFor(folders), getFaceIndex(), getPeopleStore()])
  return personPhotos(id, photos, index, people)
})

ipcMain.handle('person-rename', async (_event, id: number, name: string) => {
  const people = await getPeopleStore()
  people.rename(id, String(name ?? ''))
  await people.save()
  return { ok: true }
})

ipcMain.handle('person-hide', async (_event, id: number, hidden = true) => {
  const people = await getPeopleStore()
  people.setHidden(id, !!hidden)
  await people.save()
  return { ok: true }
})

ipcMain.handle('people-merge', async (_event, ids: number[]) => {
  const [index, people] = await Promise.all([getFaceIndex(), getPeopleStore()])
  const id = people.merge(ids, faceDescOf(index))
  await people.save()
  return { id }
})

ipcMain.handle('person-reject', async (_event, id: number, keys: string[]) => {
  const [index, people] = await Promise.all([getFaceIndex(), getPeopleStore()])
  people.reject(id, keys, faceDescOf(index))
  await people.save()
  return { ok: true }
})

const faceCropCache = new Map<string, string>()
ipcMain.handle('face-crop', async (_event, filePath: string, box: FaceBox) => {
  const key = `${filePath}|${box.join(',')}`
  const hit = faceCropCache.get(key)
  if (hit) return hit
  try {
    const normalized = await assertReadable(filePath)
    const data = await makeFaceCrop(normalized, box)
    if (!data) return null
    const url = `data:image/jpeg;base64,${data.toString('base64')}`
    if (faceCropCache.size > 2000) faceCropCache.clear()
    faceCropCache.set(key, url)
    return url
  } catch {
    return null
  }
})

ipcMain.handle('photo-dates', async (_event, paths: string[]) =>
  readTakenDates(Array.isArray(paths) ? paths.slice(0, 2000) : [])
)

ipcMain.handle('open-folder', async (_event, folderPath: string) => {
  const normalized = await assertReadable(folderPath)
  const error = await shell.openPath(normalized)
  if (error) throw new Error(error)
  return { ok: true }
})

ipcMain.handle('build-organize-plan', async (_event, options: OrganizeOptions) => {
  if (scanRunning) {
    throw new Error('Wait for the duplicate scan to finish before planning folders.')
  }
  return buildOrganizePlan(options, (progress) => {
    mainWindow?.webContents.send('organize-progress', progress)
  })
})

ipcMain.handle(
  'apply-organize-plan',
  async (_event, payload: { items: OrganizePlanItem[]; mode: 'copy' | 'move' }) => {
    const result = await applyOrganizePlan(payload.items, payload.mode, (progress) => {
      mainWindow?.webContents.send('organize-progress', progress)
    })
    const succeeded = payload.mode === 'copy' ? result.copied : result.moved
    await appendActivity({
      kind: 'organize',
      mode: payload.mode,
      attempted: payload.items.length,
      succeeded,
      failed: result.skipped,
      destination: payload.items[0]?.destPath
        ? payload.items[0].destPath.split(/[/\\]/).slice(0, -1).join('\\')
        : '(destination)'
    })
    mainWindow?.webContents.send('activity-updated')
    return result
  }
)

ipcMain.handle('start-scan', async (_event, options: ScanOptions) => {
  if (scanRunning) {
    throw new Error(
      'A scan is already running. Wait for it to finish - starting again goes back to zero and mixes up the progress bar.'
    )
  }
  scanRunning = true
  scanAbort = false
  try {
    const result = await runScan(
      options,
      (progress) => {
        mainWindow?.webContents.send('scan-progress', progress)
      },
      () => scanAbort
    )

    if (result.paused) {
      try {
        const { saveLastScanResults } = await import('./lastScanResults')
        await saveLastScanResults({
          updatedAt: new Date().toISOString(),
          folders: options.folders,
          status: 'paused',
          filesScanned: result.stats.filesScanned,
          groupsFound: result.stats.groups,
          duplicateFiles: result.stats.duplicateFiles,
          wastedBytes: result.stats.wastedBytes,
          groups: result.groups
        })
      } catch {
        /* non-fatal */
      }
      mainWindow?.webContents.send('activity-updated')
      return result
    }

    const { clearScanCheckpoint } = await import('./scanCheckpoint')
    await clearScanCheckpoint()

    try {
      const { saveLastScanResults } = await import('./lastScanResults')
      await saveLastScanResults({
        updatedAt: new Date().toISOString(),
        folders: options.folders,
        status: 'complete',
        filesScanned: result.stats.filesScanned,
        groupsFound: result.stats.groups,
        duplicateFiles: result.stats.duplicateFiles,
        wastedBytes: result.stats.wastedBytes,
        groups: result.groups
      })
    } catch {
      /* non-fatal but important - log nothing */
    }

    await appendActivity({
      kind: 'scan',
      folders: options.folders,
      filesScanned: result.stats.filesScanned,
      groupsFound: result.stats.groups,
      duplicateFiles: result.stats.duplicateFiles,
      reclaimableBytes: result.stats.wastedBytes,
      durationMs: result.stats.durationMs
    })
    mainWindow?.webContents.send('activity-updated')
    return result
  } finally {
    scanRunning = false
    scanAbort = false
  }
})

ipcMain.handle('pause-scan', () => {
  if (!scanRunning) return { ok: false, message: 'No scan is running.' }
  scanAbort = true
  return { ok: true, message: 'Pausing… saving fingerprints and checkpoint.' }
})

ipcMain.handle('force-reset-scan', async () => {
  scanAbort = true
  scanRunning = false
  return { ok: true, message: 'Scan unlocked. You can Resume or Reset.' }
})

ipcMain.handle('is-scan-running', () => scanRunning)

ipcMain.handle('get-scan-checkpoint', async () => {
  const { loadScanCheckpoint } = await import('./scanCheckpoint')
  return loadScanCheckpoint()
})

ipcMain.handle('clear-scan-checkpoint', async () => {
  const { clearScanCheckpoint } = await import('./scanCheckpoint')
  await clearScanCheckpoint()
  return { ok: true }
})

ipcMain.handle('get-last-scan-results', async () => {
  const { loadLastScanResults } = await import('./lastScanResults')
  return loadLastScanResults()
})

ipcMain.handle('save-last-scan-results', async (_event, data) => {
  const { saveLastScanResults } = await import('./lastScanResults')
  await saveLastScanResults(data)
  return { ok: true }
})

ipcMain.handle('clear-last-scan-results', async () => {
  const { clearLastScanResults } = await import('./lastScanResults')
  await clearLastScanResults()
  return { ok: true }
})

ipcMain.handle('start-cleanup-scan', async (_event, options: CleanupOptions) => {
  return runCleanupScan(options, (progress) => {
    mainWindow?.webContents.send('cleanup-progress', progress)
  })
})

ipcMain.handle('list-activity', async () => listActivity())

ipcMain.handle('record-activity', async (_event, event: ActivityInput) => {
  const data = await appendActivity(event)
  mainWindow?.webContents.send('activity-updated')
  return data
})

ipcMain.handle(
  'patch-latest-trash',
  async (
    _event,
    patch: {
      groupsRemaining: number
      duplicateFilesRemaining: number
      reclaimableBytesRemaining: number
    }
  ) => {
    const data = await patchLatestTrash(patch)
    mainWindow?.webContents.send('activity-updated')
    return data
  }
)

ipcMain.handle('clear-activity', async () => clearActivity())

ipcMain.handle('show-in-folder', async (_event, filePath: string) => {
  const normalized = await assertReadable(filePath)
  revealInExplorer(normalized)
  return { ok: true, path: normalized }
})

ipcMain.handle('open-path', async (_event, filePath: string) => {
  const normalized = await assertReadable(filePath)
  const error = await shell.openPath(normalized)
  if (error) throw new Error(error)
  return { ok: true, path: normalized }
})

ipcMain.handle('delete-to-trash', async (_event, paths: string[]) => {
  const deleted: string[] = []
  const failed: { path: string; error: string }[] = []
  const total = paths.length
  let bytes = 0
  for (let i = 0; i < paths.length; i++) {
    const filePath = paths[i]
    const size = await fileSizeSafe(filePath)
    try {
      await shell.trashItem(filePath)
      deleted.push(filePath)
      bytes += size
      mainWindow?.webContents.send('delete-progress', {
        done: i + 1,
        total,
        deleted: deleted.length,
        failed: failed.length,
        lastPath: filePath,
        lastDeleted: filePath
      })
    } catch (error) {
      failed.push({
        path: filePath,
        error: error instanceof Error ? error.message : String(error)
      })
      if ((i + 1) % 5 === 0 || i + 1 === total) {
        mainWindow?.webContents.send('delete-progress', {
          done: i + 1,
          total,
          deleted: deleted.length,
          failed: failed.length,
          lastPath: filePath
        })
      }
    }
  }

  // Always persist from main so history isn't lost if the UI reloads mid-cleanup
  if (total > 0) {
    await appendActivity({
      kind: 'trash',
      attempted: total,
      succeeded: deleted.length,
      failed: failed.length,
      bytes,
      groupsRemaining: 0,
      duplicateFilesRemaining: 0,
      reclaimableBytesRemaining: 0
    })
    mainWindow?.webContents.send('activity-updated')
  }

  return { deleted, failed }
})

ipcMain.handle('to-local-image-url', (_event, filePath: string) => {
  return `local-image://thumb/?p=${encodeURIComponent(normalize(filePath))}`
})

ipcMain.handle(
  'thumbnail-data-url',
  async (
    _event,
    filePath: string,
    opts?: { width?: number; height?: number; focus?: 'contain' | 'center' }
  ) => {
    try {
      const normalized = await assertReadable(filePath)
      const data = await makeThumbnailJpeg(normalized, opts)
      if (!data) return null
      return `data:image/jpeg;base64,${data.toString('base64')}`
    } catch {
      return null
    }
  }
)

ipcMain.handle(
  'preview-data-url',
  async (_event, filePath: string, maxEdge = 1600) => {
    try {
      const normalized = await assertReadable(filePath)
      const data = await makePreviewJpeg(normalized, maxEdge)
      if (!data) return null
      return `data:image/jpeg;base64,${data.toString('base64')}`
    } catch {
      return null
    }
  }
)

ipcMain.handle('diff-data-url', async (_event, pathA: string, pathB: string) => {
  try {
    const aPath = await assertReadable(pathA)
    const bPath = await assertReadable(pathB)
    const edge = 900
    const { data: rawA, info } = await sharp(aPath, { failOn: 'none', animated: false })
      .rotate()
      .resize({ width: edge, height: edge, fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })

    const rawB = await sharp(bPath, { failOn: 'none', animated: false })
      .rotate()
      .resize({ width: info.width, height: info.height, fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer()

    const out = Buffer.alloc(rawA.length)
    let changed = 0
    for (let i = 0; i < rawA.length; i += 4) {
      const dr = Math.abs(rawA[i] - rawB[i])
      const dg = Math.abs(rawA[i + 1] - rawB[i + 1])
      const db = Math.abs(rawA[i + 2] - rawB[i + 2])
      const delta = Math.min(255, (dr + dg + db) * 2)
      if (delta > 18) changed++
      // Grey base + magenta hotspots where pixels differ
      const base = Math.round((rawA[i] + rawA[i + 1] + rawA[i + 2]) / 3)
      out[i] = Math.min(255, base + delta)
      out[i + 1] = Math.max(0, base - Math.round(delta * 0.55))
      out[i + 2] = Math.min(255, base + Math.round(delta * 0.85))
      out[i + 3] = 255
    }

    const pixels = info.width * info.height
    const changePct = Math.round((changed / Math.max(1, pixels)) * 1000) / 10
    const jpeg = await sharp(out, {
      raw: { width: info.width, height: info.height, channels: 4 }
    })
      .jpeg({ quality: 85 })
      .toBuffer()

    return {
      dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
      changePct
    }
  } catch {
    return null
  }
})
