import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  FaceBox,
  FaceScanDone,
  FaceScanResult,
  PersonPhoto,
  PersonSummary,
  PhotoSearchCopyResult,
  PhotoSearchProgress
} from '../../shared/types'
import { safeFolderName } from '../../shared/photoSearchText'
import { type DateRange, ANY_TIME, describeRange, inRange } from '../../shared/dateRange'
import Thumb from './Thumb'
import DateRangePicker from './DateRangePicker'

/** Shared with the Search tab: the same folders and the same "create it in" place. */
const FOLDERS_KEY = 'pdc-search-folders'
const DEST_KEY = 'pdc-search-dest'
const MODE_KEY = 'pdc-search-mode'
const PAGE = 120

type Tone = 'neutral' | 'ok' | 'busy' | 'warn'
type SortBy = 'newest' | 'oldest'

const DATE_FMT = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const formatDate = (ms?: number): string => (ms ? DATE_FMT.format(new Date(ms)) : '')

function loadList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function cleanError(message: string): string {
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function parentOf(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return i > 0 ? p.slice(0, i) : p
}

function joinPath(dir: string, name: string): string {
  const sep = dir.includes('/') && !dir.includes('\\') ? '/' : '\\'
  return dir.replace(/[\\/]+$/, '') + sep + name
}

function personLabel(p: { id: number; name?: string } | null | undefined): string {
  return p?.name || 'this person'
}

/** Round picture of one face. */
export function FaceCrop({ path, box, size = 96 }: { path: string; box: FaceBox; size?: number }): JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    setSrc(null)
    setFailed(false)
    void window.dupeApi
      .faceCrop(path, box)
      .then((url) => alive && (url ? setSrc(url) : setFailed(true)))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [path, box.join(',')])
  return (
    <span className="face-crop" style={{ width: size, height: size }}>
      {src ? <img src={src} alt="" /> : <span className="face-crop-blank">{failed ? '?' : ''}</span>}
    </span>
  )
}

export default function PeoplePanel(): JSX.Element {
  const [folders, setFolders] = useState<string[]>(() => loadList(FOLDERS_KEY))
  const [destination, setDestination] = useState(() => localStorage.getItem(DEST_KEY) ?? '')
  const [putMode, setPutMode] = useState<'copy' | 'move'>(() =>
    localStorage.getItem(MODE_KEY) === 'move' ? 'move' : 'copy'
  )
  const [people, setPeople] = useState<PersonSummary[] | null>(null)
  const [scan, setScan] = useState<FaceScanResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [progress, setProgress] = useState<PhotoSearchProgress | null>(null)
  const [status, setStatus] = useState('Find the people in your photos - everything stays on this computer.')
  const [tone, setTone] = useState<Tone>('neutral')
  const [mergeSel, setMergeSel] = useState<Set<number>>(() => new Set())

  // One person
  const [personId, setPersonId] = useState<number | null>(null)
  const [photos, setPhotos] = useState<PersonPhoto[] | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [when, setWhen] = useState<DateRange>(ANY_TIME)
  const [sortBy, setSortBy] = useState<SortBy>('newest')
  const [dates, setDates] = useState<Map<string, number | null>>(() => new Map())
  const [unticked, setUnticked] = useState<Set<string>>(() => new Set())
  const [shown, setShown] = useState(PAGE)
  const [preview, setPreview] = useState<number | null>(null)
  const [folderName, setFolderName] = useState('')
  const [folderNameEdited, setFolderNameEdited] = useState(false)
  const [copying, setCopying] = useState(false)
  const [lastCopy, setLastCopy] = useState<PhotoSearchCopyResult | null>(null)

  const runIdRef = useRef<string | null>(null)
  const foldersRef = useRef(folders)
  foldersRef.current = folders

  function announce(message: string, t: Tone = 'neutral'): void {
    setStatus(message)
    setTone(t)
  }

  // Keep in step with the Search tab, which shares these settings
  useEffect(() => {
    const sync = (): void => {
      setFolders(loadList(FOLDERS_KEY))
      setDestination(localStorage.getItem(DEST_KEY) ?? '')
    }
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  useEffect(() => {
    localStorage.setItem(FOLDERS_KEY, JSON.stringify(folders))
  }, [folders])
  useEffect(() => {
    if (destination) localStorage.setItem(DEST_KEY, destination)
  }, [destination])

  async function refreshPeople(list = foldersRef.current): Promise<void> {
    if (!list.length) {
      setPeople([])
      return
    }
    try {
      setPeople(await window.dupeApi.peopleList(list))
    } catch {
      setPeople([])
    }
  }

  function finish(done: FaceScanDone): void {
    if (!done.runId || done.runId !== runIdRef.current) return
    runIdRef.current = null
    setBusy(false)
    setStopping(false)
    setProgress(null)
    if (done.error || !done.result) {
      announce(cleanError(done.error ?? 'Something went wrong.'), 'warn')
      return
    }
    const r = done.result
    setScan(r)
    setPeople(r.people)
    if (r.cancelled) {
      announce(
        `Stopped. ${r.photosScanned.toLocaleString()} of ${r.totalPhotos.toLocaleString()} photos are checked and saved - press Find people to carry on.`,
        'warn'
      )
    } else {
      announce(
        r.people.length
          ? `Found ${r.people.length.toLocaleString()} ${r.people.length === 1 ? 'person' : 'people'} in ${r.totalPhotos.toLocaleString()} photos. Click someone to see their photos.`
          : `No one shows up in 2 or more photos yet.`,
        r.people.length ? 'ok' : 'neutral'
      )
    }
  }
  const finishRef = useRef(finish)
  finishRef.current = finish

  useEffect(() => {
    const offProgress = window.dupeApi.onFacesProgress((p) => setProgress(p))
    const offPartial = window.dupeApi.onFacesPartial((r) => {
      if (!r.runId || r.runId !== runIdRef.current) return
      setScan(r)
      setPeople(r.people)
    })
    const offDone = window.dupeApi.onFacesDone((d) => finishRef.current(d))
    void window.dupeApi.facesStatus().then((st) => {
      if (st?.running && st.options?.runId) {
        runIdRef.current = st.options.runId
        setBusy(true)
        announce('Still looking for faces - picked up where it was.', 'busy')
      }
    })
    void refreshPeople()
    return () => {
      offProgress()
      offPartial()
      offDone()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function addFolders(): Promise<void> {
    const picked = await window.dupeApi.selectFolders()
    if (!picked.length) return
    const next = [...new Set([...folders, ...picked])]
    setFolders(next)
    if (!destination && picked[0]) setDestination(parentOf(picked[0]) || picked[0])
    announce('Folders added. Press Find people.', 'ok')
    void refreshPeople(next)
  }

  async function findPeople(refresh = false): Promise<void> {
    if (busy) return
    if (!folders.length) {
      announce('Add a folder to look in first.', 'warn')
      return
    }
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    runIdRef.current = runId
    setBusy(true)
    setStopping(false)
    setProgress(null)
    announce('Looking for faces… people show up here as they are found.', 'busy')
    try {
      const r = await window.dupeApi.scanFaces({ folders, runId, refresh })
      finish({ runId, result: r })
    } catch (error) {
      finish({ runId, error: error instanceof Error ? error.message : 'Something went wrong.' })
    }
  }

  async function stop(): Promise<void> {
    setStopping(true)
    await window.dupeApi.cancelFaces()
  }

  /* ---------- one person ---------- */

  const person = useMemo(() => people?.find((p) => p.id === personId) ?? null, [people, personId])

  async function openPerson(p: PersonSummary): Promise<void> {
    setPersonId(p.id)
    setPhotos(null)
    setNameDraft(p.name ?? '')
    setUnticked(new Set())
    setShown(PAGE)
    setPreview(null)
    setLastCopy(null)
    setMergeSel(new Set())
    if (!folderNameEdited) setFolderName(p.name ? `Photos of ${p.name}` : '')
    try {
      const list = await window.dupeApi.personPhotos(p.id, folders)
      setPhotos(list)
      // When each photo was taken (camera date), for the When filter
      const todo = list.map((x) => x.path).filter((x) => !dates.has(x))
      for (let i = 0; i < todo.length; i += 300) {
        const got = await window.dupeApi.photoDates(todo.slice(i, i + 300))
        setDates((prev) => {
          const next = new Map(prev)
          for (const [k, v] of Object.entries(got)) next.set(k, v)
          return next
        })
      }
    } catch (error) {
      announce(error instanceof Error ? cleanError(error.message) : 'Could not load photos.', 'warn')
      setPhotos([])
    }
  }

  function closePerson(): void {
    setPersonId(null)
    setPhotos(null)
    setPreview(null)
    void refreshPeople()
  }

  async function saveName(): Promise<void> {
    if (personId == null) return
    const name = nameDraft.trim()
    if ((person?.name ?? '') === name) return
    await window.dupeApi.renamePerson(personId, name)
    setPeople((prev) => prev?.map((p) => (p.id === personId ? { ...p, name: name || undefined } : p)) ?? prev)
    if (!folderNameEdited) setFolderName(name ? `Photos of ${name}` : '')
    announce(name ? `Saved - this is ${name}.` : 'Name removed.', 'ok')
  }

  async function hidePerson(): Promise<void> {
    if (personId == null) return
    await window.dupeApi.hidePerson(personId, true)
    announce(`Hidden. ${person?.name ?? 'They'} won't show in People any more.`, 'ok')
    closePerson()
  }

  async function notThem(photo: PersonPhoto): Promise<void> {
    if (personId == null) return
    await window.dupeApi.rejectFaces(personId, photo.faceKeys)
    setPhotos((prev) => prev?.filter((x) => x.path !== photo.path) ?? prev)
    setPreview(null)
    announce(`Removed ${photo.fileName} from ${personLabel(person)}. It won't be added back.`, 'ok')
  }

  async function mergeSelected(): Promise<void> {
    const ids = [...mergeSel]
    if (ids.length < 2) return
    const r = await window.dupeApi.mergePeople(ids)
    setMergeSel(new Set())
    await refreshPeople()
    announce(`Merged ${ids.length} into one person.`, 'ok')
    if (r.id != null) setPersonId(null)
  }

  const dateOf = (p: PersonPhoto): number => dates.get(p.path) ?? p.mtimeMs

  const years = useMemo(() => {
    const c = new Map<number, number>()
    for (const p of photos ?? []) {
      const y = new Date(dates.get(p.path) ?? p.mtimeMs).getFullYear()
      c.set(y, (c.get(y) ?? 0) + 1)
    }
    return [...c.entries()].sort((a, b) => b[0] - a[0])
  }, [photos, dates])

  const visible = useMemo(() => {
    const now = new Date()
    const list = (photos ?? []).filter((p) => inRange(dates.get(p.path) ?? p.mtimeMs, when, now))
    const t = (p: PersonPhoto): number => dates.get(p.path) ?? p.mtimeMs
    return list.sort((a, b) => (sortBy === 'newest' ? t(b) - t(a) : t(a) - t(b)))
  }, [photos, dates, when, sortBy])

  useEffect(() => setShown(PAGE), [when, sortBy, personId])

  const selected = useMemo(() => visible.filter((p) => !unticked.has(p.path)), [visible, unticked])
  const selectedBytes = selected.reduce((s, p) => s + p.size, 0)
  const effectiveFolderName = safeFolderName(
    folderName || (person?.name ? `Photos of ${person.name}` : `Person ${personId ?? ''}`)
  )

  function toggle(path: string): void {
    setUnticked((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  async function pickDestination(): Promise<string | null> {
    const picked = await window.dupeApi.selectSearchDestination()
    if (picked) setDestination(picked)
    return picked
  }

  async function copySelected(): Promise<void> {
    if (!selected.length) return
    let dest = destination
    if (!dest) {
      dest = (await pickDestination()) ?? ''
      if (!dest) return
    }
    const moving = putMode === 'move'
    setCopying(true)
    announce(`${moving ? 'Moving' : 'Copying'} ${selected.length.toLocaleString()} photos into “${effectiveFolderName}”…`, 'busy')
    try {
      const res = await window.dupeApi.copySearchMatches({
        paths: selected.map((p) => p.path),
        destination: dest,
        folderName: effectiveFolderName,
        mode: putMode,
        note: `People: ${person?.name ?? effectiveFolderName}`
      })
      setLastCopy(res)
      const parts = [`${moving ? 'Moved' : 'Copied'} ${res.copied.toLocaleString()} photo${res.copied === 1 ? '' : 's'} into ${res.folder}`]
      if (res.alreadyThere) parts.push(`${res.alreadyThere.toLocaleString()} were already there`)
      if (res.failed.length) parts.push(`${res.failed.length.toLocaleString()} couldn't be ${moving ? 'moved' : 'copied'}`)
      announce(parts.join(' · ') + (moving ? '.' : '. Originals are untouched.'), res.failed.length ? 'warn' : 'ok')
      if (res.moved?.length) {
        const gone = new Set(res.moved)
        setPhotos((prev) => prev?.filter((p) => !gone.has(p.path)) ?? prev)
      }
    } catch (error) {
      announce(error instanceof Error ? cleanError(error.message) : 'That did not work.', 'warn')
    } finally {
      setCopying(false)
    }
  }

  // Preview keyboard: arrows, space, Esc
  useEffect(() => {
    if (preview == null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPreview(null)
      else if (e.key === 'ArrowRight') setPreview((i) => (i == null ? i : Math.min(visible.length - 1, i + 1)))
      else if (e.key === 'ArrowLeft') setPreview((i) => (i == null ? i : Math.max(0, i - 1)))
      else if (e.key === ' ') {
        e.preventDefault()
        const p = visible[preview]
        if (p) toggle(p.path)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview, visible])

  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : null
  const neverScanned = !busy && !scan && people != null && people.length === 0

  return (
    <div className="clean-sort-layout">
      <section className="panel">
        <div className="panel-header">
          <h2>People</h2>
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
                <div className="empty-hint">Add folders to look in</div>
              )}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn" disabled={busy} onClick={() => void addFolders()}>
                Add folders…
              </button>
              <button
                className="btn btn-ghost"
                disabled={busy || !folders.length}
                onClick={() => {
                  setFolders([])
                  setPeople([])
                  setPersonId(null)
                }}
              >
                Clear
              </button>
            </div>
          </div>

          {busy ? (
            <button className="btn search-go" disabled={stopping} onClick={() => void stop()}>
              {stopping ? 'Stopping…' : 'Stop'}
            </button>
          ) : (
            <button className="btn btn-primary search-go" onClick={() => void findPeople()}>
              {scan || people?.length ? 'Look for new photos' : 'Find people'}
            </button>
          )}

          {busy ? (
            <div className="progress-wrap">
              <div className="progress-label">
                <span>{progress?.message ?? 'Starting…'}</span>
                {pct != null ? <span>{pct}%</span> : null}
              </div>
              <div className={`progress-bar${pct == null ? ' indeterminate' : ''}`}>
                <span style={{ width: `${pct == null ? 35 : Math.max(pct, 3)}%` }} />
              </div>
              <p className="search-hint" style={{ marginTop: 8 }}>
                Each photo only needs checking once. Stop anytime - next time picks up where this left
                off. Your computer stays awake while this runs.
              </p>
            </div>
          ) : (
            <p className="search-hint">
              Faces are found and matched on this computer. Nothing is uploaded.
            </p>
          )}

          {person ? (
            <div className="search-copy-box">
              <div className="search-copy-title">Put {person.name ? `${person.name}'s` : 'these'} photos in a new folder</div>
              <div className="search-mode" role="radiogroup" aria-label="Copy or move">
                {(['copy', 'move'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={putMode === m}
                    className={putMode === m ? 'on' : ''}
                    onClick={() => {
                      setPutMode(m)
                      localStorage.setItem(MODE_KEY, m)
                    }}
                  >
                    {m === 'copy' ? 'Copy' : 'Move'}
                  </button>
                ))}
              </div>
              <div className="field">
                <label htmlFor="people-folder-name">Folder name</label>
                <input
                  id="people-folder-name"
                  className="text-input"
                  placeholder={effectiveFolderName}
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
              {destination ? (
                <div className="search-dest-preview" title={joinPath(destination, effectiveFolderName)}>
                  → {joinPath(destination, effectiveFolderName)}
                </div>
              ) : null}
              <p className="search-hint">
                {putMode === 'copy'
                  ? 'Photos are copied. Your originals stay where they are.'
                  : 'Photos are moved out of where they are now into the new folder. Nothing is deleted.'}
              </p>
            </div>
          ) : null}
        </div>
      </section>

      <section className="panel clean-sort-results">
        <div className="panel-header search-results-header">
          {person ? (
            <>
              <button className="btn btn-ghost people-back" onClick={() => closePerson()}>
                ← People
              </button>
              <FaceCrop path={person.cover.path} box={person.cover.box} size={40} />
              <input
                className="people-name-input"
                placeholder="Add a name"
                aria-label="Name"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={() => void saveName()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
              />
              <span className="search-summary">
                {photos
                  ? when.kind === 'any'
                    ? `${photos.length.toLocaleString()} photos`
                    : `${visible.length.toLocaleString()} of ${photos.length.toLocaleString()} photos · ${describeRange(when)}`
                  : 'Loading…'}
              </span>
              <button className="btn btn-ghost people-hide" title="Not someone you care about? Hide them." onClick={() => void hidePerson()}>
                Hide
              </button>
            </>
          ) : (
            <>
              <h2>People</h2>
              {people?.length ? (
                <span className="search-summary">
                  {people.length.toLocaleString()} {people.length === 1 ? 'person' : 'people'}
                  {scan && scan.photosScanned < scan.totalPhotos
                    ? ` in ${scan.photosScanned.toLocaleString()} of ${scan.totalPhotos.toLocaleString()} photos${busy ? ' so far' : ''}`
                    : ''}
                </span>
              ) : null}
            </>
          )}
        </div>

        <div className="panel-body">
          {person ? (
            photos == null ? (
              <div className="empty-state">
                <div className="search-empty">
                  <h3>Loading photos…</h3>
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
                  <button className="btn btn-ghost" onClick={() => setUnticked(new Set(visible.map((p) => p.path)))}>
                    Untick all
                  </button>
                  <select
                    className="search-select"
                    aria-label="Sort"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortBy)}
                  >
                    <option value="newest">Newest first</option>
                    <option value="oldest">Oldest first</option>
                  </select>
                  <DateRangePicker value={when} onChange={setWhen} years={years} />
                </div>
                {!visible.length ? (
                  <div className="empty-state">
                    <div className="search-empty">
                      <h3>No photos of {personLabel(person)} from {describeRange(when)}</h3>
                      <button className="btn" onClick={() => setWhen(ANY_TIME)}>
                        Show any time
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="search-grid">
                      {visible.slice(0, shown).map((p, i) => (
                        <div key={p.path} className={`search-card${unticked.has(p.path) ? ' unticked' : ' ticked'}`}>
                          <Thumb path={p.path} focus="center" onOpen={() => setPreview(i)} />
                          <label className="search-tick" title={unticked.has(p.path) ? 'Will be skipped' : 'Will be copied'}>
                            <input type="checkbox" checked={!unticked.has(p.path)} onChange={() => toggle(p.path)} />
                          </label>
                          <div className="search-card-body" title={p.path}>
                            <div className="name">{p.fileName}</div>
                            <div className="search-card-meta">
                              <span className="search-card-date">{formatDate(dateOf(p))}</span>
                              <button
                                type="button"
                                className="search-like"
                                title={`This isn't ${personLabel(person)} - take it out`}
                                onClick={() => void notThem(p)}
                              >
                                Not them
                              </button>
                            </div>
                          </div>
                        </div>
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
              </>
            )
          ) : !folders.length ? (
            <div className="empty-state">
              <div className="search-empty">
                <div className="search-empty-icon" aria-hidden>
                  ☺
                </div>
                <h3>See everyone in your photos</h3>
                <p>
                  Add your photo folders, then press <strong>Find people</strong>. Faces of the same
                  person are grouped together - give them a name, then copy all their photos to a
                  folder, from any time you choose.
                </p>
                <button className="btn btn-primary" onClick={() => void addFolders()}>
                  Add folders…
                </button>
              </div>
            </div>
          ) : people == null ? (
            <div className="empty-state">
              <div className="search-empty">
                <h3>Loading people…</h3>
              </div>
            </div>
          ) : !people.length ? (
            <div className="empty-state">
              <div className="search-empty">
                <div className={`search-empty-icon${busy ? ' searching' : ''}`} aria-hidden>
                  ☺
                </div>
                {busy ? (
                  <>
                    <h3>Looking for faces…</h3>
                    <p>People show up here as soon as someone is found in two or more photos.</p>
                  </>
                ) : neverScanned ? (
                  <>
                    <h3>Find the people in your photos</h3>
                    <p>
                      Each photo is checked once (a big library takes a while - you can stop and carry
                      on later). After that it's instant.
                    </p>
                    <button className="btn btn-primary" onClick={() => void findPeople()}>
                      Find people
                    </button>
                  </>
                ) : (
                  <>
                    <h3>No one found yet</h3>
                    <p>Nobody shows up in two or more of these photos.</p>
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="search-toolbar">
                {mergeSel.size ? (
                  <>
                    <span className="empty-hint">{mergeSel.size} selected</span>
                    <button className="btn btn-primary" disabled={mergeSel.size < 2} onClick={() => void mergeSelected()}>
                      Same person - merge {mergeSel.size >= 2 ? mergeSel.size : ''}
                    </button>
                    <button className="btn btn-ghost" onClick={() => setMergeSel(new Set())}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <span className="empty-hint">
                    Click someone to see their photos. Same person shown twice? Tick both and merge.
                  </span>
                )}
              </div>
              <div className="people-grid">
                {people.map((p) => (
                  <div key={p.id} className={`person-card${mergeSel.has(p.id) ? ' selected' : ''}`}>
                    <label className="person-pick" title="Select to merge">
                      <input
                        type="checkbox"
                        checked={mergeSel.has(p.id)}
                        onChange={() =>
                          setMergeSel((prev) => {
                            const next = new Set(prev)
                            if (next.has(p.id)) next.delete(p.id)
                            else next.add(p.id)
                            return next
                          })
                        }
                      />
                    </label>
                    <button type="button" className="person-open" onClick={() => void openPerson(p)}>
                      <FaceCrop path={p.cover.path} box={p.cover.box} size={104} />
                      <span className={`person-name${p.name ? '' : ' unnamed'}`}>{p.name || 'Add a name'}</span>
                      <span className="person-count">{p.photoCount.toLocaleString()} photos</span>
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="footer" style={{ margin: 12 }}>
          <div className={`footer-left status-${tone}`}>{status}</div>
          {person ? (
            <div className="row search-footer-actions">
              {lastCopy && lastCopy.copied + lastCopy.alreadyThere > 0 && !copying ? (
                <button className="btn" onClick={() => void window.dupeApi.openFolder(lastCopy.folder)}>
                  Open folder
                </button>
              ) : null}
              <span className="empty-hint">
                {selected.length.toLocaleString()} ticked · {(selectedBytes / 1024 / 1024).toFixed(selectedBytes > 10 * 1024 * 1024 ? 0 : 1)} MB
              </span>
              <button className="btn btn-primary" disabled={!selected.length || copying} onClick={() => void copySelected()}>
                {copying
                  ? putMode === 'move'
                    ? 'Moving…'
                    : 'Copying…'
                  : `${putMode === 'move' ? 'Move' : 'Copy'} ${selected.length.toLocaleString()} to “${effectiveFolderName}”`}
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {preview != null && visible[preview] ? (
        <PhotoPreview
          photo={visible[preview]}
          date={dateOf(visible[preview])}
          index={preview}
          total={visible.length}
          ticked={!unticked.has(visible[preview].path)}
          onToggle={() => toggle(visible[preview].path)}
          onNotThem={() => void notThem(visible[preview])}
          onPrev={() => setPreview((i) => Math.max(0, (i ?? 0) - 1))}
          onNext={() => setPreview((i) => Math.min(visible.length - 1, (i ?? 0) + 1))}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </div>
  )
}

function PhotoPreview({
  photo,
  date,
  index,
  total,
  ticked,
  onToggle,
  onNotThem,
  onPrev,
  onNext,
  onClose
}: {
  photo: PersonPhoto
  date: number
  index: number
  total: number
  ticked: boolean
  onToggle: () => void
  onNotThem: () => void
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
      .previewDataUrl(photo.path, 1600)
      .then((url) => alive && (url ? setSrc(url) : setFailed(true)))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [photo.path])
  return (
    <div className="lightbox" onClick={onClose}>
      <div className="lightbox-panel search-preview" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-top">
          <div>
            <strong>{photo.fileName}</strong>
            <div className="empty-hint">
              {formatDate(date)} · {photo.path}
            </div>
          </div>
          <div className="row search-footer-actions">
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
          {src ? <img src={src} alt={photo.fileName} /> : <span className="empty-hint">{failed ? 'No preview available' : 'Loading…'}</span>}
          <button className="search-nav" disabled={index >= total - 1} onClick={onNext} aria-label="Next">
            ›
          </button>
        </div>
        <div className="lightbox-actions">
          <span className="empty-hint">← → to browse · Space to tick · Esc to close</span>
          <div className="row">
            <button className="btn" onClick={() => void window.dupeApi.showInFolder(photo.path)}>
              Show in folder
            </button>
            <button className="btn" onClick={onNotThem}>
              Not them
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
