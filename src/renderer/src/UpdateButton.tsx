import { useEffect, useRef, useState } from 'react'

type State =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'downloading' }
  | { kind: 'ready' }
  | { kind: 'info'; message: string; tone: 'ok' | 'warn' }

const RECHECK_MS = 3 * 60 * 60 * 1000

/**
 * Update control under the app title. Updates are automatic: on launch (and
 * every few hours) the app checks GitHub, downloads a newer version in the
 * background, then shows "Update ready · Restart". Restarting applies it.
 * Closing the app normally also applies it on the next start.
 */
export default function UpdateButton(): JSX.Element {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const infoTimer = useRef<number | undefined>()
  const busy = useRef(false)

  async function check(manual: boolean): Promise<void> {
    if (busy.current) return
    busy.current = true
    window.clearTimeout(infoTimer.current)
    if (manual) setState({ kind: 'checking' })
    try {
      const result = await window.dupeApi.checkForUpdates()
      if (result.status === 'ready') {
        setState({ kind: 'ready' })
      } else if (result.status === 'available') {
        setState({ kind: 'downloading' })
        const res = await window.dupeApi.installUpdate()
        if (res.ok) setState({ kind: 'ready' })
        else if (manual) setState({ kind: 'info', message: res.message, tone: 'warn' })
        else setState({ kind: 'idle' })
      } else if (manual) {
        const ok = result.status === 'up-to-date'
        setState({ kind: 'info', message: result.message, tone: ok ? 'ok' : 'warn' })
        if (ok) infoTimer.current = window.setTimeout(() => setState({ kind: 'idle' }), 5000)
      } else {
        setState((s) => (s.kind === 'ready' ? s : { kind: 'idle' }))
      }
    } catch (error) {
      if (manual) {
        setState({
          kind: 'info',
          message: error instanceof Error ? error.message : 'Could not check for updates.',
          tone: 'warn'
        })
      } else {
        setState({ kind: 'idle' })
      }
    } finally {
      busy.current = false
    }
  }

  useEffect(() => {
    const first = window.setTimeout(() => void check(false), 2500)
    const again = window.setInterval(() => void check(false), RECHECK_MS)
    const off = window.dupeApi.onMenuCheckUpdates(() => void check(true))
    return () => {
      window.clearTimeout(first)
      window.clearInterval(again)
      window.clearTimeout(infoTimer.current)
      off()
    }
  }, [])

  switch (state.kind) {
    case 'checking':
      return <span className="update-line muted">Checking for updates…</span>
    case 'downloading':
      return <span className="update-line muted">Downloading an update…</span>
    case 'ready':
      return (
        <span className="update-line">
          <button
            className="update-pill"
            title="Closes the app and opens it again with the update. If a search is running, it carries on from where it was."
            onClick={() => void window.dupeApi.restartApp()}
          >
            <span className="update-dot" aria-hidden />
            Update ready · Restart
          </button>
        </span>
      )
    case 'info':
      return (
        <span className="update-line">
          <span className={`update-msg ${state.tone}`}>{state.message}</span>
          <button className="update-link" onClick={() => setState({ kind: 'idle' })}>
            OK
          </button>
        </span>
      )
    default:
      return (
        <span className="update-line">
          <button className="update-link" onClick={() => void check(true)}>
            Check for updates
          </button>
        </span>
      )
  }
}
