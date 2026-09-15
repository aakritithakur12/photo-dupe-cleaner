import { useEffect, useMemo, useState } from 'react'
import type {
  DateGranularity,
  LocationSourceMode,
  OrganizeAudit,
  OrganizePlanItem,
  OrganizeProgress,
  OrganizePattern,
  PlaceDepth,
  ScreenshotLayout
} from '../../shared/types'

type LayoutPreset = 'places' | 'simple' | 'detailed'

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

function joinDest(destination: string, relativeDir: string, fileName: string): string {
  const base = destination.replace(/[\\/]+$/, '')
  const rel = relativeDir.replace(/^[\\/]+/, '').replace(/\//g, '\\')
  return `${base}\\${rel}\\${fileName}`
}

function sanitizeSeg(s: string): string {
  return s
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
}

function buildRelativeFromParts(
  country: string,
  state: string,
  city: string,
  year: string,
  category: string
): string {
  const parts = [country, state, city, year, category].map(sanitizeSeg).filter(Boolean)
  return parts.join('\\')
}

interface FolderGroup {
  relativeDir: string
  items: OrganizePlanItem[]
  bytes: number
  country: string | null
  state: string | null
  city: string | null
}

interface ReassignTarget {
  paths: string[]
  label: string
  seed?: string
}

function placePreview(depth: PlaceDepth): string {
  if (depth === 'country') return 'Country'
  if (depth === 'state') return 'Country\\State'
  return 'Country\\State\\City'
}

export default function OrganizePanel(): JSX.Element {
  const [folders, setFolders] = useState<string[]>(() => {
    try {
      const raw = sessionStorage.getItem('pdc-org-folders')
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })
  const [destination, setDestination] = useState<string>(() => {
    try {
      return sessionStorage.getItem('pdc-org-dest') ?? ''
    } catch {
      return ''
    }
  })
  const [pattern, setPattern] = useState<OrganizePattern>('region-year-places')
  const [dateGranularity, setDateGranularity] = useState<DateGranularity>('year')
  const [locationMode, setLocationMode] = useState<LocationSourceMode>('auto')
  const [separateScreenshots, setSeparateScreenshots] = useState(true)
  const [screenshotLayout, setScreenshotLayout] = useState<ScreenshotLayout>('year')
  const [placeDepth, setPlaceDepth] = useState<PlaceDepth>('city')
  const [minPhotosForCity, setMinPhotosForCity] = useState(15)
  const [minPhotosForCategory, setMinPhotosForCategory] = useState(12)
  const [senseCategories, setSenseCategories] = useState(false)
  const [useVisionCategories, setUseVisionCategories] = useState(false)
  const [renameFiles, setRenameFiles] = useState(false)
  const [fallbackFileDate, setFallbackFileDate] = useState(true)
  const [mode, setMode] = useState<'copy' | 'move'>('copy')
  const [preset, setPreset] = useState<LayoutPreset>('places')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<OrganizeProgress | null>(null)
  const [plan, setPlan] = useState<OrganizePlanItem[]>([])
  const [audit, setAudit] = useState<OrganizeAudit | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [countryFilter, setCountryFilter] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [reassign, setReassign] = useState<ReassignTarget | null>(null)
  const [countryIn, setCountryIn] = useState('United States')
  const [stateIn, setStateIn] = useState('California')
  const [cityIn, setCityIn] = useState('')
  const [yearIn, setYearIn] = useState('2023')
  const [categoryIn, setCategoryIn] = useState('')
  const [pickExisting, setPickExisting] = useState('')
  const [status, setStatus] = useState(
    'Sort photos into folders by place and year.'
  )

  useEffect(() => {
    let latest: OrganizeProgress | null = null
    let shown: OrganizeProgress | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastFlush = 0

    const flush = (): void => {
      if (!latest) return
      if (
        shown &&
        shown.phase === latest.phase &&
        shown.total === latest.total &&
        latest.scanned < shown.scanned
      ) {
        return
      }
      shown = latest
      setProgress(latest)
      lastFlush = Date.now()
    }

    const unsub = window.dupeApi.onOrganizeProgress((p) => {
      latest = p
      const now = Date.now()
      if (now - lastFlush >= 120) {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        flush()
        return
      }
      if (!timer) {
        timer = setTimeout(() => {
          timer = null
          flush()
        }, 120)
      }
    })

    return () => {
      unsub()
      if (timer) clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    try {
      sessionStorage.setItem('pdc-org-folders', JSON.stringify(folders))
    } catch {
      /* ignore */
    }
  }, [folders])

  useEffect(() => {
    try {
      if (destination) sessionStorage.setItem('pdc-org-dest', destination)
      else sessionStorage.removeItem('pdc-org-dest')
    } catch {
      /* ignore */
    }
  }, [destination])

  function applyPreset(next: LayoutPreset): void {
    setPreset(next)
    if (next === 'places') {
      setPattern('region-year-places')
      setDateGranularity('year')
      setPlaceDepth('city')
      setSenseCategories(false)
      setUseVisionCategories(false)
      setScreenshotLayout('year')
      setRenameFiles(false)
      setMinPhotosForCity(15)
      setMinPhotosForCategory(12)
    } else if (next === 'simple') {
      setPattern('region-year-places')
      setDateGranularity('year')
      setPlaceDepth('country')
      setSenseCategories(false)
      setUseVisionCategories(false)
      setScreenshotLayout('year')
      setRenameFiles(false)
      setMinPhotosForCity(15)
      setMinPhotosForCategory(12)
    } else {
      setPattern('region-year-places')
      setDateGranularity('year')
      setPlaceDepth('city')
      setSenseCategories(true)
      setUseVisionCategories(false)
      setScreenshotLayout('app-year')
      setRenameFiles(true)
      setMinPhotosForCity(15)
      setMinPhotosForCategory(12)
    }
  }

  const folderPreview = useMemo(() => {
    if (pattern === 'region-year-places') {
      if (placeDepth === 'country') return 'Oregon 2023  ·  France 2019'
      if (placeDepth === 'state') return 'Oregon 2023  ·  France 2019\\Provence'
      return 'Oregon 2023\\Portland  ·  France 2019\\Provence\\Nice'
    }
    const place = placePreview(placeDepth)
    const date =
      dateGranularity === 'year'
        ? 'Year'
        : dateGranularity === 'month'
          ? 'Year\\Month'
          : 'Year\\Day'
    const cat = senseCategories ? '\\Category (only if enough photos)' : ''
    if (pattern === 'place') return `${place}${cat}`
    if (pattern === 'date') return date
    if (pattern === 'date-place') return `${date}\\${place}${cat}`
    return `${place}\\${date}${cat}`
  }, [pattern, dateGranularity, placeDepth, senseCategories])

  const groups = useMemo(() => {
    const map = new Map<string, FolderGroup>()
    for (const item of plan) {
      const existing = map.get(item.relativeDir)
      if (existing) {
        existing.items.push(item)
        existing.bytes += item.size
      } else {
        map.set(item.relativeDir, {
          relativeDir: item.relativeDir,
          items: [item],
          bytes: item.size,
          country: item.country,
          state: item.state,
          city: item.city
        })
      }
    }
    return [...map.values()].sort(
      (a, b) => b.items.length - a.items.length || a.relativeDir.localeCompare(b.relativeDir)
    )
  }, [plan])

  const existingDirs = useMemo(
    () => [...new Set(plan.map((p) => p.relativeDir))].sort((a, b) => a.localeCompare(b)),
    [plan]
  )

  const countries = useMemo(() => {
    const set = new Set<string>()
    for (const g of groups) set.add(g.country ?? 'Unknown location')
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [groups])

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase()
    return groups.filter((g) => {
      if (countryFilter !== 'all') {
        const label = g.country ?? 'Unknown location'
        if (label !== countryFilter) return false
      }
      if (!q) return true
      if (g.relativeDir.toLowerCase().includes(q)) return true
      return g.items.some(
        (i) =>
          i.fileName.toLowerCase().includes(q) || i.sourcePath.toLowerCase().includes(q)
      )
    })
  }, [groups, countryFilter, search])

  const summary = useMemo(() => {
    const withGps = plan.filter((p) => p.city || p.country).length
    const noGps = plan.filter((p) => !p.city && !p.country && !p.isScreenshot).length
    const fixed = plan.filter((p) => p.placeSource === 'gps-fixed').length
    const manual = plan.filter((p) => p.placeSource === 'manual').length
    const shots = plan.filter((p) => p.isScreenshot).length
    const categorized = plan.filter((p) => p.category).length
    const bytes = plan.reduce((s, p) => s + p.size, 0)
    return {
      withGps,
      noGps,
      fixed,
      manual,
      shots,
      categorized,
      foldersCount: groups.length,
      bytes,
      total: plan.length
    }
  }, [plan, groups.length])

  function toggle(dir: string): void {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(dir)) next.delete(dir)
      else next.add(dir)
      return next
    })
  }

  function openReassign(paths: string[], label: string, seedDir?: string): void {
    const seed = seedDir ?? ''
    const parts = seed.split(/[\\/]/).filter(Boolean)
    setCountryIn(parts[0] && parts[0] !== 'Unknown location' ? parts[0] : 'Canada')
    setStateIn(parts[1] ?? 'Alberta')
    setCityIn(parts[2] ?? 'Banff')
    setYearIn(parts[3] ?? String(new Date().getFullYear()))
    setCategoryIn(parts[4] ?? '')
    setPickExisting('')
    setReassign({ paths, label, seed })
  }

  function applyReassign(): void {
    if (!reassign || !destination) return
    const relativeDir =
      pickExisting.trim() ||
      buildRelativeFromParts(countryIn, stateIn, cityIn, yearIn, categoryIn)
    if (!relativeDir) {
      setStatus('Enter a destination folder path first.')
      return
    }

    const pathSet = new Set(reassign.paths)
    const segs = relativeDir.split(/[\\/]/).filter(Boolean)
    const maybeCategory = segs.length >= 5 ? segs[segs.length - 1] : categoryIn || null
    setPlan((prev) =>
      prev.map((item) => {
        if (!pathSet.has(item.sourcePath)) return item
        return {
          ...item,
          relativeDir,
          destPath: joinDest(destination, relativeDir, item.fileName),
          country: segs[0] ?? item.country,
          state: segs.length >= 3 ? segs[1] : null,
          city: segs.length >= 3 ? segs[2] : segs[1] ?? item.city,
          category: maybeCategory,
          categorySource: 'manual',
          placeSource: 'manual',
          reason: 'Manually reassigned by you'
        }
      })
    )
    setExpanded((prev) => new Set(prev).add(relativeDir))
    setStatus(
      `Reassigned ${reassign.paths.length} photo(s) → ${relativeDir}. Click Copy/Move when ready.`
    )
    setReassign(null)
  }

  async function addFolders(): Promise<void> {
    const picked = await window.dupeApi.selectFolders()
    if (picked.length) setFolders((prev) => [...new Set([...prev, ...picked])])
  }

  async function pickDestination(): Promise<void> {
    const picked = await window.dupeApi.selectDestination()
    if (picked) setDestination(picked)
  }

  async function previewPlan(): Promise<void> {
    if (!folders.length || !destination) {
      setStatus('Pick source folders and a destination first.')
      return
    }
    setBusy(true)
    setPlan([])
    setAudit(null)
    setExpanded(new Set())
    setCountryFilter('all')
    setSearch('')
    setStatus('Building organize plan…')
    try {
      const result = await window.dupeApi.buildOrganizePlan({
        folders,
        destination,
        pattern,
        dateGranularity,
        fallbackFileDate,
        mode,
        locationMode,
        separateScreenshots,
        screenshotLayout,
        placeDepth,
        minPhotosForCity,
        minPhotosForCategory,
        senseCategories,
        useVisionCategories,
        renameFiles
      })
      setPlan(result.items)
      setAudit(result.audit)
      const folderN = result.audit.folderCount ?? new Set(result.items.map((i) => i.relativeDir)).size
      setStatus(
        result.audit.balanced
          ? `Validated · ${result.audit.planned} photos → ${folderN} folders`
          : `COUNT MISMATCH - review validation before copying`
      )
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Failed to build plan.')
    } finally {
      setBusy(false)
    }
  }

  async function applyPlan(): Promise<void> {
    if (!plan.length) return
    if (audit && !audit.balanced) {
      const go = window.confirm(
        'Validation counts did not balance. Copy/move anyway?\n\n' + audit.messages.join('\n')
      )
      if (!go) return
    }
    const folderN = audit?.folderCount ?? groups.length
    if (folderN > 40) {
      const go = window.confirm(
        `This would create ${folderN} folders - that can feel messy.\n\n` +
          `Try Simple first, then Preview again.\n\n` +
          `Continue with ${folderN} folders anyway?`
      )
      if (!go) return
    }
    const confirmed = window.confirm(
      mode === 'copy'
        ? `Copy ${plan.length} photo(s) into ${folderN} folders under:\n${destination}\n\nOriginals stay where they are.`
        : `MOVE ${plan.length} photo(s) into ${folderN} folders under:\n${destination}\n\nFiles will leave their current folders.`
    )
    if (!confirmed) return
    setBusy(true)
    try {
      const result = await window.dupeApi.applyOrganizePlan(plan, mode)
      setStatus(
        [
          mode === 'copy'
            ? `Copied ${result.copied}. Failed ${result.skipped}.`
            : `Moved ${result.moved}. Failed ${result.skipped}.`,
          ...result.audit.messages
        ].join(' · ')
      )
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Organize failed.')
    } finally {
      setBusy(false)
    }
  }

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.scanned / progress.total) * 100))
      : 0
  const progressTitle =
    progress?.phase === 'enumerate'
      ? 'Finding photos…'
      : progress?.phase === 'analyze'
        ? 'Reading dates & places…'
        : progress?.phase === 'apply'
          ? 'Writing files…'
          : progress?.phase === 'done'
            ? 'Done'
            : progress?.message ?? 'Working…'
  const progressCount =
    progress && progress.total > 0
      ? `${progress.scanned.toLocaleString()} / ${progress.total.toLocaleString()}`
      : null

  return (
    <div className="organize-layout">
      <section className="panel">
        <div className="panel-header">
          <h2>Organize</h2>
        </div>
        {busy && progress && (
          <div className="progress-wrap progress-sticky">
            <div className="progress-label">
              <span className="progress-title">{progressTitle}</span>
              <span className="progress-count">{progressCount}</span>
              <span className="progress-pct">{pct}%</span>
            </div>
            <div className="progress-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}
        <div className="panel-body">
          <div className="field">
            <label>Folder style</label>
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className={`btn${preset === 'places' ? ' btn-primary' : ''}`}
                disabled={busy}
                onClick={() => applyPreset('places')}
              >
                By place
              </button>
              <button
                type="button"
                className={`btn${preset === 'simple' ? ' btn-primary' : ''}`}
                disabled={busy}
                onClick={() => applyPreset('simple')}
              >
                Simple
              </button>
              <button
                type="button"
                className={`btn${preset === 'detailed' ? ' btn-primary' : ''}`}
                disabled={busy}
                onClick={() => applyPreset('detailed')}
              >
                Detailed
              </button>
            </div>
            <div className="empty-hint" style={{ marginTop: 6 }}>
              Example: <strong>{folderPreview}</strong>
            </div>
          </div>

          <div className="field">
            <label>Photos from</label>
            <div className="folders">
              {folders.length ? (
                folders.map((f) => (
                  <div className="folder-item" key={f}>
                    {f}
                  </div>
                ))
              ) : (
                <div className="empty-hint">Add the folders you want to sort</div>
              )}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn" onClick={addFolders} disabled={busy}>
                Add folders…
              </button>
              <button className="btn btn-ghost" onClick={() => setFolders([])} disabled={busy}>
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
                <div className="empty-hint">Choose where new folders should go</div>
              )}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn" onClick={pickDestination} disabled={busy}>
                Choose folder…
              </button>
            </div>
          </div>

          <div className="field">
            <label>How to decide place</label>
            <select
              value={locationMode}
              disabled={busy}
              onChange={(e) => setLocationMode(e.target.value as LocationSourceMode)}
            >
              <option value="auto">From the photo, then folder names</option>
              <option value="folder">From folder names only</option>
              <option value="gps">From the photo only</option>
            </select>
          </div>

          <div className="field">
            <label>Screenshots</label>
            <label className="check">
              <input
                type="checkbox"
                checked={separateScreenshots}
                onChange={(e) => setSeparateScreenshots(e.target.checked)}
                disabled={busy}
              />
              Keep screenshots in their own folders
            </label>
            {separateScreenshots && (
              <select
                value={screenshotLayout}
                disabled={busy}
                style={{ marginTop: 6 }}
                onChange={(e) => {
                  setScreenshotLayout(e.target.value as ScreenshotLayout)
                  setPreset('detailed')
                }}
              >
                <option value="year">By year</option>
                <option value="app-year">By app, then year</option>
              </select>
            )}
          </div>

          <div className="field">
            <label>How deep should place folders go?</label>
            <select
              value={placeDepth}
              disabled={busy}
              onChange={(e) => {
                setPlaceDepth(e.target.value as PlaceDepth)
                setPreset(e.target.value === 'city' ? 'places' : 'detailed')
              }}
            >
              <option value="city">Country / State / City</option>
              <option value="state">Country / State</option>
              <option value="country">Country only</option>
            </select>
          </div>

          <div className="field">
            <label>Extra categories</label>
            <label className="check">
              <input
                type="checkbox"
                checked={senseCategories}
                onChange={(e) => {
                  setSenseCategories(e.target.checked)
                  if (!e.target.checked) setUseVisionCategories(false)
                  setPreset('detailed')
                }}
                disabled={busy}
              />
              Add folders like Coffee, Food, Beach
            </label>
            {senseCategories && (
              <>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={useVisionCategories}
                    onChange={(e) => setUseVisionCategories(e.target.checked)}
                    disabled={busy}
                  />
                  Guess category from the picture (slower)
                </label>
                <label className="check">
                  Min photos for a category folder
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={minPhotosForCategory}
                    disabled={busy}
                    style={{ width: 72, marginLeft: 8 }}
                    onChange={(e) =>
                      setMinPhotosForCategory(Math.max(1, Number(e.target.value) || 12))
                    }
                  />
                </label>
              </>
            )}
          </div>

          <div className="field">
            <label>Folder order</label>
            <select
              value={pattern}
              disabled={busy}
              onChange={(e) => {
                setPattern(e.target.value as OrganizePattern)
                setPreset('detailed')
              }}
            >
              <option value="region-year-places">State/Country year then places (recommended)</option>
              <option value="place-date">Place then nested date</option>
              <option value="place">Place only</option>
              <option value="date-place">Date then place</option>
              <option value="date">Date only</option>
            </select>
          </div>

          {pattern !== 'place' && pattern !== 'region-year-places' && (
            <div className="field">
              <label>Date folder detail</label>
              <select
                value={dateGranularity}
                disabled={busy}
                onChange={(e) => {
                  setDateGranularity(e.target.value as DateGranularity)
                  if (e.target.value !== 'year') setPreset('detailed')
                }}
              >
                <option value="year">Year only (2023)</option>
                <option value="month">Year + month</option>
                <option value="day">Year + day</option>
              </select>
            </div>
          )}

          <div className="field">
            <label>Safety</label>
            <label className="check">
              <input
                type="radio"
                checked={mode === 'copy'}
                onChange={() => setMode('copy')}
                disabled={busy}
              />
              Copy (keep originals) - safest first run
            </label>
            <label className="check">
              <input
                type="radio"
                checked={mode === 'move'}
                onChange={() => setMode('move')}
                disabled={busy}
              />
              Move files
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={fallbackFileDate}
                onChange={(e) => setFallbackFileDate(e.target.checked)}
                disabled={busy}
              />
              If no camera date, use file modified date
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={renameFiles}
                onChange={(e) => {
                  setRenameFiles(e.target.checked)
                  setPreset('detailed')
                }}
                disabled={busy}
              />
              Rename files with date + place (easy to sort)
            </label>
          </div>

          <div className="row">
            <button className="btn btn-primary" onClick={previewPlan} disabled={busy}>
              {busy && progress?.phase !== 'apply' ? 'Working…' : 'Preview'}
            </button>
            <button
              className="btn btn-danger"
              onClick={applyPlan}
              disabled={busy || !plan.length}
            >
              {mode === 'copy' ? 'Copy into folders' : 'Move into folders'}
            </button>
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h2>Plan preview</h2>
          <span className="empty-hint">{status}</span>
        </div>
        <div className="panel-body">
          {!plan.length ? (
            <div className="empty-state">
              <div>
                <h3>No plan yet</h3>
                <p>
                  After preview, expand a folder and use <strong>Reassign</strong> on one photo or
                  the whole group.
                </p>
              </div>
            </div>
          ) : (
            <>
              <div className="stats-row" style={{ marginBottom: 12, justifyContent: 'flex-start' }}>
                <div className="stat" style={{ textAlign: 'left' }}>
                  <strong>{summary.total.toLocaleString()}</strong>
                  <span>Photos</span>
                </div>
                <div
                  className="stat"
                  style={{
                    textAlign: 'left',
                    ...(summary.foldersCount > 40
                      ? { outline: '2px solid #c45c26', borderRadius: 6, padding: '4px 8px' }
                      : {})
                  }}
                >
                  <strong>{summary.foldersCount.toLocaleString()}</strong>
                  <span>{summary.foldersCount > 40 ? 'Folders (high!)' : 'Folders'}</span>
                </div>
                <div className="stat" style={{ textAlign: 'left' }}>
                  <strong>{summary.fixed.toLocaleString()}</strong>
                  <span>Place corrected</span>
                </div>
                <div className="stat" style={{ textAlign: 'left' }}>
                  <strong>{summary.manual.toLocaleString()}</strong>
                  <span>Manual</span>
                </div>
                <div className="stat" style={{ textAlign: 'left' }}>
                  <strong>{summary.shots.toLocaleString()}</strong>
                  <span>Screenshots</span>
                </div>
                <div className="stat" style={{ textAlign: 'left' }}>
                  <strong>{summary.categorized.toLocaleString()}</strong>
                  <span>Categorized</span>
                </div>
                <div className="stat" style={{ textAlign: 'left' }}>
                  <strong>{formatBytes(summary.bytes)}</strong>
                  <span>Total size</span>
                </div>
              </div>

              {audit && (
                <div className={`validation-box${audit.balanced ? '' : ' bad'}`}>
                  <strong>{audit.balanced ? 'Validation OK' : 'Validation failed'}</strong>
                  <div>
                    Found {audit.found} · Readable {audit.readable} · Unreadable {audit.unreadable}{' '}
                    · Planned {audit.planned} · Folders {audit.folderCount} · Renamed {audit.renamed}
                    {audit.rolledUpCities
                      ? ` · Rolled ${audit.rolledUpCities} city photos`
                      : ''}
                    {audit.rolledUpCategories
                      ? ` · Rolled ${audit.rolledUpCategories} category photos`
                      : ''}
                  </div>
                  <ul>
                    {audit.messages.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="toolbar" style={{ borderTop: '1px solid var(--line)' }}>
                <select
                  value={countryFilter}
                  onChange={(e) => setCountryFilter(e.target.value)}
                >
                  <option value="all">All countries</option>
                  {countries.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  className="search-input"
                  placeholder="Search filename or source path…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button
                  className="btn"
                  onClick={() => setExpanded(new Set(filteredGroups.map((g) => g.relativeDir)))}
                >
                  Expand all
                </button>
                <button className="btn" onClick={() => setExpanded(new Set())}>
                  Collapse
                </button>
              </div>

              <div className="plan-list" style={{ marginTop: 10 }}>
                {filteredGroups.map((g) => {
                  const open = expanded.has(g.relativeDir)
                  return (
                    <div className="plan-row" key={g.relativeDir}>
                      <div className="plan-fold-row">
                        <button
                          type="button"
                          className="plan-fold-btn"
                          onClick={() => toggle(g.relativeDir)}
                        >
                          <span className="plan-caret">{open ? '▼' : '▶'}</span>
                          <div>
                            <div className="plan-dest">{g.relativeDir}</div>
                            <div className="plan-meta">
                              {g.items.length} photo{g.items.length === 1 ? '' : 's'} ·{' '}
                              {formatBytes(g.bytes)}
                              {g.city || g.country
                                ? ` · ${[g.city, g.state, g.country].filter(Boolean).join(', ')}`
                                : ' · Unknown place'}
                            </div>
                          </div>
                        </button>
                        <button
                          className="btn"
                          style={{ margin: '8px 10px 8px 0' }}
                          onClick={() =>
                            openReassign(
                              g.items.map((i) => i.sourcePath),
                              `all ${g.items.length} photos in this group`,
                              g.relativeDir
                            )
                          }
                        >
                          Reassign all…
                        </button>
                      </div>
                      {open && (
                        <div className="plan-files">
                          {g.items.map((item) => (
                            <div className="plan-file" key={item.sourcePath}>
                              <div className="plan-file-name">
                                {item.fileName}
                                {item.originalFileName &&
                                item.originalFileName !== item.fileName ? (
                                  <span className="empty-hint"> ← {item.originalFileName}</span>
                                ) : null}
                              </div>
                              <div className="plan-file-src">{item.sourcePath}</div>
                              <div className="plan-file-meta">
                                {item.placeSource ? `${item.placeSource} · ` : ''}
                                {item.reason ?? ''}
                                {item.takenAt
                                  ? ` · ${new Date(item.takenAt).toLocaleString()}`
                                  : ' · No date'}
                                {item.lat != null && item.lon != null
                                  ? ` · GPS ${item.lat.toFixed(4)}, ${item.lon.toFixed(4)}`
                                  : ''}
                              </div>
                              <div className="row" style={{ marginTop: 4 }}>
                                <button
                                  className="btn"
                                  onClick={() => window.dupeApi.openPath(item.sourcePath)}
                                >
                                  Open
                                </button>
                                <button
                                  className="btn"
                                  onClick={() => window.dupeApi.showInFolder(item.sourcePath)}
                                >
                                  Folder
                                </button>
                                <button
                                  className="btn btn-primary"
                                  onClick={() =>
                                    openReassign(
                                      [item.sourcePath],
                                      item.fileName,
                                      item.relativeDir
                                    )
                                  }
                                >
                                  Reassign…
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </section>

      {reassign && (
        <div className="lightbox" onClick={() => setReassign(null)}>
          <div className="reassign-modal" onClick={(e) => e.stopPropagation()}>
            <h3>Reassign {reassign.label}</h3>
            <p className="empty-hint">
              Set Country / State / City / Year, or pick an existing planned folder. This only
              changes the plan until you Copy/Move.
            </p>

            <div className="field">
              <label>Or pick an existing planned folder</label>
              <select
                value={pickExisting}
                onChange={(e) => setPickExisting(e.target.value)}
              >
                <option value="">- type a new location below -</option>
                {existingDirs.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            {!pickExisting && (
              <div className="reassign-grid">
                <label>
                  Country
                  <input value={countryIn} onChange={(e) => setCountryIn(e.target.value)} />
                </label>
                <label>
                  State / province (optional)
                  <input
                    value={stateIn}
                    onChange={(e) => setStateIn(e.target.value)}
                    placeholder="Leave blank if none"
                  />
                </label>
                <label>
                  City
                  <input value={cityIn} onChange={(e) => setCityIn(e.target.value)} />
                </label>
                <label>
                  Year
                  <input value={yearIn} onChange={(e) => setYearIn(e.target.value)} />
                </label>
                <label>
                  Category (optional)
                  <input
                    value={categoryIn}
                    onChange={(e) => setCategoryIn(e.target.value)}
                    placeholder="Coffee, Restaurants & Food…"
                    list="category-suggestions"
                  />
                  <datalist id="category-suggestions">
                    <option value="Coffee" />
                    <option value="Restaurants & Food" />
                    <option value="Bars & Nightlife" />
                    <option value="Beach & Water" />
                    <option value="Hiking & Nature" />
                    <option value="City & Architecture" />
                    <option value="People & Portraits" />
                    <option value="Pets & Animals" />
                    <option value="Travel & Transit" />
                    <option value="Events & Concerts" />
                    <option value="Sports & Fitness" />
                    <option value="Shopping" />
                    <option value="Home & Everyday" />
                  </datalist>
                </label>
              </div>
            )}

            <div className="empty-hint" style={{ marginTop: 8 }}>
              Will become:{' '}
              <strong>
                {pickExisting ||
                  buildRelativeFromParts(countryIn, stateIn, cityIn, yearIn, categoryIn) ||
                  '(incomplete)'}
              </strong>
            </div>

            <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setReassign(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={applyReassign}>
                Apply to plan
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
