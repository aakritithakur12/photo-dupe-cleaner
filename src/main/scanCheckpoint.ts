import { mkdir, readFile, rename, writeFile } from 'fs/promises'
import { join } from 'path'
import { app } from 'electron'
import type { DuplicateGroup } from '../shared/types'

export interface ScanCheckpoint {
  updatedAt: string
  folders: string[]
  filesTotal: number
  filesChecked: number
  groupsFound: number
  /** Keep a capped copy so morning UI can show something useful */
  groups: DuplicateGroup[]
  note: string
}

function filePath(): string {
  return join(app.getPath('userData'), 'scan-checkpoint.json')
}

export async function saveScanCheckpoint(cp: ScanCheckpoint): Promise<void> {
  const dir = app.getPath('userData')
  await mkdir(dir, { recursive: true })
  const file = filePath()
  const tmp = `${file}.tmp`
  // Cap preview groups in the lightweight checkpoint (UI still restores full list from last-scan-results)
  const groups = cp.groups.slice(0, 2000)
  await writeFile(tmp, JSON.stringify({ ...cp, groups }))
  await rename(tmp, file)
}

export async function loadScanCheckpoint(): Promise<ScanCheckpoint | null> {
  try {
    const raw = await readFile(filePath(), 'utf8')
    return JSON.parse(raw) as ScanCheckpoint
  } catch {
    return null
  }
}

export async function clearScanCheckpoint(): Promise<void> {
  try {
    const { unlink } = await import('fs/promises')
    await unlink(filePath())
  } catch {
    /* ignore */
  }
}

export function foldersMatch(a: string[], b: string[]): boolean {
  const norm = (xs: string[]) =>
    [...xs].map((x) => x.replace(/[\\/]+$/, '').toLowerCase()).sort()
  const aa = norm(a)
  const bb = norm(b)
  if (aa.length !== bb.length) return false
  return aa.every((v, i) => v === bb[i])
}
