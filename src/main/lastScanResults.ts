import { mkdir, readFile, rename, writeFile } from 'fs/promises'
import { join } from 'path'
import { app } from 'electron'
import type { DuplicateGroup } from '../shared/types'

/** Finished or paused scan the UI can reopen after restart / tab switches. */
export interface LastScanResults {
  updatedAt: string
  folders: string[]
  status: 'complete' | 'paused'
  filesScanned: number
  groupsFound: number
  duplicateFiles: number
  wastedBytes: number
  /** Full group list - not capped (unlike mid-scan checkpoint previews) */
  groups: DuplicateGroup[]
}

function filePath(): string {
  return join(app.getPath('userData'), 'last-scan-results.json')
}

export async function saveLastScanResults(data: LastScanResults): Promise<void> {
  const dir = app.getPath('userData')
  await mkdir(dir, { recursive: true })
  const file = filePath()
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(data))
  await rename(tmp, file)
}

export async function loadLastScanResults(): Promise<LastScanResults | null> {
  try {
    const raw = await readFile(filePath(), 'utf8')
    const parsed = JSON.parse(raw) as LastScanResults
    if (!parsed || !Array.isArray(parsed.groups) || !Array.isArray(parsed.folders)) return null
    return parsed
  } catch {
    return null
  }
}

export async function clearLastScanResults(): Promise<void> {
  try {
    const { unlink } = await import('fs/promises')
    await unlink(filePath())
  } catch {
    /* ignore */
  }
}
