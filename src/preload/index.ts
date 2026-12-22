import { contextBridge, ipcRenderer } from 'electron'
import type {
  ActivityEvent,
  ActivityInput,
  ActivitySummary,
  CleanupOptions,
  CleanupProgress,
  CleanupResult,
  OrganizeOptions,
  OrganizePlanItem,
  OrganizePlanResult,
  OrganizeProgress,
  OrganizeResult,
  DeleteProgress,
  FaceBox,
  FaceScanDone,
  FaceScanOptions,
  FaceScanResult,
  FaceScanStatus,
  PersonPhoto,
  PersonSummary,
  PhotoSearchCopyOptions,
  PhotoSearchCopyResult,
  PhotoSearchDone,
  PhotoSearchStatus,
  PhotoSearchOptions,
  PhotoSearchProgress,
  PhotoSearchResult,
  ScanOptions,
  UpdateCheckResult,
  UpdateInstallResult,
  ScanProgress,
  ScanResult
} from '../shared/types'

const api = {
  selectFolders: (): Promise<string[]> => ipcRenderer.invoke('select-folders'),
  selectDestination: (): Promise<string | null> => ipcRenderer.invoke('select-destination'),
  startScan: (options: ScanOptions): Promise<ScanResult> =>
    ipcRenderer.invoke('start-scan', options),
  pauseScan: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('pause-scan'),
  forceResetScan: (): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('force-reset-scan'),
  isScanRunning: (): Promise<boolean> => ipcRenderer.invoke('is-scan-running'),
  getScanCheckpoint: (): Promise<{
    updatedAt: string
    folders: string[]
    filesTotal: number
    filesChecked: number
    groupsFound: number
    groups?: import('../shared/types').DuplicateGroup[]
    note: string
  } | null> => ipcRenderer.invoke('get-scan-checkpoint'),
  clearScanCheckpoint: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('clear-scan-checkpoint'),
  getLastScanResults: (): Promise<{
    updatedAt: string
    folders: string[]
    status: 'complete' | 'paused'
    filesScanned: number
    groupsFound: number
    duplicateFiles: number
    wastedBytes: number
    groups: import('../shared/types').DuplicateGroup[]
  } | null> => ipcRenderer.invoke('get-last-scan-results'),
  saveLastScanResults: (data: {
    updatedAt: string
    folders: string[]
    status: 'complete' | 'paused'
    filesScanned: number
    groupsFound: number
    duplicateFiles: number
    wastedBytes: number
    groups: import('../shared/types').DuplicateGroup[]
  }): Promise<{ ok: boolean }> => ipcRenderer.invoke('save-last-scan-results', data),
  clearLastScanResults: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('clear-last-scan-results'),
  onScanProgress: (cb: (progress: ScanProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: ScanProgress): void => cb(progress)
    ipcRenderer.on('scan-progress', listener)
    return () => ipcRenderer.removeListener('scan-progress', listener)
  },
  startCleanupScan: (options: CleanupOptions): Promise<CleanupResult> =>
    ipcRenderer.invoke('start-cleanup-scan', options),
  onCleanupProgress: (cb: (progress: CleanupProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: CleanupProgress): void => cb(progress)
    ipcRenderer.on('cleanup-progress', listener)
    return () => ipcRenderer.removeListener('cleanup-progress', listener)
  },
  buildOrganizePlan: (options: OrganizeOptions): Promise<OrganizePlanResult> =>
    ipcRenderer.invoke('build-organize-plan', options),
  applyOrganizePlan: (
    items: OrganizePlanItem[],
    mode: 'copy' | 'move'
  ): Promise<OrganizeResult> => ipcRenderer.invoke('apply-organize-plan', { items, mode }),
  onOrganizeProgress: (cb: (progress: OrganizeProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: OrganizeProgress): void =>
      cb(progress)
    ipcRenderer.on('organize-progress', listener)
    return () => ipcRenderer.removeListener('organize-progress', listener)
  },
  searchPhotos: (options: PhotoSearchOptions): Promise<PhotoSearchResult> =>
    ipcRenderer.invoke('search-photos', options),
  cancelSearch: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('cancel-search'),
  searchStatus: (): Promise<PhotoSearchStatus> => ipcRenderer.invoke('search-status'),
  onSearchDone: (cb: (done: PhotoSearchDone) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, done: PhotoSearchDone): void => cb(done)
    ipcRenderer.on('search-done', listener)
    return () => ipcRenderer.removeListener('search-done', listener)
  },
  copySearchMatches: (options: PhotoSearchCopyOptions): Promise<PhotoSearchCopyResult> =>
    ipcRenderer.invoke('copy-search-matches', options),
  scanFaces: (options: FaceScanOptions): Promise<FaceScanResult> => ipcRenderer.invoke('scan-faces', options),
  cancelFaces: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('cancel-faces'),
  facesStatus: (): Promise<FaceScanStatus> => ipcRenderer.invoke('faces-status'),
  onFacesProgress: (cb: (p: PhotoSearchProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, p: PhotoSearchProgress): void => cb(p)
    ipcRenderer.on('faces-progress', listener)
    return () => ipcRenderer.removeListener('faces-progress', listener)
  },
  onFacesPartial: (cb: (r: FaceScanResult) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, r: FaceScanResult): void => cb(r)
    ipcRenderer.on('faces-partial', listener)
    return () => ipcRenderer.removeListener('faces-partial', listener)
  },
  onFacesDone: (cb: (d: FaceScanDone) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, d: FaceScanDone): void => cb(d)
    ipcRenderer.on('faces-done', listener)
    return () => ipcRenderer.removeListener('faces-done', listener)
  },
  peopleList: (folders: string[]): Promise<PersonSummary[]> => ipcRenderer.invoke('people-list', folders),
  personPhotos: (id: number, folders: string[]): Promise<PersonPhoto[]> =>
    ipcRenderer.invoke('person-photos', id, folders),
  renamePerson: (id: number, name: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('person-rename', id, name),
  hidePerson: (id: number, hidden = true): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('person-hide', id, hidden),
  mergePeople: (ids: number[]): Promise<{ id: number | null }> => ipcRenderer.invoke('people-merge', ids),
  rejectFaces: (id: number, keys: string[]): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('person-reject', id, keys),
  faceCrop: (filePath: string, box: FaceBox): Promise<string | null> =>
    ipcRenderer.invoke('face-crop', filePath, box),
  photoDates: (paths: string[]): Promise<Record<string, number | null>> =>
    ipcRenderer.invoke('photo-dates', paths),
  selectSearchDestination: (): Promise<string | null> =>
    ipcRenderer.invoke('select-search-destination'),
  openFolder: (folderPath: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('open-folder', folderPath),
  onSearchProgress: (cb: (progress: PhotoSearchProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: PhotoSearchProgress): void =>
      cb(progress)
    ipcRenderer.on('search-progress', listener)
    return () => ipcRenderer.removeListener('search-progress', listener)
  },
  checkForUpdates: (): Promise<UpdateCheckResult> => ipcRenderer.invoke('check-for-updates'),
  installUpdate: (): Promise<UpdateInstallResult> => ipcRenderer.invoke('install-update'),
  quitApp: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('quit-app'),
  restartApp: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('restart-app'),
  onMenuCheckUpdates: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('menu-check-updates', listener)
    return () => ipcRenderer.removeListener('menu-check-updates', listener)
  },
  onSearchPartial: (cb: (partial: PhotoSearchResult) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, partial: PhotoSearchResult): void => cb(partial)
    ipcRenderer.on('search-partial', listener)
    return () => ipcRenderer.removeListener('search-partial', listener)
  },
  showInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('show-in-folder', filePath),
  openPath: (filePath: string): Promise<void> => ipcRenderer.invoke('open-path', filePath),
  deleteToTrash: (
    paths: string[]
  ): Promise<{ deleted: string[]; failed: { path: string; error: string }[] }> =>
    ipcRenderer.invoke('delete-to-trash', paths),
  onDeleteProgress: (cb: (progress: DeleteProgress) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, progress: DeleteProgress): void => cb(progress)
    ipcRenderer.on('delete-progress', listener)
    return () => ipcRenderer.removeListener('delete-progress', listener)
  },
  listActivity: (): Promise<{ events: ActivityEvent[]; summary: ActivitySummary }> =>
    ipcRenderer.invoke('list-activity'),
  recordActivity: (
    event: ActivityInput
  ): Promise<{ events: ActivityEvent[]; summary: ActivitySummary }> =>
    ipcRenderer.invoke('record-activity', event),
  patchLatestTrash: (patch: {
    groupsRemaining: number
    duplicateFilesRemaining: number
    reclaimableBytesRemaining: number
  }): Promise<{ events: ActivityEvent[]; summary: ActivitySummary }> =>
    ipcRenderer.invoke('patch-latest-trash', patch),
  clearActivity: (): Promise<{ events: ActivityEvent[]; summary: ActivitySummary }> =>
    ipcRenderer.invoke('clear-activity'),
  onActivityUpdated: (cb: () => void): (() => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('activity-updated', listener)
    return () => ipcRenderer.removeListener('activity-updated', listener)
  },
  toLocalImageUrl: (filePath: string): Promise<string> =>
    ipcRenderer.invoke('to-local-image-url', filePath),
  thumbnailDataUrl: (
    filePath: string,
    opts?: { width?: number; height?: number; focus?: 'contain' | 'center' }
  ): Promise<string | null> => ipcRenderer.invoke('thumbnail-data-url', filePath, opts),
  previewDataUrl: (filePath: string, maxEdge?: number): Promise<string | null> =>
    ipcRenderer.invoke('preview-data-url', filePath, maxEdge),
  diffDataUrl: (
    pathA: string,
    pathB: string
  ): Promise<{ dataUrl: string; changePct: number } | null> =>
    ipcRenderer.invoke('diff-data-url', pathA, pathB)
}

contextBridge.exposeInMainWorld('dupeApi', api)

export type DupeApi = typeof api
