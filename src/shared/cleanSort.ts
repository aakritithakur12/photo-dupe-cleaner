import type { DuplicateGroup, OrganizePlanItem } from './types'
import { mediaKindFromPath, extensionKey } from './types'

/** Drop organize-plan rows whose source was moved to Recycle Bin. */
export function removeDeletedFromPlan(
  items: OrganizePlanItem[],
  deletedPaths: Iterable<string>
): OrganizePlanItem[] {
  const gone = new Set(
    [...deletedPaths].map((p) => p.replace(/\//g, '\\').toLowerCase())
  )
  return items.filter((item) => {
    const key = item.sourcePath.replace(/\//g, '\\').toLowerCase()
    return !gone.has(key)
  })
}

/** Paths currently marked for Recycle Bin across duplicate groups. */
export function markedDupePaths(groups: DuplicateGroup[]): string[] {
  const paths: string[] = []
  for (const g of groups) {
    for (const m of g.members) {
      if (m.selected) paths.push(m.path)
    }
  }
  return paths
}

/** True when a group mixes photos and videos, or different file types (e.g. .mp4 vs .jpg). */
export function isMixedMediaGroup(group: DuplicateGroup): boolean {
  const kinds = new Set(
    group.members.map((m) => m.mediaKind || mediaKindFromPath(m.path))
  )
  if (kinds.has('image') && kinds.has('video')) return true
  const exts = new Set(group.members.map((m) => extensionKey(m.path)))
  return exts.size > 1
}

/** Remove photo+video / mismatched-extension pairs from the list. */
export function dropMixedMediaGroups(groups: DuplicateGroup[]): DuplicateGroup[] {
  return groups.filter((g) => !isMixedMediaGroup(g))
}

/** Remove deleted members from groups; drop groups that no longer have 2+ files (except broken-*). */
export function pruneGroupsAfterDelete(
  groups: DuplicateGroup[],
  deletedPaths: Iterable<string>
): DuplicateGroup[] {
  const gone = new Set(deletedPaths)
  return groups
    .map((g) => ({
      ...g,
      members: g.members.filter((m) => !gone.has(m.path))
    }))
    .filter((g) => g.members.length > 1 || (g.id.startsWith('broken-') && g.members.length > 0))
}
