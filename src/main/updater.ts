import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import path from 'path'
import type { UpdateCheckResult, UpdateInstallResult } from '../shared/types'

/**
 * Self-update for the "Start Photo Dupe Cleaner.bat" setup.
 *
 * - zip copies (downloaded from GitHub as a ZIP): the app compares its
 *   version.json build number with the one on GitHub, downloads the newer
 *   ZIP in the background and unpacks it into `.update-staging`. Nothing in
 *   the running app is touched. The .bat copies the staged files in before
 *   the app next starts (and restarts the app itself when asked to).
 * - git copies: the .bat already runs `git pull` on every start, so an
 *   update just needs a restart.
 *
 * Needs the GitHub repo to be public so updates can be downloaded without a
 * sign-in.
 */

export type UpdateContext = {
  root: string | null
  mode: 'zip' | 'git' | 'unsupported'
  owner?: string
  repo?: string
  branch: string
  /** Overridable for tests; default GitHub */
  rawBase?: string
  zipBase?: string
}

const STAGING = '.update-staging'
const DOWNLOAD_TMP = '.update-download'
const NEEDS_INSTALL = '.needs-install'
const RESTART_FLAG = '.restart'

function run(cmd: string, args: string[], cwd: string, timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      },
      (error, stdout, stderr) =>
        error ? reject(new Error(String(stderr || error.message).trim())) : resolve(String(stdout).trim())
    )
  })
}

/** Find the app folder (the one with package.json) and how it was set up. */
export async function detectUpdateContext(appPath: string): Promise<UpdateContext> {
  let dir = appPath
  for (let i = 0; i < 4; i++) {
    if (existsSync(path.join(dir, 'package.json'))) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const pkgPath = path.join(dir, 'package.json')
  if (!existsSync(pkgPath) || /\.asar([\\/]|$)/i.test(dir)) {
    return { root: null, mode: 'unsupported', branch: 'main' }
  }
  let owner: string | undefined
  let repo: string | undefined
  try {
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as { repository?: string | { url?: string } }
    const raw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? ''
    const m = raw.match(/(?:github:|github\.com[/:])([^/\s]+)\/([^/\s.#]+)/i)
    if (m) {
      owner = m[1]
      repo = m[2]
    }
  } catch {
    /* no repository info */
  }
  const mode = existsSync(path.join(dir, '.git')) ? 'git' : 'zip'
  return { root: dir, mode, owner, repo, branch: 'main' }
}

async function localBuild(root: string): Promise<number> {
  try {
    const v = JSON.parse(await readFile(path.join(root, 'version.json'), 'utf8')) as { build?: number }
    return Number(v.build) || 0
  } catch {
    return 0
  }
}

async function remoteVersion(
  ctx: UpdateContext
): Promise<{ build: number; notes?: string[] }> {
  const base = ctx.rawBase ?? 'https://raw.githubusercontent.com'
  const url = `${base}/${ctx.owner}/${ctx.repo}/${ctx.branch}/version.json?t=${Date.now()}`
  const res = await fetch(url, { cache: 'no-store' })
  if (res.status === 404) {
    throw new Error(
      'Can’t reach the app’s GitHub page. Updates only work while the photo-dupe-cleaner repo on GitHub is public.'
    )
  }
  if (!res.ok) throw new Error(`GitHub answered ${res.status}. Try again in a bit.`)
  const v = (await res.json()) as { build?: number; notes?: string[] }
  return { build: Number(v.build) || 0, notes: v.notes }
}

function friendly(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error)
  if (/fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|network|getaddrinfo/i.test(msg)) {
    return 'Couldn’t reach GitHub. Check your internet connection and try again.'
  }
  if (/could not resolve host|unable to access|Could not read from remote/i.test(msg)) {
    return 'Couldn’t reach GitHub. Check your internet connection and try again.'
  }
  return msg.split('\n')[0].slice(0, 300)
}

async function gitBehind(root: string): Promise<{ behind: number; changes: string[] }> {
  await run('git', ['fetch', '--quiet'], root, 60_000)
  const behind = Number(await run('git', ['rev-list', '--count', 'HEAD..@{u}'], root)) || 0
  const log = behind ? await run('git', ['log', '--format=%s', '-n', '5', 'HEAD..@{u}'], root).catch(() => '') : ''
  return { behind, changes: log ? log.split('\n').filter(Boolean) : [] }
}

export async function checkForUpdates(ctx: UpdateContext): Promise<UpdateCheckResult> {
  if (ctx.mode === 'unsupported' || !ctx.root) {
    return {
      status: 'unsupported',
      behind: 0,
      message: 'This copy can’t update itself. To get a newer version, download it again from GitHub.'
    }
  }
  try {
    if (ctx.mode === 'git') {
      const { behind, changes } = await gitBehind(ctx.root)
      return behind
        ? { status: 'available', behind, changes, message: 'An update is available.' }
        : { status: 'up-to-date', behind: 0, message: 'You have the latest version.' }
    }
    if (!ctx.owner || !ctx.repo) {
      return { status: 'unsupported', behind: 0, message: 'This copy doesn’t know where to get updates from.' }
    }
    const [mine, latest] = await Promise.all([localBuild(ctx.root), remoteVersion(ctx)])
    if (latest.build > mine) {
      return {
        status: 'available',
        behind: latest.build - mine,
        changes: latest.notes,
        message: 'An update is available.'
      }
    }
    return { status: 'up-to-date', behind: 0, message: 'You have the latest version.' }
  } catch (error) {
    return { status: 'error', behind: 0, message: friendly(error) }
  }
}

async function extractZip(zipFile: string, dest: string): Promise<void> {
  const attempts: Array<[string, string[]]> = [
    // Windows 10+ ships bsdtar as tar.exe, which reads .zip files
    ['tar', ['-xf', zipFile, '-C', dest]],
    [
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`
      ]
    ],
    ['unzip', ['-q', '-o', zipFile, '-d', dest]]
  ]
  let lastError: unknown
  for (const [cmd, args] of attempts) {
    try {
      await run(cmd, args, dest, 300_000)
      return
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`Couldn’t unpack the update: ${friendly(lastError)}`)
}

/**
 * Get the update ready. zip copies: download + unpack into .update-staging
 * (applied by the .bat on the next start). git copies: nothing to do here -
 * the .bat pulls on start.
 */
export async function installUpdate(ctx: UpdateContext): Promise<UpdateInstallResult> {
  if (!ctx.root || ctx.mode === 'unsupported') return { ok: false, message: 'This copy can’t update itself.' }
  if (ctx.mode === 'git') {
    return { ok: true, changed: true, message: 'Update ready - restart to use it.' }
  }
  const root = ctx.root
  const tmp = path.join(root, DOWNLOAD_TMP)
  const staging = path.join(root, STAGING)
  try {
    await rm(tmp, { recursive: true, force: true })
    await mkdir(tmp, { recursive: true })
    const url = `${ctx.zipBase ?? 'https://codeload.github.com'}/${ctx.owner}/${ctx.repo}/zip/refs/heads/${ctx.branch}`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Download failed (${res.status}).`)
    const zipFile = path.join(tmp, 'update.zip')
    await writeFile(zipFile, Buffer.from(await res.arrayBuffer()))
    await extractZip(zipFile, tmp)
    const top = path.join(tmp, `${ctx.repo}-${ctx.branch}`)
    if (!existsSync(path.join(top, 'package.json'))) throw new Error('The downloaded update looks incomplete.')

    // Dependencies changed? Then the .bat runs npm install before starting.
    const [oldLock, newLock] = await Promise.all([
      readFile(path.join(root, 'package-lock.json'), 'utf8').catch(() => ''),
      readFile(path.join(top, 'package-lock.json'), 'utf8').catch(() => '')
    ])
    if (oldLock !== newLock) await writeFile(path.join(root, NEEDS_INSTALL), '1')

    await rm(staging, { recursive: true, force: true })
    await rename(top, staging)
    await rm(tmp, { recursive: true, force: true })
    return { ok: true, changed: true, message: 'Update ready - restart to use it.' }
  } catch (error) {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    return { ok: false, message: friendly(error) }
  }
}

/** Is an update already downloaded and waiting for a restart? */
export function updateStaged(ctx: UpdateContext): boolean {
  return !!ctx.root && existsSync(path.join(ctx.root, STAGING, 'package.json'))
}

/** Ask the .bat to start the app again once it closes (it applies the update first). */
export async function requestRestart(ctx: UpdateContext): Promise<boolean> {
  if (!ctx.root) return false
  try {
    await writeFile(path.join(ctx.root, RESTART_FLAG), '1')
    return true
  } catch {
    return false
  }
}
