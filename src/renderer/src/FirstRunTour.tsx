import { useCallback, useEffect, useLayoutEffect, useState } from 'react'

export type TourAppMode = 'tidy' | 'dupes' | 'cleanup' | 'screenshots' | 'search' | 'people' | 'activity'

const STORAGE_KEY = 'pdc-first-run-tour-v1'

interface TourStep {
  target: string
  title: string
  body: string
  mode?: TourAppMode
}

const STEPS: TourStep[] = [
  {
    target: 'tour-tidy',
    title: 'Start here: Tidy up',
    body: 'This is the main path. Find duplicate extras, delete what you don’t need, then sort keepers into place folders (country / city / year).',
    mode: 'tidy'
  },
  {
    target: 'tour-dupes',
    title: 'Duplicates',
    body: 'A focused mode for reviewing look-alike groups one by one - mark extras and send them to the Recycle Bin.',
    mode: 'dupes'
  },
  {
    target: 'tour-cleanup',
    title: 'Free space',
    body: 'Hunt down huge files, short clips, and empty files that eat disk space without being “duplicates.”',
    mode: 'cleanup'
  },
  {
    target: 'tour-screenshots',
    title: 'Screenshots',
    body: 'Pull screenshots, memes, and other saves out of your trip folders into a “maybe I don’t need this” place.',
    mode: 'screenshots'
  },
  {
    target: 'tour-activity',
    title: 'History',
    body: 'A log of past scans, deletes, and sorts - so you can see what you already cleaned.',
    mode: 'activity'
  },
  {
    target: 'tour-add-folders',
    title: 'Add your photo folders',
    body: 'Point at the dumps / camera rolls you want to clean. You can add more than one.',
    mode: 'tidy'
  },
  {
    target: 'tour-destination',
    title: 'Choose where sorted photos go',
    body: 'Pick a library folder (not the same as the source) so copies land in a clean tree.',
    mode: 'tidy'
  },
  {
    target: 'tour-scan',
    title: 'Scan when you’re ready',
    body: 'Scan finds extras first. Delete what you don’t want, then use Plan folders. Progress saves if you Pause or close the app.',
    mode: 'tidy'
  }
]

interface Layout {
  arrowTop: number
  arrowLeft: number
  tipSide: 'below' | 'above'
  bubbleTop: number
  bubbleLeft: number
}

interface Props {
  appMode: TourAppMode
  onModeChange: (mode: TourAppMode) => void
}

export function shouldShowFirstRunTour(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== '1'
  } catch {
    return true
  }
}

export function markFirstRunTourDone(): void {
  try {
    localStorage.setItem(STORAGE_KEY, '1')
  } catch {
    /* ignore */
  }
}

export function resetFirstRunTour(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
}

async function isReturningUser(): Promise<boolean> {
  try {
    const [last, cp, activity] = await Promise.all([
      window.dupeApi.getLastScanResults(),
      window.dupeApi.getScanCheckpoint(),
      window.dupeApi.listActivity()
    ])
    if (last?.groups?.length) return true
    if (cp && (cp.filesChecked > 0 || (cp.groups?.length ?? 0) > 0)) return true
    if (activity.summary.scans > 0 || activity.summary.eventCount > 0) return true
    if (activity.events.length > 0) return true
  } catch {
    /* treat as new if APIs fail */
  }
  return false
}

function layoutForTarget(el: HTMLElement): Layout {
  const r = el.getBoundingClientRect()
  const bubbleW = Math.min(320, window.innerWidth - 24)
  const bubbleH = 168
  const pad = 12

  const arrowLeft = Math.min(Math.max(r.left + r.width / 2, 24), window.innerWidth - 24)
  const spaceBelow = window.innerHeight - r.bottom
  const tipSide: 'below' | 'above' = spaceBelow < bubbleH + 48 ? 'above' : 'below'
  const arrowTop = tipSide === 'below' ? r.bottom + 6 : r.top - 6

  // Prefer sitting beside the target so Pause / Scan stay clickable and visible
  let bubbleLeft = r.right + 14
  let bubbleTop = Math.max(pad, Math.min(r.top, window.innerHeight - bubbleH - pad))
  if (bubbleLeft + bubbleW > window.innerWidth - pad) {
    bubbleLeft = r.left - bubbleW - 14
  }
  if (bubbleLeft < pad) {
    // Not enough side room - park above/below, clear of the control row
    bubbleLeft = Math.min(
      Math.max(arrowLeft - bubbleW / 2, pad),
      window.innerWidth - bubbleW - pad
    )
    bubbleTop =
      tipSide === 'below'
        ? Math.min(r.bottom + 44, window.innerHeight - bubbleH - pad)
        : Math.max(pad, r.top - bubbleH - 16)
  }

  return { arrowTop, arrowLeft, tipSide, bubbleTop, bubbleLeft }
}

export default function FirstRunTour({ appMode, onModeChange }: Props): JSX.Element | null {
  const [active, setActive] = useState(false)
  const [step, setStep] = useState(0)
  const [layout, setLayout] = useState<Layout | null>(null)
  const [forced, setForced] = useState(false)

  const finish = useCallback(() => {
    markFirstRunTourDone()
    setActive(false)
    setForced(false)
    setLayout(null)
    document.querySelectorAll('.tour-pulse-target').forEach((n) => n.classList.remove('tour-pulse-target'))
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (!shouldShowFirstRunTour()) return
      if (await window.dupeApi.isScanRunning().catch(() => false)) {
        markFirstRunTourDone()
        return
      }
      if (await isReturningUser()) {
        markFirstRunTourDone()
        return
      }
      if (cancelled) return
      window.setTimeout(() => {
        if (!cancelled) setActive(true)
      }, 450)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const start = (): void => {
      setForced(true)
      setStep(0)
      setLayout(null)
      setActive(true)
    }
    window.addEventListener('pdc-start-tour', start)
    return () => window.removeEventListener('pdc-start-tour', start)
  }, [])

  const current = STEPS[step]

  const place = useCallback(() => {
    if (!current) return
    const el = document.querySelector(`[data-tour="${current.target}"]`) as HTMLElement | null
    document.querySelectorAll('.tour-pulse-target').forEach((n) => n.classList.remove('tour-pulse-target'))
    if (!el) {
      setLayout(null)
      return
    }
    el.classList.add('tour-pulse-target')
    setLayout(layoutForTarget(el))
  }, [current])

  useLayoutEffect(() => {
    if (!active || !current) return
    if (current.mode && current.mode !== appMode) {
      onModeChange(current.mode)
      return
    }
    place()
    const onResize = (): void => place()
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      document.querySelectorAll('.tour-pulse-target').forEach((n) => n.classList.remove('tour-pulse-target'))
    }
  }, [active, current, appMode, onModeChange, place, step])

  useEffect(() => {
    if (!active) return
    const t = window.setTimeout(() => place(), 80)
    return () => window.clearTimeout(t)
  }, [active, appMode, step, place])

  // Never sit on top of an active scan - dismiss (Pause must stay usable)
  useEffect(() => {
    if (!active) return
    let cancelled = false
    const tick = (): void => {
      void (async () => {
        if (cancelled) return
        const running = await window.dupeApi.isScanRunning().catch(() => false)
        if (running) {
          finish()
          return
        }
        if (!forced && (await isReturningUser())) finish()
      })()
    }
    tick()
    const id = window.setInterval(tick, 900)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [active, forced, finish])

  if (!active || !current || !layout) return null

  return (
    <div className="tour-root" role="dialog" aria-label="App tour">
      {/* Soft dim only - does not block clicks on Scan / Pause underneath */}
      <div className="tour-scrim" />
      <div
        className={`tour-arrow tour-arrow-${layout.tipSide}`}
        style={{ top: layout.arrowTop, left: layout.arrowLeft }}
        aria-hidden
      >
        <span className="tour-arrow-shaft" />
        <span className="tour-arrow-head" />
      </div>
      <div
        className="tour-bubble"
        style={{ top: layout.bubbleTop, left: layout.bubbleLeft }}
      >
        <div className="tour-step-n">
          {step + 1} / {STEPS.length}
        </div>
        <h3>{current.title}</h3>
        <p>{current.body}</p>
        <div className="tour-actions">
          <button type="button" className="btn btn-ghost" onClick={finish}>
            Skip
          </button>
          {step > 0 ? (
            <button type="button" className="btn" onClick={() => setStep((s) => s - 1)}>
              Back
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (step >= STEPS.length - 1) finish()
              else setStep((s) => s + 1)
            }}
          >
            {step >= STEPS.length - 1 ? 'Got it' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  )
}
