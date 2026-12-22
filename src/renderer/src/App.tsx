import { useEffect, useMemo, useState } from 'react'
import type {
  DuplicateGroup,
  DuplicateMember,
  ScanOptions,
  ScanProgress,
  SelectionRule
} from '../../shared/types'
import FirstRunTour from './FirstRunTour'
import MoreOptions from './MoreOptions'
import CompareModal from './CompareModal'
import ActivityPanel from './ActivityPanel'
import CleanupPanel from './CleanupPanel'
import CleanSortPanel from './CleanSortPanel'
import ScreenshotsPanel from './ScreenshotsPanel'
import SearchPanel from './SearchPanel'
import PeoplePanel from './PeoplePanel'
import UpdateButton from './UpdateButton'
import Thumb from './Thumb'
import { isScanLocked, releaseScan, tryAcquireScan } from './scanGate'
import { dropMixedMediaGroups, isMixedMediaGroup } from '../../shared/cleanSort'

function formatBytes(bytes: number): string {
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

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString()
}

function looksLikeCloneName(name: string): boolean {
  const base = name.replace(/\.[^.]+$/i, '')
  return (
    / \(\d+\)$/i.test(base) ||
    / - copy(?: \(\d+\))?$/i.test(base) ||
    /^copy of /i.test(base)
  )
}

function applyRule(group: DuplicateGroup, rule: SelectionRule): DuplicateGroup {
  const members = [...group.members]

  if (rule === 'delete-copy-suffixes') {
    const clones = members.filter((m) => looksLikeCloneName(m.name))
    const originals = members.filter((m) => !looksLikeCloneName(m.name))
    if (clones.length && originals.length) {
      const keepPath = [...originals].sort(
        (a, b) => a.path.length - b.path.length || b.size - a.size
      )[0].path
      return {
        ...group,
        members: members.map((m) => ({
          ...m,
          isKeep: m.path === keepPath,
          selected: m.path !== keepPath
        }))
      }
    }
    // No clear (2) pattern - fall through to keep shortest path
  }

  const ranked = [...members]

  switch (rule) {
    case 'keep-largest-file':
    case 'delete-copy-suffixes':
      if (rule === 'keep-largest-file') {
        ranked.sort((a, b) => b.size - a.size || b.width * b.height - a.width * a.height)
      } else {
        ranked.sort((a, b) => a.path.length - b.path.length || b.size - a.size)
      }
      break
    case 'keep-highest-res':
      ranked.sort((a, b) => b.width * b.height - a.width * a.height || b.size - a.size)
      break
    case 'keep-newest':
      ranked.sort((a, b) => b.mtimeMs - a.mtimeMs || b.size - a.size)
      break
    case 'keep-oldest':
      ranked.sort((a, b) => a.mtimeMs - b.mtimeMs || b.size - a.size)
      break
    case 'keep-shortest-path':
      ranked.sort((a, b) => a.path.length - b.path.length || b.size - a.size)
      break
    case 'select-all-but-first':
      ranked.sort((a, b) => a.name.localeCompare(b.name))
      break
  }

  const keepPath = ranked[0]?.path
  return {
    ...group,
    members: members.map((m) => ({
      ...m,
      isKeep: m.path === keepPath,
      selected: m.path !== keepPath
    }))
  }
}

const defaultOptions: Omit<ScanOptions, 'folders'> = {
  similarity: 100,
  findRotated: false,
  findFlipped: false,
  sameResolution: false,
  sameAspectRatio: false,
  minWidth: 64,
  minHeight: 64,
  includeExact: true,
  includeSimilar: true,
  includeSameName: true,
  includeBroken: true
}

export default function App(): JSX.Element {
  const [appMode, setAppMode] = useState<
    'tidy' | 'dupes' | 'cleanup' | 'screenshots' | 'search' | 'people' | 'activity'
  >('tidy')
  const [folders, setFolders] = useState<string[]>(() => {
    try {
      const raw = sessionStorage.getItem('pdc-dupe-folders')
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [options, setOptions] = useState(defaultOptions)
  const [scanning, setScanning] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [hasCheckpoint, setHasCheckpoint] = useState(false)

  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [groups, setGroups] = useState<DuplicateGroup[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'exact' | 'similar'>('all')
  const [minConfidence, setMinConfidence] = useState(100)
  const [maxConfidence, setMaxConfidence] = useState(100)
  const [markScope, setMarkScope] = useState<'visible' | 'all'>('visible')
  const [thumbFocus, setThumbFocus] = useState<'contain' | 'center'>('center')
  const [compareOpen, setCompareOpen] = useState(false)
  const [reviewLimit, setReviewLimit] = useState(12)
  const [status, setStatus] = useState(
    'Add folders, scan, mark extras, then send them to the Recycle Bin.'
  )
  const [statusTone, setStatusTone] = useState<'neutral' | 'ok' | 'busy' | 'warn'>('neutral')
  const [stats, setStats] = useState({
    filesScanned: 0,
    groups: 0,
    duplicateFiles: 0,
    wastedBytes: 0,
    durationMs: 0
  })

  function announce(message: string, tone: 'neutral' | 'ok' | 'busy' | 'warn' = 'neutral'): void {
    setStatus(message)
    setStatusTone(tone)
  }

  useEffect(() => {
    return window.dupeApi.onScanProgress((p) => {
      setProgress(p)
      // Any tab’s scan locks this Start scan button - never allow a second run
      if (p.phase !== 'done' && p.phase !== 'error') {
        setScanning(true)
      }
      if (p.partialGroups) {
        const partial = dropMixedMediaGroups(p.partialGroups)
        setGroups(partial)
        setStats((prev) => ({
          ...prev,
          filesScanned: p.scanned,
          groups: partial.length,
          duplicateFiles: partial.reduce((sum, g) => sum + Math.max(0, g.members.length - 1), 0),
          wastedBytes: partial.reduce((sum, g) => sum + g.wastedBytes, 0)
        }))
        setActiveId((prev) => prev ?? partial[0]?.id ?? null)
      }
      if (p.phase === 'exact-ready') {
        announce(p.message, 'ok')
      } else if (p.phase === 'done') {
        setScanning(false)
        setHasCheckpoint(false)
        announce(p.message, 'ok')
      } else if (p.phase === 'paused') {
        setScanning(false)
        setHasCheckpoint(true)
        releaseScan()
        announce(p.message, 'ok')
      } else if (p.phase === 'cluster') {
        announce(p.message, 'busy')
      } else if (p.phase === 'error') {
        setScanning(false)
        announce(p.message, 'warn')
      }
    })
  }, [])

  useEffect(() => {
    void (async () => {
      const [cp, last] = await Promise.all([
        window.dupeApi.getScanCheckpoint(),
        window.dupeApi.getLastScanResults()
      ])

      if (last?.groups?.length) {
        const cleaned = dropMixedMediaGroups(last.groups)
        setGroups(cleaned)
        setActiveId(cleaned[0]?.id ?? null)
        if (!folders.length && last.folders.length) setFolders(last.folders)
        setStats({
          filesScanned: last.filesScanned,
          groups: last.groupsFound,
          duplicateFiles: last.duplicateFiles,
          wastedBytes: last.wastedBytes,
          durationMs: 0
        })
        announce(
          last.status === 'complete'
            ? `Restored last scan - ${cleaned.length.toLocaleString()} groups ready to review.`
            : `Restored saved scan - ${cleaned.length.toLocaleString()} groups so far.`,
          'ok'
        )
      }

      if (cp) {
        setHasCheckpoint(true)
        if (!folders.length && cp.folders.length) setFolders(cp.folders)
        if (!last?.groups?.length && cp.groups?.length) {
          const cleaned = dropMixedMediaGroups(cp.groups)
          setGroups(cleaned)
          setActiveId(cleaned[0]?.id ?? null)
          setStats({
            filesScanned: cp.filesChecked,
            groups: cp.groupsFound,
            duplicateFiles: cp.groups.reduce(
              (s, g) => s + Math.max(0, g.members.length - 1),
              0
            ),
            wastedBytes: cp.groups.reduce((s, g) => s + g.wastedBytes, 0),
            durationMs: 0
          })
        }
        announce(
          `Saved progress: ${cp.filesChecked.toLocaleString()} / ${cp.filesTotal.toLocaleString()}. Resume to continue.`,
          'ok'
        )
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    return window.dupeApi.onDeleteProgress((p) => {
      announce(
        `Moving to Recycle Bin… ${p.deleted.toLocaleString()} of ${p.total.toLocaleString()}`,
        'busy'
      )
      if (!p.lastDeleted) return
      const gone = p.lastDeleted
      setGroups((prev) => {
        const next = prev
          .map((g) => ({
            ...g,
            members: g.members.filter((m) => m.path !== gone)
          }))
          .filter((g) => g.members.length > 1 || (g.id.startsWith('broken-') && g.members.length > 0))
        setActiveId((id) => {
          if (id && next.some((g) => g.id === id)) return id
          return next[0]?.id ?? null
        })
        setStats((s) => ({
          ...s,
          groups: next.length,
          duplicateFiles: next.reduce((sum, g) => sum + Math.max(0, g.members.length - 1), 0),
          wastedBytes: next.reduce((sum, g) => sum + g.wastedBytes, 0)
        }))
        return next
      })
    })
  }, [])

  useEffect(() => {
    try {
      sessionStorage.setItem('pdc-dupe-folders', JSON.stringify(folders))
    } catch {
      /* ignore quota */
    }
  }, [folders])

  const visibleGroups = useMemo(() => {
    return groups.filter((g) => {
      if (filter !== 'all' && g.matchType !== filter) return false
      if (g.confidence < minConfidence) return false
      if (g.confidence > maxConfidence) return false
      return true
    })
  }, [groups, filter, minConfidence, maxConfidence])

  const activeIndex = Math.max(
    0,
    visibleGroups.findIndex((g) => g.id === activeId)
  )
  const activeGroup = visibleGroups[activeIndex] ?? visibleGroups[0] ?? null

  useEffect(() => {
    setReviewLimit(12)
  }, [activeId])

  useEffect(() => {
    if (activeGroup && activeId !== activeGroup.id) {
      setActiveId(activeGroup.id)
    }
  }, [activeGroup, activeId])

  const selectedCount = useMemo(
    () => groups.reduce((sum, g) => sum + g.members.filter((m) => m.selected).length, 0),
    [groups]
  )

  const selectedBytes = useMemo(
    () =>
      groups.reduce(
        (sum, g) => sum + g.members.filter((m) => m.selected).reduce((s, m) => s + m.size, 0),
        0
      ),
    [groups]
  )

  const visibleSelectedCount = useMemo(
    () =>
      visibleGroups.reduce((sum, g) => sum + g.members.filter((m) => m.selected).length, 0),
    [visibleGroups]
  )

  function setConfidencePreset(min: number, max = 100): void {
    setMinConfidence(min)
    setMaxConfidence(max)
  }

  async function addFolders(): Promise<void> {
    const picked = await window.dupeApi.selectFolders()
    if (!picked.length) {
      announce('No folder selected.', 'warn')
      return
    }
    setFolders((prev) => {
      const next = [...new Set([...prev, ...picked])]
      announce(
        next.length === prev.length
          ? 'Folder already in the list.'
          : `Added ${picked.length} folder(s). ${next.length} total - ready to scan.`,
        'ok'
      )
      return next
    })
  }

  async function startScan(): Promise<void> {
    if (scanning || isScanLocked()) {
      announce('A scan is already running. Wait - do not start another.', 'warn')
      return
    }
    if (!folders.length) {
      announce('Select at least one folder to scan.', 'warn')
      return
    }
    if (await window.dupeApi.isScanRunning()) {
      announce('A scan is already running. Wait - do not start another.', 'warn')
      setScanning(true)
      return
    }
    if (!tryAcquireScan()) {
      announce('A scan is already running. Wait - do not start another.', 'warn')
      return
    }
    setScanning(true)
    if (!hasCheckpoint) {
      setGroups([])
      setActiveId(null)
    }
    setCompareOpen(false)
    if (!hasCheckpoint) {
      setStats({
        filesScanned: 0,
        groups: 0,
        duplicateFiles: 0,
        wastedBytes: 0,
        durationMs: 0
      })
    }
    announce(
      hasCheckpoint
        ? 'Resuming… cached files are fast, then new files continue.'
        : 'Scanning… matches show up as we go.',
      'busy'
    )
    try {
      const result = await window.dupeApi.startScan({ folders, ...options })
      const cleaned = dropMixedMediaGroups(result.groups)
      setGroups(cleaned)
      setStats(result.stats)
      setActiveId(cleaned[0]?.id ?? null)
      if (result.paused) {
        setHasCheckpoint(true)
        announce(
          `Paused - ${result.stats.filesScanned.toLocaleString()} checked. Safe to close. Resume tomorrow.`,
          'ok'
        )
        return
      }
      setHasCheckpoint(false)
      announce(
        result.groups.length
          ? `Done - ${result.groups.length.toLocaleString()} groups · ${result.stats.duplicateFiles.toLocaleString()} extra copies · ${formatBytes(result.stats.wastedBytes)} you could free`
          : 'Done - no duplicates found.',
        'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Scan failed.', 'warn')
    } finally {
      releaseScan()
      setScanning(false)
    }
  }

  async function pauseScan(): Promise<void> {
    const res = await window.dupeApi.pauseScan()
    announce(res.message, res.ok ? 'busy' : 'warn')
  }

  async function resetScanProgress(): Promise<void> {
    if (scanning) {
      announce('Pause first, then Reset.', 'warn')
      return
    }
    await window.dupeApi.clearScanCheckpoint()
    setHasCheckpoint(false)
    setGroups([])
    setActiveId(null)
    announce('Scan progress cleared. Fingerprint cache kept for speed.', 'ok')
  }

  function updateMember(
    groupId: string,
    path: string,
    patch: Partial<DuplicateMember>
  ): void {
    setGroups((prev) =>
      prev.map((g) =>
        g.id !== groupId
          ? g
          : {
              ...g,
              members: g.members.map((m) => (m.path === path ? { ...m, ...patch } : m))
            }
      )
    )
  }

  function keepMember(groupId: string, path: string): void {
    setGroups((prev) =>
      prev.map((g) =>
        g.id !== groupId
          ? g
          : {
              ...g,
              members: g.members.map((m) => ({
                ...m,
                isKeep: m.path === path,
                selected: m.path !== path
              }))
            }
      )
    )
  }

  function applySelectionRule(rule: SelectionRule): void {
    const target = markScope === 'visible' ? visibleGroups : groups
    const targetIds = new Set(target.map((g) => g.id))
    let markedFiles = 0
    const nextGroups = groups.map((g) => {
      if (!targetIds.has(g.id)) return g
      const next = applyRule(g, rule)
      markedFiles += next.members.filter((m) => m.selected).length
      return next
    })
    setGroups(nextGroups)
    const scopeLabel = markScope === 'visible' ? 'shown groups' : 'all groups'
    setStatus(
      `Marked ${markedFiles.toLocaleString()} file(s) in ${target.length.toLocaleString()} ${scopeLabel}.`
    )
  }

  function clearSelections(): void {
    if (markScope === 'visible') {
      const ids = new Set(visibleGroups.map((g) => g.id))
      setGroups((prev) =>
        prev.map((g) =>
          !ids.has(g.id)
            ? g
            : {
                ...g,
                members: g.members.map((m) => ({ ...m, selected: false }))
              }
        )
      )
      setStatus('Cleared marks on shown groups.')
      return
    }
    setGroups((prev) =>
      prev.map((g) => ({
        ...g,
        members: g.members.map((m) => ({ ...m, selected: false }))
      }))
    )
    setStatus('Cleared all marks.')
  }

  function toggleGroupCleanup(groupId: string): void {
    setGroups((prev) => {
      const group = prev.find((g) => g.id === groupId)
      if (!group) return prev
      const isMarked = group.members.some((m) => m.selected)
      if (isMarked) {
        announce('Keeping this group - nothing marked for Recycle Bin.', 'ok')
        return prev.map((g) =>
          g.id !== groupId
            ? g
            : {
                ...g,
                members: g.members.map((m) => ({ ...m, selected: false }))
              }
        )
      }
      const next = applyRule(group, 'delete-copy-suffixes')
      const n = next.members.filter((m) => m.selected).length
      announce(
        n
          ? `${n.toLocaleString()} file(s) marked for later - use Move to Recycle Bin when ready.`
          : 'Nothing to mark in this group.',
        'ok'
      )
      return prev.map((g) => (g.id === groupId ? next : g))
    })
  }

  const mixedMediaCount = useMemo(
    () => groups.filter((g) => isMixedMediaGroup(g)).length,
    [groups]
  )

  function removePhotoVideoPairs(): void {
    const next = dropMixedMediaGroups(groups)
    const removed = groups.length - next.length
    setGroups(next)
    setActiveId((id) => (id && next.some((g) => g.id === id) ? id : next[0]?.id ?? null))
    announce(
      removed
        ? `Removed ${removed.toLocaleString()} photo+video pair(s) from the list.`
        : 'No photo+video pairs in the list.',
      removed ? 'ok' : 'neutral'
    )
  }

  function goGroup(delta: number): void {
    if (!visibleGroups.length) return
    const next = (activeIndex + delta + visibleGroups.length) % visibleGroups.length
    setActiveId(visibleGroups[next].id)
  }

  useEffect(() => {
    if (!activeGroup) return
    const el = document.querySelector(`[data-group-id="${CSS.escape(activeGroup.id)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeGroup?.id])

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (compareOpen) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (e.key === 'Enter' && activeGroup) {
        e.preventDefault()
        setCompareOpen(true)
      }
      if (e.key === 'ArrowDown' || e.key.toLowerCase() === 'j') {
        e.preventDefault()
        goGroup(1)
      }
      if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'k') {
        e.preventDefault()
        goGroup(-1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compareOpen, activeGroup, visibleGroups, activeIndex])

  async function deleteSelected(): Promise<void> {
    const paths = groups.flatMap((g) => g.members.filter((m) => m.selected).map((m) => m.path))
    if (!paths.length || deleting) return

    const confirmed = window.confirm(
      `Move ${paths.length} file(s) (${formatBytes(selectedBytes)}) to the Recycle Bin?\n\nYou can restore them from the Recycle Bin later.`
    )
    if (!confirmed) return

    setDeleting(true)
    announce(`Moving ${paths.length.toLocaleString()} file(s) to the Recycle Bin…`, 'busy')
    try {
      const result = await window.dupeApi.deleteToTrash(paths)
      const deleted = new Set(result.deleted)

      setGroups((prev) => {
        const next = prev
          .map((g) => ({
            ...g,
            members: g.members.filter((m) => !deleted.has(m.path))
          }))
          .filter((g) => g.members.length > 1 || (g.id.startsWith('broken-') && g.members.length > 0))
          .map((g) => {
            if (!g.members.some((m) => m.isKeep)) {
              const best = [...g.members].sort(
                (a, b) => b.width * b.height - a.width * a.height || b.size - a.size
              )[0]
              return {
                ...g,
                members: g.members.map((m) => ({
                  ...m,
                  isKeep: m.path === best.path,
                  selected: m.path !== best.path ? m.selected : false
                }))
              }
            }
            return g
          })
        const groupsRemaining = next.length
        const duplicateFilesRemaining = next.reduce(
          (sum, g) => sum + Math.max(0, g.members.length - 1),
          0
        )
        const reclaimableBytesRemaining = next.reduce((sum, g) => sum + g.wastedBytes, 0)
        setStats((s) => ({
          ...s,
          groups: groupsRemaining,
          duplicateFiles: duplicateFilesRemaining,
          wastedBytes: reclaimableBytesRemaining
        }))
        setActiveId((id) => (id && next.some((g) => g.id === id) ? id : next[0]?.id ?? null))

        void window.dupeApi.patchLatestTrash({
          groupsRemaining,
          duplicateFilesRemaining,
          reclaimableBytesRemaining
        })

        return next
      })

      announce(
        result.failed.length
          ? `Moved ${result.deleted.length.toLocaleString()} to Recycle Bin · ${result.failed.length} couldn’t be moved`
          : `Moved ${result.deleted.length.toLocaleString()} file(s) to the Recycle Bin.`,
        result.failed.length ? 'warn' : 'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Delete failed.', 'warn')
    } finally {
      setDeleting(false)
    }
  }

  const progressPct =
    progress && progress.total > 0 ? Math.round((progress.scanned / progress.total) * 100) : 0

  return (
    <div className="app">
      <FirstRunTour appMode={appMode} onModeChange={setAppMode} />
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">PD</div>
          <div>
            <h1>Photo Dupe Cleaner</h1>
            <UpdateButton />
          </div>
        </div>
        <div className="topbar-nav">
          <div className="mode-switch">
            <button
              className={`mode-btn${appMode === 'tidy' ? ' active' : ''}`}
              data-tour="tour-tidy"
              onClick={() => setAppMode('tidy')}
            >
              Tidy up
              <span className="mode-rec">Recommended</span>
            </button>
            <button
              className={`mode-btn${appMode === 'dupes' ? ' active' : ''}`}
              data-tour="tour-dupes"
              onClick={() => setAppMode('dupes')}
            >
              Duplicates
            </button>
            <button
              className={`mode-btn${appMode === 'cleanup' ? ' active' : ''}`}
              data-tour="tour-cleanup"
              onClick={() => setAppMode('cleanup')}
            >
              Free space
            </button>
            <button
              className={`mode-btn${appMode === 'screenshots' ? ' active' : ''}`}
              data-tour="tour-screenshots"
              onClick={() => setAppMode('screenshots')}
            >
              Screenshots
            </button>
            <button
              className={`mode-btn${appMode === 'search' ? ' active' : ''}`}
              data-tour="tour-search"
              onClick={() => setAppMode('search')}
            >
              Search
            </button>
            <button
              className={`mode-btn${appMode === 'people' ? ' active' : ''}`}
              data-tour="tour-people"
              onClick={() => setAppMode('people')}
            >
              People
            </button>
            <button
              className={`mode-btn${appMode === 'activity' ? ' active' : ''}`}
              data-tour="tour-activity"
              onClick={() => setAppMode('activity')}
            >
              History
            </button>
          </div>
          <p className="tab-hint">
            {appMode === 'tidy'
              ? 'Find extras, then organize into State/Country year → cities'
              : appMode === 'dupes'
                ? 'Review matching photos group by group'
                : appMode === 'cleanup'
                  ? 'Find large files, short clips, and empty files'
                  : appMode === 'screenshots'
                    ? 'Screenshots and photos with no place info'
                    : appMode === 'search'
                      ? 'Find photos by what’s in them, then copy them to a new folder'
                      : appMode === 'people'
                        ? 'Everyone in your photos - pick a person and a time, then copy their photos'
                        : 'What you cleaned or sorted before'}
          </p>
        </div>
        {appMode === 'dupes' ? (
          <div className="stats-row">
            <div className="stat">
              <strong>{stats.filesScanned.toLocaleString()}</strong>
              <span>Scanned</span>
            </div>
            <div className="stat">
              <strong>{visibleGroups.length.toLocaleString()}</strong>
              <span>Groups</span>
            </div>
            <div className="stat">
              <strong>{visibleSelectedCount.toLocaleString()}</strong>
              <span>Marked</span>
            </div>
            <div className="stat">
              <strong>{formatBytes(stats.wastedBytes)}</strong>
              <span>Space to free</span>
            </div>
          </div>
        ) : null}
      </header>

      <div className="main-stage">
        <div
          className={`mode-pane${appMode === 'tidy' ? ' active' : ''}`}
          aria-hidden={appMode !== 'tidy'}
        >
          <CleanSortPanel />
        </div>
        <div
          className={`mode-pane${appMode === 'cleanup' ? ' active' : ''}`}
          aria-hidden={appMode !== 'cleanup'}
        >
          <CleanupPanel />
        </div>
        <div
          className={`mode-pane${appMode === 'screenshots' ? ' active' : ''}`}
          aria-hidden={appMode !== 'screenshots'}
        >
          <ScreenshotsPanel />
        </div>
        <div
          className={`mode-pane${appMode === 'search' ? ' active' : ''}`}
          aria-hidden={appMode !== 'search'}
        >
          <SearchPanel />
        </div>
        <div
          className={`mode-pane${appMode === 'people' ? ' active' : ''}`}
          aria-hidden={appMode !== 'people'}
        >
          <PeoplePanel />
        </div>
        <div
          className={`mode-pane${appMode === 'activity' ? ' active' : ''}`}
          aria-hidden={appMode !== 'activity'}
        >
          <ActivityPanel active={appMode === 'activity'} />
        </div>
        <div
          className={`mode-pane${appMode === 'dupes' ? ' active' : ''}`}
          aria-hidden={appMode !== 'dupes'}
        >
          <div className="workspace">
            <section className="panel">
              <div className="panel-header">
                <h2>Folders</h2>
              </div>
              <div className="panel-body">
                <div className="field">
                  <label>Where to look{folders.length ? ` (${folders.length})` : ''}</label>
                  <div className="folders">
                    {folders.length ? (
                      folders.map((f) => (
                        <div className="folder-item" key={f}>
                          {f}
                        </div>
                      ))
                    ) : (
                      <div className="empty-hint">Choose one or more folders</div>
                    )}
                  </div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn" onClick={addFolders} disabled={scanning}>
                      Add folders…
                    </button>
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        setFolders([])
                        setStatus('Folder list cleared.')
                      }}
                      disabled={scanning || !folders.length}
                    >
                      Clear
                    </button>
                  </div>
                </div>

            <div className="field">
              <label>Matching</label>
              <div className="empty-hint" style={{ marginBottom: 8 }}>
                Recommended: exact copies, same-name copies, look-alikes at 100%, and empty / broken
                files.
              </div>
              <MoreOptions label="More matching options">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={options.includeExact}
                    onChange={(e) => setOptions({ ...options, includeExact: e.target.checked })}
                  />
                  Exact copies
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={options.includeSameName}
                    onChange={(e) => setOptions({ ...options, includeSameName: e.target.checked })}
                  />
                  Same name + same size in different folders
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={options.includeSimilar}
                    onChange={(e) => setOptions({ ...options, includeSimilar: e.target.checked })}
                  />
                  Look-alike photos
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={options.includeBroken}
                    onChange={(e) => setOptions({ ...options, includeBroken: e.target.checked })}
                  />
                  Empty files (0 bytes) - mark for delete
                </label>

                <label style={{ marginTop: 10, display: 'block' }}>Look-alike strictness</label>
                <div className="slider-row">
                  <input
                    type="range"
                    min={70}
                    max={100}
                    value={options.similarity}
                    disabled={!options.includeSimilar || scanning}
                    onChange={(e) =>
                      setOptions({ ...options, similarity: Number(e.target.value) })
                    }
                  />
                  <output>{options.similarity}%</output>
                </div>
                <div className="empty-hint">
                  100% = the same photo (or a re-saved copy). Lower finds near-matches that look
                  alike.
                </div>

                <label className="check" style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={options.findRotated}
                    onChange={(e) => setOptions({ ...options, findRotated: e.target.checked })}
                  />
                  Include rotated photos
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={options.findFlipped}
                    onChange={(e) => setOptions({ ...options, findFlipped: e.target.checked })}
                  />
                  Include flipped photos
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={options.sameResolution}
                    onChange={(e) => setOptions({ ...options, sameResolution: e.target.checked })}
                  />
                  Same pixel size only
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={options.sameAspectRatio}
                    onChange={(e) => setOptions({ ...options, sameAspectRatio: e.target.checked })}
                  />
                  Same shape only
                </label>
              </MoreOptions>
            </div>

            <div className="field scan-panel">
              <label>Next step</label>
              <div className="scan-actions">
                {scanning ? (
                  <>
                    <button type="button" className="btn" onClick={() => void pauseScan()}>
                      Pause
                    </button>
                    <span className="scan-live-status">Scanning…</span>
                  </>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={startScan}>
                    {hasCheckpoint ? 'Resume scan' : 'Scan for duplicates'}
                  </button>
                )}
              </div>
              {progress &&
              (scanning ||
                progress.phase === 'done' ||
                progress.phase === 'exact-ready' ||
                progress.phase === 'paused') ? (
                <div
                  className={`progress-wrap scan-progress${
                    progress.phase === 'done' ? ' progress-done' : ''
                  }`}
                >
                  <div className="progress-label">
                    <span>{progress.message}</span>
                    <span>
                      {progress.phase === 'done'
                        ? 'Done'
                        : progress.phase === 'cluster' || progress.phase === 'exact-ready'
                          ? 'Working…'
                          : `${progressPct}%`}
                    </span>
                  </div>
                  <div className="progress-bar">
                    <span
                      style={{
                        width:
                          progress.phase === 'done'
                            ? '100%'
                            : progress.phase === 'cluster' || progress.phase === 'exact-ready'
                              ? '100%'
                              : `${progressPct}%`
                      }}
                    />
                  </div>
                </div>
              ) : null}
              <MoreOptions label={scanning ? 'Scan stuck?' : 'Clear progress'}>
                {scanning ? (
                  <>
                    <p className="empty-hint" style={{ marginTop: 0 }}>
                      Only if Pause does nothing. Keeps fingerprints and checkpoint.
                    </p>
                    <button type="button" className="btn" onClick={() => void resetScanProgress()}>
                      Unlock scan
                    </button>
                  </>
                ) : (
                  <>
                    <p className="empty-hint" style={{ marginTop: 0 }}>
                      Clears the saved pause point on this screen.
                    </p>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => void resetScanProgress()}
                    >
                      Clear saved progress
                    </button>
                  </>
                )}
              </MoreOptions>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2>Results</h2>
            <span className="empty-hint">{visibleGroups.length} groups</span>
          </div>
          <div className="results-bar">
            <div className="results-bar-main">
              <select
                className="results-preset"
                aria-label="Which matches to show"
                value={
                  minConfidence === 100 && maxConfidence === 100 && filter === 'all'
                    ? 'exact'
                    : minConfidence === 95 && maxConfidence === 100 && filter === 'all'
                      ? 'strong'
                      : minConfidence === 90 && maxConfidence === 100 && filter === 'all'
                        ? 'likely'
                        : filter === 'similar' && minConfidence === 0
                          ? 'similar'
                          : minConfidence === 0 && maxConfidence === 100 && filter === 'all'
                            ? 'everything'
                            : 'custom'
                }
                onChange={(e) => {
                  const v = e.target.value
                  if (v === 'exact') {
                    setFilter('all')
                    setConfidencePreset(100)
                  } else if (v === 'strong') {
                    setFilter('all')
                    setConfidencePreset(95)
                  } else if (v === 'likely') {
                    setFilter('all')
                    setConfidencePreset(90)
                  } else if (v === 'similar') {
                    setFilter('similar')
                    setConfidencePreset(0)
                  } else if (v === 'everything') {
                    setFilter('all')
                    setConfidencePreset(0)
                  }
                }}
              >
                <option value="exact">Exact only</option>
                <option value="strong">Strong matches (95%+)</option>
                <option value="likely">Likely matches (90%+)</option>
                <option value="similar">Look-alikes</option>
                <option value="everything">Everything</option>
                <option value="custom" disabled>
                  Custom filter
                </option>
              </select>
              <button
                className="btn btn-primary"
                disabled={!visibleGroups.length && markScope === 'visible'}
                onClick={() => applySelectionRule('delete-copy-suffixes')}
                title="Keeps the original when possible; marks Copy or (2) files for delete."
              >
                Mark extras
              </button>
              <button className="btn" type="button" onClick={clearSelections}>
                Clear marks
              </button>
            </div>
            <MoreOptions label="More filters & mark rules">
              {mixedMediaCount > 0 ? (
                <button type="button" className="btn" onClick={removePhotoVideoPairs}>
                  Remove photo+video pairs ({mixedMediaCount})
                </button>
              ) : null}
              <label className="field-label">Match kind</label>
              <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
                <option value="all">All kinds</option>
                <option value="exact">Exact copies</option>
                <option value="similar">Look-alikes</option>
              </select>
              <label className="field-label">Minimum strength</label>
              <select
                value={minConfidence}
                onChange={(e) => setMinConfidence(Number(e.target.value))}
              >
                <option value={0}>Any</option>
                <option value={80}>At least 80%</option>
                <option value={90}>At least 90%</option>
                <option value={95}>At least 95%</option>
                <option value={99}>At least 99%</option>
                <option value={100}>100% only</option>
              </select>
              <label className="field-label">Mark applies to</label>
              <select
                value={markScope}
                onChange={(e) => setMarkScope(e.target.value as typeof markScope)}
              >
                <option value="visible">Shown groups only</option>
                <option value="all">All groups</option>
              </select>
              <label className="field-label">Other mark rules</label>
              <select
                defaultValue=""
                onChange={(e) => {
                  if (!e.target.value) return
                  applySelectionRule(e.target.value as SelectionRule)
                  e.target.value = ''
                }}
              >
                <option value="" disabled>
                  Choose a rule…
                </option>
                <option value="delete-copy-suffixes">Prefer Copy / (2) files</option>
                <option value="select-all-but-first">Keep one, mark the rest</option>
                <option value="keep-highest-res">Keep sharpest photo</option>
                <option value="keep-largest-file">Keep largest file</option>
                <option value="keep-newest">Keep newest</option>
                <option value="keep-oldest">Keep oldest</option>
                <option value="keep-shortest-path">Keep simplest folder path</option>
              </select>
            </MoreOptions>
          </div>
          <div className="panel-body">
            {!visibleGroups.length ? (
              <div className="empty-state">
                <div>
                  <h3>Nothing to show here</h3>
                  <p>Try “Everything”, or run a scan on your folders.</p>
                </div>
              </div>
            ) : (
              <div className="group-list">
                {visibleGroups.map((g) => {
                  const marked = g.members.filter((m) => m.selected).length
                  const skipped = marked === 0
                  return (
                  <div
                    key={g.id}
                    className={`group-card${activeGroup?.id === g.id ? ' active' : ''}${skipped ? ' skipped' : ''}`}
                    data-group-id={g.id}
                    onClick={() => setActiveId(g.id)}
                    onDoubleClick={() => {
                      setActiveId(g.id)
                      setCompareOpen(true)
                    }}
                  >
                    <div className="group-top">
                      <span className={`badge badge-${g.matchType}`}>
                        {g.matchType === 'exact' ? 'EXACT' : 'LOOK-ALIKE'}
                      </span>
                      <button
                        type="button"
                        className={`group-toggle${skipped ? ' is-keep' : ' is-marked'}`}
                        title={
                          skipped
                            ? 'Keep all files in this group. Click to mark extras for Recycle Bin later.'
                            : 'Extras are marked for later. Click to keep all files in this group. Nothing is deleted until you press Move to Recycle Bin.'
                        }
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleGroupCleanup(g.id)
                        }}
                      >
                        {skipped ? 'Keep all' : `${marked} marked`}
                      </button>
                    </div>
                    <div className="group-meta">
                      {g.members.length} files · {formatBytes(g.wastedBytes)} extra
                      <br />
                      {g.reason}
                      {g.matchType === 'similar' && g.confidence < 100 ? (
                        <>
                          <br />
                          <span className="warn-hint">Take a quick look - these may not be identical</span>
                        </>
                      ) : null}
                    </div>
                    <div className="conf-meter">
                      <span style={{ width: `${g.confidence}%` }} />
                    </div>
                  </div>
                  )
                })}
              </div>
            )}
          </div>
        </section>

        <section className="panel preview-panel">
          <div className="panel-header">
            <h2>Review</h2>
            {activeGroup && (
              <div className="row">
                <select
                  value={thumbFocus}
                  onChange={(e) => setThumbFocus(e.target.value as typeof thumbFocus)}
                >
                  <option value="center">Crop thumbs</option>
                  <option value="contain">Full thumbs</option>
                </select>
                <button
                  type="button"
                  className={`group-toggle${activeGroup.members.some((m) => m.selected) ? ' is-marked' : ' is-keep'}`}
                  title="Nothing is deleted until you press Move to Recycle Bin"
                  onClick={() => toggleGroupCleanup(activeGroup.id)}
                >
                  {activeGroup.members.some((m) => m.selected)
                    ? `${activeGroup.members.filter((m) => m.selected).length} marked · keep all?`
                    : 'Keep all · mark extras?'}
                </button>
                <button className="btn btn-primary" onClick={() => setCompareOpen(true)}>
                  Compare larger
                </button>
              </div>
            )}
          </div>
          <div className="panel-body">
            {!activeGroup ? (
              <div className="empty-state">
                <div>
                  <h3>Pick a group</h3>
                  <p>Choose a result on the left to keep one photo and mark the extras.</p>
                </div>
              </div>
            ) : (
              <>
              <div className="preview-grid">
                {activeGroup.members.slice(0, reviewLimit).map((m) => (
                  <div
                    key={m.path}
                    className={`preview-card${m.isKeep ? ' keep' : ''}${m.selected ? ' marked' : ''}`}
                  >
                    <Thumb
                      path={m.path}
                      focus={thumbFocus}
                      onOpen={() => setCompareOpen(true)}
                    />
                    <div className="preview-body">
                      <div className="name">{m.name}</div>
                      <div className="path">{m.folder}</div>
                      <div className="meta-grid">
                        <div>
                          Size <strong>{formatBytes(m.size)}</strong>
                        </div>
                        <div>
                          Pixels{' '}
                          <strong>
                            {m.width > 0 && m.height > 0 ? `${m.width}×${m.height}` : 'Unknown'}
                          </strong>
                        </div>
                        <div>
                          Modified <strong>{formatDate(m.mtimeMs)}</strong>
                        </div>
                        <div>
                          Plan{' '}
                          <strong>{m.isKeep ? 'Keep' : m.selected ? 'Recycle later' : '-'}</strong>
                        </div>
                      </div>
                      <div className="row">
                        <label className="check" style={{ marginBottom: 0 }}>
                          <input
                            type="checkbox"
                            checked={m.selected}
                            onChange={(e) =>
                              updateMember(activeGroup.id, m.path, {
                                selected: e.target.checked,
                                isKeep: e.target.checked ? false : m.isKeep
                              })
                            }
                          />
                          Mark later
                        </label>
                        <button
                          className="btn"
                          onClick={() => keepMember(activeGroup.id, m.path)}
                        >
                          Keep this one
                        </button>
                        <button
                          className="btn"
                          onClick={async () => {
                            try {
                              await window.dupeApi.openPath(m.path)
                            } catch (error) {
                              setStatus(
                                error instanceof Error
                                  ? `Could not open: ${error.message}`
                                  : 'Could not open file.'
                              )
                            }
                          }}
                        >
                          Open
                        </button>
                        <button
                          className="btn"
                          onClick={async () => {
                            try {
                              await window.dupeApi.showInFolder(m.path)
                            } catch (error) {
                              setStatus(
                                error instanceof Error
                                  ? `Could not show in folder: ${error.message}`
                                  : 'Could not show in folder.'
                              )
                            }
                          }}
                        >
                          Folder
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {activeGroup.members.length > reviewLimit ? (
                <div className="row" style={{ marginTop: 12, justifyContent: 'center' }}>
                  <button
                    className="btn"
                    onClick={() => setReviewLimit((n) => n + 24)}
                  >
                    Show more ({reviewLimit} of {activeGroup.members.length})
                  </button>
                </div>
              ) : null}
              </>
            )}
          </div>
        </section>
      </div>

      <footer className="footer">
        <div className={`footer-left status-${statusTone}`}>{status}</div>
        <div className="row">
          <span className="empty-hint">
            {selectedCount} marked · {formatBytes(selectedBytes)}
          </span>
          <button
            className="btn btn-danger"
            disabled={!selectedCount || deleting}
            onClick={deleteSelected}
          >
            {deleting ? 'Moving…' : 'Move to Recycle Bin'}
          </button>
        </div>
      </footer>

          {compareOpen && activeGroup && (
            <CompareModal
              group={activeGroup}
              onClose={() => setCompareOpen(false)}
              onUpdateMember={(path, patch) => updateMember(activeGroup.id, path, patch)}
              onKeep={(path) => keepMember(activeGroup.id, path)}
              onNextGroup={() => goGroup(1)}
              onPrevGroup={() => goGroup(-1)}
            />
          )}
        </div>
      </div>
    </div>
  )
}
