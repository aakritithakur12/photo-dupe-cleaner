import { useEffect, useMemo, useState } from 'react'
import type { CleanupCandidate, CleanupProgress, CleanupResult } from '../../shared/types'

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

function formatDuration(sec: number | null): string {
  if (sec == null) return '-'
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}m ${s}s`
}

type ListKind = 'short' | 'largest' | 'empty'

export default function CleanupPanel(): JSX.Element {
  const [folders, setFolders] = useState<string[]>(() => {
    try {
      const raw = sessionStorage.getItem('pdc-cleanup-folders')
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [shortMaxSec, setShortMaxSec] = useState(2.5)
  const [scanning, setScanning] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [progress, setProgress] = useState<CleanupProgress | null>(null)
  const [result, setResult] = useState<CleanupResult | null>(null)
  const [listKind, setListKind] = useState<ListKind>('short')
  const [status, setStatus] = useState(
    'Scan folders for large files, short clips, and empty files. Nothing is deleted until you confirm.'
  )
  const [statusTone, setStatusTone] = useState<'neutral' | 'ok' | 'busy' | 'warn'>('neutral')

  useEffect(() => {
    return window.dupeApi.onCleanupProgress((p) => setProgress(p))
  }, [])

  useEffect(() => {
    try {
      sessionStorage.setItem('pdc-cleanup-folders', JSON.stringify(folders))
    } catch {
      /* ignore */
    }
  }, [folders])

  function announce(message: string, tone: 'neutral' | 'ok' | 'busy' | 'warn' = 'neutral'): void {
    setStatus(message)
    setStatusTone(tone)
  }

  const rows = useMemo(() => {
    if (!result) return [] as CleanupCandidate[]
    if (listKind === 'short') return result.shortVideos
    if (listKind === 'empty') return result.empty
    return result.largest
  }, [result, listKind])

  const selectedCount = useMemo(
    () =>
      (result?.largest ?? [])
        .concat(result?.shortVideos ?? [])
        .concat(result?.empty ?? [])
        .filter((c) => c.selected).length,
    [result]
  )

  const selectedBytes = useMemo(() => {
    if (!result) return 0
    const all = [...result.largest, ...result.shortVideos, ...result.empty]
    const seen = new Set<string>()
    let sum = 0
    for (const c of all) {
      if (!c.selected || seen.has(c.path)) continue
      seen.add(c.path)
      sum += c.size
    }
    return sum
  }, [result])

  function updateCandidate(path: string, selected: boolean): void {
    setResult((prev) => {
      if (!prev) return prev
      const patch = (list: CleanupCandidate[]): CleanupCandidate[] =>
        list.map((c) => (c.path === path ? { ...c, selected } : c))
      return {
        ...prev,
        largest: patch(prev.largest),
        shortVideos: patch(prev.shortVideos),
        empty: patch(prev.empty)
      }
    })
  }

  function setListSelected(kind: ListKind, selected: boolean): void {
    setResult((prev) => {
      if (!prev) return prev
      const patch = (list: CleanupCandidate[]): CleanupCandidate[] =>
        list.map((c) => ({ ...c, selected }))
      if (kind === 'short') return { ...prev, shortVideos: patch(prev.shortVideos) }
      if (kind === 'empty') return { ...prev, empty: patch(prev.empty) }
      return { ...prev, largest: patch(prev.largest) }
    })
  }

  async function addFolders(): Promise<void> {
    const picked = await window.dupeApi.selectFolders()
    if (!picked.length) {
      announce('No folder selected.', 'warn')
      return
    }
    setFolders((prev) => [...new Set([...prev, ...picked])])
    announce('Folders added - ready to scan.', 'ok')
  }

  async function startScan(): Promise<void> {
    if (!folders.length) {
      announce('Add at least one folder first.', 'warn')
      return
    }
    setScanning(true)
    setResult(null)
    announce('Scanning for large files, short clips, and empty files…', 'busy')
    try {
      const data = await window.dupeApi.startCleanupScan({
        folders,
        shortVideoMaxSec: shortMaxSec,
        topLargest: 150
      })
      setResult(data)
      setListKind(data.shortVideos.length ? 'short' : data.largest.length ? 'largest' : 'empty')
      announce(
        `Found ${data.shortVideos.length} short clips · ${data.largest.length} large files · ${data.empty.length} empty`,
        'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Scan failed.', 'warn')
    } finally {
      setScanning(false)
    }
  }

  async function moveMarked(): Promise<void> {
    if (!result || deleting) return
    const paths = [
      ...new Set(
        [...result.largest, ...result.shortVideos, ...result.empty]
          .filter((c) => c.selected)
          .map((c) => c.path)
      )
    ]
    if (!paths.length) return
    const confirmed = window.confirm(
      `Move ${paths.length} file(s) (${formatBytes(selectedBytes)}) to the Recycle Bin?\n\nYou can restore them later from the Recycle Bin.`
    )
    if (!confirmed) return

    setDeleting(true)
    announce(`Moving ${paths.length.toLocaleString()} file(s) to the Recycle Bin…`, 'busy')
    try {
      const out = await window.dupeApi.deleteToTrash(paths)
      const gone = new Set(out.deleted)
      setResult((prev) => {
        if (!prev) return prev
        const keep = (list: CleanupCandidate[]): CleanupCandidate[] =>
          list.filter((c) => !gone.has(c.path))
        return {
          ...prev,
          largest: keep(prev.largest),
          shortVideos: keep(prev.shortVideos),
          empty: keep(prev.empty),
          stats: {
            ...prev.stats,
            largestCount: keep(prev.largest).length,
            shortCount: keep(prev.shortVideos).length,
            emptyCount: keep(prev.empty).length
          }
        }
      })
      announce(
        out.failed.length
          ? `Moved ${out.deleted.length} · ${out.failed.length} couldn’t be moved`
          : `Moved ${out.deleted.length} file(s) to the Recycle Bin.`,
        out.failed.length ? 'warn' : 'ok'
      )
    } catch (error) {
      announce(error instanceof Error ? error.message : 'Could not move files.', 'warn')
    } finally {
      setDeleting(false)
    }
  }

  const pct =
    progress && progress.total > 0 ? Math.round((progress.scanned / progress.total) * 100) : 0

  return (
    <div className="cleanup-layout">
      <section className="panel">
        <div className="panel-header">
          <h2>Free space</h2>
        </div>
        <div className="panel-body">
          <p className="activity-lead">
            Find large photos and videos, very short clips, and empty files that may be taking up
            space.
          </p>

          <div className="field">
            <label>Folders{folders.length ? ` (${folders.length})` : ''}</label>
            <div className="folders">
              {folders.length ? (
                folders.map((f) => (
                  <div className="folder-item" key={f}>
                    {f}
                  </div>
                ))
              ) : (
                <div className="empty-hint">Choose folders to check</div>
              )}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn" onClick={() => void addFolders()} disabled={scanning}>
                Add folders…
              </button>
              <button
                className="btn btn-ghost"
                disabled={scanning || !folders.length}
                onClick={() => setFolders([])}
              >
                Clear
              </button>
            </div>
          </div>

          <div className="field">
            <label>Short video = up to {shortMaxSec}s</label>
            <div className="slider-row">
              <input
                type="range"
                min={1}
                max={5}
                step={0.5}
                value={shortMaxSec}
                disabled={scanning}
                onChange={(e) => setShortMaxSec(Number(e.target.value))}
              />
              <output>{shortMaxSec}s</output>
            </div>
          </div>

          <button
            className="btn btn-primary"
            style={{ width: '100%' }}
            disabled={scanning}
            onClick={() => void startScan()}
          >
            {scanning ? 'Scanning…' : 'Scan for large & short files'}
          </button>

          {progress && (scanning || progress.phase === 'done') && (
            <div
              className={`progress-wrap${progress.phase === 'done' ? ' progress-done' : ''}`}
              style={{ marginTop: 10 }}
            >
              <div className="progress-label">
                <span>{progress.message}</span>
                <span>{progress.phase === 'done' ? 'Done' : `${pct}%`}</span>
              </div>
              <div className="progress-bar">
                <span style={{ width: progress.phase === 'done' ? '100%' : `${pct}%` }} />
              </div>
            </div>
          )}

          {result ? (
            <div className="dash-grid" style={{ marginTop: 14 }}>
              <div className="dash-card">
                <strong>{result.stats.shortCount.toLocaleString()}</strong>
                <span>Short clips</span>
              </div>
              <div className="dash-card">
                <strong>{formatBytes(result.stats.bytesLargest)}</strong>
                <span>Top large files</span>
              </div>
              <div className="dash-card">
                <strong>{result.stats.emptyCount.toLocaleString()}</strong>
                <span>Empty files</span>
              </div>
              <div className="dash-card">
                <strong>{result.stats.filesChecked.toLocaleString()}</strong>
                <span>Files checked</span>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <section className="panel cleanup-results">
        <div className="panel-header">
          <h2>Results</h2>
          <span className="empty-hint">{rows.length} listed</span>
        </div>
        <div className="toolbar">
          <div className="chip-row">
            <button
              className={`chip${listKind === 'short' ? ' active' : ''}`}
              onClick={() => setListKind('short')}
            >
              Short clips ({result?.shortVideos.length ?? 0})
            </button>
            <button
              className={`chip${listKind === 'largest' ? ' active' : ''}`}
              onClick={() => setListKind('largest')}
            >
              Biggest files ({result?.largest.length ?? 0})
            </button>
            <button
              className={`chip${listKind === 'empty' ? ' active' : ''}`}
              onClick={() => setListKind('empty')}
            >
              Empty ({result?.empty.length ?? 0})
            </button>
          </div>
          <button
            className="btn"
            disabled={!rows.length}
            onClick={() => setListSelected(listKind, true)}
          >
            Mark all on this list
          </button>
          <button
            className="btn"
            disabled={!rows.length}
            onClick={() => setListSelected(listKind, false)}
          >
            Unmark this list
          </button>
        </div>
        <div className="panel-body">
          {!result ? (
            <div className="empty-state">
              <h3>No results yet</h3>
              <p>Add folders, then scan for large files, short clips, and empty files.</p>
            </div>
          ) : !rows.length ? (
            <div className="empty-state">
              <h3>Nothing in this list</h3>
              <p>Try another tab, or scan different folders.</p>
            </div>
          ) : (
            <div className="cleanup-list">
              {rows.map((c) => (
                <div key={c.path} className={`cleanup-row${c.selected ? ' marked' : ''}`}>
                  <label className="check" style={{ marginBottom: 0 }}>
                    <input
                      type="checkbox"
                      checked={c.selected}
                      onChange={(e) => updateCandidate(c.path, e.target.checked)}
                    />
                    Mark later
                  </label>
                  <div className="cleanup-main">
                    <div className="name">{c.name}</div>
                    <div className="path">{c.folder}</div>
                    <div className="empty-hint">{c.reason}</div>
                  </div>
                  <div className="cleanup-meta">
                    <strong>{formatBytes(c.size)}</strong>
                    <span>{c.mediaKind === 'video' ? formatDuration(c.durationSec) : 'Photo'}</span>
                  </div>
                  <div className="row">
                    <button className="btn" onClick={() => void window.dupeApi.openPath(c.path)}>
                      Open
                    </button>
                    <button
                      className="btn"
                      onClick={() => void window.dupeApi.showInFolder(c.path)}
                    >
                      Folder
                    </button>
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
              {selectedCount} marked · {formatBytes(selectedBytes)}
            </span>
            <button
              className="btn btn-danger"
              disabled={!selectedCount || deleting || scanning}
              onClick={() => void moveMarked()}
            >
              {deleting ? 'Moving…' : 'Move to Recycle Bin'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
