/**
 * Thorough smoke/integration tests for Photo Dupe Cleaner core logic.
 * Run: npx tsx scripts/thorough-test.ts
 */
import { createRequire } from 'module'
import { mkdir, writeFile, copyFile, rm, stat, readdir } from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import assert from 'assert'
import sharp from 'sharp'
import { createHash } from 'crypto'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const fixtures = path.join(root, 'test-fixtures')
const inbox = path.join(fixtures, 'inbox')
const library = path.join(fixtures, 'library')
const germany = path.join(fixtures, 'Germany')
const shots = path.join(fixtures, 'Screenshots')

let passed = 0
let failed = 0
const failures: string[] = []

function ok(name: string): void {
  passed++
  console.log(`  ✓ ${name}`)
}

function fail(name: string, err: unknown): void {
  failed++
  const msg = err instanceof Error ? err.message : String(err)
  failures.push(`${name}: ${msg}`)
  console.error(`  ✗ ${name}`)
  console.error(`    ${msg}`)
}

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn()
    ok(name)
  } catch (e) {
    fail(name, e)
  }
}

// Mock electron before importing main modules that use it
const require = createRequire(import.meta.url)
const Module = require('module') as NodeModule & {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown
}
const originalLoad = Module._load
const userData = path.join(fixtures, 'userdata')
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        getPath: (name: string) => {
          if (name === 'userData') return userData
          if (name === 'temp') return path.join(fixtures, 'tmp')
          return fixtures
        }
      }
    }
  }
  return originalLoad(request, parent, isMain)
}

async function resetFixtures(): Promise<void> {
  await rm(fixtures, { recursive: true, force: true })
  await mkdir(inbox, { recursive: true })
  await mkdir(library, { recursive: true })
  await mkdir(germany, { recursive: true })
  await mkdir(shots, { recursive: true })
  await mkdir(userData, { recursive: true })
  await mkdir(path.join(fixtures, 'tmp'), { recursive: true })
}

async function makeJpeg(
  filePath: string,
  color: { r: number; g: number; b: number },
  width = 320,
  height = 240
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await sharp({
    create: { width, height, channels: 3, background: color }
  })
    .jpeg({ quality: 90 })
    .toFile(filePath)
}

async function main(): Promise<void> {
  console.log('\n=== Photo Dupe Cleaner - thorough test ===\n')
  await resetFixtures()

  // Dynamic imports after electron mock
  const { computeSha256, computeImageFingerprints, hammingDistanceHex } = await import(
    '../src/main/fingerprint'
  )
  const { nearestCity, placeFolderParts, sanitizeFolderName, getGlobalHubCount, isMajorHub, regionHubQuota } =
    await import('../src/main/geo')
  const { detectScreenshot, screenshotRelativeDir } = await import('../src/main/screenshot')
  const { buildCleanFileName, assignCleanNames, slugPart } = await import('../src/main/naming')
  const { normalizeFolderKey, alignRelativeDirToExisting, indexLibraryFolders, smartAlignToLibraryWithIndex } =
    await import('../src/main/folderMerge')
  const { detectScreenshot: det } = await import('../src/main/screenshot')
  const { inferPlaceFromPath, resolvePlace } = await import('../src/main/location')
  const { buildOrganizePlan, applyOrganizePlan } = await import('../src/main/organizer')
  const { runScan } = await import('../src/main/scanner')
  const { runCleanupScan } = await import('../src/main/cleanupScan')
  const { readVideoDurationSeconds } = await import('../src/main/videoDuration')
  const {
    removeDeletedFromPlan,
    markedDupePaths,
    pruneGroupsAfterDelete
  } = await import('../src/shared/cleanSort')
  const { mediaKindFromPath, VIDEO_EXTENSIONS, IMAGE_EXTENSIONS } = await import(
    '../src/shared/types'
  )

  console.log('1) Fixtures & hashing')
  const a = path.join(inbox, 'IMG_AAAA.jpg')
  const aCopy = path.join(inbox, 'renamed-copy.jpg')
  const b = path.join(inbox, 'IMG_BBBB.jpg')
  const smallA = path.join(inbox, 'IMG_AAAA_small.jpg')
  await makeJpeg(a, { r: 20, g: 120, b: 200 }, 400, 300)
  await copyFile(a, aCopy)
  await makeJpeg(b, { r: 200, g: 40, b: 20 }, 400, 300)
  await sharp(a).resize(200, 150).jpeg({ quality: 40 }).toFile(smallA)

  await test('exact copies share SHA-256', async () => {
    const h1 = await computeSha256(a)
    const h2 = await computeSha256(aCopy)
    assert.strictEqual(h1, h2)
    assert.notStrictEqual(h1, await computeSha256(b))
  })

  await test('perceptual hash exists for images', async () => {
    const fp = await computeImageFingerprints(a, { findRotated: true, findFlipped: false })
    assert.ok(fp.phash.length > 0)
    assert.ok(fp.width === 400)
    assert.ok(fp.phashVariants.length >= 1)
  })

  await test('similar resize has low/finite hamming distance', async () => {
    const fa = await computeImageFingerprints(a, { findRotated: false, findFlipped: false })
    const fs = await computeImageFingerprints(smallA, { findRotated: false, findFlipped: false })
    const dist = hammingDistanceHex(fa.phash, fs.phash)
    assert.ok(Number.isFinite(dist))
    assert.ok(dist < 20, `expected similar hashes, got distance ${dist}`)
  })

  console.log('\n2) Geo / place')
  await test('Banff-ish coords → Canada (not Asia)', () => {
    // Banff ~ 51.18, -115.57
    const hit = nearestCity(51.18, -115.57)
    assert.ok(hit, 'expected a city hit')
    assert.notStrictEqual(hit!.country, 'China')
    assert.ok(
      hit!.country === 'Canada' || hit!.distanceKm < 50,
      `unexpected ${hit!.city}, ${hit!.country}`
    )
    assert.strictEqual(hit!.state, 'Alberta', `Banff should include Alberta, got ${hit!.state}`)
  })

  await test('global hubs cover metros + tourist spots', () => {
    const n = getGlobalHubCount()
    assert.ok(n > 1500, `expected large global hub set, got ${n}`)
    assert.ok(regionHubQuota(40_000_000, 400) > regionHubQuota(200_000, 5))
    assert.ok(isMajorHub('Paris', 'France') || isMajorHub('Paris'))
    assert.ok(isMajorHub('Tokyo', 'Japan') || isMajorHub('Tokyo'))
    assert.ok(isMajorHub('Phoenix', 'United States'))
    assert.ok(isMajorHub('Sedona'))
    assert.ok(isMajorHub('Leavenworth', 'United States', 'Washington'))
    const sedona = nearestCity(34.87, -111.76)
    assert.ok(sedona)
    assert.ok(/sedona/i.test(sedona!.city), `expected Sedona, got ${sedona!.city}`)
    const leavenworth = nearestCity(47.596, -120.661)
    assert.ok(leavenworth)
    assert.ok(
      /leavenworth/i.test(leavenworth!.city),
      `expected Leavenworth WA, got ${leavenworth!.city}`
    )
    const paris = nearestCity(48.86, 2.35)
    assert.ok(paris)
    assert.ok(/paris/i.test(paris!.city), `expected Paris, got ${paris!.city}`)
    const tokyo = nearestCity(35.68, 139.76)
    assert.ok(tokyo)
    assert.ok(/tokyo/i.test(tokyo!.city), `expected Tokyo, got ${tokyo!.city}`)
  })

  await test('California coords with wrong +lon mirrored → China risk demonstrated', () => {
    // +118 E is China side; -118 is California
    const wrong = nearestCity(34.05, 118.25)
    const right = nearestCity(34.05, -118.25)
    assert.ok(wrong && right)
    // Not asserting China specifically (nearest city varies) but hemispheres differ
    assert.notStrictEqual(wrong!.city + wrong!.country, right!.city + right!.country)
  })

  await test('path infer Banff / California', () => {
    const banff = inferPlaceFromPath('F:\\Banff\\trip\\x.jpg')
    assert.strictEqual(banff.country, 'Canada')
    assert.strictEqual(banff.city, 'Banff')
    assert.ok(banff.expectWestLon)
    const cali = inferPlaceFromPath('F:\\California\\LA\\x.jpg')
    assert.strictEqual(cali.country, 'United States')
    assert.strictEqual(cali.state, 'California')
  })

  await test('path infer Morocco (country + cities)', () => {
    const country = inferPlaceFromPath('F:\\Photos\\Morocco 2024\\IMG_1.jpg')
    assert.strictEqual(country.country, 'Morocco')
    assert.strictEqual(country.city, null)
    const marrakech = inferPlaceFromPath('D:\\Trips\\Marrakech\\day1.jpg')
    assert.strictEqual(marrakech.country, 'Morocco')
    assert.strictEqual(marrakech.city, 'Marrakesh')
    const casa = inferPlaceFromPath('E:\\Casablanca\\x.jpg')
    assert.strictEqual(casa.country, 'Morocco')
    assert.strictEqual(casa.city, 'Casablanca')
  })

  await test('path infer any country / tourism hub (not just Morocco)', () => {
    assert.strictEqual(inferPlaceFromPath('F:\\Japan 2019\\a.jpg').country, 'Japan')
    assert.strictEqual(inferPlaceFromPath('F:\\Thailand\\a.jpg').country, 'Thailand')
    assert.strictEqual(inferPlaceFromPath('F:\\Photos\\Portugal\\a.jpg').country, 'Portugal')
    const lisboa = inferPlaceFromPath('F:\\Lisboa\\a.jpg')
    assert.strictEqual(lisboa.country, 'Portugal')
    assert.strictEqual(lisboa.city, 'Lisbon')
    const oregon = inferPlaceFromPath('F:\\Oregon\\a.jpg')
    assert.strictEqual(oregon.country, 'United States')
    assert.strictEqual(oregon.state, 'Oregon')
  })

  await test('auto location flips +lon when path expects west', () => {
    const place = resolvePlace(
      'F:\\California\\photo.jpg',
      { lat: 34.05, lon: 118.25, latRef: 'N', lonRef: null },
      'auto'
    )
    assert.ok(place.lon != null && place.lon < 0, `expected negative lon, got ${place.lon}`)
    assert.ok(place.placeSource === 'gps-fixed' || place.placeSource === 'folder')
  })

  await test('placeFolderParts Country/State/City vs Country/City', () => {
    assert.deepStrictEqual(placeFolderParts('United States', 'California', 'Los Angeles'), [
      'United States',
      'California',
      'Los Angeles'
    ])
    assert.deepStrictEqual(placeFolderParts('France', null, 'Paris'), ['France', 'Paris'])
  })

  console.log('\n3) Screenshots & naming')
  await test('detect iOS/Android screenshot names', () => {
    assert.ok(detectScreenshot('C:\\x\\Screenshot 2023-08-12 at 3.26.23 PM.png').isScreenshot)
    assert.ok(detectScreenshot('C:\\x\\Screenshot_20230812-152623.jpg').isScreenshot)
    assert.ok(!detectScreenshot('C:\\x\\IMG_1234.JPG').isScreenshot)
  })

  await test('screenshot app hints', () => {
    const ig = detectScreenshot('C:\\Screenshots\\instagram_share.png')
    assert.ok(ig.isScreenshot)
    assert.strictEqual(ig.app, 'Instagram')
    const flat = screenshotRelativeDir('TikTok', new Date('2023-05-01'), 'year', 'year')
    assert.ok(flat.replace(/\\/g, '/').includes('Review later/2023'))
    assert.ok(!flat.replace(/\\/g, '/').includes('TikTok'))
    const nested = screenshotRelativeDir('TikTok', new Date('2023-05-01'), 'year', 'app-year')
    assert.ok(nested.replace(/\\/g, '/').includes('Review later/TikTok/2023'))
  })

  await test('clean rename format', () => {
    const name = buildCleanFileName(
      {
        sourcePath: 'a.jpg',
        destPath: 'a.jpg',
        relativeDir: 'France\\Paris\\2023\\Coffee',
        fileName: 'garbage.JPG',
        takenAt: '2023-08-12T12:00:00.000Z',
        city: 'Paris',
        state: null,
        country: 'France',
        lat: null,
        lon: null,
        distanceKm: null,
        size: 1,
        skipped: false,
        category: 'Coffee'
      },
      1
    )
    assert.strictEqual(name, '2023-08-12_120000_Paris_Coffee_01.jpg')
    assert.strictEqual(slugPart('Restaurants & Food'), 'Restaurants-and-Food')
  })

  console.log('\n4) Folder merge')
  await test('normalize aliases USA → united states', () => {
    assert.strictEqual(normalizeFolderKey('USA'), normalizeFolderKey('United States'))
    assert.strictEqual(normalizeFolderKey('fr'), normalizeFolderKey('France'))
  })

  await test('alignRelativeDir reuses existing France casing', async () => {
    const france = path.join(library, 'France', 'Paris', '2023')
    await mkdir(france, { recursive: true })
    const aligned = await alignRelativeDirToExisting(library, 'france\\paris\\2023\\Coffee')
    assert.ok(aligned.relativeDir.includes('France'))
    assert.ok(aligned.relativeDir.toLowerCase().includes('paris'))
    assert.ok(aligned.reusedExisting)
  })

  await test('smartAlign nests NYC under existing NY folder', async () => {
    const nyLib = path.join(fixtures, 'smart-ny-lib')
    await mkdir(path.join(nyLib, 'NY'), { recursive: true })
    const index = await indexLibraryFolders(nyLib)
    const smart = smartAlignToLibraryWithIndex(index, 'New York\\New York City 2026', {
      city: 'New York City',
      state: 'New York',
      country: 'United States',
      year: '2026'
    })
    assert.ok(smart.reusedExisting)
    const dir = smart.relativeDir.replace(/\\/g, '/')
    assert.ok(/^NY\/New York City 2026$/.test(dir), `expected NY/New York City 2026, got ${dir}`)
  })

  await test('smartAlign nests Portugal cities under existing EU', async () => {
    const euLib = path.join(fixtures, 'smart-eu-lib')
    await mkdir(path.join(euLib, 'EU'), { recursive: true })
    const index = await indexLibraryFolders(euLib)
    const smart = smartAlignToLibraryWithIndex(index, 'Portugal\\Lisbon 2024', {
      city: 'Lisbon',
      state: null,
      country: 'Portugal',
      year: '2024'
    })
    assert.ok(smart.reusedExisting)
    const dir = smart.relativeDir.replace(/\\/g, '/')
    assert.ok(/^EU\/Portugal\/Lisbon 2024$/.test(dir), `expected EU/Portugal/Lisbon 2024, got ${dir}`)
  })

  await test('path infer Paris from folder name', () => {
    const p = inferPlaceFromPath('F:\\Photos\\Paris\\IMG_1.jpg')
    assert.strictEqual(p.country, 'France')
    assert.strictEqual(p.city, 'Paris')
  })

  await test('prior-scan history flags Misc copy of already-seen photo', async () => {
    const { FingerprintCache } = await import('../src/main/cache')
    const libDir = path.join(fixtures, 'prior-lib', 'Thailand')
    const miscDir = path.join(fixtures, 'prior-misc')
    await mkdir(libDir, { recursive: true })
    await mkdir(miscDir, { recursive: true })
    const kept = path.join(libDir, 'beach.jpg')
    const dump = path.join(miscDir, 'beach-copy.jpg')
    await makeJpeg(kept, { r: 20, g: 140, b: 200 }, 180, 140)
    await copyFile(kept, dump)
    const hash = await computeSha256(kept)
    const st = await stat(kept)

    // Simulate an earlier Thailand scan already in the fingerprint cache
    const realCache = new FingerprintCache(userData)
    await realCache.load()
    realCache.set({
      path: kept,
      size: st.size,
      mtimeMs: st.mtimeMs,
      width: 180,
      height: 140,
      sha256: hash,
      phash: '',
      phashVariants: []
    })
    await realCache.compact()

    const scan = await runScan(
      {
        folders: [miscDir],
        matchPriorScans: true,
        similarity: 100,
        findRotated: false,
        findFlipped: false,
        sameResolution: false,
        sameAspectRatio: false,
        minWidth: 32,
        minHeight: 32,
        includeExact: true,
        includeSimilar: false,
        includeSameName: false,
        includeBroken: false
      },
      () => undefined
    )
    assert.ok(scan.groups.length >= 1, 'expected a prior-scan duplicate group')
    const g = scan.groups.find((x) => x.members.some((m) => m.path === dump))
    assert.ok(g, 'misc dump should be in a group')
    assert.ok(g!.members.some((m) => m.path === kept && m.isKeep), 'thailand copy should be keep')
    assert.ok(g!.members.some((m) => m.path === dump && m.selected), 'misc copy should be marked')
  })

  console.log('\n5) Media kind helpers')
  await test('image vs video extensions', () => {
    assert.strictEqual(mediaKindFromPath('a.JPG'), 'image')
    assert.strictEqual(mediaKindFromPath('a.mov'), 'video')
    assert.ok(IMAGE_EXTENSIONS.has('.heic'))
    assert.ok(VIDEO_EXTENSIONS.has('.mp4'))
  })

  console.log('\n6) Organize plan + apply (copy) with validation & rename')
  // Germany folder with a "misfiled" photo that path says California
  const misfiled = path.join(germany, 'should-be-cali.jpg')
  await makeJpeg(misfiled, { r: 10, g: 180, b: 90 }, 200, 200)
  const shotFile = path.join(shots, 'Screenshot 2024-01-02 at 1.00.00 PM.jpg')
  await makeJpeg(shotFile, { r: 30, g: 30, b: 30 }, 100, 200)
  const coffeeHint = path.join(inbox, 'coffee-shop-visit.jpg')
  await makeJpeg(coffeeHint, { r: 120, g: 80, b: 40 }, 220, 220)

  await test('buildOrganizePlan validates counts and renames', async () => {
    const result = await buildOrganizePlan(
      {
        folders: [inbox, germany, shots],
        destination: library,
        pattern: 'place-date',
        dateGranularity: 'year',
        fallbackFileDate: true,
        mode: 'copy',
        locationMode: 'auto',
        separateScreenshots: true,
        screenshotLayout: 'year',
        placeDepth: 'city',
        minPhotosForCity: 1,
        minPhotosForCategory: 1,
        senseCategories: true,
        useVisionCategories: false, // keep test fast/offline-stable
        renameFiles: true
      },
      () => undefined
    )

    assert.ok(result.audit.found >= 6, `found ${result.audit.found}`)
    assert.strictEqual(result.audit.found, result.audit.readable + result.audit.unreadable)
    assert.strictEqual(result.audit.planned, result.audit.readable)
    assert.ok(result.audit.balanced, result.audit.messages.join(' | '))
    assert.ok(typeof result.audit.folderCount === 'number')
    assert.ok(result.audit.renamed > 0, 'expected renames')

    const shotItem = result.items.find((i) => i.isScreenshot)
    assert.ok(shotItem, 'expected screenshot in plan')
    assert.ok(shotItem!.relativeDir.replace(/\\/g, '/').startsWith('Review later/'))
    assert.ok(
      !shotItem!.relativeDir.replace(/\\/g, '/').includes('Review later/Other/'),
      'year layout should not nest app folder'
    )

    const coffeeItem = result.items.find((i) => /coffee/i.test(i.sourcePath))
    assert.ok(coffeeItem)
    assert.ok(
      coffeeItem!.category === 'Coffee' || /Coffee/i.test(coffeeItem!.relativeDir),
      `coffee category missing: ${coffeeItem!.relativeDir}`
    )

    // Clean names
    const renamed = result.items.filter((i) => i.fileName !== i.originalFileName)
    assert.ok(renamed.length > 0)
    assert.ok(/^\d{4}-\d{2}-\d{2}_/.test(renamed[0].fileName) || renamed[0].fileName.includes('_001.'))

    // Apply copy
    const applied = await applyOrganizePlan(result.items, 'copy', () => undefined)
    assert.ok(applied.audit.balanced, applied.audit.messages.join(' | '))
    assert.strictEqual(applied.copied + applied.skipped, applied.audit.attempted)
    assert.strictEqual(applied.audit.sizeMismatches, 0)
    assert.strictEqual(applied.audit.missingAfterWrite, 0)
    assert.ok(applied.copied >= 1)

    // Second France-style merge: ensure existing France folder gets reused if present
    // Create a fake France destination tree then plan a file that goes to france
    await mkdir(path.join(library, 'United States', 'California'), { recursive: true })
    const caliDump = path.join(fixtures, 'California')
    await mkdir(caliDump, { recursive: true })
    const caliPic = path.join(caliDump, 'beach-day.jpg')
    await makeJpeg(caliPic, { r: 0, g: 150, b: 220 }, 180, 180)

    const plan2 = await buildOrganizePlan(
      {
        folders: [caliDump],
        destination: library,
        pattern: 'place-date',
        dateGranularity: 'year',
        fallbackFileDate: true,
        mode: 'copy',
        locationMode: 'folder', // trust path → California
        separateScreenshots: true,
        screenshotLayout: 'year',
        placeDepth: 'state',
        minPhotosForCity: 15,
        minPhotosForCategory: 12,
        senseCategories: false,
        useVisionCategories: false,
        renameFiles: true
      },
      () => undefined
    )
    assert.ok(plan2.audit.balanced)
    const item = plan2.items[0]
    assert.ok(item.relativeDir.includes('United States') || item.relativeDir.includes('California'))
    // Should merge into existing United States casing if present
    assert.ok(item.relativeDir.includes('United States') || item.reason?.includes('merged'))

    const applied2 = await applyOrganizePlan(plan2.items, 'copy', () => undefined)
    assert.ok(applied2.audit.balanced)
  })

  await test('assignCleanNames sequences per folder', () => {
    const items = assignCleanNames([
      {
        sourcePath: 'a.jpg',
        destPath: path.join('d', 'a.jpg'),
        relativeDir: 'France\\Paris\\2023',
        fileName: 'a.jpg',
        originalFileName: 'a.jpg',
        takenAt: '2023-01-01T00:00:00.000Z',
        city: 'Paris',
        state: null,
        country: 'France',
        lat: null,
        lon: null,
        distanceKm: null,
        size: 1,
        skipped: false
      },
      {
        sourcePath: 'b.jpg',
        destPath: path.join('d', 'b.jpg'),
        relativeDir: 'France\\Paris\\2023',
        fileName: 'b.jpg',
        originalFileName: 'b.jpg',
        takenAt: '2023-01-01T00:00:00.000Z',
        city: 'Paris',
        state: null,
        country: 'France',
        lat: null,
        lon: null,
        distanceKm: null,
        size: 1,
        skipped: false
      }
    ])
    assert.ok(items[0].fileName.includes('2023-01-01_000000_Paris_01'))
    assert.ok(items[1].fileName.includes('2023-01-01_000000_Paris_02'))
    // Chronological even if source names were reverse-sorted UUIDs
    const laterFirst = assignCleanNames([
      {
        sourcePath: 'zzzz.jpg',
        destPath: path.join('d', 'zzzz.jpg'),
        relativeDir: 'Canada\\Alberta\\Banff\\2026',
        fileName: 'zzzz.jpg',
        takenAt: '2026-03-15T16:00:00.000Z',
        city: 'Banff',
        state: 'Alberta',
        country: 'Canada',
        lat: null,
        lon: null,
        distanceKm: null,
        size: 1,
        skipped: false
      },
      {
        sourcePath: 'aaaa.jpg',
        destPath: path.join('d', 'aaaa.jpg'),
        relativeDir: 'Canada\\Alberta\\Banff\\2026',
        fileName: 'aaaa.jpg',
        takenAt: '2026-03-15T09:00:00.000Z',
        city: 'Banff',
        state: 'Alberta',
        country: 'Canada',
        lat: null,
        lon: null,
        distanceKm: null,
        size: 1,
        skipped: false
      }
    ])
    assert.ok(laterFirst[0].fileName.startsWith('2026-03-15_090000'))
    assert.ok(laterFirst[1].fileName.startsWith('2026-03-15_160000'))
  })

  console.log('\n7) Clean & sort helpers + combined scan')
  await test('removeDeletedFromPlan drops trashed sources', () => {
    const items = [
      {
        sourcePath: 'C:\\pics\\a.jpg',
        destPath: 'D:\\out\\a.jpg',
        relativeDir: 'US\\2024',
        fileName: 'a.jpg',
        originalFileName: 'a.jpg',
        takenAt: null,
        city: null,
        state: null,
        country: null,
        lat: null,
        lon: null,
        distanceKm: null,
        size: 10,
        skipped: false
      },
      {
        sourcePath: 'C:/pics/b.jpg',
        destPath: 'D:\\out\\b.jpg',
        relativeDir: 'US\\2024',
        fileName: 'b.jpg',
        originalFileName: 'b.jpg',
        takenAt: null,
        city: null,
        state: null,
        country: null,
        lat: null,
        lon: null,
        distanceKm: null,
        size: 10,
        skipped: false
      }
    ]
    const next = removeDeletedFromPlan(items, ['C:\\pics\\a.jpg'])
    assert.strictEqual(next.length, 1)
    assert.ok(next[0].sourcePath.toLowerCase().includes('b.jpg'))
  })

  await test('markedDupePaths + pruneGroupsAfterDelete', () => {
    const groups = [
      {
        id: 'g1',
        confidence: 100,
        matchType: 'exact' as const,
        reason: 'Same file',
        wastedBytes: 1,
        members: [
          {
            path: 'keep.jpg',
            name: 'keep.jpg',
            folder: 'f',
            size: 2,
            width: 1,
            height: 1,
            mtimeMs: 0,
            ctimeMs: 0,
            sha256: 'x',
            selected: false,
            isKeep: true,
            mediaKind: 'image' as const
          },
          {
            path: 'gone.jpg',
            name: 'gone.jpg',
            folder: 'f',
            size: 1,
            width: 1,
            height: 1,
            mtimeMs: 0,
            ctimeMs: 0,
            sha256: 'x',
            selected: true,
            isKeep: false,
            mediaKind: 'image' as const
          }
        ]
      }
    ]
    assert.deepStrictEqual(markedDupePaths(groups), ['gone.jpg'])
    const pruned = pruneGroupsAfterDelete(groups, ['gone.jpg'])
    assert.strictEqual(pruned.length, 0)
  })

  await test('same-name + same-size across folders is detected', async () => {
    const parent = path.join(fixtures, 'Colorado')
    const sub = path.join(parent, 'backup')
    await mkdir(sub, { recursive: true })
    const p1 = path.join(parent, 'IMG_9001.jpg')
    const p2 = path.join(sub, 'IMG_9001.jpg')
    await makeJpeg(p1, { r: 90, g: 40, b: 10 }, 160, 120)
    await copyFile(p1, p2)

    const scan = await runScan(
      {
        folders: [parent],
        similarity: 100,
        findRotated: false,
        findFlipped: false,
        sameResolution: false,
        sameAspectRatio: false,
        minWidth: 32,
        minHeight: 32,
        includeExact: true,
        includeSimilar: false,
        includeSameName: true,
        includeBroken: true
      },
      () => undefined
    )
    const hit = scan.groups.find((g) =>
      g.members.some((m) => /IMG_9001/i.test(m.name)) && g.members.length >= 2
    )
    assert.ok(hit, `expected same-name group, got ${scan.groups.length} groups`)
  })

  await test('0-byte empty file is listed; non-empty is never “broken group” alone', async () => {
    const emptyDir = path.join(fixtures, 'empty-check')
    await mkdir(emptyDir, { recursive: true })
    const emptyFile = path.join(emptyDir, 'blank.jpg')
    await writeFile(emptyFile, Buffer.alloc(0))
    const okFile = path.join(emptyDir, 'real.jpg')
    await makeJpeg(okFile, { r: 1, g: 2, b: 3 }, 64, 64)

    const scan = await runScan(
      {
        folders: [emptyDir],
        similarity: 100,
        findRotated: false,
        findFlipped: false,
        sameResolution: false,
        sameAspectRatio: false,
        minWidth: 32,
        minHeight: 32,
        includeExact: true,
        includeSimilar: false,
        includeSameName: false,
        includeBroken: true
      },
      () => undefined
    )
    const broken = scan.groups.filter((g) => g.id.startsWith('broken-'))
    assert.ok(broken.length >= 1, 'expected empty-file group')
    assert.ok(
      broken.every((g) => g.members.every((m) => m.size === 0)),
      'broken group must only contain 0-byte files'
    )
  })

  await test('Clean & sort sequence: scan dupes then organize plan', async () => {
    const csSrc = path.join(fixtures, 'clean-sort-src')
    const csDest = path.join(fixtures, 'clean-sort-dest')
    await mkdir(csSrc, { recursive: true })
    await mkdir(csDest, { recursive: true })
    const one = path.join(csSrc, 'trip.jpg')
    const two = path.join(csSrc, 'trip (2).jpg')
    await makeJpeg(one, { r: 11, g: 22, b: 33 }, 180, 140)
    await copyFile(one, two)

    const scan = await runScan(
      {
        folders: [csSrc],
        similarity: 100,
        findRotated: false,
        findFlipped: false,
        sameResolution: false,
        sameAspectRatio: false,
        minWidth: 32,
        minHeight: 32,
        includeExact: true,
        includeSimilar: false,
        includeSameName: true,
        includeBroken: true
      },
      () => undefined
    )
    assert.ok(scan.groups.length >= 1, 'expected at least one duplicate group')
    assert.ok(scan.stats.duplicateFiles >= 1)

    const org = await buildOrganizePlan(
      {
        folders: [csSrc],
        destination: csDest,
        pattern: 'region-year-places',
        dateGranularity: 'year',
        fallbackFileDate: true,
        mode: 'copy',
        locationMode: 'folder',
        separateScreenshots: true,
        screenshotLayout: 'year',
        placeDepth: 'country',
        minPhotosForCity: 1,
        minPhotosForCategory: 1,
        senseCategories: false,
        useVisionCategories: false,
        renameFiles: false
      },
      () => undefined
    )
    assert.ok(org.items.length >= 2)
    assert.ok(org.audit.balanced, org.audit.messages.join(' | '))

    const deleted = scan.groups.flatMap((g) => g.members.filter((m) => m.selected).map((m) => m.path))
    assert.ok(deleted.length >= 1, 'default selection should mark extras')
    const filtered = removeDeletedFromPlan(org.items, deleted)
    assert.ok(filtered.length < org.items.length)
    assert.ok(filtered.every((i) => !deleted.includes(i.sourcePath)))
  })

  await test('region-year-places: US uses State\\City Year', async () => {
    const src = path.join(fixtures, 'vacation', 'Los Angeles')
    const dest = path.join(fixtures, 'region-year-us-dest')
    await mkdir(src, { recursive: true })
    await mkdir(dest, { recursive: true })
    const pic = path.join(src, 'beach.jpg')
    await makeJpeg(pic, { r: 40, g: 90, b: 160 }, 200, 160)

    const org = await buildOrganizePlan(
      {
        folders: [src],
        destination: dest,
        pattern: 'region-year-places',
        dateGranularity: 'year',
        fallbackFileDate: true,
        mode: 'copy',
        locationMode: 'folder',
        separateScreenshots: true,
        screenshotLayout: 'year',
        placeDepth: 'city',
        minPhotosForCity: 1,
        minPhotosForCategory: 1,
        senseCategories: false,
        useVisionCategories: false,
        renameFiles: false
      },
      () => undefined
    )
    assert.ok(org.items.length >= 1)
    const dir = org.items[0].relativeDir.replace(/\\/g, '/')
    assert.ok(
      /^California\/Los Angeles (?:\d{4}|Unknown date)$/.test(dir),
      `expected California/Los Angeles YEAR, got ${dir}`
    )
  })

  await test('region-year-places: non-US uses Country\\City Year', async () => {
    const src = path.join(fixtures, 'trip', 'Banff')
    const dest = path.join(fixtures, 'region-year-ca-dest')
    await mkdir(src, { recursive: true })
    await mkdir(dest, { recursive: true })
    const pic = path.join(src, 'lake.jpg')
    await makeJpeg(pic, { r: 200, g: 160, b: 80 }, 200, 160)

    const org = await buildOrganizePlan(
      {
        folders: [src],
        destination: dest,
        pattern: 'region-year-places',
        dateGranularity: 'year',
        fallbackFileDate: true,
        mode: 'copy',
        locationMode: 'folder',
        separateScreenshots: true,
        screenshotLayout: 'year',
        placeDepth: 'city',
        minPhotosForCity: 1,
        minPhotosForCategory: 1,
        senseCategories: false,
        useVisionCategories: false,
        renameFiles: false
      },
      () => undefined
    )
    assert.ok(org.items.length >= 1)
    const dir = org.items[0].relativeDir.replace(/\\/g, '/')
    assert.ok(
      /^Canada\/Banff (?:\d{4}|Unknown date)$/.test(dir),
      `expected Canada/Banff YEAR, got ${dir}`
    )
  })

  await test('region-year-places: no place goes under Unsorted\\Year', async () => {
    const src = path.join(fixtures, 'misc-dump')
    const dest = path.join(fixtures, 'region-year-other-dest')
    await mkdir(src, { recursive: true })
    await mkdir(dest, { recursive: true })
    const pic = path.join(src, 'random-photo.jpg')
    await makeJpeg(pic, { r: 10, g: 10, b: 10 }, 120, 120)

    const org = await buildOrganizePlan(
      {
        folders: [src],
        destination: dest,
        pattern: 'region-year-places',
        dateGranularity: 'year',
        fallbackFileDate: true,
        mode: 'copy',
        locationMode: 'folder',
        separateScreenshots: false,
        screenshotLayout: 'year',
        placeDepth: 'city',
        minPhotosForCity: 1,
        minPhotosForCategory: 1,
        senseCategories: false,
        useVisionCategories: false,
        renameFiles: false
      },
      () => undefined
    )
    const dir = org.items[0].relativeDir.replace(/\\/g, '/')
    assert.ok(/^Unsorted\/(?:\d{4}|Unknown date)$/.test(dir), `expected Unsorted/YEAR, got ${dir}`)
  })

  console.log('\n8) Space cleanup + short video duration')
  await test('mp4 duration reader handles tiny synthetic file gracefully', async () => {
    const vid = path.join(fixtures, 'tiny.mp4')
    // Not a valid movie - should return null, not throw
    await writeFile(vid, Buffer.from('not-a-real-mp4'))
    const d = await readVideoDurationSeconds(vid)
    assert.strictEqual(d, null)
  })

  await test('runCleanupScan finds empty + largest', async () => {
    const spaceDir = path.join(fixtures, 'space-src')
    await mkdir(spaceDir, { recursive: true })
    const big = path.join(spaceDir, 'big.jpg')
    const empty = path.join(spaceDir, 'empty.jpg')
    await makeJpeg(big, { r: 5, g: 5, b: 5 }, 640, 480)
    await writeFile(empty, Buffer.alloc(0))

    const result = await runCleanupScan(
      { folders: [spaceDir], shortVideoMaxSec: 2.5, topLargest: 50 },
      () => undefined
    )
    assert.ok(result.empty.some((c) => c.path === empty))
    assert.ok(result.largest.some((c) => c.path === big))
    assert.ok(result.stats.filesChecked >= 2)
  })

  console.log('\n9) Build artifacts present')
  await test('electron build outputs exist', async () => {
    for (const p of [
      path.join(root, 'out', 'main', 'index.js'),
      path.join(root, 'out', 'preload', 'index.js'),
      path.join(root, 'out', 'renderer', 'index.html')
    ]) {
      const s = await stat(p)
      assert.ok(s.size > 0, p)
    }
  })

  // Optional: launch electron briefly
  console.log('\n10) Electron process boot (brief)')
  await test('electron app starts without immediate crash', async () => {
    const { spawn } = await import('child_process')
    const { existsSync, readFileSync } = await import('fs')
    // Bypass electron mock - read real binary path from electron package
    const pathFile = path.join(root, 'node_modules', 'electron', 'path.txt')
    assert.ok(existsSync(pathFile), 'electron path.txt missing - run npm install')
    const electronExe = path.join(
      root,
      'node_modules',
      'electron',
      'dist',
      readFileSync(pathFile, 'utf8').trim()
    )
    assert.ok(existsSync(electronExe), `electron binary missing: ${electronExe}`)

    await new Promise<void>((resolve, reject) => {
      const child = spawn(electronExe, ['.'], {
        cwd: root,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        child.kill()
        resolve()
      }, 3000)
      child.stderr.on('data', (d) => {
        stderr += d.toString()
      })
      child.on('exit', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        // Killed by us → ok; unexpected early non-zero → fail
        if (signal === 'SIGTERM' || signal === 'SIGKILL' || code === 0 || code === null) {
          resolve()
        } else {
          reject(new Error(`Electron exited early code=${code}\n${stderr.slice(0, 800)}`))
        }
      })
      child.on('error', (e) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(e)
      })
    })
  })

  console.log('\n=== Results ===')
  console.log(`Passed: ${passed}`)
  console.log(`Failed: ${failed}`)
  if (failures.length) {
    console.log('\nFailures:')
    for (const f of failures) console.log(` - ${f}`)
    process.exitCode = 1
  } else {
    console.log('\nAll thorough tests passed.')
  }

  // restore module loader
  Module._load = originalLoad
  void det
  void sanitizeFolderName
  void readdir
  void writeFile
  void createHash
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
