import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  PhotoSearchCopyResult,
  PhotoSearchDone,
  PhotoSearchHit,
  PhotoSearchProgress,
  PhotoSearchResult
} from '../../shared/types'
import {
  type MatchStrength,
  matchStrength,
  parseSearchTerms,
  safeFolderName,
  STRICTNESS_DEFAULT,
  strictnessToThreshold,
  suggestFolderName
} from '../../shared/photoSearchText'
import Thumb from './Thumb'

const SUGGESTIONS = ['Flowers', 'Apples', 'Dogs', 'Cats', 'Sunsets', 'Beach', 'Food', 'Snow', 'Cars', 'Birthday cake']
const PAGE = 120
const STRENGTH_LABEL = { strong: 'Strong match', good: 'Good match', possible: 'Possible' }

type Tone = 'neutral' | 'ok' | 'busy' | 'warn'

/** Remembered across restarts so an interrupted search can be continued. */
type LastSearch = {
  query: string
  folders: string[]
  photosSearched: number
  totalPhotos: number
  finished: boolean
}
const LAST_KEY = 'pdc-search-last'
const KINDS_KEY = 'pdc-search-kinds'
const ALL_KINDS: MatchStrength[] = ['strong', 'good', 'possible']

function loadKinds(): Set<MatchStrength> {
  try {
    const v = JSON.parse(localStorage.getItem(KINDS_KEY) ?? 'null') as unknown
    if (Array.isArray(v)) {
      const kinds = v.filter((k): k is MatchStrength => ALL_KINDS.includes(k as MatchStrength))
      if (kinds.length) return new Set(kinds)
    }
  } catch {
    /* default below */
  }
  return new Set(ALL_KINDS)
}

function loadLast(): LastSearch | null {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as LastSearch | null
    return v && typeof v.query === 'string' && Array.isArray(v.folders) ? v : null
  } catch {
    return null
  }
}

function saveLast(v: LastSearch | null): void {
  if (v) localStorage.setItem(LAST_KEY, JSON.stringify(v))
  else localStorage.removeItem(LAST_KEY)
}

function cleanError(message: string): string {
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function loadList(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function parentOf(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return i > 0 ? p.slice(0, i) : p
}

function joinPath(dir: string, name: string): string {
  const sep = dir.includes('/') && !dir.includes('\\') ? '/' : '\\'
  return dir.replace(/[\\/]+$/, '') + sep + name
}

export default function SearchPanel(): JSX.Element {
  const [folders, setFolders] = useState<string[]>(() => loadList('pdc-search-folders'))
  const [destination, setDestination] = useState<string>(
    () => localStorage.getItem('pdc-search-dest') ?? ''
  )
  const [query, setQuery] = useState('')
  const [folderName, setFolderName] = useState('')
  const [folderNameEdited, setFolderNameEdited] = useState(false)
  const [strictness, setStrictness] = useState(STRICTNESS_DEFAULT)

  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [copying, setCopying] = useState(false)
  const [progress, setProgress] = useState<PhotoSearchProgress | null>(null)
  const [result, setResult] = useState<PhotoSearchResult | null>(null)
  const [unticked, setUnticked] = useState<Set<string>>(() => new Set())
  const [shown, setShown] = useState(PAGE)
  const [preview, setPreview] = useState<number | null>(null)
  const [lastCopy, setLastCopy] = useState<PhotoSearchCopyResult | null>(null)
  const [status, setStatus] = useState('Type what you are looking for - nothing is moved or changed.')
  const [tone, setTone] = useState<Tone>('neutral')
  const inputRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)
  /** The search this window is showing; events from any other run are ignored. */
  const runIdRef = useRef<string | null>(null)
  const runFoldersRef = useRef<string[]>([])
  const thresholdRef = useRef(strictnessToThreshold(STRICTNESS_DEFAULT))
  const [last, setLast] = useState<LastSearch | null>(() => loadLast())
  /** Which match strengths to show (and copy). Remembered between visits. */
  const [kinds, setKinds] = useState<Set<MatchStrength>>(() => loadKinds())
  const kindsRef = useRef(kinds)
  kindsRef.current = kinds

  useEffect(() => {
    localStorage.setItem('pdc-search-folders', JSON.stringify(folders))
  }, [folders])

  useEffect(() => {
    if (destination) localStorage.setItem('pdc-search-dest', destination)
    else localStorage.removeItem('pdc-search-dest')
  }, [destination])

  useEffect(() => window.dupeApi.onSearchProgress((p) => setProgress(p)), [])

  function remember(res: PhotoSearchResult, finished: boolean): void {
    const v: LastSearch = {
      query: res.query,
      folders: runFoldersRef.current,
      photosSearched: res.photosSearched,
      totalPhotos: res.totalPhotos,
      finished
    }
    saveLast(v)
    setLast(v)
  }

  function finish(done: PhotoSearchDone): void {
    if (!done.runId || done.runId !== runIdRef.current) return
    runIdRef.current = null
    busyRef.current = false
    setBusy(false)
    setStopping(false)
    setProgress(null)
    if (done.error || !done.result) {
      announce(cleanError(done.error ?? 'Search failed.'), 'warn')
      return
    }
    const res = done.result
    setResult(res)
    remember(res, !res.cancelled && res.photosSearched >= res.totalPhotos)
    const count = res.hits.filter(
      (h) => h.score >= thresholdRef.current && kindsRef.current.has(matchStrength(h.score))
    ).length
    const what = res.terms.map((t) => `“${t}”`).join(' or ')
    if (res.cancelled) {
      announce(
        `Stopped. ${res.photosSearched.toLocaleString()} of ${res.totalPhotos.toLocaleString()} photos are checked and saved - search again to continue.`,
        'warn'
      )
    } else if (count) {
      announce(
        `Found ${count.toLocaleString()} photo${count === 1 ? '' : 's'} of ${what}. Untick any that don't belong, then copy.`,
        'ok'
      )
    } else {
      announce(`No clear matches for ${what}.`, 'warn')
    }
  }
  const finishRef = useRef(finish)
  finishRef.current = finish

  // Matches arrive in batches while a big folder is still being checked
  useEffect(() => {
    const offPartial = window.dupeApi.onSearchPartial((partial) => {
      if (!partial.runId || partial.runId !== runIdRef.current) return
      setResult(partial)
      remember(partial, false)
    })
    const offDone = window.dupeApi.onSearchDone((done) => finishRef.current(done))
    // If the window reloaded (e.g. after the laptop slept) while a search was
    // still running in the background, pick it back up instead of losing it.
    void window.dupeApi.searchStatus().then((st) => {
      if (!st?.running || !st.options?.runId) return
      runIdRef.current = st.options.runId
      runFoldersRef.current = st.options.folders
      busyRef.current = true
      setBusy(true)
      setQuery(st.options.query)
      announce(`Still searching for “${st.options.query}” - picked up where it was.`, 'busy')
    })
    return () => {
      offPartial()
      offDone()
    }
  }, [])

  function announce(message: string, t: Tone = 'neutral'): void {
    setStatus(message)
    setTone(t)
  }

  const threshold = strictnessToThreshold(strictness)
  thresholdRef.current = threshold
  const multiTerm = (result?.terms.length ?? 0) > 1

  /** Matches that pass the Loose-Strict slider */
  const passing = useMemo(
    () => (result ? result.hits.filter((h) => h.score >= threshold) : []),
    [result, threshold]
  )
  const kindCounts = useMemo(() => {
    const c: Record<MatchStrength, number> = { strong: 0, good: 0, possible: 0 }
    for (const h of passing) c[matchStrength(h.score)]++
    return c
  }, [passing])
  /** ...and the Strong / Good / Possible filter */
  const visible = useMemo(
    () => passing.filter((h) => kinds.has(matchStrength(h.score))),
    [passing, kinds]
  )

  function toggleKind(kind: MatchStrength): void {
    setKinds((prev) => {
      const next = new Set(prev)
      if (next.has(kind)) next.delete(kind)
      else next.add(kind)
      localStorage.setItem(KINDS_KEY, JSON.stringify([...next]))
      return next
    })
  }

  function showAllKinds(): void {
    const all = new Set(ALL_KINDS)
    localStorage.setItem(KINDS_KEY, JSON.stringify(ALL_KINDS))
    setKinds(all)
  }
  /** Photos just below the bar - offered when nothing passes. */
  const nearMisses = useMemo(
    () =>
      result
        ? result.hits.filter((h) => h.score < threshold && h.score >= strictnessToThreshold(0))
            .length
        : 0,
    [result, threshold]
  )
  const selected = useMemo(() => visible.filter((h) => !unticked.has(h.path)), [visible, unticked])
  const selectedBytes = useMemo(() => selected.reduce((s, h) => s + h.size, 0), [selected])
  const effectiveFolderName = safeFolderName(folderName || suggestFolderName(query))

  useEffect(() => setShown(PAGE), [threshold, result])

  async function addFolders(): Promise<void> {
    const picked = await window.dupeApi.selectFolders()
    if (!picked.length) return
    setFolders((prev) => [...new Set([...prev, ...picked])])
    if (!destination && picked[0]) setDestination(parentOf(picked[0]) || picked[0])
    announce('Folders added. Now type what to look for.', 'ok')
    inputRef.current?.focus()
  }

  async function pickDestination(): Promise<string | null> {
    const picked = await window.dupeApi.selectSearchDestination()
    if (picked) setDestination(picked)
    return picked
  }

  async function runSearch(
    text = query,
    refresh = false,
    searchFolders: string[] = folders
  ): Promise<void> {
    if (busy) return
    const terms = parseSearchTerms(text)
    if (!terms.length) {
      announce('Type what you are looking for, like "apples" or "flowers".', 'warn')
      inputRef.current?.focus()
      return
    }
    if (!searchFolders.length) {
      announce('Add a folder to search first.', 'warn')
      return
    }
    setQuery(text)
    if (!folderNameEdited) setFolderName(suggestFolderName(text))
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    runIdRef.current = runId
    runFoldersRef.current = searchFolders
    busyRef.current = true
    setBusy(true)
    setStopping(false)
    setProgress(null)
    setPreview(null)
    setLastCopy(null)
    setResult(null)
    setUnticked(new Set())
    announce(
      `Searching for ${terms.map((t) => `“${t}”`).join(' or ')}… matches show up as they're found.`,
      'busy'
    )
    // The result also arrives as a 'search-done' event; finish() handles it once.
    try {
      const res = await window.dupeApi.searchPhotos({ folders: searchFolders, query: text, refresh, runId })
      finish({ runId, result: res })
    } catch (error) {
      finish({ runId, error: error instanceof Error ? error.message : 'Search failed.' })
    }
  }

  async function stop(): Promise<void> {
    setStopping(true)
    await window.dupeApi.cancelSearch()
  }

  function toggle(path: string): void {
    setUnticked((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  async function copySelected(): Promise<void> {
    if (!selected.length) return
    let dest = destination
    if (!dest) {
      announce('Choose where to create the new folder.', 'neutral')
      dest = (await pickDestination()) ?? ''
      if (!dest) return
    }
    setCopying(true)
    announce(`Copying ${selected.length.toLocaleString()} photos into “${effectiveFolderName}”…`, 'busy')
    try {
      const res = await window.dupeApi.copySearchMatches({
        paths: selected.map((h) => h.path),
        destination: dest,
        folderName: effectiveFolderName
      })
      setLastCopy(res)
      const parts = [`Copied ${res.copied.toLocaleString()} photo${res.copied === 1 ? '' : 's'} into ${res.folder}`]
      if (res.alreadyThere) parts.push(`${res.alreadyThere.toLocaleString()} were already there`)
      if (res.failed.length) parts.push(`${res.failed.length.toLocaleString()} couldn't be copied`)
      announce(parts.join(' · ') + '. Originals are untouched.', res.failed.length ? 'warn' : 'ok')
    } catch (error) {
      announce(error instanceof Error ? cleanError(error.message) : 'Copy failed.', 'warn')
    } finally {
      setCopying(false)
      setProgress(null)
    }
  }

  // Keyboard: arrows move through the preview, space ticks/unticks, Esc closes
  useEffect(() => {
    if (preview == null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPreview(null)
      else if (e.key === 'ArrowRight') setPreview((i) => (i == null ? i : Math.min(visible.length - 1, i + 1)))
      else if (e.key === 'ArrowLeft') setPreview((i) => (i == null ? i : Math.max(0, i - 1)))
      else if (e.key === ' ') {
        e.preventDefault()
        const hit = visible[preview]
        if (hit) toggle(hit.path)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview, visible])

  const pct =
    progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : null

  return (
    <div className="clean-sort-layout">
      <section className="panel">
        <div className="panel-header">
          <h2>Search</h2>
        </div>
        <div className="panel-body search-side">
          <div className="field">
            <label>Look in{folders.length ? ` (${folders.length})` : ''}</label>
            <div className="folders">
              {folders.length ? (
                folders.map((f) => (
                  <div className="folder-item" key={f} title={f}>
                    {f}
                  </div>
                ))
              ) : (
                <div className="empty-hint">Add folders to search</div>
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

          <form
            className="field"
            onSubmit={(e) => {
              e.preventDefault()
              void runSearch()
            }}
          >
            <label htmlFor="search-query">Find photos of</label>
            <div className="search-box">
              <span className="search-icon" aria-hidden>
                ⌕
              </span>
              <input
                id="search-query"
                ref={inputRef}
                type="search"
                placeholder="apples, flowers, sunsets…"
                value={query}
                disabled={busy}
                autoComplete="off"
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="search-hint">Separate with commas to find any of several things.</div>
            <div className="search-suggestions">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() => void runSearch(s.toLowerCase())}
                >
                  {s}
                </button>
              ))}
            </div>
            {busy ? (
              <button
                type="button"
                className="btn search-go"
                disabled={stopping}
                onClick={() => void stop()}
              >
                {stopping ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button type="submit" className="btn btn-primary search-go">
                Search
              </button>
            )}
          </form>

          {(busy || copying) && (
            <div className="progress-wrap">
              <div className="progress-label">
                <span>{progress?.message ?? 'Working…'}</span>
                {pct != null ? <span>{pct}%</span> : null}
              </div>
              <div className={`progress-bar${pct == null ? ' indeterminate' : ''}`}>
                <span style={{ width: `${pct == null ? 35 : Math.max(pct, 3)}%` }} />
              </div>
              {progress?.phase === 'indexing' ? (
                <p className="search-hint" style={{ marginTop: 8 }}>
                  Each photo only needs checking once. Stop anytime - next search picks up where
                  this one left off, and searches after that are instant.
                </p>
              ) : null}
            </div>
          )}

          <div className="search-copy-box">
            <div className="search-copy-title">Copy matches to a new folder</div>
            <div className="field">
              <label htmlFor="search-folder-name">Folder name</label>
              <input
                id="search-folder-name"
                className="text-input"
                placeholder="e.g. Apples"
                value={folderName}
                onChange={(e) => {
                  setFolderName(e.target.value)
                  setFolderNameEdited(e.target.value.trim() !== '')
                }}
              />
            </div>
            <div className="field">
              <label>Create it in</label>
              <div className="folders">
                {destination ? (
                  <div className="folder-item" title={destination}>
                    {destination}
                  </div>
                ) : (
                  <div className="empty-hint">Choose a location</div>
                )}
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn" disabled={copying} onClick={() => void pickDestination()}>
                  Choose folder…
                </button>
              </div>
            </div>
            {destination && (folderName || query) ? (
              <div className="search-dest-preview" title={joinPath(destination, effectiveFolderName)}>
                → {joinPath(destination, effectiveFolderName)}
              </div>
            ) : null}
            <p className="search-hint">Photos are copied. Your originals stay where they are.</p>
          </div>
        </div>
      </section>

      <section className="panel clean-sort-results">
        <div className="panel-header search-results-header">
          <h2>Results</h2>
          {result ? (
            <span className="search-summary">
              {visible.length.toLocaleString()} match{visible.length === 1 ? '' : 'es'} in{' '}
              {result.photosSearched < result.totalPhotos
                ? `${result.photosSearched.toLocaleString()} of ${result.totalPhotos.toLocaleString()}`
                : result.photosSearched.toLocaleString()}{' '}
              photos{busy ? ' so far' : ''}
            </span>
          ) : null}
          {result && result.hits.length ? (
            <label className="search-strictness" title="How closely a photo must match your words">
              <span>Loose</span>
              <input
                type="range"
                min={0}
                max={100}
                value={strictness}
                onChange={(e) => setStrictness(Number(e.target.value))}
              />
              <span>Strict</span>
            </label>
          ) : null}
        </div>

        <div className="panel-body">
          {busy && (!result || !passing.length) ? (
            <div className="empty-state">
              <div className="search-empty">
                <div className="search-empty-icon searching" aria-hidden>
                  ⌕
                </div>
                <h3>Looking through your photos…</h3>
                <p>
                  Photos are checked 500 at a time. Matches show up here as soon as they're found,
                  so you can start picking while it keeps going.
                </p>
              </div>
            </div>
          ) : !result && last ? (
            <div className="empty-state">
              <div className="search-empty">
                <div className="search-empty-icon" aria-hidden>
                  ⌕
                </div>
                {last.finished ? (
                  <>
                    <h3>Your last search: “{last.query}”</h3>
                    <p>All {last.totalPhotos.toLocaleString()} photos are checked, so this is instant.</p>
                  </>
                ) : (
                  <>
                    <h3>Your search for “{last.query}” didn't finish</h3>
                    <p>
                      Your progress is saved: <strong>{last.photosSearched.toLocaleString()}</strong>
                      {last.totalPhotos ? ` of ${last.totalPhotos.toLocaleString()}` : ''} photos are
                      already checked. Continuing picks up from there.
                    </p>
                  </>
                )}
                <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      if (last.folders.length) setFolders(last.folders)
                      void runSearch(last.query, false, last.folders.length ? last.folders : folders)
                    }}
                  >
                    {last.finished ? 'Show results again' : 'Continue search'}
                  </button>
                  <button
                    className="btn btn-ghost"
                    onClick={() => {
                      saveLast(null)
                      setLast(null)
                    }}
                  >
                    New search
                  </button>
                </div>
              </div>
            </div>
          ) : !result ? (
            <div className="empty-state">
              <div className="search-empty">
                <div className="search-empty-icon" aria-hidden>
                  ⌕
                </div>
                <h3>Find photos by what's in them</h3>
                <p>
                  Search for <strong>apples</strong>, <strong>flowers</strong>,{' '}
                  <strong>a red car</strong>, <strong>people at the beach</strong>… - even if the
                  file names say nothing about it.
                </p>
                <p className="search-hint">
                  Everything runs on this computer. Your photos are never uploaded.
                </p>
              </div>
            </div>
          ) : passing.length && !visible.length ? (
            <div className="empty-state">
              <div className="search-empty">
                <h3>
                  {passing.length.toLocaleString()} match{passing.length === 1 ? ' is' : 'es are'} hidden
                </h3>
                <p>
                  They're all {ALL_KINDS.filter((k) => !kinds.has(k) && kindCounts[k] > 0)
                    .map((k) => (k === 'possible' ? 'possible matches' : `${k} matches`))
                    .join(' or ')}
                  , which you've turned off.
                </p>
                <button className="btn" onClick={() => showAllKinds()}>
                  Show all matches
                </button>
              </div>
            </div>
          ) : !visible.length ? (
            <div className="empty-state">
              <div className="search-empty">
                <h3>
                  No photos of {result.terms.map((t) => `“${t}”`).join(' or ')} found
                </h3>
                {nearMisses > 0 ? (
                  <>
                    <p>
                      {nearMisses.toLocaleString()} photo{nearMisses === 1 ? '' : 's'} might be a
                      loose match.
                    </p>
                    <button className="btn" onClick={() => setStrictness(0)}>
                      Show possible matches
                    </button>
                  </>
                ) : (
                  <p>Try a simpler word (“dog” rather than “my neighbour's dog”), or add more folders.</p>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="search-toolbar">
                <span className="empty-hint">
                  {selected.length.toLocaleString()} of {visible.length.toLocaleString()} ticked
                </span>
                <button className="btn btn-ghost" onClick={() => setUnticked(new Set())}>
                  Tick all
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={() => setUnticked(new Set(visible.map((h) => h.path)))}
                >
                  Untick all
                </button>
                <span className="search-legend" role="group" aria-label="Show matches">
                  <span className="search-legend-label">Show</span>
                  {ALL_KINDS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className={`match-filter ${k}${kinds.has(k) ? ' on' : ''}`}
                      aria-pressed={kinds.has(k)}
                      title={kinds.has(k) ? 'Click to hide these' : 'Click to show these'}
                      onClick={() => toggleKind(k)}
                    >
                      <span className="match-filter-check" aria-hidden>
                        {kinds.has(k) ? '✓' : ''}
                      </span>
                      {k === 'strong' ? 'Strong' : k === 'good' ? 'Good' : 'Possible'} ({kindCounts[k].toLocaleString()})
                    </button>
                  ))}
                </span>
              </div>
              <div className="search-grid">
                {visible.slice(0, shown).map((hit, i) => (
                  <SearchCard
                    key={hit.path}
                    hit={hit}
                    ticked={!unticked.has(hit.path)}
                    showTerm={multiTerm}
                    onToggle={() => toggle(hit.path)}
                    onOpen={() => setPreview(i)}
                  />
                ))}
              </div>
              {visible.length > shown ? (
                <div className="search-more">
                  <button className="btn" onClick={() => setShown((n) => n + PAGE * 2)}>
                    Show more ({(visible.length - shown).toLocaleString()} left)
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="footer" style={{ margin: 12 }}>
          <div className={`footer-left status-${tone}`}>{status}</div>
          <div className="row search-footer-actions">
            {lastCopy && lastCopy.copied + lastCopy.alreadyThere > 0 ? (
              <button
                className="btn"
                onClick={() => void window.dupeApi.openFolder(lastCopy.folder)}
              >
                Open folder
              </button>
            ) : null}
            {result ? (
              <span className="empty-hint">
                {selected.length.toLocaleString()} ticked ·{' '}
                {(selectedBytes / 1024 / 1024).toFixed(selectedBytes > 10 * 1024 * 1024 ? 0 : 1)} MB
              </span>
            ) : null}
            <button
              className="btn btn-primary"
              disabled={!selected.length || copying}
              onClick={() => void copySelected()}
            >
              {copying
                ? 'Copying…'
                : selected.length
                  ? `Copy ${selected.length.toLocaleString()} to “${effectiveFolderName}”`
                  : 'Copy to new folder'}
            </button>
          </div>
        </div>
      </section>

      {preview != null && visible[preview] ? (
        <SearchPreview
          hit={visible[preview]}
          index={preview}
          total={visible.length}
          ticked={!unticked.has(visible[preview].path)}
          onToggle={() => toggle(visible[preview].path)}
          onPrev={() => setPreview((i) => Math.max(0, (i ?? 0) - 1))}
          onNext={() => setPreview((i) => Math.min(visible.length - 1, (i ?? 0) + 1))}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </div>
  )
}

function SearchCard({
  hit,
  ticked,
  showTerm,
  onToggle,
  onOpen
}: {
  hit: PhotoSearchHit
  ticked: boolean
  showTerm: boolean
  onToggle: () => void
  onOpen: () => void
}): JSX.Element {
  const strength = matchStrength(hit.score)
  return (
    <div className={`search-card${ticked ? ' ticked' : ' unticked'}`}>
      <Thumb path={hit.path} focus="center" onOpen={onOpen} />
      <label className="search-tick" title={ticked ? 'Will be copied' : 'Will be skipped'}>
        <input type="checkbox" checked={ticked} onChange={onToggle} />
      </label>
      <span className={`match-badge ${strength}`}>{STRENGTH_LABEL[strength]}</span>
      <div className="search-card-body" title={hit.path}>
        <div className="name">{hit.fileName}</div>
        {showTerm ? <div className="search-term">{hit.term}</div> : null}
      </div>
    </div>
  )
}

function SearchPreview({
  hit,
  index,
  total,
  ticked,
  onToggle,
  onPrev,
  onNext,
  onClose
}: {
  hit: PhotoSearchHit
  index: number
  total: number
  ticked: boolean
  onToggle: () => void
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}): JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    setSrc(null)
    setFailed(false)
    void window.dupeApi
      .previewDataUrl(hit.path, 1600)
      .then((url) => {
        if (!alive) return
        if (url) setSrc(url)
        else setFailed(true)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [hit.path])

  const strength = matchStrength(hit.score)
  return (
    <div className="lightbox" onClick={onClose}>
      <div className="lightbox-panel search-preview" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-top">
          <div>
            <strong>{hit.fileName}</strong>
            <div className="empty-hint">{hit.path}</div>
          </div>
          <div className="row search-footer-actions">
            <span className={`match-badge ${strength}`}>{STRENGTH_LABEL[strength]}</span>
            <span className="empty-hint">
              {index + 1} of {total}
            </span>
            <button className="btn btn-ghost" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        <div className="search-preview-stage">
          <button className="search-nav" disabled={index === 0} onClick={onPrev} aria-label="Previous">
            ‹
          </button>
          {src ? (
            <img src={src} alt={hit.fileName} />
          ) : (
            <span className="empty-hint">{failed ? 'No preview available' : 'Loading…'}</span>
          )}
          <button
            className="search-nav"
            disabled={index >= total - 1}
            onClick={onNext}
            aria-label="Next"
          >
            ›
          </button>
        </div>
        <div className="lightbox-actions">
          <span className="empty-hint">← → to browse · Space to tick · Esc to close</span>
          <div className="row">
            <button className="btn" onClick={() => void window.dupeApi.showInFolder(hit.path)}>
              Show in folder
            </button>
            <button className={`btn${ticked ? '' : ' btn-primary'}`} onClick={onToggle}>
              {ticked ? 'Skip this one' : 'Include this one'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
