import { mkdir, writeFile, readFile } from 'fs/promises'
import { join } from 'path'
import { app } from 'electron'
import type { OrganizePlanItem, OrganizeOptions } from '../shared/types'

export interface SavedOrganizeThought {
  updatedAt: string
  destination: string
  folders: string[]
  pattern: OrganizeOptions['pattern']
  placeDepth: OrganizeOptions['placeDepth']
  /** How many source files have been planned so far */
  plannedThrough: number
  totalFiles: number
  batchSize: number
  items: OrganizePlanItem[]
}

function storePath(): string {
  return join(app.getPath('userData'), 'organize-thought.json')
}

/** Persist folder decisions so the next batch merges into the same tree. */
export async function saveOrganizeThought(thought: SavedOrganizeThought): Promise<void> {
  const dir = app.getPath('userData')
  const file = join(dir, 'organize-thought.json')
  await mkdir(dir, { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(thought))
  const { rename } = await import('fs/promises')
  await rename(tmp, file)
}

export async function loadOrganizeThought(): Promise<SavedOrganizeThought | null> {
  try {
    const raw = await readFile(storePath(), 'utf8')
    return JSON.parse(raw) as SavedOrganizeThought
  } catch {
    return null
  }
}
