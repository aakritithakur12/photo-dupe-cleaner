import exifr from 'exifr'
import {
  nearestCity,
  findIndexedHubsByName,
  resolveState,
  countryLabel,
  matchCountryName,
  matchAdminRegion
} from './geo'
import { findDestinationHubByName } from './destinationHubs'

export type LocationSourceMode = 'auto' | 'gps' | 'folder'

export interface ResolvedPlace {
  city: string | null
  state: string | null
  country: string | null
  lat: number | null
  lon: number | null
  distanceKm: number | null
  placeSource: 'gps' | 'gps-fixed' | 'folder' | 'none'
  note?: string
}

function dmsToDecimal(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value) && value.length >= 1) {
    const d = Number(value[0]) || 0
    const m = Number(value[1]) || 0
    const s = Number(value[2]) || 0
    return d + m / 60 + s / 3600
  }
  if (typeof value === 'string') {
    const n = parseFloat(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function applyHemisphere(magnitude: number, ref: unknown): number {
  const r = String(ref ?? '')
    .trim()
    .toUpperCase()
  if (r.startsWith('S') || r.startsWith('W')) return -Math.abs(magnitude)
  if (r.startsWith('N') || r.startsWith('E')) return Math.abs(magnitude)
  return magnitude
}

/**
 * High-signal nicknames / parks that exact city/country tables miss
 * (e.g. SoCal, NYC, Banff). Everything else uses the general country + hub tables.
 */
const PATH_PLACES: Array<{
  match: RegExp
  country: string
  state: string | null
  city: string | null
  expectWestLon: boolean
}> = [
  { match: /\bbanff\b/i, country: 'Canada', state: 'Alberta', city: 'Banff', expectWestLon: true },
  {
    match: /\bjasper\b/i,
    country: 'Canada',
    state: 'Alberta',
    city: 'Jasper',
    expectWestLon: true
  },
  {
    match: /\bcali\b|\bso\s*cal\b|\bnor\s*cal\b/i,
    country: 'United States',
    state: 'California',
    city: null,
    expectWestLon: true
  },
  {
    match: /\blos\s*angeles\b|(^|[\\/\s])LA([\\/\s]|$)/i,
    country: 'United States',
    state: 'California',
    city: 'Los Angeles',
    expectWestLon: true
  },
  {
    match: /\bsan\s*francisco\b|(^|[\\/\s])SF([\\/\s]|$)/i,
    country: 'United States',
    state: 'California',
    city: 'San Francisco',
    expectWestLon: true
  },
  {
    match: /\byosemite\b/i,
    country: 'United States',
    state: 'California',
    city: 'Yosemite Valley',
    expectWestLon: true
  },
  {
    match: /\bnew\s*york\b|\bnyc\b|(^|[\\/])ny([\\/]|$)/i,
    country: 'United States',
    state: 'New York',
    city: 'New York City',
    expectWestLon: true
  },
  {
    match: /\bunited\s*states\b|\busa\b|\bu\.s\.a\b/i,
    country: 'United States',
    state: null,
    city: null,
    expectWestLon: true
  }
]

const SKIP_SEGMENTS = new Set([
  'photos',
  'photo',
  'pictures',
  'pics',
  'images',
  'img',
  'dcim',
  'camera',
  'camera roll',
  'downloads',
  'desktop',
  'documents',
  'vacation',
  'trip',
  'travel',
  'export',
  'edited',
  'raw',
  'jpg',
  'jpeg',
  'heic',
  'png',
  'misc',
  'dump',
  'unsorted',
  'other',
  'new folder',
  'onedrive',
  'google drive',
  'icloud',
  'review later',
  'screenshots',
  'screenshot'
])

function normalizePathSegment(raw: string): string {
  return raw
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "Morocco 2024", "Paris - 2019", "Japan (2023)" → base place token */
function stripTrailingYear(seg: string): string {
  return seg
    .replace(/\s*[([]?\s*(19|20)\d{2}\s*[)\]]?\s*$/i, '')
    .replace(/\s*[-\u2013\u2014]\s*(19|20)\d{2}\s*$/i, '')
    .trim()
}

function westLonCountries(country: string | null): boolean {
  if (!country) return false
  const n = country.toLowerCase()
  return (
    n === 'united states' ||
    n === 'canada' ||
    n === 'mexico' ||
    n === 'chile' ||
    n === 'peru' ||
    n === 'colombia' ||
    n === 'ecuador' ||
    n === 'bolivia' ||
    n === 'argentina' ||
    n === 'brazil' ||
    n === 'costa rica' ||
    n === 'panama' ||
    n === 'guatemala' ||
    n === 'cuba' ||
    n === 'jamaica' ||
    n === 'dominican republic'
  )
}

/**
 * Infer place from folder/path names when GPS is missing.
 * Order: nickname rules → leaf-to-root segments (tourism hub → city index → state → country).
 */
export function inferPlaceFromPath(filePath: string): {
  country: string | null
  state: string | null
  city: string | null
  expectWestLon: boolean
  matched: string | null
} {
  const hay = filePath.replace(/\//g, '\\')
  for (const rule of PATH_PLACES) {
    if (rule.match.test(hay)) {
      return {
        country: rule.country,
        state: rule.state,
        city: rule.city,
        expectWestLon: rule.expectWestLon,
        matched: rule.match.source
      }
    }
  }

  const parts = hay.split(/[\\/]/).filter(Boolean)
  // Prefer a city/state hit over a bare country when walking leaf → root
  let countryOnly: {
    country: string
    expectWestLon: boolean
    matched: string
  } | null = null

  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = normalizePathSegment(parts[i])
    if (seg.length < 3 || /^\d+$/.test(seg)) continue
    if (SKIP_SEGMENTS.has(seg.toLowerCase())) continue
    if (/^(19|20)\d{2}$/.test(seg)) continue

    const token = stripTrailingYear(seg)
    const tryName = token.length >= 3 ? token : seg
    if (SKIP_SEGMENTS.has(tryName.toLowerCase())) continue

    // 1) Tourism destinations (aliases like Marrakech, Lisboa, Firenze)
    const dest = findDestinationHubByName(tryName)
    if (dest) {
      const country = countryLabel(dest.country)
      const state =
        dest.country === 'US' || dest.country === 'CA'
          ? null // destination list rarely carries admin; city is enough
          : null
      return {
        country,
        state,
        city: dest.name,
        expectWestLon: westLonCountries(country),
        matched: `tourism:${dest.name}`
      }
    }

    // 2) Indexed major hubs (all-the-cities population set)
    const hubs = findIndexedHubsByName(tryName)
    if (hubs.length) {
      const hub = [...hubs].sort((a, b) => b.population - a.population)[0]
      const country = countryLabel(hub.country)
      const state =
        hub.country === 'US' || hub.country === 'CA'
          ? resolveState(hub.country, hub.adminCode)
          : null
      return {
        country,
        state,
        city: hub.name,
        expectWestLon: hub.lon < 0,
        matched: `hub:${hub.name}`
      }
    }

    // 3) US / CA / AU state or province name
    const admin = matchAdminRegion(tryName)
    if (admin) {
      return {
        country: admin.country,
        state: admin.state,
        city: null,
        expectWestLon: westLonCountries(admin.country),
        matched: `admin:${admin.state}`
      }
    }

    // 4) Any known country label / alias (Morocco, Japan, Thailand, …)
    const country = matchCountryName(tryName)
    if (country && !countryOnly) {
      countryOnly = {
        country,
        expectWestLon: westLonCountries(country),
        matched: `country:${country}`
      }
    }
  }

  if (countryOnly) {
    return {
      country: countryOnly.country,
      state: null,
      city: null,
      expectWestLon: countryOnly.expectWestLon,
      matched: countryOnly.matched
    }
  }

  return { country: null, state: null, city: null, expectWestLon: false, matched: null }
}

export async function readPhotoMeta(filePath: string): Promise<{
  takenAt: Date | null
  lat: number | null
  lon: number | null
  latRef: string | null
  lonRef: string | null
  software: string | null
}> {
  try {
    const data = await exifr.parse(filePath, {
      gps: true,
      pick: [
        'DateTimeOriginal',
        'CreateDate',
        'ModifyDate',
        'GPSLatitude',
        'GPSLongitude',
        'GPSLatitudeRef',
        'GPSLongitudeRef',
        'Software',
        'CreatorTool'
      ]
    })
    const takenRaw = data?.DateTimeOriginal ?? data?.CreateDate ?? data?.ModifyDate
    const taken = takenRaw instanceof Date ? takenRaw : takenRaw ? new Date(takenRaw) : null

    const latRef = data?.GPSLatitudeRef != null ? String(data.GPSLatitudeRef) : null
    const lonRef = data?.GPSLongitudeRef != null ? String(data.GPSLongitudeRef) : null

    let lat =
      typeof data?.latitude === 'number'
        ? data.latitude
        : dmsToDecimal(data?.GPSLatitude)
    let lon =
      typeof data?.longitude === 'number'
        ? data.longitude
        : dmsToDecimal(data?.GPSLongitude)

    // Re-apply hemisphere refs (fixes "California becomes China" when W/E is ignored)
    if (lat != null && latRef) lat = applyHemisphere(Math.abs(lat), latRef)
    if (lon != null && lonRef) lon = applyHemisphere(Math.abs(lon), lonRef)

    if (lat != null && (lat < -90 || lat > 90)) lat = null
    if (lon != null && (lon < -180 || lon > 180)) lon = null

    const software =
      data?.Software != null
        ? String(data.Software)
        : data?.CreatorTool != null
          ? String(data.CreatorTool)
          : null

    return {
      takenAt: taken instanceof Date && !Number.isNaN(taken.getTime()) ? taken : null,
      lat,
      lon,
      latRef,
      lonRef,
      software
    }
  } catch {
    return { takenAt: null, lat: null, lon: null, latRef: null, lonRef: null, software: null }
  }
}

export function resolvePlace(
  filePath: string,
  meta: { lat: number | null; lon: number | null; latRef: string | null; lonRef: string | null },
  mode: LocationSourceMode
): ResolvedPlace {
  const folder = inferPlaceFromPath(filePath)

  if (mode === 'folder') {
    if (!folder.country && !folder.state && !folder.city) {
      return {
        city: null,
        state: null,
        country: null,
        lat: meta.lat,
        lon: meta.lon,
        distanceKm: null,
        placeSource: 'none',
        note: 'No folder-name place hint'
      }
    }
    return {
      city: folder.city,
      state: folder.state,
      country: folder.country,
      lat: meta.lat,
      lon: meta.lon,
      distanceKm: null,
      placeSource: 'folder',
      note: 'From folder/path name'
    }
  }

  let lat = meta.lat
  let lon = meta.lon
  let fixed = false
  let note: string | undefined

  // Classic bug: West longitude stored positive → lands in China instead of California/Banff
  if (
    lat != null &&
    lon != null &&
    folder.expectWestLon &&
    lon > 0 &&
    (!meta.lonRef || !/^W/i.test(meta.lonRef))
  ) {
    lon = -Math.abs(lon)
    fixed = true
    note = 'Corrected East/West GPS sign (was mirrored into Asia)'
  }

  // If path says Americas but GPS still resolves to far-away Asia after fix attempt, prefer folder
  const tryGps = mode === 'gps' || mode === 'auto'
  if (tryGps && lat != null && lon != null) {
    const hit = nearestCity(lat, lon)
    if (hit) {
      const conflictsWithFolder =
        folder.country &&
        hit.country &&
        folder.country !== hit.country &&
        // Strong conflict: Americas folder vs Asia GPS
        ((folder.expectWestLon && lon > 60) ||
          (folder.country === 'United States' && hit.country !== 'United States') ||
          (folder.country === 'Canada' && hit.country !== 'Canada'))

      if (conflictsWithFolder && mode === 'auto' && (folder.country || folder.state || folder.city)) {
        return {
          city: folder.city,
          state: folder.state,
          country: folder.country,
          lat,
          lon,
          distanceKm: hit.distanceKm,
          placeSource: 'folder',
          note: `GPS said ${hit.city}, ${hit.country} - ignored because path suggests ${folder.country}${folder.state ? '/' + folder.state : ''}`
        }
      }

      return {
        city: hit.city,
        state: hit.state,
        country: hit.country,
        lat,
        lon,
        distanceKm: hit.distanceKm,
        placeSource: fixed ? 'gps-fixed' : 'gps',
        note
      }
    }
  }

  if (mode === 'auto' && (folder.country || folder.state || folder.city)) {
    return {
      city: folder.city,
      state: folder.state,
      country: folder.country,
      lat,
      lon,
      distanceKm: null,
      placeSource: 'folder',
      note: lat == null ? 'No GPS - used folder name' : 'GPS city unknown - used folder name'
    }
  }

  return {
    city: null,
    state: null,
    country: null,
    lat,
    lon,
    distanceKm: null,
    placeSource: 'none',
    note: lat == null ? 'No GPS' : 'GPS present but no nearby city'
  }
}
