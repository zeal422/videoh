import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  clearSnapshots,
  clearUnreadableSnapshots,
  listSnapshotMediaHashes,
  listSnapshots,
  readSnapshot,
  recordSnapshot,
} from '../autosave-history-store'
import { isMediaActivityActive } from '../media/persist'
import { collectMediaHashes } from '../media-cleanup-plan'
import { serializeDoc } from '../serialization'
import { snapshotDedupeHash } from '../retention'
import { AUTOSAVE_HISTORY_LIMIT } from '../constants'
import { createDoc, createMediaAsset } from '../factories'

/**
 * Version-history store (0.37.0): cleanup references are derived from the
 * payload, corrupted rows block the scan, and checkpoint writes keep only
 * retention summaries plus the payloads needed for deduplication.
 */

type Row = Record<string, unknown>

let rows: Row[]

function installDatabase(values: Row[]): void {
  rows = values
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    transaction: () => {
      const transaction = {
        objectStore: () => ({
          index: () => ({
            getAll: (projectId: string) => {
              const request: {
                result: unknown[]
                onsuccess: (() => void) | null
                onerror: (() => void) | null
              } = {
                result: rows.filter((row) => row.projectId === projectId),
                onsuccess: null,
                onerror: null,
              }
              queueMicrotask(() => {
                request.onsuccess?.()
                queueMicrotask(() => transaction.oncomplete?.())
              })
              return request
            },
            openCursor: (projectId: string) => {
              const values = rows
                .filter((row) => row.projectId === projectId)
                .map((row) => structuredClone(row))
              const request: {
                result: { value: unknown; continue: () => void; delete: () => void } | null
                onsuccess: (() => void) | null
                onerror: (() => void) | null
              } = { result: null, onsuccess: null, onerror: null }
              let index = 0
              const step = () => {
                if (index >= values.length) {
                  request.result = null
                  queueMicrotask(() => {
                    request.onsuccess?.()
                    queueMicrotask(() => transaction.oncomplete?.())
                  })
                  return
                }
                const value = values[index++]!
                request.result = {
                  value,
                  continue: () => queueMicrotask(step),
                  delete: () => {
                    const id = (value as Row).id
                    rows = rows.filter((row) => row.id !== id)
                  },
                }
                queueMicrotask(() => request.onsuccess?.())
              }
              step()
              return request
            },
          }),
          get: (id: string | number) => {
            const request: {
              result: Row | undefined
              onsuccess: (() => void) | null
              onerror: (() => void) | null
            } = {
              result: rows.find((row) => row.id === id),
              onsuccess: null,
              onerror: null,
            }
            queueMicrotask(() => {
              request.onsuccess?.()
              queueMicrotask(() => transaction.oncomplete?.())
            })
            return request
          },
          delete: (id: string | number) => {
            rows = rows.filter((row) => row.id !== id)
          },
          put: (value: Row) => {
            rows = [...rows.filter((row) => row.id !== value.id), structuredClone(value)]
          },
        }),
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
      }
      return transaction
    },
    close: () => undefined,
  }
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request = {
        result: database,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      }
      queueMicrotask(() => request.onsuccess?.())
      return request
    },
  })
}

function snapshotRow(doc: ReturnType<typeof createDoc>, overrides: Row = {}): Row {
  const json = JSON.stringify(serializeDoc(doc))
  return {
    id: 'snap-1',
    projectId: doc.project.id,
    projectEpoch: 0,
    name: 'Snapshot',
    savedAt: '2026-01-01T00:00:00.000Z',
    reason: 'snapshot',
    version: 14,
    json,
    bytes: json.length,
    documentId: doc.project.documentId ?? doc.project.id,
    mediaHashes: collectMediaHashes(doc),
    ...overrides,
  }
}

const HASH = 'a'.repeat(64)

function mediaDoc() {
  const doc = createDoc()
  doc.media = [createMediaAsset({ kind: 'video', name: 'a.mp4', url: 'blob:a', contentHash: HASH })]
  return doc
}

beforeEach(() => {
  rows = []
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('listSnapshotMediaHashes', () => {
  it('blocks cleanup when a stored-hash row has a corrupt payload', async () => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc, { json: 'not a serialized project' })])
    await expect(listSnapshotMediaHashes(doc.project.id)).rejects.toThrow()
  })

  it('derives the complete set when a stored hash list is empty', async () => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc, { mediaHashes: [] })])
    await expect(listSnapshotMediaHashes(doc.project.id)).resolves.toEqual([HASH])
  })

  it('blocks cleanup when a row names another project', async () => {
    const payload = mediaDoc()
    payload.project.id = 'other-project'
    installDatabase([snapshotRow(payload, { projectId: 'row-project' })])
    await expect(listSnapshotMediaHashes('row-project')).rejects.toThrow()
  })

  it('blocks cleanup when a row names another document', async () => {
    const payload = mediaDoc()
    installDatabase([snapshotRow(payload, { documentId: 'other-document' })])
    await expect(listSnapshotMediaHashes(payload.project.id)).rejects.toThrow()
  })

  it('includes snapshots from every document of the same project', async () => {
    const doc = mediaDoc()
    const otherHash = 'b'.repeat(64)
    const otherDoc = createDoc()
    otherDoc.project.id = doc.project.id
    otherDoc.project.documentId = 'another-document'
    otherDoc.media = [
      createMediaAsset({ kind: 'video', name: 'b.mp4', url: 'blob:b', contentHash: otherHash }),
    ]
    installDatabase([snapshotRow(doc), snapshotRow(otherDoc, { id: 'snap-other-document' })])
    await expect(listSnapshotMediaHashes(doc.project.id)).resolves.toEqual(
      expect.arrayContaining([HASH, otherHash]),
    )
  })

  it('parses a legacy row that has no stored hashes', async () => {
    const doc = mediaDoc()
    const row = snapshotRow(doc)
    delete row.mediaHashes
    installDatabase([row])
    await expect(listSnapshotMediaHashes(doc.project.id)).resolves.toEqual([HASH])
  })

  it('throws when a legacy row payload cannot parse', async () => {
    const doc = createDoc()
    const row = snapshotRow(doc, { json: 'not json' })
    delete row.mediaHashes
    installDatabase([row])
    await expect(listSnapshotMediaHashes(doc.project.id)).rejects.toThrow()
  })

  it.each([
    ['a non-array value', 'not an array'],
    ['a non-string entry', [42]],
    ['an upper-case hash', ['A'.repeat(64)]],
    ['a short hash', ['a'.repeat(63)]],
  ])('derives the payload set for %s', async (_label, value) => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc, { mediaHashes: value })])
    const listed = await listSnapshots(doc.project.id)
    expect(listed).toHaveLength(1)
    expect(listed[0]).not.toHaveProperty('mediaHashes')
    await expect(listSnapshotMediaHashes(doc.project.id)).resolves.toEqual([HASH])
  })
})

describe('snapshot identity', () => {
  it('skips a row whose payload names another project', async () => {
    const payload = mediaDoc()
    payload.project.id = 'other-project'
    installDatabase([snapshotRow(payload, { id: 'wrong-project', projectId: 'row-project' })])
    await expect(listSnapshots('row-project')).resolves.toEqual([])
    await expect(readSnapshot('wrong-project')).resolves.toBeNull()
  })
})

describe('clearUnreadableSnapshots', () => {
  it('removes only unreadable rows and keeps readable other-document rows', async () => {
    const doc = mediaDoc()
    const other = mediaDoc()
    other.project.id = doc.project.id
    other.project.documentId = 'other-document'
    const forged = mediaDoc()
    forged.project.id = 'other-project'
    installDatabase([
      snapshotRow(doc, { id: 'good' }),
      snapshotRow(other, { id: 'other-document-row' }),
      snapshotRow(forged, { id: 'mismatch', projectId: doc.project.id }),
      snapshotRow(doc, { id: 'bad', json: 'not json', mediaHashes: [] }),
    ])
    await expect(clearUnreadableSnapshots(doc.project.id)).resolves.toBe(2)
    expect(rows.map((row) => row.id).sort()).toEqual(['good', 'other-document-row'])
  })
})

describe('clearSnapshots', () => {
  it('removes a corrupt matching row by key and preserves another document', async () => {
    const doc = createDoc()
    const documentId = doc.project.documentId ?? doc.project.id
    installDatabase([
      snapshotRow(doc, { id: 'corrupt', json: 'not json', mediaHashes: 'not an array' }),
      snapshotRow(doc, { id: 'other', documentId: 'another-document' }),
    ])
    await clearSnapshots(doc.project.id, documentId)
    expect(rows.map((row) => row.id)).toEqual(['other'])
  })

  it('removes a corrupt matching row whose primary key is numeric', async () => {
    const doc = createDoc()
    const documentId = doc.project.documentId ?? doc.project.id
    installDatabase([
      snapshotRow(doc, { id: 42, json: 'not json', mediaHashes: 'not an array' }),
      snapshotRow(doc, { id: 'other', documentId: 'another-document' }),
    ])
    await clearSnapshots(doc.project.id, documentId)
    expect(rows.map((row) => row.id)).toEqual(['other'])
  })
})

describe('snapshot retention metadata', () => {
  it('derives bytes from the payload instead of an understated stored value', async () => {
    const doc = mediaDoc()
    const row = snapshotRow(doc, { bytes: 0 })
    installDatabase([row])
    const listed = await listSnapshots(doc.project.id)
    expect(listed[0]?.bytes).toBe(new TextEncoder().encode(String(row.json)).length)
  })

  it('walks the project index instead of materializing every payload', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/lib/editor/autosave-history-store.ts'),
      'utf8',
    )
    const start = source.indexOf('async function recordSnapshotLocked')
    const end = source.indexOf('/** Snapshots for one project', start)
    const body = source.slice(start, end)
    expect(body).toMatch(/openCursor/)
    expect(body).not.toMatch(/\.getAll\(/)
  })
})

describe('recordSnapshot', () => {
  it('reuses a readable row whose payload matches the dedupe key', async () => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc, { id: 'existing' })])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(id).toBe('existing')
    expect(rows).toHaveLength(1)
  })

  it('does not reuse a row whose cached key no longer matches its payload', async () => {
    const doc = mediaDoc()
    const other = structuredClone(doc)
    other.project.name = 'Other payload'
    const staleKey = snapshotDedupeHash(JSON.stringify(serializeDoc(doc)))!
    installDatabase([snapshotRow(other, { id: 'stale', dedupeKey: staleKey })])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(id).not.toBe('stale')
    expect(rows.some((row) => row.id === 'stale')).toBe(true)
  })

  it('keeps existing rows when the incoming record is evicted', async () => {
    const base = createDoc()
    const seeded = Array.from({ length: AUTOSAVE_HISTORY_LIMIT }, (_, index) => {
      const doc = createDoc()
      doc.project.id = base.project.id
      doc.project.documentId = `doc-${index}`
      return snapshotRow(doc, {
        id: `row-${index}`,
        savedAt: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
      })
    })
    installDatabase(seeded)
    const incoming = createDoc()
    incoming.project.id = base.project.id
    incoming.project.documentId = 'incoming-doc'
    const id = await recordSnapshot({
      doc: incoming,
      projectEpoch: 0,
      reason: 'snapshot',
      savedAt: '2020-01-01T00:00:00.000Z',
    })
    expect(id).toBeNull()
    expect(rows.filter((row) => String(row.id).startsWith('row-'))).toHaveLength(
      AUTOSAVE_HISTORY_LIMIT,
    )
  })

  it('holds media activity from capture through the record write', async () => {
    const doc = createDoc()
    installDatabase([])
    const pending = recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(isMediaActivityActive()).toBe(true)
    await pending
    expect(isMediaActivityActive()).toBe(false)
  })
})
