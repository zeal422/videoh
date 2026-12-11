import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { planRetention, snapshotDedupeHash, snapshotDedupeKey } from '../retention'

const record = (id: string, savedAt: string, bytes = 10) => ({ id, savedAt, bytes })

describe('planRetention', () => {
  it('keeps the newest records under the count cap', () => {
    const { keep, evict } = planRetention(
      [
        record('old', '2026-01-01T00:00:00.000Z'),
        record('new', '2026-01-03T00:00:00.000Z'),
        record('mid', '2026-01-02T00:00:00.000Z'),
      ],
      2,
      1000,
    )
    expect(keep.map((entry) => entry.id)).toEqual(['new', 'mid'])
    expect(evict.map((entry) => entry.id)).toEqual(['old'])
  })

  it('drops records that would cross the byte budget', () => {
    const { keep, evict } = planRetention(
      [
        record('new', '2026-01-03T00:00:00.000Z', 60),
        record('mid', '2026-01-02T00:00:00.000Z', 60),
        record('old', '2026-01-01T00:00:00.000Z', 10),
      ],
      10,
      70,
    )
    expect(keep.map((entry) => entry.id)).toEqual(['new', 'old'])
    expect(evict.map((entry) => entry.id)).toEqual(['mid'])
  })

  it('evicts one record larger than the whole budget instead of everything else', () => {
    const { keep, evict } = planRetention(
      [
        record('huge', '2026-01-03T00:00:00.000Z', 500),
        record('small', '2026-01-02T00:00:00.000Z', 10),
      ],
      10,
      100,
    )
    expect(keep.map((entry) => entry.id)).toEqual(['small'])
    expect(evict.map((entry) => entry.id)).toEqual(['huge'])
  })

  it('keeps preferred records ahead of newer unpreferred ones', () => {
    const { keep, evict } = planRetention(
      [
        record('unreadable', '2026-01-03T00:00:00.000Z'),
        record('readable', '2026-01-01T00:00:00.000Z'),
      ],
      1,
      1000,
      () => false,
      (entry) => entry.id === 'readable',
    )
    expect(keep.map((entry) => entry.id)).toEqual(['readable'])
    expect(evict.map((entry) => entry.id)).toEqual(['unreadable'])
  })

  it('orders by the parsed instant, not the raw timestamp string', () => {
    // 00:30+02:00 is 22:30Z on the previous day, so the UTC record is newer
    // even though its string sorts first.
    const { keep } = planRetention(
      [record('offset', '2026-01-01T00:30:00+02:00'), record('utc', '2026-01-01T00:00:00.000Z')],
      1,
      1000,
    )
    expect(keep.map((entry) => entry.id)).toEqual(['utc'])
  })

  it('falls back from invalid timestamps and keeps a stable order for ties', () => {
    const valid = '2026-01-01T00:00:00.000Z'
    expect(
      planRetention([record('bad', 'not a date'), record('good', valid)], 1, 1000).keep.map(
        (entry) => entry.id,
      ),
    ).toEqual(['good'])
    expect(
      planRetention([record('bad', 'not a date'), record('good', valid)], 2, 1000).evict.map(
        (entry) => entry.id,
      ),
    ).toEqual([])
    const tied = planRetention([record('a', valid), record('b', valid)], 2, 1000)
    expect(tied.keep.map((entry) => entry.id)).toEqual(['a', 'b'])
    expect(
      planRetention(
        [record('a', valid), record('b', valid)],
        1,
        1000,
        (entry) => entry.id === 'b',
      ).keep.map((entry) => entry.id),
    ).toEqual(['b'])
  })

  it('favors the incoming record when timestamps tie', () => {
    const { keep } = planRetention(
      [
        record('existing', '2026-01-01T00:00:00.000Z'),
        record('incoming', '2026-01-01T00:00:00.000Z'),
      ],
      1,
      1000,
      (entry) => entry.id === 'incoming',
    )
    expect(keep.map((entry) => entry.id)).toEqual(['incoming'])
  })

  it('checks the incoming record before scheduling eviction deletes', () => {
    // A refused write must not delete the existing records first. This is the
    // transaction ordering the effect-preset store already uses.
    for (const file of ['autosave-history-store.ts', 'recent-projects-store.ts']) {
      const source = readFileSync(join(process.cwd(), 'src/lib/editor', file), 'utf8')
      const guard = source.indexOf('if (!keep.some')
      const deletes = source.indexOf('for (const candidate of evict) store.delete')
      expect(guard, file).toBeGreaterThan(-1)
      expect(deletes, file).toBeGreaterThan(-1)
      expect(guard, file).toBeLessThan(deletes)
    }
  })
})

describe('snapshotDedupeKey', () => {
  it('removes only the volatile savedAt field', () => {
    const a = snapshotDedupeKey('{"version":14,"savedAt":"2026-01-01","project":{"id":"p"}}')
    const b = snapshotDedupeKey('{"version":14,"savedAt":"2026-02-02","project":{"id":"p"}}')
    expect(a).toBe(b)
    expect(a).toContain('"version":14')
    expect(a).not.toContain('savedAt')
    expect(snapshotDedupeHash(a!)).toBe(snapshotDedupeHash(b!))
    expect(snapshotDedupeHash('not json')).toBeNull()
  })

  it('returns null for corrupt JSON', () => {
    expect(snapshotDedupeKey('not json')).toBeNull()
    expect(snapshotDedupeKey('[]')).not.toBeNull()
    expect(snapshotDedupeKey('null')).toBeNull()
  })
})

describe('snapshotDoc', () => {
  it('parses a validated snapshot record back into a Doc', async () => {
    const { snapshotDoc } = await import('../autosave-history-store')
    const { createDoc } = await import('../factories')
    const { serializeDoc } = await import('../serialization')
    const doc = createDoc()
    doc.project.documentId = 'doc-known'
    const json = JSON.stringify(serializeDoc(doc))
    const record = {
      id: 's1',
      projectId: doc.project.id,
      projectEpoch: 0,
      name: 'Snapshot',
      savedAt: new Date().toISOString(),
      reason: 'snapshot' as const,
      version: 14,
      json,
      bytes: json.length,
    }
    const restored = snapshotDoc(record)
    expect(restored.project.id).toBe(doc.project.id)
    expect(restored.project.documentId).toBe('doc-known')
  })

  it('refuses a corrupt snapshot payload', async () => {
    const { snapshotDoc } = await import('../autosave-history-store')
    const record = {
      id: 's1',
      projectId: 'p1',
      projectEpoch: 0,
      name: 'Snapshot',
      savedAt: new Date().toISOString(),
      reason: 'snapshot' as const,
      version: 14,
      json: 'not json',
      bytes: 8,
    }
    expect(() => snapshotDoc(record)).toThrow()
  })
})
