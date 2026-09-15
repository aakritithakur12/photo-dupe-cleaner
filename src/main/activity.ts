import { app } from 'electron'
import { readFile, writeFile, mkdir, stat } from 'fs/promises'
import { dirname, join } from 'path'
import type { ActivityEvent, ActivityInput, ActivitySummary } from '../shared/types'

const MAX_EVENTS = 300

function historyPath(): string {
  return join(app.getPath('userData'), 'activity-history.json')
}

async function readAll(): Promise<ActivityEvent[]> {
  try {
    const raw = await readFile(historyPath(), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is ActivityEvent =>
        !!e &&
        typeof e === 'object' &&
        typeof (e as ActivityEvent).id === 'string' &&
        typeof (e as ActivityEvent).at === 'string' &&
        typeof (e as ActivityEvent).kind === 'string'
    )
  } catch {
    return []
  }
}

async function writeAll(events: ActivityEvent[]): Promise<void> {
  const path = historyPath()
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(events.slice(0, MAX_EVENTS), null, 2), 'utf8')
}

export function summarize(events: ActivityEvent[]): ActivitySummary {
  let scans = 0
  let filesScanned = 0
  let groupsFound = 0
  let trashAttempted = 0
  let trashSucceeded = 0
  let trashFailed = 0
  let bytesReclaimed = 0
  let organizeSucceeded = 0
  let organizeFailed = 0

  for (const e of events) {
    if (e.kind === 'scan') {
      scans += 1
      filesScanned += e.filesScanned
      groupsFound += e.groupsFound
    } else if (e.kind === 'trash') {
      trashAttempted += e.attempted
      trashSucceeded += e.succeeded
      trashFailed += e.failed
      bytesReclaimed += e.bytes
    } else if (e.kind === 'organize') {
      organizeSucceeded += e.succeeded
      organizeFailed += e.failed
    }
  }

  return {
    scans,
    filesScanned,
    groupsFound,
    trashAttempted,
    trashSucceeded,
    trashFailed,
    bytesReclaimed,
    organizeSucceeded,
    organizeFailed,
    eventCount: events.length
  }
}

export async function listActivity(): Promise<{
  events: ActivityEvent[]
  summary: ActivitySummary
}> {
  const events = await readAll()
  return { events, summary: summarize(events) }
}

export async function appendActivity(
  event: ActivityInput
): Promise<{ events: ActivityEvent[]; summary: ActivitySummary }> {
  const events = await readAll()
  const full = {
    ...event,
    id: event.id ?? `act-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: event.at ?? new Date().toISOString()
  } as ActivityEvent
  events.unshift(full)
  await writeAll(events)
  return { events, summary: summarize(events) }
}

export async function clearActivity(): Promise<{
  events: ActivityEvent[]
  summary: ActivitySummary
}> {
  await writeAll([])
  return { events: [], summary: summarize([]) }
}

export async function fileSizeSafe(filePath: string): Promise<number> {
  try {
    return (await stat(filePath)).size
  } catch {
    return 0
  }
}

export async function patchLatestTrash(patch: {
  groupsRemaining: number
  duplicateFilesRemaining: number
  reclaimableBytesRemaining: number
}): Promise<{ events: ActivityEvent[]; summary: ActivitySummary }> {
  const events = await readAll()
  const idx = events.findIndex((e) => e.kind === 'trash')
  if (idx >= 0 && events[idx].kind === 'trash') {
    events[idx] = {
      ...events[idx],
      groupsRemaining: patch.groupsRemaining,
      duplicateFilesRemaining: patch.duplicateFilesRemaining,
      reclaimableBytesRemaining: patch.reclaimableBytesRemaining
    }
    await writeAll(events)
  }
  return { events, summary: summarize(events) }
}
