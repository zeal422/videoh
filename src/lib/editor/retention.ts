/**
 * Persistence retention (0.37.0): the pure half of the snapshot and recent
 * project budgets, shared so the two stores cannot drift on eviction order.
 */

export interface RetainableRecord {
  bytes: number
  savedAt: string
}

/**
 * Newest-first retention within both a count and a byte budget. Records that
 * do not fit are returned as evictions; the input order is irrelevant. Times
 * are compared as parsed instants, not raw strings, so an offset-bearing ISO
 * value cannot sort ahead of a later UTC one. `preferred` records keep their
 * slots ahead of the rest, which lets a caller evict unreadable rows before
 * readable ones while both budgets still apply. Ties put the incoming record
 * first when the caller marks it, so a same-millisecond save is not evicted
 * in favor of the record it replaces.
 */
export function planRetention<T extends RetainableRecord>(
  records: readonly T[],
  limit: number,
  maxBytes: number,
  incoming: (record: T) => boolean = () => false,
  preferred: (record: T) => boolean = () => true,
): { keep: T[]; evict: T[] } {
  const sorted = [...records].sort((a, b) => {
    const ap = preferred(a)
    const bp = preferred(b)
    if (ap !== bp) return ap ? -1 : 1
    const at = Date.parse(a.savedAt)
    const bt = Date.parse(b.savedAt)
    if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at
    if (Number.isFinite(at) !== Number.isFinite(bt)) return Number.isFinite(at) ? -1 : 1
    const ai = incoming(a)
    const bi = incoming(b)
    if (ai !== bi) return ai ? -1 : 1
    return b.savedAt.localeCompare(a.savedAt)
  })
  const keep: T[] = []
  const evict: T[] = []
  let total = 0
  for (const record of sorted) {
    if (keep.length >= limit || total + record.bytes > maxBytes) {
      evict.push(record)
      continue
    }
    total += record.bytes
    keep.push(record)
  }
  return { keep, evict }
}

/** Two FNV-1a 32-bit lanes, hex, for a stable text identity. */
export function stableTextHash(value: string): string {
  const lane = (seed: number) => {
    let hash = seed
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return hash.toString(16).padStart(8, '0')
  }
  return lane(0x811c9dc5) + lane(0x050c5d1f)
}

/**
 * The stable snapshot dedupe key: serialized JSON with the volatile `savedAt`
 * removed. Null means the record is not parseable as an object.
 */
export function snapshotDedupeKey(json: string): string | null {
  try {
    const parsed = JSON.parse(json) as unknown
    if (typeof parsed !== 'object' || parsed === null) return null
    delete (parsed as Record<string, unknown>).savedAt
    return JSON.stringify(parsed)
  } catch {
    return null
  }
}

/** A compact stable hash of the dedupe key, stored beside a snapshot record. */
export function snapshotDedupeHash(json: string): string | null {
  const canonical = snapshotDedupeKey(json)
  return canonical === null ? null : stableTextHash(canonical)
}
