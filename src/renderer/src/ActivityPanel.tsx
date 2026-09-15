import { useCallback, useEffect, useState } from 'react'
import type { ActivityEvent, ActivitySummary } from '../../shared/types'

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

function formatWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    })
  } catch {
    return iso
  }
}

function eventTitle(e: ActivityEvent): string {
  if (e.kind === 'scan') return 'Scan finished'
  if (e.kind === 'trash') return 'Moved to Recycle Bin'
  return e.mode === 'copy' ? 'Copied into folders' : 'Moved into folders'
}

function eventBody(e: ActivityEvent): string {
  if (e.kind === 'scan') {
    return [
      `${e.filesScanned.toLocaleString()} files`,
      `${e.groupsFound.toLocaleString()} groups`,
      `${e.duplicateFiles.toLocaleString()} extras`,
      `${formatBytes(e.reclaimableBytes)} to free`
    ].join(' · ')
  }
  if (e.kind === 'trash') {
    return [
      `${e.succeeded.toLocaleString()} moved`,
      e.failed ? `${e.failed.toLocaleString()} failed` : null,
      formatBytes(e.bytes),
      `${e.groupsRemaining.toLocaleString()} groups left`
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return [
    `${e.succeeded.toLocaleString()} done`,
    e.failed ? `${e.failed.toLocaleString()} failed` : null,
    e.destination
  ]
    .filter(Boolean)
    .join(' · ')
}

function eventKindLabel(kind: ActivityEvent['kind']): string {
  if (kind === 'scan') return 'Scan'
  if (kind === 'trash') return 'Delete'
  return 'Organize'
}

const emptySummary: ActivitySummary = {
  scans: 0,
  filesScanned: 0,
  groupsFound: 0,
  trashAttempted: 0,
  trashSucceeded: 0,
  trashFailed: 0,
  bytesReclaimed: 0,
  organizeSucceeded: 0,
  organizeFailed: 0,
  eventCount: 0
}

export default function ActivityPanel({ active = true }: { active?: boolean }): JSX.Element {
  const [events, setEvents] = useState<ActivityEvent[]>([])
  const [summary, setSummary] = useState<ActivitySummary>(emptySummary)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const data = await window.dupeApi.listActivity()
      setEvents(data.events)
      setSummary(data.summary)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active) void refresh()
  }, [active, refresh])

  useEffect(() => {
    return window.dupeApi.onActivityUpdated(() => {
      if (active) void refresh()
    })
  }, [active, refresh])

  async function clearHistory(): Promise<void> {
    if (!window.confirm('Clear all activity history? This cannot be undone.')) return
    const data = await window.dupeApi.clearActivity()
    setEvents(data.events)
    setSummary(data.summary)
  }

  return (
    <div className="activity-layout">
      <section className="panel">
        <div className="panel-header">
          <h2>Summary</h2>
          <div className="row">
            <button
              className="btn btn-ghost"
              onClick={() => window.dispatchEvent(new Event('pdc-start-tour'))}
            >
              Replay tour
            </button>
            <button className="btn" onClick={() => void refresh()} disabled={loading}>
              Refresh
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => void clearHistory()}
              disabled={!events.length}
            >
              Clear
            </button>
          </div>
        </div>
        <div className="panel-body">
          <p className="activity-lead">
            A log of duplicate scans, free-space reviews, and Recycle Bin moves on this computer.
          </p>
          <div className="dash-grid">
            <div className="dash-card">
              <strong>{summary.trashSucceeded.toLocaleString()}</strong>
              <span>Moved to Recycle Bin</span>
            </div>
            <div className="dash-card">
              <strong>{formatBytes(summary.bytesReclaimed)}</strong>
              <span>Space cleared</span>
            </div>
            <div className="dash-card">
              <strong>{summary.trashFailed.toLocaleString()}</strong>
              <span>Couldn’t move</span>
            </div>
            <div className="dash-card">
              <strong>{summary.scans.toLocaleString()}</strong>
              <span>Scans</span>
            </div>
            <div className="dash-card">
              <strong>{summary.filesScanned.toLocaleString()}</strong>
              <span>Files checked</span>
            </div>
            <div className="dash-card">
              <strong>
                {(summary.organizeSucceeded + summary.organizeFailed).toLocaleString()}
              </strong>
              <span>Organize actions</span>
            </div>
          </div>
        </div>
      </section>

      <section className="panel activity-log-panel">
        <div className="panel-header">
          <h2>Recent activity</h2>
          <span className="empty-hint">{events.length}</span>
        </div>
        <div className="panel-body activity-log">
          {loading && !events.length ? (
            <div className="empty-hint">Loading…</div>
          ) : !events.length ? (
            <div className="empty-state">
              <h3>Nothing here yet</h3>
              <p>After you scan or move files to the Recycle Bin, it shows up here.</p>
            </div>
          ) : (
            events.map((e) => (
              <article key={e.id} className={`activity-row kind-${e.kind}`}>
                <div className="activity-row-top">
                  <span className={`activity-pill kind-${e.kind}`}>{eventKindLabel(e.kind)}</span>
                  <strong>{eventTitle(e)}</strong>
                  <time dateTime={e.at}>{formatWhen(e.at)}</time>
                </div>
                <p>{eventBody(e)}</p>
                {e.note ? <p className="empty-hint">{e.note}</p> : null}
              </article>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
