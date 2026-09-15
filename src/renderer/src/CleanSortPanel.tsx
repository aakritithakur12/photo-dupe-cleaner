import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  DuplicateGroup,
  DuplicateMember,
  OrganizeAudit,
  OrganizePlanItem,
  OrganizeProgress,
  PlaceDepth,
  ScanOptions,
  ScanProgress
} from '../../shared/types'
import {
  markedDupePaths,
  pruneGroupsAfterDelete,
  removeDeletedFromPlan,
  dropMixedMediaGroups,
  isMixedMediaGroup
} from '../../shared/cleanSort'
import MoreOptions from './MoreOptions'
import Thumb from './Thumb'
import CompareModal from './CompareModal'
import { isScanLocked, releaseScan, tryAcquireScan } from './scanGate'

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

const scanDefaults: Omit<ScanOptions, 'folders'> = {
  similarity: 100,
  findRotated: false,
  findFlipped: false,
  sameResolution: false,
  sameAspectRatio: false,
  minWidth: 64,
  minHeight: 64,
  includeExact: true,
  // Look-alikes on 30k+ libraries can take many hours; exact/same-name first in Tidy up.
  // Use the Duplicates tab if you also want perceptual look-alikes.
  includeSimilar: false,
  includeSameName: true,
  includeBroken: true
}

type View = 'dupes' | 'sort'
type Phase = 'idle' | 'dupes' | 'organize' | 'done'

export default function CleanSortPanel(): JSX.Element {
  const [folders, setFolders] = useState<string[]>(() => {
    try {
      const raw = sessionStorage.getItem('pdc-cs-folders')
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [destination, setDestination] = useState<string>(() => {
    try {
      return sessionStorage.getItem('pdc-cs-dest') ?? ''
    } catch {
      return ''
    }
  })
  const [placeDepth, setPlaceDepth] = useState<PlaceDepth>('city')
  const [mode, setMode] = useState<'copy' | 'move'>('copy')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [view, setView] = useState<View>('dupes')
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null)
  const [orgProgress, setOrgProgress] = useState<OrganizeProgress | null>(null)
  const [groups, setGroups] = useState<DuplicateGroup[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [plan, setPlan] = useState<OrganizePlanItem[]>([])
  const [audit, setAudit] = useState<OrganizeAudit | null>(null)
  const [status, setStatus] = useState(
    'Find extras, then sort trips into State/Country year → cities. Nothing moves until you confirm.'
  )
  const [statusTone, setStatusTone] = useState<'neutral' | 'ok' | 'busy' | 'warn'>('neutral')
  const [reviewLimit, setReviewLimit] = useState(12)
  const [compareOpen, setCompareOpen] = useState(false)
  const [checkpoint, setCheckpoint] = useState<{
    filesChecked: number
    filesTotal: number
    groupsFound: number
    updatedAt: string
  } | null>(null)
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const [dragPath, setDragPath] = useState<string | null>(null)
  const [matchPriorScans, setMatchPriorScans] = useState(true)
  const workLock = useRef(false)

  const folderPreview =
    placeDepth === 'country'
      ? 'France\\2019  ·  Oregon\\2023'
      : placeDepth === 'state'
        ? 'France\\Provence 2019  ·  Oregon\\2023'
        : 'France\\Paris 2019  ·  Oregon\\Portland 2023'

  useEffect(() => {
    try {
      sessionStorage.setItem('pdc-cs-folders', JSON.stringify(folders))
    } catch {
      /* ignore */
    }
  }, [folders])

  useEffect(() => {
    try {
      if (destination) sessionStorage.setItem('pdc-cs-dest', destination)
      else sessionStorage.removeItem('pdc-cs-dest')
    } catch {
      /* ignore */
    }
  }, [destination])

  useEffect(() => {
    return window.dupeApi.onScanProgress((p) => {
      setScanProgress(p)
      if (p.phase !== 'done' && p.phase !== 'error' && p.phase !== 'paused') {
        setBusy(true)
        setPhase('dupes')
        // Don't spam status with every "Found N files" tick - that looks like a restart
        if (p.phase !== 'enumerate') {
          announce(p.message, 'busy')
        }
      }
      if (p.partialGroups && p.partialGroups.length) {
        const cleaned = dropMixedMediaGroups(p.partialGroups)
        setGroups(cleaned)
        setActiveId((prev) => {
          if (prev && cleaned.some((g) => g.id === prev)) return prev
          return cleaned[0]?.id ?? null
        })
      }
      if (p.phase === 'exact-ready') {
        announce(p.message, 'ok')
      } else if (p.phase === 'cluster') {
        announce(p.message, 'busy')
      } else if (p.phase === 'paused') {
        announce(p.message, 'ok')
        setBusy(false)
        setPhase('done')
      } else if (p.phase === 'done' || p.phase === 'error') {
        if (!workLock.current) setBusy(false)
      }
    })
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        // Clear leftover UI lock from a previous crashed render
        const running = await window.dupeApi.isScanRunning().catch(() => false)
        if (!running && isScanLocked()) releaseScan()

        const [cp, last] = await Promise.all([
          window.dupeApi.getScanCheckpoint(),
          window.dupeApi.getLastScanResults()
        ])

        // Full saved groups survive restart - Activity "Scan finished" is not enough alone
        if (last?.groups?.length) {
          const cleaned = dropMixedMediaGroups(last.groups)
          setGroups(cleaned)
          setActiveId(cleaned[0]?.id ?? null)
          setPhase('done')
          setView('dupes')
          if (!folders.length && last.folders.length) setFolders(last.folders)
          setStatus(
            last.status === 'complete'
              ? `Restored last scan - ${cleaned.length.toLocaleString()} duplicate groups ready. Review and delete extras anytime.`
              : `Restored saved progress - ${cleaned.length.toLocaleString()} groups so far.`
          )
          setStatusTone('ok')
        }

        if (cp) {
          setCheckpoint({
            filesChecked: cp.filesChecked,
            filesTotal: cp.filesTotal,
            groupsFound: cp.groupsFound,
            updatedAt: cp.updatedAt
          })
          if (!folders.length && cp.folders.length) {
            setFolders(cp.folders)
          }
          if (!last?.groups?.length && cp.groups?.length) {
            const cleaned = dropMixedMediaGroups(cp.groups)
            setGroups(cleaned)
            setActiveId(cleaned[0]?.id ?? null)
            setPhase('done')
          }
          setStatus(
            `Paused at ${cp.filesChecked.toLocaleString()} / ${cp.filesTotal.toLocaleString()} · ${cp.groupsFound} groups. Click Resume when ready.`
          )
          setStatusTone('ok')
        }
      } catch {
        /* ignore */
      }
    })()
    // only on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    return window.dupeApi.onOrganizeProgress((p) => setOrgProgress(p))
  }, [])

  function announce(message: string, tone: 'neutral' | 'ok' | 'busy' | 'warn' = 'neutral'): void {
    setStatus(message)
    setStatusTone(tone)
  }

  useEffect(() => {
    setReviewLimit(12)
    setCompareOpen(false)
  }, [activeId])

  const activeGroup = useMemo(() => {
    if (!groups.length) return null
    return groups.find((g) => g.id === activeId) ?? groups[0]
  }, [groups, activeId])

  const activeIndex = useMemo(() => {
    if (!activeGroup) return -1
    return groups.findIndex((g) => g.id === activeGroup.id)
  }, [groups, activeGroup])

  useEffect(() => {
    function goGroup(delta: number): void {
      if (!groups.length) return
      const idx = activeIndex >= 0 ? activeIndex : 0
      const next = (idx + delta + groups.length) % groups.length
      setActiveId(groups[next].id)
    }

    function onKey(e: KeyboardEvent): void {
      if (view !== 'dupes' || compareOpen) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (e.key === 'ArrowDown' || e.key.toLowerCase() === 'j') {
        e.preventDefault()
        goGroup(1)
      }
      if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'k') {
        e.preventDefault()
        goGroup(-1)
      }
      if (e.key === 'Enter' && activeGroup && activeGroup.members.length >= 2) {
        e.preventDefault()
        setCompareOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, compareOpen, groups, activeIndex, activeGroup])

  useEffect(() => {
    if (view !== 'dupes' || !activeGroup) return
    const el = document.querySelector(`[data-group-id="${CSS.escape(activeGroup.id)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [view, activeGroup?.id])

  const mixedMediaCount = useMemo(
    () => groups.filter((g) => isMixedMediaGroup(g)).length,
    [groups]
  )

  const markedCount = useMemo(() => markedDupePaths(groups).length, [groups])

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

  const markedBytes = useMemo(
    () =>
      groups.reduce(
        (sum, g) => sum + g.members.filter((m) => m.selected).reduce((s, m) => s + m.size, 0),
        0
      ),
    [groups]
  )

  const folderGroups = useMemo(() => {
    const map = new Map<string, OrganizePlanItem[]>()
    for (const item of plan) {
      const list = map.get(item.relativeDir) ?? []
      list.push(item)
      map.set(item.relativeDir, list)
    }
    return [...map.entries()]
      .map(([relativeDir, items]) => ({
        relativeDir,
        items,
        bytes: items.reduce((s, i) => s + i.size, 0)
      }))
      .sort((a, b) => b.items.length - a.items.length)
  }, [plan])

  async function addFolders(): Promise<void> {
    const picked = await window.dupeApi.selectFolders()
    if (!picked.length) {
      announce('No folder selected.', 'warn')
      return
    }
    setFolders((prev) => [...new Set([...prev, ...picked])])
    announce('Folders added.', 'ok')
  }

  async function pickDestination(): Promise<void> {
    const picked = await window.dupeApi.selectDestination()
    if (picked) setDestination(picked)
  }

  async function scanEverything(): Promise<void> {
    const mainRunning = await window.dupeApi.isScanRunning().catch(() => false)

    // Stale UI lock: renderer thinks it's busy but main has nothing running
    if ((workLock.current || busy || isScanLocked()) && !mainRunning) {
      releaseScan()
      workLock.current = false
      setBusy(false)
      announce('Cleared a stuck scan lock. Click Resume again.', 'warn')
      return
    }

    if (workLock.current || busy || isScanLocked() || mainRunning) {
      announce(
        'Scan is still working (loading cache or checking files). Use Pause, or Reset if it’s stuck.',
        'warn'
      )
      return
    }
    if (!folders.length) {
      announce('Add at least one folder first.', 'warn')
      return
    }
    if (!destination) {
      announce('Choose where sorted folders should go.', 'warn')
      return
    }
    if (!tryAcquireScan()) {
      announce('Scan is still working. Use Pause, or Reset if it’s stuck.', 'warn')
      return
    }

    const sameRoot = folders.some(
      (f) =>
        f.replace(/[\\/]+$/, '').toLowerCase() === destination.replace(/[\\/]+$/, '').toLowerCase()
    )
    if (sameRoot) {
      announce(
        'Tip: save sorted folders somewhere other than the source (e.g. F:\\Photo Library), so copies don’t mix with the originals.',
        'warn'
      )
    }

    workLock.current = true
    setBusy(true)
    const resuming = !!checkpoint
    if (!resuming) {
      setGroups([])
      setActiveId(null)
    }
    setPlan([])
    setAudit(null)
    setView('dupes')
    setPhase('dupes')
    setOrgProgress(null)
    if (resuming && checkpoint) {
      setScanProgress({
        phase: 'hash',
        message: `Resuming from ${checkpoint.filesChecked.toLocaleString()} / ${checkpoint.filesTotal.toLocaleString()} - applying cache, then finishing the rest`,
        scanned: checkpoint.filesChecked,
        total: checkpoint.filesTotal,
        groupsFound: checkpoint.groupsFound,
        filesFound: checkpoint.filesTotal
      })
    } else {
      setScanProgress({
        phase: 'enumerate',
        message: 'Starting scan…',
        scanned: 0,
        total: 0,
        groupsFound: 0,
        filesFound: 0
      })
    }
    announce(
      resuming
        ? `Resuming from ${checkpoint!.filesChecked.toLocaleString()} - already-done files load from cache; only new ones get fingerprinted.`
        : 'Finding duplicates… groups will appear as they’re found.',
      'busy'
    )

    try {
      const scan = await window.dupeApi.startScan({
        folders,
        matchPriorScans,
        ...scanDefaults
      })
      const cleaned = dropMixedMediaGroups(scan.groups)
      setGroups(cleaned)
      setActiveId(cleaned[0]?.id ?? null)

      if (scan.paused) {
        setPhase('done')
        setCheckpoint({
          filesChecked: scan.stats.filesScanned,
          filesTotal: scanProgress?.total || scan.stats.filesScanned,
          groupsFound: scan.groups.length,
          updatedAt: new Date().toISOString()
        })
        announce(
          `Paused - ${scan.stats.filesScanned.toLocaleString()} files checked. Safe to close the app. Click Resume anytime to continue.`,
          'ok'
        )
        return
      }

      setCheckpoint(null)
      setPhase('done')
      setView('dupes')
      announce(
        scan.groups.length
          ? `Scan finished - ${scan.groups.length.toLocaleString()} groups · clear extras with Recycle Bin, then Plan folders when ready.`
          : 'Scan finished - no duplicates found. You can Plan folders next.',
        'ok'
      )
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Scan failed.'
      setGroups((prev) => {
        setPhase(prev.length ? 'done' : 'idle')
        return prev
      })
      announce(msg, 'warn')
    } finally {
      releaseScan()
      workLock.current = false
      setBusy(false)
    }
  }

  async function planFolders(): Promise<void> {
    if (!folders.length) {
      announce('Add photo folders first.', 'warn')
      return
    }
    if (!destination) {
      announce('Choose where sorted folders should go.', 'warn')
      return
    }
    if (busy || !tryAcquireScan()) {
      announce('Wait for the current job to finish.', 'warn')
      return
    }
    workLock.current = true
    setBusy(true)
    setPhase('organize')
    setView('sort')
    setOrgProgress({
      phase: 'analyze',
      message: 'Planning folders…',
      scanned: 0,
      total: 0,
      planned: 0
    })
    announce('Planning folders…', 'busy')
    try {
      const org = await window.dupeApi.buildOrganizePlan({
        folders,
        destination,
        pattern: 'region-year-places',
        dateGranularity: 'year',
        fallbackFileDate: true,
        mode,
        locationMode: 'auto',
        separateScreenshots: true,
        screenshotLayout: 'year',
        placeDepth,
        minPhotosForCity: 15,
        minPhotosForCategory: 12,
        senseCategories: false,
        useVisionCategories: false,
        renameFiles: false
      })
      setPlan(org.items)
      setAudit(org.audit)
      setPhase('done')
      announce(
        `Sort plan ready - ${org.items.length.toLocaleString()} files · ${groups.length.toLocaleString()} duplicate groups still available under Duplicates.`,
        'ok'
      )
    } catch (error) {
      setPhase(groups.length ? 'done' : 'idle')
      announce(error instanceof Error ? error.message : 'Organize failed.', 'warn')
    } finally {
      releaseScan()
      workLock.current = false
      setBusy(false)
    }
  }

  async function pauseScan(): Promise<void> {
    const res = await window.dupeApi.pauseScan()
    announce(res.message, res.ok ? 'busy' : 'warn')
  }

  function movePlanItems(paths: string[], relativeDir: string): void {
    if (!destination || !paths.length) return
    const set = new Set(paths)
    const base = destination.replace(/[\\/]+$/, '')
    setPlan((prev) =>
      prev.map((item) => {
        if (!set.has(item.sourcePath)) return item
        return {
          ...item,
          relativeDir,
          destPath: `${base}\\${relativeDir}\\${item.fileName}`.replace(/\//g, '\\'),
          city: item.city,
          reason: 'Moved by you in the plan'
        }
      })
    )
    setExpandedDirs((prev) => ({ ...prev, [relativeDir]: true }))
    announce(`Moved ${paths.length} photo(s) → ${relativeDir}. Confirm with Copy/Move when ready.`, 'ok')
  }

  function toggleDir(dir: string): void {
    setExpandedDirs((prev) => ({ ...prev, [dir]: !prev[dir] }))
  }

  async function resetProgress(): Promise<void> {
    const mainRunning = await window.dupeApi.isScanRunning().catch(() => false)
    if (busy || mainRunning) {
      if (
        !window.confirm(
          'Scan looks stuck or still running.\n\nForce-unlock so you can Resume or Reset?\n\nFingerprints and checkpoint are kept.'
        )
      ) {
        return
      }
      try {
        await window.dupeApi.pauseScan()
      } catch {
        /* ignore */
      }
      try {
        await window.dupeApi.forceResetScan()
      } catch {
        /* ignore */
      }
      releaseScan()
      workLock.current = false
      setBusy(false)
      setScanProgress(null)
      setPhase(checkpoint || groups.length ? 'done' : 'idle')
      announce('Unlocked. Click Resume to continue, or Reset to clear the checkpoint.', 'ok')
      return
    }
    if (
      !window.confirm(
        'Clear saved scan progress and results on screen?\n\nFingerprints stay cached (next scan stays fast). Only the checkpoint / group list is cleared.'
      )
    ) {
      return
    }
    await window.dupeApi.clearScanCheckpoint()
    await window.dupeApi.clearLastScanResults().catch(() => undefined)
    setCheckpoint(null)
    setGroups([])
    setPlan([])
    setAudit(null)
    setActiveId(null)
    setScanProgress(null)
    setPhase('idle')
    announce('Progress cleared. Scan when you’re ready.', 'ok')
  }

  function updateMember(groupId: string, path: string, patch: Partial<DuplicateMember>): void {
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

  function toggleGroupMarks(groupId: string): void {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g
        const any = g.members.some((m) => m.selected)
        if (any) {
          announce('Keeping this group - nothing marked.', 'ok')
          return {
            ...g,
            members: g.members.map((m) => ({ ...m, selected: false }))
          }
        }
        const keep =
          [...g.members].sort(
            (a, b) =>
              a.folder.split(/[/\\]/).length - b.folder.split(/[/\\]/).length ||
              b.size - a.size
          )[0]
        const next = {
          ...g,
          members: g.members.map((m) => ({
            ...m,
            isKeep: m.path === keep.path,
            selected: m.path !== keep.path
          }))
        }
        const n = next.members.filter((m) => m.selected).length
        announce(
          `${n} marked for later - use Move to Recycle Bin when ready.`,
          'ok'
        )
        return next
      })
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
    announce('Keeping this one - extras marked for later.', 'ok')
  }

  async function moveMarkedToTrash(): Promise<void> {
    const paths = markedDupePaths(groups)
    if (!paths.length || deleting) return
    const confirmed = window.confirm(
      `Move ${paths.length} file(s) (${formatBytes(markedBytes)}) to the Recycle Bin?\n\nThen you can copy/move the remaining files into folders.`
    )
    if (!confirmed) return

    setDeleting(true)
    announce(`Moving ${paths.length.toLocaleString()} to Recycle Bin…`, 'busy')
    try {
      const result = await window.dupeApi.deleteToTrash(paths)
      const gone = new Set(result.deleted)
      const nextGroups = pruneGroupsAfterDelete(groups, gone)
      setGroups(nextGroups)
      setPlan((prev) => removeDeletedFromPlan(prev, gone))
      setActiveId((id) => {
        if (id && nextGroups.some((g) => g.id === id)) return id
        return nextGroups[0]?.id ?? null
      })
      // Keep delete results on disk so restart doesn't wipe the rest of the groups
      void window.dupeApi
        .saveLastScanResults({
          updatedAt: new Date().toISOString(),
          folders,
          status: 'complete',
          filesScanned: nextGroups.reduce((s, g) => s + g.members.length, 0),
          groupsFound: nextGroups.length,
          duplicateFiles: nextGroups.reduce((s, g) => s + Math.max(0, g.members.length - 1), 0),
          wastedBytes: nextGroups.reduce((s, g) => s + g.wastedBytes, 0),
          groups: nextGroups
        })
        .catch(() => undefined)
      announce(
        result.failed.length
          ? `Moved ${result.deleted.length} · ${result.failed.length} failed. Keep clearing extras under Duplicates.`
          : `Moved ${result.deleted.length} to Recycle Bin. ${nextGroups.length.toLocaleString()} groups left - keep going, or Plan folders when ready.`,
        result.failed.length ? 'warn' : 'ok'
      )
      setView('dupes')
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Could not move files.', 'warn')
    } finally {
      setDeleting(false)
    }
  }

  async function applyOrganize(): Promise<void> {
    if (!plan.length || !destination) return
    const folderN = folderGroups.length
    const confirmed = window.confirm(
      mode === 'copy'
        ? `Copy ${plan.length} file(s) into ${folderN} folders under:\n${destination}\n\nOriginals stay where they are.`
        : `MOVE ${plan.length} file(s) into ${folderN} folders under:\n${destination}`
    )
    if (!confirmed) return
    setBusy(true)
    announce(mode === 'copy' ? 'Copying into folders…' : 'Moving into folders…', 'busy')
    try {
      const result = await window.dupeApi.applyOrganizePlan(plan, mode)
      announce(
        mode === 'copy'
          ? `Copied ${result.copied}. Failed ${result.skipped}.`
          : `Moved ${result.moved}. Failed ${result.skipped}.`,
        result.skipped ? 'warn' : 'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Organize failed.', 'warn')
    } finally {
      setBusy(false)
    }
  }

  const scanPhase = scanProgress?.phase
  const working = busy
  const checkpointPct =
    checkpoint && checkpoint.filesTotal > 0
      ? Math.min(99, Math.round((checkpoint.filesChecked / checkpoint.filesTotal) * 100))
      : 0

  const scanPct =
    scanProgress && scanProgress.total > 0
      ? scanPhase === 'cluster' || scanPhase === 'exact-ready'
        ? 99
        : Math.min(99, Math.round((scanProgress.scanned / scanProgress.total) * 100))
      : checkpoint
        ? checkpointPct
        : scanProgress
          ? Math.max(3, checkpointPct)
          : 5

  const orgPct =
    orgProgress && orgProgress.total > 0
      ? Math.round((orgProgress.scanned / orgProgress.total) * 100)
      : 8

  const progressLabel = working
    ? phase === 'organize'
      ? orgProgress?.message ?? 'Planning folders…'
      : scanProgress?.message ?? 'Scanning…'
    : checkpoint
      ? `Paused at ${checkpoint.filesChecked.toLocaleString()} / ${checkpoint.filesTotal.toLocaleString()} · ${checkpoint.groupsFound} groups - click Resume`
      : null

  const progressPct = working
    ? phase === 'organize'
      ? orgPct
      : Math.max(checkpoint ? checkpointPct : 0, scanPct)
    : checkpoint
      ? checkpointPct
      : phase === 'done'
        ? 100
        : 0

  const progressRightLabel = working
    ? phase === 'organize'
      ? orgProgress?.total
        ? `${progressPct}%`
        : 'Working…'
      : scanPhase === 'cluster' || scanPhase === 'exact-ready'
        ? 'Working…'
        : `${progressPct}%`
    : checkpoint
      ? 'Paused'
      : phase === 'done'
        ? 'Done'
        : ''

  const showProgress = working || !!checkpoint || (phase === 'done' && !checkpoint && !!progressLabel)
  const progressPaused = !working && !!checkpoint

  return (
    <div className="clean-sort-layout">
      <section className="panel">
        <div className="panel-header">
          <h2>Tidy up</h2>
        </div>
        <div className="panel-body">
          <div className="field">
            <label>Photos from{folders.length ? ` (${folders.length})` : ''}</label>
            <div className="folders">
              {folders.length ? (
                folders.map((f) => (
                  <div className="folder-item" key={f}>
                    {f}
                  </div>
                ))
              ) : (
                <div className="empty-hint">Add folders to tidy</div>
              )}
            </div>
            <div className="row" style={{ marginTop: 8 }} data-tour="tour-add-folders">
              <button className="btn" disabled={busy} onClick={() => void addFolders()}>
                Add folders…
              </button>
              <button
                className="btn btn-ghost"
                disabled={busy || !folders.length}
                onClick={() => setFolders([])}
              >
                Clear
              </button>
            </div>
          </div>

          <div className="field" data-tour="tour-destination">
            <label>Save sorted folders into</label>
            <div className="folders">
              {destination ? (
                <div className="folder-item">{destination}</div>
              ) : (
                <div className="empty-hint">Choose a destination</div>
              )}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn" disabled={busy} onClick={() => void pickDestination()}>
                Choose folder…
              </button>
            </div>
          </div>

          <div className="field">
            <MoreOptions label="More sorting options">
              <label>How deep should place folders go?</label>
              <select
                value={placeDepth}
                disabled={busy}
                onChange={(e) => setPlaceDepth(e.target.value as PlaceDepth)}
              >
                <option value="city">Include cities (recommended)</option>
                <option value="state">Stop at state / region</option>
                <option value="country">Country or state year only</option>
              </select>
              <div className="empty-hint" style={{ marginTop: 6 }}>
                Preview: {folderPreview}
              </div>

              <label style={{ marginTop: 12, display: 'block' }}>When sorting</label>
              <label className="check">
                <input
                  type="radio"
                  checked={mode === 'copy'}
                  disabled={busy}
                  onChange={() => setMode('copy')}
                />
                Copy (safer - keeps originals)
              </label>
              <label className="check">
                <input
                  type="radio"
                  checked={mode === 'move'}
                  disabled={busy}
                  onChange={() => setMode('move')}
                />
                Move files
              </label>
              <label className="check" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={matchPriorScans}
                  disabled={busy}
                  onChange={(e) => setMatchPriorScans(e.target.checked)}
                />
                Flag copies of photos found in earlier scans
              </label>
              <div className="empty-hint" style={{ marginTop: 4 }}>
                If this folder repeats files you’ve already tidied elsewhere, keep the older copy and
                mark the new one for the Recycle Bin.
              </div>
            </MoreOptions>
          </div>

          <div className="field scan-panel" data-tour="tour-scan">
            <label>Next step</label>
            {checkpoint && !busy ? (
              <div className="scan-checkpoint">
                Saved at {checkpoint.filesChecked.toLocaleString()} /{' '}
                {checkpoint.filesTotal.toLocaleString()}
                {checkpoint.groupsFound
                  ? ` · ${checkpoint.groupsFound.toLocaleString()} groups`
                  : ''}
                {checkpoint.updatedAt
                  ? ` · ${new Date(checkpoint.updatedAt).toLocaleString()}`
                  : ''}
              </div>
            ) : null}

            <div className="scan-actions">
              {busy ? (
                <>
                  <button type="button" className="btn" onClick={() => void pauseScan()}>
                    Pause
                  </button>
                  <span className="scan-live-status">
                    {phase === 'organize'
                      ? 'Planning folders…'
                      : scanPhase === 'cluster'
                        ? 'Finding look-alikes…'
                        : 'Scanning…'}
                  </span>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void scanEverything()}
                  >
                    {checkpoint ? 'Resume scan' : 'Scan for duplicates'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!folders.length || !destination}
                    onClick={() => void planFolders()}
                    title={
                      !destination
                        ? 'Choose where sorted folders should go first'
                        : 'Build folders after you’ve cleared extras'
                    }
                  >
                    Plan folders
                  </button>
                </>
              )}
            </div>

            {showProgress && progressLabel ? (
              <div
                className={`progress-wrap scan-progress${progressPaused ? ' progress-paused' : ''}${
                  !working && phase === 'done' && !checkpoint ? ' progress-done' : ''
                }`}
              >
                <div className="progress-label">
                  <span>{progressLabel}</span>
                  <span>{progressRightLabel}</span>
                </div>
                <div className="progress-bar">
                  <span style={{ width: `${Math.max(progressPct, working ? 3 : 0)}%` }} />
                </div>
              </div>
            ) : null}

            <MoreOptions label={busy ? 'Scan stuck?' : 'Clear progress'}>
              {busy ? (
                <>
                  <p className="empty-hint" style={{ marginTop: 0 }}>
                    Only if Pause does nothing and the bar hasn’t moved for a long time. Keeps your
                    fingerprints and checkpoint.
                  </p>
                  <button type="button" className="btn" onClick={() => void resetProgress()}>
                    Unlock scan
                  </button>
                </>
              ) : (
                <>
                  <p className="empty-hint" style={{ marginTop: 0 }}>
                    Clears the on-screen groups and saved pause point. Fingerprints stay cached so the
                    next scan is still fast.
                  </p>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => void resetProgress()}
                  >
                    Clear saved progress
                  </button>
                </>
              )}
            </MoreOptions>
          </div>
        </div>
      </section>
      <section className="panel clean-sort-results">
        <div className="panel-header">
          <h2>Results</h2>
          <div className="chip-row">
            <button
              className={`chip${view === 'dupes' ? ' active' : ''}`}
              onClick={() => setView('dupes')}
            >
              Duplicates ({groups.length})
            </button>
            <button
              className={`chip${view === 'sort' ? ' active' : ''}`}
              onClick={() => setView('sort')}
            >
              Sort plan ({plan.length})
            </button>
          </div>
        </div>

        <div className="panel-body">
          {view === 'dupes' ? (
            !groups.length ? (
              <div className="empty-state">
                <h3>{busy && phase === 'dupes' ? 'Still checking…' : 'No duplicate results yet'}</h3>
                <p>
                  {busy && phase === 'dupes'
                    ? 'Matches show up here as they’re found. Don’t click Scan again - that restarts from zero.'
                    : 'Run Scan to find extras worth clearing.'}
                </p>
              </div>
            ) : (
              <div className="clean-sort-split">
                <div className="group-list">
                  {mixedMediaCount > 0 ? (
                    <div style={{ marginBottom: 8 }}>
                      <MoreOptions label="Cleanup helpers">
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={removePhotoVideoPairs}
                        >
                          Remove photo+video pairs ({mixedMediaCount})
                        </button>
                      </MoreOptions>
                    </div>
                  ) : null}
                  {groups.map((g) => {
                    const marked = g.members.filter((m) => m.selected).length
                    const skipped = marked === 0
                    return (
                      <div
                        key={g.id}
                        className={`group-card${activeGroup?.id === g.id ? ' active' : ''}${skipped ? ' skipped' : ''}`}
                        data-group-id={g.id}
                        onClick={() => setActiveId(g.id)}
                      >
                        <div className="group-top">
                          <span className={`badge badge-${g.matchType}`}>
                            {g.matchType === 'exact' ? 'EXACT' : 'LOOK-ALIKE'}
                          </span>
                          <button
                            type="button"
                            className={`group-toggle${skipped ? ' is-keep' : ' is-marked'}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleGroupMarks(g.id)
                            }}
                          >
                            {skipped ? 'Keep all' : `${marked} marked`}
                          </button>
                        </div>
                        <div className="group-meta">
                          {g.members.length} files · {formatBytes(g.wastedBytes)} extra
                          <br />
                          {g.reason}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="clean-sort-review">
                  {!activeGroup ? (
                    <div className="empty-hint">Pick a group</div>
                  ) : (
                    <>
                      <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
                        <button
                          type="button"
                          className={`group-toggle${activeGroup.members.some((m) => m.selected) ? ' is-marked' : ' is-keep'}`}
                          onClick={() => toggleGroupMarks(activeGroup.id)}
                        >
                          {activeGroup.members.some((m) => m.selected)
                            ? `${activeGroup.members.filter((m) => m.selected).length} marked · keep all?`
                            : 'Keep all · mark extras?'}
                        </button>
                        <button
                          className="btn btn-primary"
                          disabled={activeGroup.members.length < 2}
                          onClick={() => setCompareOpen(true)}
                        >
                          Compare larger
                        </button>
                      </div>
                      <div className="preview-grid">
                        {activeGroup.members.slice(0, reviewLimit).map((m) => (
                          <div
                            key={m.path}
                            className={`preview-card${m.isKeep ? ' keep' : ''}${m.selected ? ' marked' : ''}`}
                          >
                            <Thumb
                              path={m.path}
                              onOpen={() => {
                                if (activeGroup.members.length >= 2) setCompareOpen(true)
                                else void window.dupeApi.openPath(m.path)
                              }}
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
                                    {m.width > 0 && m.height > 0
                                      ? `${m.width}×${m.height}`
                                      : 'Unknown'}
                                  </strong>
                                </div>
                                <div>
                                  Plan{' '}
                                  <strong>
                                    {m.isKeep ? 'Keep' : m.selected ? 'Recycle later' : '-'}
                                  </strong>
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
                                  onClick={() => void window.dupeApi.openPath(m.path)}
                                >
                                  Open
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                      {activeGroup.members.length > reviewLimit ? (
                        <button
                          className="btn"
                          style={{ marginTop: 10 }}
                          onClick={() => setReviewLimit((n) => n + 12)}
                        >
                          Show more ({activeGroup.members.length - reviewLimit} left)
                        </button>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            )
          ) : !plan.length ? (
            <div className="empty-state">
              <h3>No sort plan yet</h3>
              <p>Scan to suggest trip folders such as France 2024\Paris or California\Los Angeles 2023.</p>
            </div>
          ) : (
            <div className="sort-plan-list">
              {audit ? (
                <p className="activity-lead">
                  {plan.length.toLocaleString()} files → {folderGroups.length.toLocaleString()}{' '}
                  folders
                  {audit.balanced ? '' : ' · check validation messages before copying'}
                  {' · '}
                  drag a photo onto another folder to reassign before you copy/move
                </p>
              ) : null}
              {folderGroups.map((fg) => {
                const open = !!expandedDirs[fg.relativeDir]
                return (
                  <div
                    key={fg.relativeDir}
                    className={`sort-folder${open ? ' is-open' : ''}${dragPath ? ' is-drop-target' : ''}`}
                    onDragOver={(e) => {
                      if (!dragPath) return
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      const path = e.dataTransfer.getData('text/plain') || dragPath
                      setDragPath(null)
                      if (!path || path.startsWith('__dir__:')) return
                      if (plan.find((p) => p.sourcePath === path)?.relativeDir === fg.relativeDir) {
                        return
                      }
                      movePlanItems([path], fg.relativeDir)
                    }}
                  >
                    <button
                      type="button"
                      className="sort-folder-toggle"
                      aria-expanded={open}
                      onClick={() => toggleDir(fg.relativeDir)}
                    >
                      <span className="sort-folder-chevron" aria-hidden>
                        {open ? '▾' : '▸'}
                      </span>
                      <span className="sort-folder-meta">
                        <span className="name">{fg.relativeDir || '(root)'}</span>
                        <span className="empty-hint">
                          {fg.items.length} files · {formatBytes(fg.bytes)}
                          {open ? '' : ' · drop photos here to reassign'}
                        </span>
                      </span>
                    </button>
                    {open ? (
                      <div className="sort-folder-grid">
                        {fg.items.map((item) => (
                          <div
                            key={item.sourcePath}
                            className="sort-folder-tile"
                            draggable
                            onDragStart={(e) => {
                              setDragPath(item.sourcePath)
                              e.dataTransfer.setData('text/plain', item.sourcePath)
                              e.dataTransfer.effectAllowed = 'move'
                            }}
                            onDragEnd={() => setDragPath(null)}
                            style={{
                              opacity: dragPath === item.sourcePath ? 0.5 : 1
                            }}
                            title={`Drag to another folder · ${item.fileName}`}
                          >
                            <Thumb path={item.sourcePath} size={120} />
                            <div className="sort-folder-tile-body">
                              <div className="name">{item.fileName}</div>
                              <select
                                className="field"
                                value={item.relativeDir}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const next = e.target.value
                                  if (next && next !== item.relativeDir) {
                                    movePlanItems([item.sourcePath], next)
                                  }
                                }}
                              >
                                {folderGroups.map((opt) => (
                                  <option key={opt.relativeDir} value={opt.relativeDir}>
                                    {opt.relativeDir}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="footer" style={{ margin: 12 }}>
          <div className={`footer-left status-${statusTone}`}>
            {busy
              ? scanProgress?.message ?? orgProgress?.message ?? status
              : status}
          </div>
          <div className="row">
            {view === 'dupes' ? (
              <>
                <span className="empty-hint">
                  {markedCount} marked · {formatBytes(markedBytes)}
                </span>
                <button
                  className="btn btn-danger"
                  disabled={!markedCount || deleting || busy}
                  onClick={() => void moveMarkedToTrash()}
                >
                  {deleting ? 'Moving…' : 'Move to Recycle Bin'}
                </button>
              </>
            ) : (
              <button
                className="btn btn-primary"
                disabled={!plan.length || busy || deleting}
                onClick={() => void applyOrganize()}
              >
                {mode === 'copy' ? 'Copy into folders' : 'Move into folders'}
              </button>
            )}
          </div>
        </div>
      </section>

      {compareOpen && activeGroup ? (
        <CompareModal
          group={activeGroup}
          onClose={() => setCompareOpen(false)}
          onUpdateMember={(path, patch) => updateMember(activeGroup.id, path, patch)}
          onKeep={(path) => keepMember(activeGroup.id, path)}
          onNextGroup={() => {
            const idx = groups.findIndex((g) => g.id === activeGroup.id)
            const next = groups[idx + 1] ?? groups[0]
            if (next) setActiveId(next.id)
          }}
          onPrevGroup={() => {
            const idx = groups.findIndex((g) => g.id === activeGroup.id)
            const prev = groups[idx - 1] ?? groups[groups.length - 1]
            if (prev) setActiveId(prev.id)
          }}
        />
      ) : null}
    </div>
  )
}
