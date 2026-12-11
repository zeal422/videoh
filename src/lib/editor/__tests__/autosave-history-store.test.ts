import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  clearSnapshots,
  clearUnreadableSnapshots,
  deleteSnapshot,
  listSnapshotMediaHashes,
  listSnapshots,
  readSnapshot,
  recordSnapshot,
} from '../autosave-history-store'
import { isMediaActivityActive } from '../media/persist'
import { collectMediaHashes } from '../media-cleanup-plan'
import { serializeDoc, parseSerializedDoc, SERIALIZATION_VERSION } from '../serialization'
import { snapshotDedupeHash, stableTextHash } from '../retention'
import { AUTOSAVE_HISTORY_LIMIT } from '../constants'
import { createDoc, createMediaAsset } from '../factories'

const parseSerializedDocSpy = vi.hoisted(() => vi.fn())
vi.mock('../serialization', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../serialization')>()
  parseSerializedDocSpy.mockImplementation(actual.parseSerializedDoc)
  return { ...actual, parseSerializedDoc: parseSerializedDocSpy }
})

/**
 * Version-history store (0.37.0): cleanup references are derived from the
 * payload, corrupted rows block the scan, and checkpoint writes keep only
 * retention summaries plus the payloads needed for deduplication.
 */

type Row = Record<string, unknown>

let rows: Row[]
let openFailure: { error?: Error } | null = null
let needsUpgrade = false
let storeExistsOnUpgrade = false
let requestFailure: { kind: 'getAll' | 'get' | 'cursor'; error?: Error } | null = null
let transactionFailure: { kind: 'transaction' | 'abort'; error?: Error } | null = null
let cursorRows: unknown[] | null = null
let ignoreIndexFilter = false
let deleteFailure: 'error' | 'string' | null = null
let putFailure: 'error' | 'string' | null = null
let createStoreCalls = 0
let createIndexCalls = 0
let rawGet: { id: string; value: unknown } | null = null

function installDatabase(values: Row[]): void {
  rows = values
  createStoreCalls = 0
  createIndexCalls = 0
  const created = new Set<string>()
  const indexes = new Set<string>()
  if (!needsUpgrade || storeExistsOnUpgrade) {
    created.add('snapshots')
    indexes.add('projectId')
    indexes.add('projectEpoch')
  }
  const database = {
    objectStoreNames: { contains: (name: string) => created.has(name) },
    createObjectStore: (name: string) => {
      createStoreCalls += 1
      created.add(name)
      return {
        createIndex: (indexName: string) => {
          createIndexCalls += 1
          indexes.add(indexName)
        },
      }
    },
    transaction: () => {
      const transaction = {
        error: undefined as Error | undefined,
        objectStore: (name: string) => {
          if (!created.has(name)) throw new Error(`missing object store ${name}`)
          return store
        },
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
      }
      let finished = false
      // IndexedDB writes are visible only when the transaction commits. Stage
      // them so an aborted transaction leaves the store exactly as it was.
      const pending: Array<{ kind: 'put'; value: Row } | { kind: 'delete'; id: unknown }> = []
      const applyPending = () => {
        for (const operation of pending) {
          if (operation.kind === 'put') {
            rows = [
              ...rows.filter((row) => row?.id !== operation.value.id),
              structuredClone(operation.value),
            ]
          } else {
            rows = rows.filter((row) => row?.id !== operation.id)
          }
        }
        pending.length = 0
      }
      const finish = () => {
        if (finished) return
        finished = true
        const failure = transactionFailure
        transactionFailure = null
        if (failure) {
          pending.length = 0
          transaction.error = failure.error
          queueMicrotask(() =>
            failure.kind === 'abort' ? transaction.onabort?.() : transaction.onerror?.(),
          )
          return
        }
        queueMicrotask(() => {
          applyPending()
          transaction.oncomplete?.()
        })
      }
      const failRequest = (request: { error?: Error; onerror: (() => void) | null }) => {
        const failure = requestFailure!
        requestFailure = null
        request.error = failure.error
        queueMicrotask(() => {
          request.onerror?.()
          transaction.error = failure.error
          queueMicrotask(() => transaction.onerror?.())
        })
      }
      const getAll = (projectId: string) => {
        const request: {
          result: unknown[]
          error?: Error
          onsuccess: (() => void) | null
          onerror: (() => void) | null
        } = {
          result: ignoreIndexFilter
            ? rows.map((row) => structuredClone(row))
            : rows.filter((row) => row?.projectId === projectId).map((row) => structuredClone(row)),
          onsuccess: null,
          onerror: null,
        }
        queueMicrotask(() => {
          if (requestFailure?.kind === 'getAll') {
            failRequest(request)
            return
          }
          request.onsuccess?.()
          finish()
        })
        return request
      }
      const openCursor = (projectId: string) => {
        const request: {
          result: { value: unknown; continue: () => void; delete: () => void } | null
          error?: Error
          onsuccess: (() => void) | null
          onerror: (() => void) | null
        } = { result: null, onsuccess: null, onerror: null }
        if (requestFailure?.kind === 'cursor') {
          failRequest(request)
          return request
        }
        const values =
          cursorRows ??
          (ignoreIndexFilter ? rows : rows.filter((row) => row?.projectId === projectId)).map(
            (row) => structuredClone(row),
          )
        cursorRows = null
        let index = 0
        const step = () => {
          if (index >= values.length) {
            request.result = null
            queueMicrotask(() => {
              request.onsuccess?.()
              finish()
            })
            return
          }
          const value = values[index++]!
          let continued = false
          request.result = {
            value,
            continue: () => {
              continued = true
              queueMicrotask(step)
            },
            delete: () => {
              if (deleteFailure === 'error') throw new Error('boom')
              if (deleteFailure === 'string') throw 'boom'
              const id = (value as Row | null)?.id
              pending.push({ kind: 'delete', id })
            },
          }
          queueMicrotask(() => {
            request.onsuccess?.()
            if (!continued) finish()
          })
        }
        step()
        return request
      }
      const store = {
        index: (name: string) => {
          if (!indexes.has(name)) throw new Error(`missing index ${name}`)
          return { getAll, openCursor }
        },
        get: (id: string | number) => {
          const request: {
            result: unknown
            error?: Error
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          } = {
            result: rawGet?.id === id ? rawGet.value : rows.find((row) => row?.id === id),
            onsuccess: null,
            onerror: null,
          }
          queueMicrotask(() => {
            if (requestFailure?.kind === 'get') {
              failRequest(request)
              return
            }
            request.onsuccess?.()
            finish()
          })
          return request
        },
        delete: (id: string | number) => {
          if (deleteFailure === 'error') throw new Error('boom')
          if (deleteFailure === 'string') throw 'boom'
          pending.push({ kind: 'delete', id })
          queueMicrotask(finish)
        },
        put: (value: Row) => {
          if (putFailure === 'error') throw new Error('boom')
          if (putFailure === 'string') throw 'boom'
          pending.push({ kind: 'put', value: structuredClone(value) })
          queueMicrotask(finish)
        },
      }
      return transaction
    },
    close: () => undefined,
  }
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request = {
        result: database,
        error: undefined as Error | undefined,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      }
      queueMicrotask(() => {
        const failure = openFailure
        openFailure = null
        if (failure) {
          request.error = failure.error
          request.onerror?.()
          return
        }
        if (needsUpgrade) {
          needsUpgrade = false
          request.onupgradeneeded?.()
        }
        request.onsuccess?.()
      })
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
  openFailure = null
  needsUpgrade = false
  storeExistsOnUpgrade = false
  requestFailure = null
  transactionFailure = null
  cursorRows = null
  ignoreIndexFilter = false
  deleteFailure = null
  putFailure = null
  createStoreCalls = 0
  createIndexCalls = 0
  rawGet = null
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
    expect(listed[0]).not.toHaveProperty('json')
    await expect(listSnapshotMediaHashes(doc.project.id)).resolves.toEqual([HASH])
  })
})

describe('snapshot identity', () => {
  it('lists a row whose payload names another project and refuses it on restore', async () => {
    const payload = mediaDoc()
    payload.project.id = 'other-project'
    installDatabase([snapshotRow(payload, { id: 'wrong-project', projectId: 'row-project' })])
    const listed = await listSnapshots('row-project')
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: 'wrong-project', projectId: 'row-project' })
    expect('json' in (listed[0] ?? {})).toBe(false)
    await expect(readSnapshot('wrong-project')).resolves.toBeNull()
  })

  it('refuses a legacy row whose explicit payload document id differs from the project', async () => {
    const payload = mediaDoc()
    payload.project.documentId = 'other-document'
    const row = snapshotRow(payload)
    delete row.documentId
    installDatabase([row])
    await expect(readSnapshot('snap-1')).resolves.toBeNull()
    await expect(listSnapshotMediaHashes(payload.project.id)).rejects.toThrow('identity')
  })

  it('refuses a row whose payload names another document in the same project', async () => {
    const payload = mediaDoc()
    payload.project.documentId = 'doc-b'
    installDatabase([snapshotRow(payload, { documentId: 'doc-a' })])
    await expect(readSnapshot('snap-1')).resolves.toBeNull()
    await expect(listSnapshotMediaHashes(payload.project.id)).rejects.toThrow('identity')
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
  it('shows the stored byte count on the list and derives it on read', async () => {
    const doc = mediaDoc()
    const row = snapshotRow(doc, { bytes: 0 })
    installDatabase([row])
    const listed = await listSnapshots(doc.project.id)
    expect(listed[0]?.bytes).toBe(0)
    const stored = await readSnapshot('snap-1')
    expect(stored?.bytes).toBe(new TextEncoder().encode(String(row.json)).length)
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

describe('snapshot listing', () => {
  it('lists a future-version row and refuses it on restore', async () => {
    const doc = mediaDoc()
    const json = JSON.stringify({ ...serializeDoc(doc), version: SERIALIZATION_VERSION + 1 })
    installDatabase([snapshotRow(doc, { id: 'future', json, bytes: 1 })])
    const listed = await listSnapshots(doc.project.id)
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: 'future', bytes: 1 })
    expect('json' in (listed[0] ?? {})).toBe(false)
    await expect(readSnapshot('future')).resolves.toBeNull()
  })

  it('does not parse payloads while listing', async () => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc)])
    await expect(listSnapshots(doc.project.id)).resolves.toHaveLength(1)
    expect(parseSerializedDocSpy).not.toHaveBeenCalled()
  })

  it('lists every metadata-valid row beyond the write caps without parsing payloads', async () => {
    const base = createDoc()
    const seeded = Array.from({ length: 25 }, (_, index) => {
      const doc = createDoc()
      doc.project.id = base.project.id
      doc.project.documentId = `doc-${index}`
      return snapshotRow(doc, {
        id: `row-${index}`,
        savedAt: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
      })
    })
    installDatabase(seeded)
    const listed = await listSnapshots(base.project.id)
    expect(listed).toHaveLength(25)
    expect(parseSerializedDocSpy).not.toHaveBeenCalled()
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

describe('autosave store boundaries', () => {
  const invalidRows: Array<[string, Row]> = [
    ['a blank id', { id: '' }],
    ['a non-string projectId', { projectId: 42 }],
    ['a blank projectId', { projectId: '' }],
    ['a non-string documentId', { documentId: 42 }],
    ['a non-integer projectEpoch', { projectEpoch: 1.5 }],
    ['a non-string name', { name: 42 }],
    ['an unparseable savedAt', { savedAt: 'bad' }],
    ['an unknown reason', { reason: 'bogus' }],
    ['a non-integer version', { version: 1.5 }],
    ['a non-string json', { json: 42 }],
    ['a blank json', { json: '   ' }],
    ['a malformed dedupeKey', { dedupeKey: 'bad' }],
  ]

  it.each(invalidRows)('refuses a row with %s on read', async (_label, override) => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc, override)])
    // The blank-id fixture is stored under the blank key; request that key so
    // the parser, not a missing-row lookup, refuses it.
    const key = override.id === '' ? '' : 'snap-1'
    await expect(readSnapshot(key)).resolves.toBeNull()
  })

  it.each(invalidRows)('skips a row with %s while listing', async (_label, override) => {
    const doc = mediaDoc()
    ignoreIndexFilter = true
    installDatabase([snapshotRow(doc, override)])
    await expect(listSnapshots(doc.project.id)).resolves.toEqual([])
  })

  it.each([
    ['null', null],
    ['an empty array', []],
    ['a string', 'not a row'],
    ['a number', 42],
  ] as const)('refuses a %s row on read', async (_label, row) => {
    rawGet = { id: 'snap-1', value: row }
    installDatabase([])
    await expect(readSnapshot('snap-1')).resolves.toBeNull()
  })

  it('returns null for a genuinely missing row', async () => {
    installDatabase([])
    await expect(readSnapshot('snap-1')).resolves.toBeNull()
  })

  it('filters by document identity and breaks a same-instant sort tie', async () => {
    const doc = mediaDoc()
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    const other = mediaDoc()
    other.project.id = projectId
    other.project.documentId = 'other-document'
    installDatabase([
      snapshotRow(doc, { id: 'this-document' }),
      snapshotRow(other, { id: 'other-document' }),
    ])
    await expect(listSnapshots(projectId, documentId)).resolves.toHaveLength(1)

    const first = mediaDoc()
    const second = mediaDoc()
    first.project.id = projectId
    second.project.id = projectId
    installDatabase([
      snapshotRow(second, { id: 'second', savedAt: '2026-01-01T00:00:00.000Z' }),
      snapshotRow(first, { id: 'first', savedAt: '2026-01-01T00:00:00Z' }),
    ])
    const listed = await listSnapshots(projectId)
    expect(listed.map((record) => record.id)).toEqual(['first', 'second'])
  })

  it('skips a row whose project id disagrees with the index', async () => {
    const doc = mediaDoc()
    ignoreIndexFilter = true
    installDatabase([snapshotRow(doc, { id: 'foreign', projectId: 'other' })])
    await expect(listSnapshots(doc.project.id)).resolves.toEqual([])
  })

  it.each([
    ['null', null],
    ['an empty array', []],
    ['a string', 'not a row'],
  ] as const)('throws on a %s row in the cleanup scan', async (_label, row) => {
    const doc = mediaDoc()
    ignoreIndexFilter = true
    installDatabase([row as unknown as Row])
    await expect(listSnapshotMediaHashes(doc.project.id)).rejects.toThrow('unreadable')
  })

  it('skips a row for another project in the cleanup scan', async () => {
    const doc = mediaDoc()
    ignoreIndexFilter = true
    installDatabase([snapshotRow(doc, { projectId: 'other' })])
    await expect(listSnapshotMediaHashes(doc.project.id)).resolves.toEqual([])
  })

  it('throws when a cleanup row fails its shape check', async () => {
    const doc = mediaDoc()
    ignoreIndexFilter = true
    installDatabase([snapshotRow(doc, { name: 42 })])
    await expect(listSnapshotMediaHashes(doc.project.id)).rejects.toThrow('unreadable')
  })

  it.each(['error', 'string'] as const)(
    'treats a %s thrown by a row as unreadable',
    async (kind) => {
      const doc = mediaDoc()
      const row = snapshotRow(doc)
      cursorRows = [
        new Proxy(row, {
          get(target, property) {
            if (property === 'json') {
              if (kind === 'error') throw new Error('boom')
              throw 'boom'
            }
            return target[property as keyof Row]
          },
        }),
      ]
      installDatabase([row])
      await expect(clearUnreadableSnapshots(doc.project.id)).resolves.toBe(1)
      expect(rows).toHaveLength(0)
    },
  )

  it('uses an explicit name, the doc name, then the Snapshot fallback', async () => {
    const named = mediaDoc()
    installDatabase([])
    const explicit = await recordSnapshot({
      doc: named,
      projectEpoch: 0,
      name: 'Named',
      reason: 'snapshot',
    })
    expect(rows.find((row) => row.id === explicit)?.name).toBe('Named')

    const unnamed = mediaDoc()
    unnamed.project.name = ''
    installDatabase([])
    const fallback = await recordSnapshot({ doc: unnamed, projectEpoch: 0, reason: 'snapshot' })
    expect(rows.find((row) => row.id === fallback)?.name).toBe('Snapshot')

    installDatabase([])
    const blank = await recordSnapshot({
      doc: named,
      projectEpoch: 0,
      name: '   ',
      reason: 'snapshot',
    })
    expect(rows.find((row) => row.id === blank)?.name).toBe('Snapshot')
  })

  it('stores the project id when the document has no durable id', async () => {
    const doc = mediaDoc()
    delete doc.project.documentId
    installDatabase([])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(rows.find((row) => row.id === id)?.documentId).toBe(doc.project.id)
  })

  it('reads a legacy payload without a document id', async () => {
    const doc = mediaDoc()
    doc.project.documentId = undefined
    const row = snapshotRow(doc)
    delete row.documentId
    installDatabase([row])
    await expect(readSnapshot('snap-1')).resolves.not.toBeNull()
  })

  it('reads a legacy payload from a row that stored the project id as its document', async () => {
    const doc = mediaDoc()
    delete doc.project.documentId
    const row = snapshotRow(doc)
    // The snapshot writer fallback stores the project id when the doc has no
    // durable id, so this legacy payload must still open and supply hashes.
    expect(row.documentId).toBe(doc.project.id)
    const json = String(row.json)
    expect(parseSerializedDoc(json).doc.project.documentId).toBe(
      `doc_legacy_${stableTextHash(json)}`,
    )
    installDatabase([row])
    await expect(readSnapshot('snap-1')).resolves.not.toBeNull()
    await expect(listSnapshotMediaHashes(doc.project.id)).resolves.toEqual([HASH])
  })

  it('lists a legacy row by its project id when no document id is stored', async () => {
    const doc = mediaDoc()
    doc.project.documentId = undefined
    const row = snapshotRow(doc)
    delete row.documentId
    installDatabase([row])
    await expect(listSnapshots(doc.project.id, doc.project.id)).resolves.toHaveLength(1)
  })

  it('matches a project-id row only to the derived document its payload restores as', async () => {
    const doc = mediaDoc()
    delete doc.project.documentId
    const row = snapshotRow(doc)
    installDatabase([row])
    const derived = parseSerializedDoc(String(row.json)).doc.project.documentId!
    expect(derived).toMatch(/^doc_legacy_/)
    await expect(listSnapshots(doc.project.id, derived)).resolves.toHaveLength(1)
    await expect(readSnapshot('snap-1')).resolves.not.toBeNull()

    const other = mediaDoc()
    other.project.id = doc.project.id
    other.project.name = 'Another document'
    delete other.project.documentId
    const otherDerived = parseSerializedDoc(JSON.stringify(serializeDoc(other))).doc.project
      .documentId!
    expect(otherDerived).not.toBe(derived)
    await expect(listSnapshots(doc.project.id, otherDerived)).resolves.toHaveLength(0)
  })

  it('skips a project-id row whose payload cannot supply a derived id', async () => {
    const doc = mediaDoc()
    delete doc.project.documentId
    const row = snapshotRow(doc, { json: 'not a project' })
    installDatabase([row])
    const derived = parseSerializedDoc(String(snapshotRow(doc).json)).doc.project.documentId!
    await expect(listSnapshots(doc.project.id, derived)).resolves.toHaveLength(0)
  })

  it('skips a legacy listing row whose explicit payload id differs from the project id', async () => {
    const active = mediaDoc()
    delete active.project.documentId
    const activeDocumentId = parseSerializedDoc(JSON.stringify(serializeDoc(active))).doc.project
      .documentId!
    const forged = mediaDoc()
    forged.project.id = active.project.id
    forged.project.documentId = activeDocumentId
    const row = snapshotRow(forged, { documentId: undefined })
    installDatabase([row])
    await expect(listSnapshots(active.project.id, activeDocumentId)).resolves.toEqual([])
    await expect(readSnapshot('snap-1')).resolves.toBeNull()
  })

  it('lists a matching legacy row and skips one whose payload names another project', async () => {
    const matching = mediaDoc()
    matching.project.id = 'row-project'
    delete matching.project.documentId
    const matchingJson = JSON.stringify(serializeDoc(matching))
    const matchingDerived = parseSerializedDoc(matchingJson).doc.project.documentId!
    const matchingRow = snapshotRow(matching, {
      id: 'matching',
      documentId: undefined,
      json: matchingJson,
    })

    const payload = mediaDoc()
    delete payload.project.documentId
    const json = JSON.stringify(serializeDoc(payload))
    const derived = parseSerializedDoc(json).doc.project.documentId!
    const row = snapshotRow(payload, {
      id: 'foreign',
      projectId: 'row-project',
      documentId: undefined,
      json,
    })
    installDatabase([matchingRow, row])
    const listed = await listSnapshots('row-project', matchingDerived)
    expect(listed.map((record) => record.id)).toEqual(['matching'])
    await expect(listSnapshots('row-project', derived)).resolves.toEqual([])
    await expect(readSnapshot('foreign')).resolves.toBeNull()
  })

  it('derives a listing size when the stored byte count is absent', async () => {
    const doc = mediaDoc()
    const row = snapshotRow(doc, { bytes: undefined })
    installDatabase([row])
    const listed = await listSnapshots(doc.project.id)
    expect(listed[0]?.bytes).toBe(new TextEncoder().encode(String(row.json)).length)
  })

  it('falls back to Snapshot when the project name is undefined', async () => {
    const doc = mediaDoc()
    doc.project.name = undefined as unknown as string
    installDatabase([])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(rows.find((row) => row.id === id)?.name).toBe('Snapshot')
  })

  it('falls back to a generated id without crypto.randomUUID', async () => {
    const doc = mediaDoc()
    vi.stubGlobal('crypto', {})
    installDatabase([])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(id).toMatch(/^snap-/)
  })

  it.each(['error', 'string'] as const)(
    'converts a %s thrown by the record write into a failure',
    async (kind) => {
      installDatabase([])
      putFailure = kind
      await expect(
        recordSnapshot({ doc: mediaDoc(), projectEpoch: 0, reason: 'snapshot' }),
      ).rejects.toThrow('boom')
    },
  )

  it.each(['error', 'string'] as const)(
    'converts a %s thrown by the cursor into a failure',
    async (kind) => {
      const doc = mediaDoc()
      const row = snapshotRow(doc)
      cursorRows = [
        new Proxy(row, {
          get(target, property) {
            if (property === 'json') {
              if (kind === 'error') throw new Error('boom')
              throw 'boom'
            }
            return target[property as keyof Row]
          },
        }),
      ]
      installDatabase([])
      await expect(recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })).rejects.toThrow(
        'boom',
      )
    },
  )

  it('skips a shape-invalid row in the dedupe scan and leaves it in place', async () => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc, { id: 'broken', name: 42 })])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(id).toBeTruthy()
    expect(rows.some((row) => row.id === 'broken')).toBe(true)
  })

  it('removes a corrupt duplicate whose cached key matches', async () => {
    const doc = mediaDoc()
    const other = createDoc()
    other.project.id = doc.project.id
    other.project.name = 'Another payload'
    const key = snapshotDedupeHash(JSON.stringify(serializeDoc(doc)))!
    installDatabase([
      snapshotRow(other, { id: 'valid' }),
      snapshotRow(doc, { id: 'corrupt', json: 'not json', dedupeKey: key }),
    ])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(id).not.toBe('corrupt')
    expect(rows.some((row) => row.id === 'corrupt')).toBe(false)
    expect(rows.some((row) => row.id === 'valid')).toBe(true)
  })

  it('hashes an uncached corrupt row during the dedupe scan', async () => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc, { id: 'uncached', json: 'not json' })])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(id).toBeTruthy()
    expect(rows.some((row) => row.id === 'uncached')).toBe(true)
  })

  it('reuses a legacy row without a document id when the payload matches', async () => {
    const doc = mediaDoc()
    delete doc.project.documentId
    const key = snapshotDedupeHash(JSON.stringify(serializeDoc(doc)))!
    installDatabase([snapshotRow(doc, { id: 'legacy', documentId: undefined, dedupeKey: key })])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    expect(id).toBe('legacy')
  })

  it('keeps the incoming snapshot on a same-instant retention tie', async () => {
    const doc = mediaDoc()
    const stamp = '2026-01-01T00:00:00.000Z'
    const existing = Array.from({ length: AUTOSAVE_HISTORY_LIMIT }, (_, index) => {
      const other = createDoc()
      other.project.id = doc.project.id
      other.project.documentId = `other-doc-${index}`
      other.project.name = `Other payload ${index}`
      return snapshotRow(other, { id: `existing-${index}`, savedAt: stamp })
    })
    installDatabase(existing)
    const id = await recordSnapshot({
      doc,
      projectEpoch: 0,
      reason: 'snapshot',
      savedAt: stamp,
    })
    expect(id).toBeTruthy()
    expect(rows).toHaveLength(AUTOSAVE_HISTORY_LIMIT)
    expect(rows.some((row) => row.id === id)).toBe(true)
    expect(rows.filter((row) => String(row.id).startsWith('existing-'))).toHaveLength(
      AUTOSAVE_HISTORY_LIMIT - 1,
    )
  })

  it('evicts the oldest snapshot over the count limit', async () => {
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
    incoming.project.documentId = 'incoming'
    const id = await recordSnapshot({
      doc: incoming,
      projectEpoch: 0,
      reason: 'snapshot',
      savedAt: '2026-02-01T00:00:00.000Z',
    })
    expect(id).toBeTruthy()
    expect(rows).toHaveLength(AUTOSAVE_HISTORY_LIMIT)
    expect(rows.some((row) => row.id === 'row-0')).toBe(false)
  })

  it('falls back to string length without TextEncoder', async () => {
    const doc = mediaDoc()
    vi.stubGlobal('TextEncoder', undefined)
    installDatabase([])
    const id = await recordSnapshot({ doc, projectEpoch: 0, reason: 'snapshot' })
    await expect(readSnapshot(id!)).resolves.toMatchObject({
      bytes: String((rows[0] as Row).json).length,
    })
  })

  it('clears matching rows and skips malformed, foreign, and keyless rows', async () => {
    const doc = createDoc()
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    ignoreIndexFilter = true
    installDatabase([
      snapshotRow(doc, { id: 'match' }),
      snapshotRow(doc, { id: 'other-document', documentId: 'other' }),
      snapshotRow(doc, { id: 'foreign', projectId: 'foreign' }),
      null as unknown as Row,
      snapshotRow(doc, { id: undefined }),
      snapshotRow(doc, { id: null }),
    ] as Row[])
    await clearSnapshots(projectId, documentId)
    expect(rows.some((row) => row?.id === 'match')).toBe(false)
    expect(rows.some((row) => row?.id === 'other-document')).toBe(true)
    expect(rows.some((row) => row?.id === 'foreign')).toBe(true)
    expect(rows.some((row) => row?.id === undefined)).toBe(true)
    expect(rows.some((row) => row?.id === null)).toBe(true)
  })

  it('clears a legacy row without a document id by its project id', async () => {
    const doc = createDoc()
    const projectId = doc.project.id
    const row = snapshotRow(doc, { id: 'legacy' })
    delete row.documentId
    installDatabase([row])
    await clearSnapshots(projectId, projectId)
    expect(rows).toHaveLength(0)
  })

  it('deletes one snapshot by id', async () => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc)])
    await deleteSnapshot('snap-1')
    expect(rows).toHaveLength(0)
  })
})

describe('autosave storage failures', () => {
  const failurePairs = [
    ['transaction', undefined],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const

  it.each(failurePairs)('rejects a record when the %s event fires', async (kind, error) => {
    installDatabase([])
    transactionFailure = { kind, error }
    await expect(
      recordSnapshot({ doc: mediaDoc(), projectEpoch: 0, reason: 'snapshot' }),
    ).rejects.toThrow()
    expect(rows).toHaveLength(0)
  })

  it.each(failurePairs)('rejects a delete when the %s event fires', async (kind, error) => {
    installDatabase([snapshotRow(mediaDoc())])
    transactionFailure = { kind, error }
    await expect(deleteSnapshot('snap-1')).rejects.toThrow()
    expect(rows.map((row) => row.id)).toContain('snap-1')
  })

  it('rolls back an aborted delete and lets a retry remove the row', async () => {
    installDatabase([snapshotRow(mediaDoc())])
    transactionFailure = { kind: 'abort' }
    await expect(deleteSnapshot('snap-1')).rejects.toThrow()
    expect(rows.map((row) => row.id)).toContain('snap-1')
    await deleteSnapshot('snap-1')
    expect(rows.map((row) => row.id)).not.toContain('snap-1')
  })

  it.each(failurePairs)('rejects a clear when the %s event fires', async (kind, error) => {
    const doc = mediaDoc()
    installDatabase([snapshotRow(doc)])
    transactionFailure = { kind, error }
    await expect(clearSnapshots(doc.project.id)).rejects.toThrow()
    expect(rows.map((row) => row.id)).toContain('snap-1')
  })

  it.each(failurePairs)(
    'rejects an unreadable clear when the %s event fires',
    async (kind, error) => {
      const doc = mediaDoc()
      installDatabase([snapshotRow(doc, { json: 'not json' })])
      transactionFailure = { kind, error }
      await expect(clearUnreadableSnapshots(doc.project.id)).rejects.toThrow()
      expect(rows.map((row) => row.id)).toContain('snap-1')
    },
  )

  it.each([undefined, new Error('boom')])(
    'rejects a read when the get request fails (error payload: %s)',
    async (error) => {
      const doc = mediaDoc()
      installDatabase([snapshotRow(doc)])
      requestFailure = { kind: 'get', error }
      await expect(readSnapshot('snap-1')).rejects.toThrow(
        error ? 'boom' : 'Version history storage failed',
      )
    },
  )

  it.each([undefined, new Error('boom')])(
    'rejects a list when the getAll request fails (error payload: %s)',
    async (error) => {
      const doc = mediaDoc()
      installDatabase([snapshotRow(doc)])
      requestFailure = { kind: 'getAll', error }
      await expect(listSnapshots(doc.project.id)).rejects.toThrow(
        error ? 'boom' : 'Version history storage failed',
      )
    },
  )

  it.each([undefined, new Error('boom')])(
    'rejects a cleanup scan when the getAll request fails (error payload: %s)',
    async (error) => {
      const doc = mediaDoc()
      installDatabase([snapshotRow(doc)])
      requestFailure = { kind: 'getAll', error }
      await expect(listSnapshotMediaHashes(doc.project.id)).rejects.toThrow(
        error ? 'boom' : 'Version history storage failed',
      )
    },
  )

  it.each([undefined, new Error('boom')])(
    'rejects a clear when the getAll request fails (error payload: %s)',
    async (error) => {
      const doc = mediaDoc()
      installDatabase([snapshotRow(doc)])
      requestFailure = { kind: 'getAll', error }
      await expect(clearSnapshots(doc.project.id)).rejects.toThrow(
        error ? 'boom' : 'Version history clear failed',
      )
    },
  )

  it.each([undefined, new Error('boom')])(
    'rejects a record when the cursor request fails (error payload: %s)',
    async (error) => {
      installDatabase([])
      requestFailure = { kind: 'cursor', error }
      await expect(
        recordSnapshot({ doc: mediaDoc(), projectEpoch: 0, reason: 'snapshot' }),
      ).rejects.toThrow(error ? 'boom' : 'Version history storage failed')
    },
  )

  it.each([undefined, new Error('boom')])(
    'rejects an unreadable clear when the cursor request fails (error payload: %s)',
    async (error) => {
      const doc = mediaDoc()
      installDatabase([snapshotRow(doc)])
      requestFailure = { kind: 'cursor', error }
      await expect(clearUnreadableSnapshots(doc.project.id)).rejects.toThrow(
        error ? 'boom' : 'Version history storage failed',
      )
    },
  )

  it('rejects every read in a browser without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined)
    await expect(listSnapshots('any')).rejects.toThrow('cannot store version history')
    await expect(readSnapshot('any')).rejects.toThrow('cannot store version history')
  })

  it.each([undefined, new Error('boom')])(
    'rejects when the database open fails (error payload: %s)',
    async (error) => {
      installDatabase([])
      openFailure = { error }
      await expect(listSnapshots('any')).rejects.toThrow(
        error ? 'boom' : 'Could not open the version history',
      )
    },
  )

  it('creates the object store and indexes during an upgrade', async () => {
    needsUpgrade = true
    installDatabase([])
    await expect(listSnapshots('any')).resolves.toEqual([])
    expect(createStoreCalls).toBe(1)
    expect(createIndexCalls).toBe(2)
  })

  it('keeps an existing object store and indexes during an upgrade', async () => {
    needsUpgrade = true
    storeExistsOnUpgrade = true
    installDatabase([])
    await expect(listSnapshots('any')).resolves.toEqual([])
    expect(createStoreCalls).toBe(0)
    expect(createIndexCalls).toBe(0)
  })
})
