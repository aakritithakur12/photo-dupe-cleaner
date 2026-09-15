import { useEffect, useMemo, useState } from 'react'
import type { DuplicateGroup, DuplicateMember } from '../../shared/types'

type CompareMode = 'side' | 'blink' | 'slider' | 'diff'

interface Props {
  group: DuplicateGroup
  onClose: () => void
  onUpdateMember: (path: string, patch: Partial<DuplicateMember>) => void
  onKeep: (path: string) => void
  onNextGroup: () => void
  onPrevGroup: () => void
}

function usePreview(path: string | null): string | null {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setSrc(null)
    if (!path) return
    ;(async () => {
      const data = await window.dupeApi.previewDataUrl(path, 1800)
      if (alive) setSrc(data)
    })()
    return () => {
      alive = false
    }
  }, [path])
  return src
}

export default function CompareModal({
  group,
  onClose,
  onUpdateMember,
  onKeep,
  onNextGroup,
  onPrevGroup
}: Props): JSX.Element {
  const [mode, setMode] = useState<CompareMode>(
    group.matchType === 'similar' && group.confidence < 100 ? 'blink' : 'side'
  )
  const [leftIdx, setLeftIdx] = useState(0)
  const [rightIdx, setRightIdx] = useState(Math.min(1, group.members.length - 1))
  const [blinkShowRight, setBlinkShowRight] = useState(false)
  const [blinkAuto, setBlinkAuto] = useState(true)
  const [slider, setSlider] = useState(50)
  const [zoom, setZoom] = useState(1)
  const [diff, setDiff] = useState<{ dataUrl: string; changePct: number } | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)

  const left = group.members[leftIdx]
  const right = group.members[rightIdx]
  const leftSrc = usePreview(left?.path ?? null)
  const rightSrc = usePreview(right?.path ?? null)

  useEffect(() => {
    setLeftIdx(0)
    setRightIdx(Math.min(1, group.members.length - 1))
    setZoom(1)
    setDiff(null)
    setMode(group.matchType === 'similar' && group.confidence < 100 ? 'blink' : 'side')
  }, [group.id])

  useEffect(() => {
    if (mode !== 'blink' || !blinkAuto) return
    const id = window.setInterval(() => setBlinkShowRight((v) => !v), 450)
    return () => window.clearInterval(id)
  }, [mode, blinkAuto])

  useEffect(() => {
    if (mode !== 'diff' || !left || !right) return
    let alive = true
    setDiffLoading(true)
    ;(async () => {
      const result = await window.dupeApi.diffDataUrl(left.path, right.path)
      if (alive) {
        setDiff(result)
        setDiffLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [mode, left?.path, right?.path])

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'n') {
        e.preventDefault()
        onNextGroup()
      }
      if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'p') {
        e.preventDefault()
        onPrevGroup()
      }
      if (e.key === ' ') {
        e.preventDefault()
        if (mode === 'blink') setBlinkShowRight((v) => !v)
        else setMode('blink')
      }
      if (e.key.toLowerCase() === 'd' && right) {
        onUpdateMember(right.path, { selected: true, isKeep: false })
      }
      if (e.key.toLowerCase() === 'k' && left) {
        onKeep(left.path)
      }
      if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(4, z + 0.25))
      if (e.key === '-') setZoom((z) => Math.max(0.5, z - 0.25))
      if (e.key === '1') setMode('side')
      if (e.key === '2') setMode('blink')
      if (e.key === '3') setMode('slider')
      if (e.key === '4') setMode('diff')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, left, right, onClose, onNextGroup, onPrevGroup, onUpdateMember, onKeep])

  const memberOptions = useMemo(
    () =>
      group.members.map((m, i) => ({
        i,
        label: `${m.name} (${m.width}×${m.height})`
      })),
    [group.members]
  )

  return (
    <div className="lightbox" onClick={onClose}>
      <div className="lightbox-panel" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-top">
          <div>
            <strong>
              Compare · {group.matchType === 'exact' ? 'exact' : 'look-alike'} ·{' '}
              {group.confidence.toFixed(0)}%
            </strong>
            <div className="empty-hint">
              {group.matchType === 'similar' && group.confidence < 100
                ? 'Look closely - these may differ slightly.'
                : 'Esc closes. Space blinks. K keeps left. D marks right for delete.'}
            </div>
          </div>
          <div className="row">
            <button className="btn" onClick={onPrevGroup}>
              Prev
            </button>
            <button className="btn" onClick={onNextGroup}>
              Next
            </button>
            <button className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div className="lightbox-toolbar">
          <div className="row">
            {(
              [
                ['side', 'Side by side'],
                ['blink', 'Blink'],
                ['slider', 'Slider'],
                ['diff', 'Highlight changes']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                className={`btn${mode === id ? ' btn-primary' : ''}`}
                onClick={() => setMode(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="row">
            <label className="check" style={{ marginBottom: 0 }}>
              Zoom
              <input
                type="range"
                min={50}
                max={400}
                value={zoom * 100}
                onChange={(e) => setZoom(Number(e.target.value) / 100)}
              />
            </label>
            {mode === 'blink' && (
              <label className="check" style={{ marginBottom: 0 }}>
                <input
                  type="checkbox"
                  checked={blinkAuto}
                  onChange={(e) => setBlinkAuto(e.target.checked)}
                />
                Auto blink
              </label>
            )}
          </div>
        </div>

        <div className="lightbox-pickers">
          <label>
            Left / Keep candidate
            <select value={leftIdx} onChange={(e) => setLeftIdx(Number(e.target.value))}>
              {memberOptions.map((o) => (
                <option key={o.i} value={o.i}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Right / Compare
            <select value={rightIdx} onChange={(e) => setRightIdx(Number(e.target.value))}>
              {memberOptions.map((o) => (
                <option key={o.i} value={o.i}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className={`lightbox-stage mode-${mode}`}>
          {mode === 'side' && (
            <>
              <div className="stage-pane">
                <div className="stage-label">A · {left?.name}</div>
                <div className="stage-img-wrap">
                  {leftSrc ? (
                    <img src={leftSrc} alt="" style={{ transform: `scale(${zoom})` }} />
                  ) : (
                    <span>Loading…</span>
                  )}
                </div>
              </div>
              <div className="stage-pane">
                <div className="stage-label">B · {right?.name}</div>
                <div className="stage-img-wrap">
                  {rightSrc ? (
                    <img src={rightSrc} alt="" style={{ transform: `scale(${zoom})` }} />
                  ) : (
                    <span>Loading…</span>
                  )}
                </div>
              </div>
            </>
          )}

          {mode === 'blink' && (
            <div className="stage-pane stage-pane-full">
              <div className="stage-label">
                Showing {blinkShowRight ? 'B' : 'A'} · press Space to toggle
              </div>
              <div className="stage-img-wrap">
                {(blinkShowRight ? rightSrc : leftSrc) ? (
                  <img
                    src={(blinkShowRight ? rightSrc : leftSrc) ?? undefined}
                    alt=""
                    style={{ transform: `scale(${zoom})` }}
                  />
                ) : (
                  <span>Loading…</span>
                )}
              </div>
            </div>
          )}

          {mode === 'slider' && (
            <div className="stage-pane stage-pane-full">
              <div className="stage-label">Drag slider to wipe between A and B</div>
              <div className="slider-compare">
                <div className="slider-base">
                  {rightSrc && <img src={rightSrc} alt="" style={{ transform: `scale(${zoom})` }} />}
                </div>
                <div className="slider-top" style={{ width: `${slider}%` }}>
                  {leftSrc && <img src={leftSrc} alt="" style={{ transform: `scale(${zoom})` }} />}
                </div>
                <input
                  className="slider-range"
                  type="range"
                  min={0}
                  max={100}
                  value={slider}
                  onChange={(e) => setSlider(Number(e.target.value))}
                />
              </div>
            </div>
          )}

          {mode === 'diff' && (
            <div className="stage-pane stage-pane-full">
              <div className="stage-label">
                {diffLoading
                  ? 'Computing difference map…'
                  : diff
                    ? `Difference map · ~${diff.changePct}% pixels changed (magenta = different)`
                    : 'Could not compute diff'}
              </div>
              <div className="stage-img-wrap">
                {diff?.dataUrl ? (
                  <img src={diff.dataUrl} alt="" style={{ transform: `scale(${zoom})` }} />
                ) : (
                  <span>{diffLoading ? 'Loading…' : 'Unavailable'}</span>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="lightbox-actions">
          {left && (
            <button className="btn btn-primary" onClick={() => onKeep(left.path)}>
              Keep left (A)
            </button>
          )}
          {right && (
            <button
              className="btn btn-danger"
              onClick={() => onUpdateMember(right.path, { selected: true, isKeep: false })}
            >
              Mark right (B) delete
            </button>
          )}
          {left && (
            <button
              className="btn"
              onClick={() => onUpdateMember(left.path, { selected: true, isKeep: false })}
            >
              Mark left delete
            </button>
          )}
          {right && (
            <button className="btn" onClick={() => onKeep(right.path)}>
              Keep right instead
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
