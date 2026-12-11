import { exec, execFile } from 'child_process'
import { existsSync } from 'fs'
import path from 'path'
import type { UpdateCheckResult, UpdateInstallResult } from '../shared/types'

/**
 * Self-update for copies of the app that were downloaded with git (the usual
 * "Start Photo Dupe Cleaner.bat" setup): fetch from GitHub, fast-forward, and
 * reinstall dependencies if they changed. Installed (packaged) copies have no
 * git folder and report "unsupported".
 */

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' }

function git(root: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd: root, env: GIT_ENV, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || error.message).trim()
          reject(new Error(detail || 'git failed'))
        } else {
          resolve(String(stdout).trim())
        }
      }
    )
  })
}

function npmInstall(root: string): Promise<void> {
  return new Promise((resolve, reject) => {
    exec(
      'npm install --no-audit --no-fund',
      { cwd: root, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 16 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        if (error) reject(new Error(String(stderr || error.message).trim().split('\n').slice(-3).join(' ')))
        else resolve()
      }
    )
  })
}

/** The project folder, if this copy is a git checkout; null otherwise. */
export function findRepoRoot(appPath: string): string | null {
  let dir = appPath
  for (let i = 0; i < 4; i++) {
    if (existsSync(path.join(dir, '.git')) && existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function friendly(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error)
  if (/ENOENT|not recognized|not found/i.test(msg) && /git/i.test(msg)) {
    return 'Git isn’t installed on this computer, so the app can’t update itself.'
  }
  if (/could not resolve host|unable to access|Could not read from remote|timed out|ETIMEDOUT/i.test(msg)) {
    return 'Couldn’t reach GitHub. Check your internet connection and try again.'
  }
  if (/Authentication|terminal prompts disabled|could not read Username/i.test(msg)) {
    return 'GitHub asked for a sign-in. Run “git pull” once in the app folder to sign in, then try again.'
  }
  if (/local changes|would be overwritten|Not possible to fast-forward|diverg/i.test(msg)) {
    return 'This copy has its own changes, so it can’t update automatically. Ask Claude to help merge them.'
  }
  if (/no upstream|no tracking/i.test(msg)) {
    return 'This copy isn’t linked to a branch on GitHub, so there’s nothing to update from.'
  }
  return msg.split('\n')[0].slice(0, 300)
}

export async function checkForUpdates(root: string | null): Promise<UpdateCheckResult> {
  if (!root) {
    return {
      status: 'unsupported',
      behind: 0,
      message:
        'This copy was installed, not downloaded with git, so it can’t update itself. Download the latest version from GitHub instead.'
    }
  }
  try {
    await git(root, ['fetch', '--quiet'])
    const branch = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const behind = Number(await git(root, ['rev-list', '--count', 'HEAD..@{u}'])) || 0
    if (!behind) {
      return { status: 'up-to-date', behind: 0, branch, message: 'You have the latest version.' }
    }
    const summary = await git(root, ['log', '--format=%s', '-n', '5', 'HEAD..@{u}']).catch(() => '')
    return {
      status: 'available',
      behind,
      branch,
      changes: summary ? summary.split('\n').filter(Boolean) : [],
      message: `An update is available (${behind} change${behind === 1 ? '' : 's'}).`
    }
  } catch (error) {
    return { status: 'error', behind: 0, message: friendly(error) }
  }
}

export async function installUpdate(root: string | null): Promise<UpdateInstallResult> {
  if (!root) return { ok: false, message: 'This copy can’t update itself.' }
  try {
    const before = await git(root, ['rev-parse', 'HEAD'])
    await git(root, ['pull', '--ff-only'], 120_000)
    const after = await git(root, ['rev-parse', 'HEAD'])
    if (before === after) return { ok: true, changed: false, message: 'Already up to date.' }
    const files = await git(root, ['diff', '--name-only', before, after]).catch(() => '')
    if (/(^|\n)package(-lock)?\.json(\n|$)/.test(files)) {
      await npmInstall(root)
    }
    return {
      ok: true,
      changed: true,
      message: 'Updated! Reopen the app to finish.'
    }
  } catch (error) {
    return { ok: false, message: friendly(error) }
  }
}
