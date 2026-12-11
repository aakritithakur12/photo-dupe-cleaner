import { useEffect, useRef, useState } from 'react'
import type { UpdateCheckResult } from '../../shared/types'

type State =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'available'; result: UpdateCheckResult }
  | { kind: 'installing' }
  | { kind: 'done'; message: string }
  | { kind: 'info'; message: string; tone: 'ok' | 'warn' }

/**
 * Small update control under the app title. Checks quietly on launch and shows
 * "Update available" when GitHub has a newer version; otherwise it is a plain
 * "Check for updates" link (also reachable from Help → Check for updates).
 */
export default function UpdateButton(): JSX.Element {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const infoTimer = useRef<number | undefined>()

  async function check(manual: boolean): Promise<void> {
    window.clearTimeout(infoTimer.current)
    if (manual) setState({ kind: 'checking' })
    try {
      const result = await window.dupeApi.checkForUpdates()
      if (result.status === 'available') {
        setState({ kind: 'available', result })
      } else if (manual) {
        setState({
          kind: 'info',
          message: result.message,
          tone: result.status === 'up-to-date' ? 'ok' : 'warn'
        })
        if (result.status === 'up-to-date') {
          infoTimer.current = window.setTimeout(() => setState({ kind: 'idle' }), 5000)
        }
      } else {
        setState({ kind: 'idle' })
      }
    } catch (error) {
      if (manual) {
        setState({
          kind: 'info',
          message: error instanceof Error ? error.message : 'Could not check for updates.',
          tone: 'warn'
        })
      }
    }
  }

  async function install(): Promise<void> {
    setState({ kind: 'installing' })
    const res = await window.dupeApi.installUpdate().catch((e: unknown) => ({
      ok: false,
      changed: false,
      message: e instanceof Error ? e.message : 'Update failed.'
    }))
    if (res.ok && res.changed) setState({ kind: 'done', message: res.message })
    else setState({ kind: 'info', message: res.message, tone: res.ok ? 'ok' : 'warn' })
  }

  useEffect(() => {
    const t = window.setTimeout(() => void check(false), 2500)
    const off = window.dupeApi.onMenuCheckUpdates(() => void check(true))
    return () => {
      window.clearTimeout(t)
      window.clearTimeout(infoTimer.current)
      off()
    }
  }, [])

  switch (state.kind) {
    case 'checking':
      return <span className="update-line muted">Checking for updates…</span>
    case 'installing':
      return <span className="update-line muted">Updating… this can take a minute</span>
    case 'available': {
      const changes = state.result.changes ?? []
      return (
        <span className="update-line">
          <button
            className="update-pill"
            title={changes.length ? `What’s new:\n• ${changes.join('\n• ')}` : undefined}
            onClick={() => void install()}
          >
            <span className="update-dot" aria-hidden />
            Update available · Install
          </button>
        </span>
      )
    }
    case 'done':
      return (
        <span className="update-line">
          <span className="update-msg ok">{state.message}</span>
          <button
            className="update-pill"
            title="Then double-click “Start Photo Dupe Cleaner” to open the new version"
            onClick={() => void window.dupeApi.quitApp()}
          >
            Close app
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
