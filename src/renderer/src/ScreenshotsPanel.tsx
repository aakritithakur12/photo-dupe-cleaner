import { useEffect, useMemo, useState } from 'react'
import type {
  OrganizeAudit,
  OrganizePlanItem,
  OrganizeProgress,
  ScreenshotLayout
} from '../../shared/types'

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

type Bucket = 'screenshots' | 'other'

function itemBucket(item: OrganizePlanItem): Bucket | null {
  const dir = item.relativeDir.replace(/\\/g, '/')
  if (item.isScreenshot || dir.startsWith('Screenshots/') || dir === 'Screenshots') {
    return 'screenshots'
  }
  if (dir.startsWith('Other/') || dir === 'Other') return 'other'
  if (!item.country && !item.state && !item.city && !item.isScreenshot) return 'other'
  return null
}

export default function ScreenshotsPanel(): JSX.Element {
  const [folders, setFolders] = useState<string[]>(() => {
    try {
      const raw = sessionStorage.getItem('pdc-shots-folders')
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [destination, setDestination] = useState<string>(() => {
    try {
      return sessionStorage.getItem('pdc-shots-dest') ?? ''
    } catch {
      return ''
    }
  })
  const [screenshotLayout, setScreenshotLayout] = useState<ScreenshotLayout>('app-year')
  const [mode, setMode] = useState<'copy' | 'move'>('copy')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [bucket, setBucket] = useState<Bucket>('screenshots')
  const [plan, setPlan] = useState<OrganizePlanItem[]>([])
  const [marked, setMarked] = useState<Set<string>>(() => new Set())
  const [audit, setAudit] = useState<OrganizeAudit | null>(null)
  const [orgProgress, setOrgProgress] = useState<OrganizeProgress | null>(null)
  const [status, setStatus] = useState(
    'Find screenshots and photos with no place info - sort them separately from trips.'
  )
  const [statusTone, setStatusTone] = useState<'neutral' | 'ok' | 'busy' | 'warn'>('neutral')

  useEffect(() => {
    try {
      sessionStorage.setItem('pdc-shots-folders', JSON.stringify(folders))
    } catch {
      /* ignore */
    }
  }, [folders])

  useEffect(() => {
    try {
      if (destination) sessionStorage.setItem('pdc-shots-dest', destination)
      else sessionStorage.removeItem('pdc-shots-dest')
    } catch {
      /* ignore */
    }
  }, [destination])

  useEffect(() => {
    return window.dupeApi.onOrganizeProgress((p) => setOrgProgress(p))
  }, [])

  function announce(message: string, tone: 'neutral' | 'ok' | 'busy' | 'warn' = 'neutral'): void {
    setStatus(message)
    setStatusTone(tone)
  }

  const filtered = useMemo(() => {
    return plan.filter((item) => itemBucket(item) === bucket)
  }, [plan, bucket])

  const folderGroups = useMemo(() => {
    const map = new Map<string, OrganizePlanItem[]>()
    for (const item of filtered) {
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
  }, [filtered])

  const shotCount = useMemo(
    () => plan.filter((i) => itemBucket(i) === 'screenshots').length,
    [plan]
  )
  const otherCount = useMemo(() => plan.filter((i) => itemBucket(i) === 'other').length, [plan])

  const markedCount = marked.size
  const markedBytes = useMemo(() => {
    let sum = 0
    for (const item of plan) {
      if (marked.has(item.sourcePath)) sum += item.size
    }
    return sum
  }, [plan, marked])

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

  async function scan(): Promise<void> {
    if (!folders.length) {
      announce('Add at least one folder first.', 'warn')
      return
    }
    if (!destination) {
      announce('Choose where sorted folders should go.', 'warn')
      return
    }

    setBusy(true)
    setPlan([])
    setAudit(null)
    setMarked(new Set())
    announce('Looking for screenshots and no-place files…', 'busy')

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
        screenshotLayout,
        placeDepth: 'city',
        minPhotosForCity: 15,
        minPhotosForCategory: 12,
        senseCategories: false,
        useVisionCategories: false,
        renameFiles: false
      })

      const kept = org.items.filter((item) => itemBucket(item) != null)
      // Re-home any leftover no-place items that landed outside Other/
      const normalized = kept.map((item) => {
        if (itemBucket(item) !== 'other') return item
        const dir = item.relativeDir.replace(/\\/g, '/')
        if (dir.startsWith('Other/') || dir === 'Other') return item
        const year =
          item.takenAt != null ? String(new Date(item.takenAt).getFullYear()) : 'Unknown date'
        const relativeDir = `Other\\${year}`
        return {
          ...item,
          relativeDir,
          destPath: destination.replace(/[\\/]+$/, '') + '\\' + relativeDir + '\\' + item.fileName
        }
      })

      setPlan(normalized)
      setAudit(org.audit)
      const shots = normalized.filter((i) => itemBucket(i) === 'screenshots').length
      const other = normalized.filter((i) => itemBucket(i) === 'other').length
      setBucket(shots > 0 ? 'screenshots' : 'other')
      announce(
        `Found ${shots.toLocaleString()} screenshots · ${other.toLocaleString()} with no place.`,
        'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Scan failed.', 'warn')
    } finally {
      setBusy(false)
    }
  }

  function toggleMark(path: string): void {
    setMarked((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function markAllVisible(): void {
    setMarked((prev) => {
      const next = new Set(prev)
      for (const item of filtered) next.add(item.sourcePath)
      return next
    })
  }

  function clearMarks(): void {
    setMarked(new Set())
  }

  async function moveMarkedToTrash(): Promise<void> {
    const paths = [...marked]
    if (!paths.length) return
    if (
      !confirm(
        `Move ${paths.length} file(s) (${formatBytes(markedBytes)}) to the Recycle Bin?\n\nYou can restore them from the Recycle Bin if needed.`
      )
    ) {
      return
    }

    setDeleting(true)
    announce(`Moving ${paths.length} file(s) to Recycle Bin…`, 'busy')
    try {
      const result = await window.dupeApi.deleteToTrash(paths)
      const deleted = new Set(result.deleted)
      setPlan((prev) => prev.filter((i) => !deleted.has(i.sourcePath)))
      setMarked((prev) => {
        const next = new Set(prev)
        for (const p of deleted) next.delete(p)
        return next
      })
      announce(
        result.failed.length
          ? `Moved ${result.deleted.length}; ${result.failed.length} failed.`
          : `Moved ${result.deleted.length} to Recycle Bin.`,
        result.failed.length ? 'warn' : 'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Delete failed.', 'warn')
    } finally {
      setDeleting(false)
    }
  }

  async function applyOrganize(): Promise<void> {
    if (!plan.length || !destination) return
    const folderN = new Set(plan.map((i) => i.relativeDir)).size
    const ok = confirm(
      mode === 'copy'
        ? `Copy ${plan.length} file(s) into ${folderN} folders under:\n${destination}\n\nOriginals stay where they are.`
        : `MOVE ${plan.length} file(s) into ${folderN} folders under:\n${destination}`
    )
    if (!ok) return

    setBusy(true)
    announce(mode === 'copy' ? 'Copying…' : 'Moving…', 'busy')
    try {
      const result = await window.dupeApi.applyOrganizePlan(plan, mode)
      announce(
        mode === 'copy'
          ? `Copied ${result.copied} file(s).`
          : `Moved ${result.moved} file(s).`,
        'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Organize failed.', 'warn')
    } finally {
      setBusy(false)
    }
  }

  const pct =
    orgProgress && orgProgress.total > 0
      ? Math.round((orgProgress.scanned / orgProgress.total) * 100)
      : busy
        ? 5
        : 0

  return (
    <div className="clean-sort-layout">
      <section className="panel">
        <div className="panel-header">
          <h2>Screenshots</h2>
        </div>
        <div className="panel-body">
          <p className="activity-lead">
            Sort screenshots into <strong>Screenshots\…</strong> and files with no place into{' '}
            <strong>Other\Year</strong> - keep them out of trip folders.
          </p>

          <div className="field">
            <label>Look in{folders.length ? ` (${folders.length})` : ''}</label>
            <div className="folders">
              {folders.length ? (
                folders.map((f) => (
                  <div className="folder-item" key={f}>
                    {f}
                  </div>
                ))
              ) : (
                <div className="empty-hint">Add folders to scan</div>
              )}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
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

          <div className="field">
            <label>Save into</label>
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
            <label>Screenshot folders</label>
            <select
              value={screenshotLayout}
              disabled={busy}
              onChange={(e) => setScreenshotLayout(e.target.value as ScreenshotLayout)}
            >
              <option value="app-year">By app, then year</option>
              <option value="year">By year only</option>
            </select>
          </div>

          <div className="field">
            <label>When sorting</label>
            <label className="check">
              <input
                type="radio"
                checked={mode === 'copy'}
                disabled={busy}
                onChange={() => setMode('copy')}
              />
              Copy (safer)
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
          </div>

          <button
            className="btn btn-primary"
            style={{ width: '100%' }}
            disabled={busy}
            onClick={() => void scan()}
          >
            {busy ? 'Scanning…' : 'Scan'}
          </button>

          {(busy || orgProgress) && (
            <div className="progress-wrap" style={{ marginTop: 10 }}>
              <div className="progress-label">
                <span>{orgProgress?.message ?? 'Working…'}</span>
                <span>{pct}%</span>
              </div>
              <div className="progress-bar">
                <span style={{ width: `${Math.max(pct, 5)}%` }} />
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="panel clean-sort-results">
        <div className="panel-header">
          <h2>Results</h2>
          <div className="chip-row">
            <button
              className={`chip${bucket === 'screenshots' ? ' active' : ''}`}
              onClick={() => setBucket('screenshots')}
            >
              Screenshots ({shotCount})
            </button>
            <button
              className={`chip${bucket === 'other' ? ' active' : ''}`}
              onClick={() => setBucket('other')}
            >
              No place ({otherCount})
            </button>
          </div>
        </div>

        <div className="panel-body">
          {!plan.length ? (
            <div className="empty-state">
              <h3>Nothing listed yet</h3>
              <p>Scan to find screenshots and photos without place info.</p>
            </div>
          ) : !folderGroups.length ? (
            <div className="empty-state">
              <h3>None in this list</h3>
              <p>Try the other tab above.</p>
            </div>
          ) : (
            <div className="cleanup-list">
              {audit ? (
                <p className="activity-lead">
                  Showing {filtered.length.toLocaleString()} of {plan.length.toLocaleString()}{' '}
                  files · {folderGroups.length} folders
                </p>
              ) : null}
              <div className="row" style={{ marginBottom: 8 }}>
                <button className="btn" disabled={busy} onClick={() => markAllVisible()}>
                  Mark all shown
                </button>
                <button className="btn btn-ghost" disabled={!markedCount} onClick={() => clearMarks()}>
                  Clear marks
                </button>
              </div>
              {folderGroups.map((fg) => (
                <div key={fg.relativeDir} className="cleanup-row" style={{ flexDirection: 'column' }}>
                  <div className="cleanup-main" style={{ width: '100%' }}>
                    <div className="name">{fg.relativeDir || '(root)'}</div>
                    <div className="empty-hint">
                      {fg.items.length} files · {formatBytes(fg.bytes)}
                    </div>
                  </div>
                  <div style={{ width: '100%', marginTop: 8 }}>
                    {fg.items.slice(0, 8).map((item) => (
                      <label
                        key={item.sourcePath}
                        className="check"
                        style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 4 }}
                      >
                        <input
                          type="checkbox"
                          checked={marked.has(item.sourcePath)}
                          onChange={() => toggleMark(item.sourcePath)}
                        />
                        <span>
                          <span className="name">{item.fileName}</span>
                          <br />
                          <span className="empty-hint">{item.sourcePath}</span>
                        </span>
                      </label>
                    ))}
                    {fg.items.length > 8 ? (
                      <div className="empty-hint">+{fg.items.length - 8} more in this folder</div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="footer" style={{ margin: 12 }}>
          <div className={`footer-left status-${statusTone}`}>{status}</div>
          <div className="row">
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
            <button
              className="btn btn-primary"
              disabled={!plan.length || busy || deleting}
              onClick={() => void applyOrganize()}
            >
              {mode === 'copy' ? 'Copy into folders' : 'Move into folders'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
