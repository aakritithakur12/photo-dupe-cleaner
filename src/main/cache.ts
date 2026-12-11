import { appendFile, mkdir, readFile, rename, writeFile } from 'fs/promises'
import path from 'path'
import type { CacheEntry } from '../shared/types'

/**
 * Fingerprint cache that avoids rewriting a multi‑MB JSON blob every few hundred files
 * (that was making each successive scan feel slower).
 *
 * - Hot path: append dirty entries to a journal (ndjson)
 * - Periodic / final: compact into fingerprint-cache.json
 */
export class FingerprintCache {
  private map = new Map<string, CacheEntry>()
  private byHash = new Map<string, Set<string>>()
  private dirtyEntries: CacheEntry[] = []
  private filePath: string
  private journalPath: string
  private savesSinceCompact = 0

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, 'fingerprint-cache.json')
    this.journalPath = path.join(userDataPath, 'fingerprint-cache.journal.ndjson')
  }

  private indexHash(entry: CacheEntry): void {
    if (!entry.sha256) return
    let set = this.byHash.get(entry.sha256)
    if (!set) {
      set = new Set()
      this.byHash.set(entry.sha256, set)
    }
    set.add(entry.path)
  }

  private unindexHash(entry: CacheEntry): void {
    if (!entry.sha256) return
    const set = this.byHash.get(entry.sha256)
    if (!set) return
    set.delete(entry.path)
    if (!set.size) this.byHash.delete(entry.sha256)
  }

  async load(onProgress?: (message: string) => void): Promise<void> {
    this.map.clear()
    this.byHash.clear()
    this.dirtyEntries = []
    onProgress?.('Loading fingerprint cache…')
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const data = JSON.parse(raw) as CacheEntry[]
      for (const entry of data) {
        this.map.set(entry.path, entry)
        this.indexHash(entry)
      }
      onProgress?.(`Loaded ${this.map.size.toLocaleString()} fingerprints…`)
    } catch {
      /* no main cache yet */
    }
    try {
      const journal = await readFile(this.journalPath, 'utf8')
      if (!journal.trim()) return
      const lines = journal.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line.trim()) continue
        try {
          const entry = JSON.parse(line) as CacheEntry
          const prev = this.map.get(entry.path)
          if (prev) this.unindexHash(prev)
          this.map.set(entry.path, entry)
          this.indexHash(entry)
        } catch {
          /* skip bad line */
        }
        if (i > 0 && i % 8000 === 0) {
          onProgress?.(
            `Replaying cache journal ${i.toLocaleString()} / ${lines.length.toLocaleString()}…`
          )
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
      }
      onProgress?.(`Fingerprint cache ready (${this.map.size.toLocaleString()} files)…`)
    } catch {
      /* no journal */
    }
  }

  get(filePath: string, size: number, mtimeMs: number): CacheEntry | undefined {
    const entry = this.map.get(filePath)
    if (!entry) return undefined
    if (entry.size !== size || entry.mtimeMs !== mtimeMs) return undefined
    if (size > 0 && entry.width === 0 && entry.height === 0) return undefined
    // HEIC/BMP looked at before those could be decoded: look again once
    if (!entry.phash && (entry.decoderV ?? 1) < 2 && /\.(heic|heif|hif|bmp)$/i.test(filePath)) {
      return undefined
    }
    return entry
  }

  /** Any cached entry for this path (even if size/mtime drifted). */
  peek(filePath: string): CacheEntry | undefined {
    return this.map.get(filePath)
  }

  /** Other known paths that share this exact hash (scan history). */
  pathsForHash(sha256: string): string[] {
    if (!sha256) return []
    return [...(this.byHash.get(sha256) ?? [])]
  }

  set(entry: CacheEntry): void {
    const prev = this.map.get(entry.path)
    if (prev) this.unindexHash(prev)
    this.map.set(entry.path, entry)
    this.indexHash(entry)
    this.dirtyEntries.push(entry)
  }

  /** Remap cache after a move, or register a copy at a new path. */
  rememberCopyOrMove(fromPath: string, toPath: string, toSize: number, toMtimeMs: number): void {
    const src = this.map.get(fromPath)
    if (!src?.sha256) return
    this.set({
      ...src,
      path: toPath,
      size: toSize,
      mtimeMs: toMtimeMs
    })
  }

  get size(): number {
    return this.map.size
  }

  /** Cheap append of new fingerprints - O(dirty), not O(entire cache). */
  async saveIncremental(): Promise<void> {
    if (!this.dirtyEntries.length) return
    await mkdir(path.dirname(this.journalPath), { recursive: true })
    const chunk = this.dirtyEntries.map((e) => JSON.stringify(e)).join('\n') + '\n'
    this.dirtyEntries = []
    await appendFile(this.journalPath, chunk, 'utf8')
    this.savesSinceCompact++
    // Compact occasionally so journals don't grow forever
    if (this.savesSinceCompact >= 8 || this.map.size > 80000) {
      await this.compact()
    }
  }

  /** Full rewrite - call at end of scan. */
  async compact(): Promise<void> {
    if (this.dirtyEntries.length) {
      await this.saveIncremental()
    }
    await mkdir(path.dirname(this.filePath), { recursive: true })
    const values = [...this.map.values()]
    const capped = values.length > 250000 ? values.slice(-250000) : values
    const tmp = `${this.filePath}.tmp`
    await writeFile(tmp, JSON.stringify(capped))
    await rename(tmp, this.filePath)
    try {
      await writeFile(this.journalPath, '')
    } catch {
      /* ignore */
    }
    this.savesSinceCompact = 0
  }

  /** @deprecated use saveIncremental / compact */
  async save(): Promise<void> {
    await this.saveIncremental()
  }
}
