import cities from 'all-the-cities'
import { TOURISM_DESTINATION_HUBS, tourismBoostForName } from './destinationHubs'

export interface CityHit {
  city: string
  state: string | null
  country: string
  distanceKm: number
}

interface IndexedCity {
  name: string
  country: string
  adminCode: string
  lat: number
  lon: number
  population: number
}

const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States',
  CA: 'Canada',
  MX: 'Mexico',
  GB: 'United Kingdom',
  FR: 'France',
  DE: 'Germany',
  IT: 'Italy',
  ES: 'Spain',
  PT: 'Portugal',
  NL: 'Netherlands',
  BE: 'Belgium',
  CH: 'Switzerland',
  AT: 'Austria',
  IE: 'Ireland',
  AU: 'Australia',
  NZ: 'New Zealand',
  JP: 'Japan',
  KR: 'South Korea',
  CN: 'China',
  IN: 'India',
  BR: 'Brazil',
  AR: 'Argentina',
  CL: 'Chile',
  CO: 'Colombia',
  PE: 'Peru',
  ZA: 'South Africa',
  EG: 'Egypt',
  MA: 'Morocco',
  TR: 'Turkey',
  GR: 'Greece',
  SE: 'Sweden',
  NO: 'Norway',
  DK: 'Denmark',
  FI: 'Finland',
  PL: 'Poland',
  CZ: 'Czechia',
  HU: 'Hungary',
  RO: 'Romania',
  TH: 'Thailand',
  VN: 'Vietnam',
  PH: 'Philippines',
  ID: 'Indonesia',
  MY: 'Malaysia',
  SG: 'Singapore',
  AE: 'United Arab Emirates',
  SA: 'Saudi Arabia',
  IL: 'Israel',
  RU: 'Russia',
  UA: 'Ukraine',
  IS: 'Iceland',
  HR: 'Croatia',
  SI: 'Slovenia',
  SK: 'Slovakia',
  RS: 'Serbia',
  BG: 'Bulgaria',
  FJ: 'Fiji',
  KE: 'Kenya',
  TZ: 'Tanzania',
  NG: 'Nigeria',
  GH: 'Ghana',
  ET: 'Ethiopia',
  TN: 'Tunisia',
  JO: 'Jordan',
  LB: 'Lebanon',
  QA: 'Qatar',
  KW: 'Kuwait',
  BH: 'Bahrain',
  OM: 'Oman',
  PK: 'Pakistan',
  BD: 'Bangladesh',
  LK: 'Sri Lanka',
  NP: 'Nepal',
  MM: 'Myanmar',
  KH: 'Cambodia',
  LA: 'Laos',
  TW: 'Taiwan',
  HK: 'Hong Kong',
  MO: 'Macau',
  CR: 'Costa Rica',
  PA: 'Panama',
  GT: 'Guatemala',
  CU: 'Cuba',
  DO: 'Dominican Republic',
  JM: 'Jamaica',
  EC: 'Ecuador',
  BO: 'Bolivia',
  PY: 'Paraguay',
  UY: 'Uruguay',
  VE: 'Venezuela'
}

/** Only friendly region names - skip cryptic numeric admin codes. */
const ADMIN_NAMES: Record<string, Record<string, string>> = {
  US: {
    AL: 'Alabama',
    AK: 'Alaska',
    AZ: 'Arizona',
    AR: 'Arkansas',
    CA: 'California',
    CO: 'Colorado',
    CT: 'Connecticut',
    DE: 'Delaware',
    FL: 'Florida',
    GA: 'Georgia',
    HI: 'Hawaii',
    ID: 'Idaho',
    IL: 'Illinois',
    IN: 'Indiana',
    IA: 'Iowa',
    KS: 'Kansas',
    KY: 'Kentucky',
    LA: 'Louisiana',
    ME: 'Maine',
    MD: 'Maryland',
    MA: 'Massachusetts',
    MI: 'Michigan',
    MN: 'Minnesota',
    MS: 'Mississippi',
    MO: 'Missouri',
    MT: 'Montana',
    NE: 'Nebraska',
    NV: 'Nevada',
    NH: 'New Hampshire',
    NJ: 'New Jersey',
    NM: 'New Mexico',
    NY: 'New York',
    NC: 'North Carolina',
    ND: 'North Dakota',
    OH: 'Ohio',
    OK: 'Oklahoma',
    OR: 'Oregon',
    PA: 'Pennsylvania',
    RI: 'Rhode Island',
    SC: 'South Carolina',
    SD: 'South Dakota',
    TN: 'Tennessee',
    TX: 'Texas',
    UT: 'Utah',
    VT: 'Vermont',
    VA: 'Virginia',
    WA: 'Washington',
    WV: 'West Virginia',
    WI: 'Wisconsin',
    WY: 'Wyoming',
    DC: 'District of Columbia',
    PR: 'Puerto Rico'
  },
  CA: {
    // Letter codes
    AB: 'Alberta',
    BC: 'British Columbia',
    MB: 'Manitoba',
    NB: 'New Brunswick',
    NL: 'Newfoundland and Labrador',
    NS: 'Nova Scotia',
    NT: 'Northwest Territories',
    NU: 'Nunavut',
    ON: 'Ontario',
    PE: 'Prince Edward Island',
    QC: 'Quebec',
    SK: 'Saskatchewan',
    YT: 'Yukon',
    // all-the-cities / Geonames numeric admin1
    '01': 'Alberta',
    '02': 'British Columbia',
    '03': 'Manitoba',
    '04': 'New Brunswick',
    '05': 'Newfoundland and Labrador',
    '07': 'Nova Scotia',
    '08': 'Ontario',
    '09': 'Prince Edward Island',
    '10': 'Quebec',
    '11': 'Saskatchewan',
    '12': 'Yukon',
    '13': 'Northwest Territories',
    '14': 'Nunavut'
  },
  AU: {
    NSW: 'New South Wales',
    VIC: 'Victoria',
    QLD: 'Queensland',
    SA: 'South Australia',
    WA: 'Western Australia',
    TAS: 'Tasmania',
    NT: 'Northern Territory',
    ACT: 'Australian Capital Territory'
  },
  MX: {
    AGU: 'Aguascalientes',
    BCN: 'Baja California',
    BCS: 'Baja California Sur',
    CAM: 'Campeche',
    CHP: 'Chiapas',
    CHH: 'Chihuahua',
    CMX: 'Mexico City',
    COA: 'Coahuila',
    COL: 'Colima',
    DUR: 'Durango',
    GUA: 'Guanajuato',
    GRO: 'Guerrero',
    HID: 'Hidalgo',
    JAL: 'Jalisco',
    MEX: 'México',
    MIC: 'Michoacán',
    MOR: 'Morelos',
    NAY: 'Nayarit',
    NLE: 'Nuevo León',
    OAX: 'Oaxaca',
    PUE: 'Puebla',
    QUE: 'Querétaro',
    ROO: 'Quintana Roo',
    SLP: 'San Luis Potosí',
    SIN: 'Sinaloa',
    SON: 'Sonora',
    TAB: 'Tabasco',
    TAM: 'Tamaulipas',
    TLA: 'Tlaxcala',
    VER: 'Veracruz',
    YUC: 'Yucatán',
    ZAC: 'Zacatecas'
  },
  GB: {
    ENG: 'England',
    SCT: 'Scotland',
    WLS: 'Wales',
    NIR: 'Northern Ireland'
  }
}

/** Countries where we pick hubs per state/province (size-scaled quota). */
const REGION_SPLIT_COUNTRIES = new Set(['US', 'CA', 'AU', 'MX', 'GB'])

/**
 * Tiny places that should fold into a nearby known destination.
 */
const CITY_ALIASES: Record<string, string> = {
  'west sedona': 'Sedona',
  'village of oak creek (big park)': 'Sedona',
  'village of oak creek': 'Sedona',
  'big park': 'Sedona',
  'oak creek canyon': 'Sedona',
  'lake louise': 'Banff',
  'banff national park': 'Banff',
  canmore: 'Banff',
  'paradise valley': 'Phoenix',
  scottsdale: 'Phoenix',
  tempe: 'Phoenix',
  mesa: 'Phoenix',
  chandler: 'Phoenix',
  glendale: 'Phoenix',
  gilbert: 'Phoenix',
  surprise: 'Phoenix',
  avondale: 'Phoenix',
  goodyear: 'Phoenix',
  'beverly hills': 'Los Angeles',
  'santa monica': 'Los Angeles',
  'culver city': 'Los Angeles',
  'west hollywood': 'Los Angeles',
  brooklyn: 'New York City',
  queens: 'New York City',
  'the bronx': 'New York City',
  'staten island': 'New York City',
  'jersey city': 'New York City',
  hoboken: 'New York City',
  'south lake tahoe': 'Lake Tahoe',
  stateline: 'Lake Tahoe',
  'incline village': 'Lake Tahoe',
  'chamonix-mont-blanc': 'Chamonix',
  luzern: 'Lucerne',
  reykjavík: 'Reykjavik',
  reykjavik: 'Reykjavik'
}

/**
 * Extra destination boosts (tourist towns that would lose to bigger neighbors).
 * Global majors mostly come from population quotas - this list is the override layer.
 */
const NOTABLE_HUB_BOOST: Record<string, number> = {
  Sedona: 14,
  Aspen: 12,
  Vail: 12,
  Breckenridge: 12,
  Telluride: 16,
  Moab: 14,
  Page: 10,
  Tusayan: 16,
  Williams: 6,
  Flagstaff: 3,
  Leavenworth: 16,
  Gatlinburg: 12,
  Branson: 8,
  Asheville: 4,
  Charleston: 3,
  Savannah: 3,
  'Key West': 12,
  Destin: 8,
  Galveston: 4,
  'South Padre Island': 12,
  'Santa Fe': 5,
  Taos: 12,
  Durango: 6,
  'Park City': 10,
  'Steamboat Springs': 10,
  Jackson: 10,
  Napa: 8,
  Sonoma: 8,
  Carmel: 10,
  Monterey: 4,
  'Lake Tahoe': 12,
  'Bar Harbor': 14,
  Provincetown: 12,
  'Myrtle Beach': 4,
  Lahaina: 12,
  Kihei: 8,
  'Joshua Tree': 12,
  Springdale: 16,
  Kanab: 8,
  Banff: 16,
  Jasper: 12,
  Whistler: 10,
  Lucerne: 6,
  Interlaken: 12,
  Zermatt: 14,
  Chamonix: 12,
  Annecy: 4,
  Positano: 16,
  Mykonos: 14,
  Santorini: 16,
  Hallstatt: 20,
  'Rothenburg ob der Tauber': 12,
  Queenstown: 10,
  Cusco: 3,
  'Grand Canyon': 20,
  Zion: 18,
  'Bryce Canyon': 18,
  // Mild metro preference when suburbs compete
  Phoenix: 1.25,
  Denver: 1.25,
  Orlando: 1.4,
  'Las Vegas': 1.25,
  Honolulu: 1.3
}

const MANUAL_HUBS: IndexedCity[] = [
  { name: 'Hallstatt', country: 'AT', adminCode: '', lat: 47.5622, lon: 13.6493, population: 780 },
  { name: 'Santorini', country: 'GR', adminCode: '', lat: 36.3932, lon: 25.4615, population: 15500 },
  {
    name: 'Grand Canyon',
    country: 'US',
    adminCode: 'AZ',
    lat: 36.0544,
    lon: -112.1401,
    population: 2000
  },
  { name: 'Zion', country: 'US', adminCode: 'UT', lat: 37.2982, lon: -113.0263, population: 500 },
  {
    name: 'Bryce Canyon',
    country: 'US',
    adminCode: 'UT',
    lat: 37.6283,
    lon: -112.1676,
    population: 200
  },
  {
    name: 'Lake Tahoe',
    country: 'US',
    adminCode: 'CA',
    lat: 39.0968,
    lon: -120.0324,
    population: 30000
  }
]

/** Always a hub worldwide once this large (metros). */
const ALWAYS_HUB_POP = 100_000
/** Candidate pool for regional top-N selection. */
const CANDIDATE_MIN_POP = 8000
/** Soft floor so tiny tourist towns in the boost list still enter. */
const NOTABLE_MIN_POP = 500

let hubGrid: Map<string, IndexedCity[]> | null = null
/** countryCode|cityLower → true */
let hubKeys: Set<string> | null = null
let hubCountCached = 0

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number): number => (d * Math.PI) / 180
  const R = 6371
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

function cellKey(lat: number, lon: number): string {
  return `${Math.floor(lat)}:${Math.floor(lon)}`
}

function canonicalCityName(name: string): string {
  return CITY_ALIASES[name.toLowerCase()] ?? name
}

function hubBoost(name: string): number {
  const fromTourism = tourismBoostForName(name)
  const fromLocal =
    NOTABLE_HUB_BOOST[name] ?? NOTABLE_HUB_BOOST[canonicalCityName(name)] ?? 1
  return Math.max(fromTourism, fromLocal)
}

function hubIdentity(countryCode: string, cityName: string, adminCode?: string): string {
  const admin = adminCode ? `|${adminCode}` : ''
  return `${countryCode}${admin}|${canonicalCityName(cityName).toLowerCase()}`
}

function rankScore(c: IndexedCity): number {
  return Math.max(c.population, 500) * hubBoost(c.name)
}

/** How many major cities to keep in a US/CA/AU/MX/GB state or province. */
export function regionHubQuota(totalPop: number, cityCount: number): number {
  if (totalPop >= 20_000_000 || cityCount >= 300) return 14
  if (totalPop >= 8_000_000 || cityCount >= 120) return 10
  if (totalPop >= 3_000_000 || cityCount >= 40) return 7
  if (totalPop >= 1_000_000 || cityCount >= 15) return 5
  if (totalPop >= 300_000) return 4
  return 3
}

/** How many major cities for a whole country (when not splitting by region). */
export function countryHubQuota(totalPop: number, cityCount: number): number {
  if (totalPop >= 200_000_000 || cityCount >= 800) return 45
  if (totalPop >= 80_000_000 || cityCount >= 400) return 32
  if (totalPop >= 30_000_000 || cityCount >= 150) return 22
  if (totalPop >= 10_000_000 || cityCount >= 60) return 14
  if (totalPop >= 2_000_000 || cityCount >= 20) return 10
  if (totalPop >= 500_000) return 7
  return 5
}

function addToGrid(map: Map<string, IndexedCity[]>, item: IndexedCity): void {
  const key = cellKey(item.lat, item.lon)
  const list = map.get(key) ?? []
  list.push(item)
  map.set(key, list)
}

function takeTop(list: IndexedCity[], n: number): IndexedCity[] {
  return [...list].sort((a, b) => rankScore(b) - rankScore(a)).slice(0, n)
}

function buildGlobalHubs(): { grid: Map<string, IndexedCity[]>; keys: Set<string>; count: number } {
  const all: IndexedCity[] = []

  for (const c of cities as Array<{
    name: string
    country: string
    adminCode: string
    population: number
    loc: { coordinates: [number, number] }
  }>) {
    if (!c.population) continue
    const aliased = canonicalCityName(c.name)
    const notable = hubBoost(aliased) > 1 || hubBoost(c.name) > 1
    const aliasedIn = !!CITY_ALIASES[c.name.toLowerCase()]
    const minPop = notable || aliasedIn ? NOTABLE_MIN_POP : CANDIDATE_MIN_POP
    if (c.population < minPop) continue
    const [lon, lat] = c.loc.coordinates
    all.push({
      name: aliased,
      country: c.country,
      adminCode: c.adminCode || '',
      lat,
      lon,
      population: c.population
    })
  }

  for (const hub of MANUAL_HUBS) all.push(hub)

  // Index cities by country|name for O(1) tourism destination lookup
  type RawCity = {
    name: string
    country: string
    adminCode: string
    population: number
    loc: { coordinates: [number, number] }
  }
  const byCountryName = new Map<string, RawCity>()
  for (const c of cities as RawCity[]) {
    if (!c.population) continue
    const key = `${c.country}|${c.name.toLowerCase()}`
    const prev = byCountryName.get(key)
    if (!prev || c.population > prev.population) byCountryName.set(key, c)
  }

  const tourismResolved: IndexedCity[] = []
  for (const dest of TOURISM_DESTINATION_HUBS) {
    if (dest.lat != null && dest.lon != null) {
      const item: IndexedCity = {
        name: dest.name,
        country: dest.country,
        adminCode: '',
        lat: dest.lat,
        lon: dest.lon,
        population: dest.population ?? 50_000
      }
      all.push(item)
      tourismResolved.push(item)
      continue
    }
    const names = [dest.name, ...(dest.match ?? [])]
    let best: RawCity | null = null
    for (const n of names) {
      const hit = byCountryName.get(`${dest.country}|${n.toLowerCase()}`)
      if (hit && (!best || hit.population > best.population)) best = hit
    }
    if (best) {
      const [lon, lat] = best.loc.coordinates
      const item: IndexedCity = {
        name: dest.name,
        country: best.country,
        adminCode: best.adminCode || '',
        lat,
        lon,
        population: Math.max(best.population, 5_000)
      }
      all.push(item)
      tourismResolved.push(item)
    }
  }

  const selected = new Map<string, IndexedCity>()
  const promote = (c: IndexedCity): void => {
    const id = hubIdentity(c.country, c.name, c.adminCode)
    const prev = selected.get(id)
    if (!prev || rankScore(c) > rankScore(prev)) selected.set(id, c)
  }

  // 1) Always-hub metros + tourism / notable boosts
  for (const c of all) {
    if (c.population >= ALWAYS_HUB_POP || hubBoost(c.name) > 1.05) promote(c)
  }
  for (const c of tourismResolved) promote(c)

  // 2) Size-scaled top-N per state (US/CA/AU/MX/GB) or per country
  const byRegion = new Map<string, IndexedCity[]>()
  for (const c of all) {
    const split = REGION_SPLIT_COUNTRIES.has(c.country) && c.adminCode
    const regionKey = split ? `${c.country}:${c.adminCode}` : `country:${c.country}`
    const list = byRegion.get(regionKey) ?? []
    list.push(c)
    byRegion.set(regionKey, list)
  }

  for (const [regionKey, list] of byRegion) {
    const totalPop = list.reduce((s, c) => s + c.population, 0)
    const quota = regionKey.startsWith('country:')
      ? countryHubQuota(totalPop, list.length)
      : regionHubQuota(totalPop, list.length)
    for (const c of takeTop(list, quota)) promote(c)
  }

  const grid = new Map<string, IndexedCity[]>()
  const keys = new Set<string>()
  for (const c of selected.values()) {
    addToGrid(grid, c)
    keys.add(hubIdentity(c.country, c.name, c.adminCode))
    // Plan-time checks usually have friendly country (+ optional state) labels
    keys.add(`label:${countryLabel(c.country).toLowerCase()}|${c.name.toLowerCase()}`)
    const state = resolveState(c.country, c.adminCode)
    if (state) {
      keys.add(
        `label:${countryLabel(c.country).toLowerCase()}|${state.toLowerCase()}|${c.name.toLowerCase()}`
      )
    }
  }

  return { grid, keys, count: selected.size }
}

function ensureHubs(): Map<string, IndexedCity[]> {
  if (hubGrid && hubKeys) return hubGrid
  const built = buildGlobalHubs()
  hubGrid = built.grid
  hubKeys = built.keys
  hubCountCached = built.count
  return hubGrid
}

export function getGlobalHubCount(): number {
  ensureHubs()
  return hubCountCached
}

/** Debug: hubs currently in the spatial index matching a city name. */
export function findIndexedHubsByName(name: string): Array<{
  name: string
  country: string
  adminCode: string
  lat: number
  lon: number
  population: number
}> {
  const grid = ensureHubs()
  const lower = name.toLowerCase()
  const out: IndexedCity[] = []
  for (const list of grid.values()) {
    for (const c of list) {
      if (c.name.toLowerCase() === lower) out.push(c)
    }
  }
  return out
}

/** True if this city is in the global major-hub set (or tourist override). */
export function isMajorHub(
  cityName: string | null | undefined,
  countryName?: string | null,
  stateName?: string | null
): boolean {
  if (!cityName) return false
  ensureHubs()
  const canon = canonicalCityName(cityName)
  if (hubBoost(canon) > 1.05) return true
  if (!hubKeys) return false
  if (countryName && stateName) {
    if (
      hubKeys.has(
        `label:${countryName.toLowerCase()}|${stateName.toLowerCase()}|${canon.toLowerCase()}`
      )
    ) {
      return true
    }
  }
  if (countryName) {
    if (hubKeys.has(`label:${countryName.toLowerCase()}|${canon.toLowerCase()}`)) return true
  }
  for (const key of hubKeys) {
    if (key.endsWith(`|${canon.toLowerCase()}`) && !key.startsWith('label:')) return true
  }
  return false
}

/** @deprecated use isMajorHub - kept for older call sites */
export function isNotableHub(cityName: string | null | undefined): boolean {
  return isMajorHub(cityName)
}

export function countryLabel(code: string): string {
  return COUNTRY_NAMES[code] ?? code
}

/** Common alternate spellings / local names → canonical COUNTRY_NAMES label. */
const COUNTRY_ALIASES: Record<string, string> = {
  usa: 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  america: 'United States',
  uk: 'United Kingdom',
  britain: 'United Kingdom',
  'great britain': 'United Kingdom',
  england: 'United Kingdom',
  holland: 'Netherlands',
  maroc: 'Morocco',
  espana: 'Spain',
  españa: 'Spain',
  italia: 'Italy',
  deutschland: 'Germany',
  uae: 'United Arab Emirates',
  korea: 'South Korea',
  'south korea': 'South Korea',
  'czech republic': 'Czechia',
  czech: 'Czechia',
  vietnam: 'Vietnam',
  'viet nam': 'Vietnam',
  brasil: 'Brazil',
  russia: 'Russia',
  turkish: 'Turkey',
  türkiye: 'Turkey',
  turkiye: 'Turkey',
  'hong kong': 'Hong Kong',
  'new zealand': 'New Zealand',
  'south africa': 'South Africa',
  'sri lanka': 'Sri Lanka',
  'costa rica': 'Costa Rica',
  'dominican republic': 'Dominican Republic',
  'united arab emirates': 'United Arab Emirates',
  'saudi arabia': 'Saudi Arabia'
}

/** Match a folder segment to a country label (any mapped ISO country + aliases). */
export function matchCountryName(raw: string): string | null {
  const n = raw.trim().toLowerCase().replace(/\s+/g, ' ')
  if (n.length < 4 && !COUNTRY_ALIASES[n]) return null
  if (COUNTRY_ALIASES[n]) return COUNTRY_ALIASES[n]
  for (const label of Object.values(COUNTRY_NAMES)) {
    if (label.toLowerCase() === n) return label
  }
  return null
}

/** Match US/CA state or province names from admin tables. */
export function matchAdminRegion(raw: string): { country: string; state: string } | null {
  const n = raw.trim().toLowerCase()
  if (n.length < 4) return null
  for (const label of Object.values(ADMIN_NAMES.US ?? {})) {
    if (label.toLowerCase() === n) return { country: 'United States', state: label }
  }
  for (const label of Object.values(ADMIN_NAMES.CA ?? {})) {
    if (label.toLowerCase() === n) return { country: 'Canada', state: label }
  }
  for (const label of Object.values(ADMIN_NAMES.AU ?? {})) {
    if (label.toLowerCase() === n) return { country: 'Australia', state: label }
  }
  return null
}

export function resolveState(countryCode: string, adminCode: string): string | null {
  if (!adminCode) return null
  const mapped = ADMIN_NAMES[countryCode]?.[adminCode]
  if (mapped) return mapped
  // Skip unknown cryptic numeric codes (known ones are mapped above, e.g. CA 01→Alberta)
  if (/^\d+$/.test(adminCode)) return null
  if (adminCode === countryCode) return null
  return null
}

/**
 * Snap GPS to a global major hub (population quotas per country/state + tourist boosts).
 * Prefer hubs within LOCAL_KM so a nearby town (Banff) isn't stolen by a metro ~100km away (Calgary).
 */
export function nearestCity(lat: number, lon: number, maxKm = 120): CityHit | null {
  const grid = ensureHubs()
  const LOCAL_KM = 45

  const scoreCandidates = (
    limitKm: number
  ): { city: IndexedCity; dist: number; score: number } | null => {
    const bestByHub = new Map<string, { city: IndexedCity; dist: number; score: number }>()
    const lat0 = Math.floor(lat)
    const lon0 = Math.floor(lon)
    for (let dLat = -3; dLat <= 3; dLat++) {
      for (let dLon = -3; dLon <= 3; dLon++) {
        const list = grid.get(`${lat0 + dLat}:${lon0 + dLon}`)
        if (!list) continue
        for (const city of list) {
          const dist = haversineKm(lat, lon, city.lat, city.lon)
          if (dist > limitKm) continue
          const effectivePop = Math.max(city.population, 800) * hubBoost(city.name)
          const score = effectivePop / (dist + 12) ** 2
          const id = hubIdentity(city.country, city.name, city.adminCode)
          const prev = bestByHub.get(id)
          if (!prev || score > prev.score || (score === prev.score && dist < prev.dist)) {
            bestByHub.set(id, { city, dist, score })
          }
        }
      }
    }
    let best: { city: IndexedCity; dist: number; score: number } | null = null
    for (const entry of bestByHub.values()) {
      if (
        !best ||
        entry.score > best.score ||
        (entry.score === best.score && entry.dist < best.dist)
      ) {
        best = entry
      }
    }
    return best
  }

  const local = scoreCandidates(Math.min(LOCAL_KM, maxKm))
  const best = local ?? scoreCandidates(maxKm)
  if (!best || best.dist > maxKm) return null

  const country = countryLabel(best.city.country)
  let state = resolveState(best.city.country, best.city.adminCode)
  if (state && state.toLowerCase() === best.city.name.toLowerCase()) {
    state = null
  }

  return {
    city: best.city.name,
    state,
    country,
    distanceKm: Math.round(best.dist * 10) / 10
  }
}

export function sanitizeFolderName(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '')
      .slice(0, 80) || 'Unknown'
  )
}

export function placeFolderParts(
  country: string | null,
  state: string | null,
  city: string | null
): string[] {
  if (!city && !country) return ['Unknown location']
  const parts: string[] = []
  if (country) parts.push(sanitizeFolderName(country))
  if (state) parts.push(sanitizeFolderName(state))
  if (city) parts.push(sanitizeFolderName(city))
  return parts.length ? parts : ['Unknown location']
}
