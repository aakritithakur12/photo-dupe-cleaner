/** Process-wide UI gate so Tidy up + Duplicates never start overlapping scans. */
let locked = false

export function tryAcquireScan(): boolean {
  if (locked) return false
  locked = true
  return true
}

export function releaseScan(): void {
  locked = false
}

export function isScanLocked(): boolean {
  return locked
}
