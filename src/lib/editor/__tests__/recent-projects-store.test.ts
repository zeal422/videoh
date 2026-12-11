import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { RECENT_PROJECTS_LIMIT } from '../constants'
import { createDoc, createMediaAsset } from '../factories'
import {
  clearRecentProjects,
  deleteRecentProject,
  deleteUnreadableRecentProject,
  listRecentProjectMediaHashes,
  listRecentProjects,
  readRecentProject,
  recentProjectReferenceStatus,
  recordRecentProject,
} from '../recent-projects-store'
import { serializeDoc, SERIALIZATION_VERSION } from '../serialization'

const parseSerializedDocSpy = vi.hoisted(() => vi.fn())
vi.mock('../serialization', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../serialization')>()
  parseSerializedDocSpy.mockImplementation(actual.parseSerializedDoc)
  return { ...actual, parseSerializedDoc: parseSerializedDocSpy }
})

/**
 * Recent-project store (0.37.0): a corrupt payload stays listed from valid
 * metadata but is refused on open, a slow older save cannot replace a newer
 * same-project entry, and listing/retention walk metadata without materializing
 * every payload at once.
 */

let rows: Map<string, unknown>
let readFailure: Error | null = null
let readFailureError: Error | null = null
let cursorFailure: { error?: Error } | null = null
let transactionFailure: { kind: 'transaction' | 'abort'; error?: Error } | null = null
let openFailure: { error?: Error } | null = null
let needsUpgrade = false
let storeExistsOnUpgrade = false
let cursorRows: unknown[] | null = null
let putFailure: 'error' | 'string' | null = null
let deleteFailure: 'error' | 'string' | null = null
let createStoreCalls = 0
let terminalEvents = 0

function installDatabase(): void {
  createStoreCalls = 0
  terminalEvents = 0
  const created = new Set<string>()
  if (!needsUpgrade || storeExistsOnUpgrade) created.add('projects')
  const database = {
    objectStoreNames: { contains: (name: string) => created.has(name) },
    createObjectStore: (name: string) => {
      createStoreCalls += 1
      created.add(name)
      return {}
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
      let pendingRequests = 0
      // IndexedDB writes are visible only when the transaction commits. Stage
      // them so an aborted transaction leaves the store exactly as it was.
      const pending: Array<
        | { kind: 'put'; value: Record<string, unknown> & { projectId: string } }
        | { kind: 'delete'; projectId: string }
        | { kind: 'clear' }
      > = []
      const applyPending = () => {
        for (const operation of pending) {
          if (operation.kind === 'put') rows.set(operation.value.projectId, operation.value)
          else if (operation.kind === 'delete') rows.delete(operation.projectId)
          else rows.clear()
        }
        pending.length = 0
      }
      const finish = () => {
        if (finished || pendingRequests > 0) return
        finished = true
        const failure = transactionFailure
        transactionFailure = null
        if (failure) {
          terminalEvents += 1
          pending.length = 0
          transaction.error = failure.error
          queueMicrotask(() =>
            failure.kind === 'abort' ? transaction.onabort?.() : transaction.onerror?.(),
          )
          return
        }
        terminalEvents += 1
        queueMicrotask(() => {
          applyPending()
          transaction.oncomplete?.()
        })
      }
      const beginRequest = () => {
        pendingRequests += 1
      }
      const endRequest = () => {
        pendingRequests = Math.max(0, pendingRequests - 1)
        finish()
      }
      const failRequest = (request: { error?: Error; onerror: (() => void) | null }) => {
        // A request error aborts the transaction. Drop staged writes, emit no
        // complete event, and dispatch the request error before the abort.
        finished = true
        pending.length = 0
        transaction.error = request.error
        queueMicrotask(() => {
          request.onerror?.()
          transaction.onerror?.()
          transaction.onabort?.()
        })
      }
      const store = {
        openCursor: () => {
          const request: {
            result: { value: unknown; continue: () => void } | null
            error: Error | undefined
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          } = { result: null, error: undefined, onsuccess: null, onerror: null }
          beginRequest()
          if (cursorFailure) {
            const failure = cursorFailure
            cursorFailure = null
            request.error = failure.error
            queueMicrotask(() => failRequest(request))
            return request
          }
          const values = cursorRows ?? [...rows.values()].map((row) => structuredClone(row))
          cursorRows = null
          let index = 0
          const step = () => {
            if (index >= values.length) {
              request.result = null
              queueMicrotask(() => {
                request.onsuccess?.()
                endRequest()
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
            }
            queueMicrotask(() => {
              request.onsuccess?.()
              if (!continued) endRequest()
            })
          }
          step()
          return request
        },
        get: (projectId: string) => {
          const request: {
            result: unknown
            error: Error | undefined
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          } = {
            result: rows.has(projectId) ? structuredClone(rows.get(projectId)) : undefined,
            error: undefined,
            onsuccess: null,
            onerror: null,
          }
          beginRequest()
          queueMicrotask(() => {
            if (readFailure) {
              request.error = readFailureError ?? undefined
              failRequest(request)
              return
            }
            try {
              request.onsuccess?.()
            } catch (error) {
              // A handler exception aborts the real transaction: drop staged
              // writes and emit abort, never complete.
              finished = true
              pending.length = 0
              transaction.error = error instanceof Error ? error : new Error(String(error))
              queueMicrotask(() => transaction.onabort?.())
              return
            }
            endRequest()
          })
          return request
        },
        put: (value: Record<string, unknown> & { projectId: string }) => {
          if (putFailure === 'error') throw new Error('boom')
          if (putFailure === 'string') throw 'boom'
          pending.push({ kind: 'put', value: structuredClone(value) })
          finish()
          return { result: undefined }
        },
        delete: (projectId: string) => {
          if (deleteFailure === 'error') throw new Error('boom')
          if (deleteFailure === 'string') throw 'boom'
          pending.push({ kind: 'delete', projectId })
          finish()
          return { result: undefined }
        },
        clear: () => {
          pending.push({ kind: 'clear' })
          finish()
          return { result: undefined }
        },
      }
      return transaction
    },
    close: () => undefined,
  }
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request: {
        result: typeof database
        error: Error | undefined
        onupgradeneeded: (() => void) | null
        onsuccess: (() => void) | null
        onerror: (() => void) | null
      } = {
        result: database,
        error: undefined,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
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

function recentRow(
  doc: ReturnType<typeof createDoc>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    projectId: doc.project.id,
    name: doc.project.name,
    updatedAt: '2026-01-01T00:00:00.000Z',
    savedAt: '2026-01-01T00:00:00.000Z',
    json: JSON.stringify(serializeDoc(doc)),
    mediaHashes: [],
    ...overrides,
  }
}

beforeEach(() => {
  rows = new Map()
  readFailure = null
  readFailureError = null
  cursorFailure = null
  transactionFailure = null
  openFailure = null
  needsUpgrade = false
  storeExistsOnUpgrade = false
  cursorRows = null
  putFailure = null
  deleteFailure = null
  installDatabase()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('recent project store', () => {
  it('lists a row whose payload is not a serialized project and refuses it on open', async () => {
    rows.set('bad', {
      projectId: 'bad',
      name: 'Broken',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json: 'not a serialized project',
      bytes: 24,
    })
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ projectId: 'bad', name: 'Broken', bytes: 24 })
    expect('json' in (listed[0] ?? {})).toBe(false)
    await expect(readRecentProject('bad')).rejects.toThrow('unreadable')
  })

  it('keeps a newer saved payload when a slow older save finishes last', async () => {
    const doc = createDoc()
    await recordRecentProject(doc, '2026-01-02T00:00:00.000Z')
    const older = structuredClone(doc)
    older.project.name = 'Older capture'
    await recordRecentProject(older, '2026-01-01T00:00:00.000Z')
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.name).toBe(doc.project.name)
    expect(listed[0]?.savedAt).toBe('2026-01-02T00:00:00.000Z')
    expect('json' in (listed[0] ?? {})).toBe(false)
  })

  it('replaces a corrupt newer row with a readable older save', async () => {
    const doc = createDoc()
    rows.set(
      doc.project.id,
      recentRow(doc, {
        savedAt: '2026-02-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
        json: 'not a serialized project',
      }),
    )
    await recordRecentProject(doc, '2026-01-01T00:00:00.000Z')
    const stored = await readRecentProject(doc.project.id)
    expect(stored.savedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('shows the stored byte count on the list and derives it on read', async () => {
    const doc = createDoc()
    const json = JSON.stringify(serializeDoc(doc))
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 'Lying size',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json,
      bytes: 0,
    })
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.bytes).toBe(0)
    const stored = await readRecentProject(doc.project.id)
    expect(stored.bytes).toBe(new TextEncoder().encode(json).length)
  })

  it('uses a valid stored byte count for display and ignores it on read', async () => {
    const doc = createDoc()
    const json = JSON.stringify(serializeDoc(doc))
    const bytes = new TextEncoder().encode(json).length
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 'Forged size',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json,
      bytes: bytes * 2,
      mediaHashes: [],
    })
    const listed = await listRecentProjects()
    expect(listed[0]?.bytes).toBe(bytes * 2)
    const stored = await readRecentProject(doc.project.id)
    expect(stored.bytes).toBe(bytes)
  })

  it('derives the payload size on read when the stored size is forged', async () => {
    const doc = createDoc()
    const json = JSON.stringify(serializeDoc(doc))
    const bytes = new TextEncoder().encode(json).length
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 'Forged size',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json,
      bytes: bytes * 2,
      mediaHashes: [],
    })
    const stored = await readRecentProject(doc.project.id)
    expect(stored.bytes).toBe(bytes)
  })

  it('recomputes the read byte count when the stored byte count does not match the payload', async () => {
    const doc = createDoc()
    const json = JSON.stringify(serializeDoc(doc))
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 'Bad stamp',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json,
      bytes: 1,
      mediaHashes: [],
    })
    const stored = await readRecentProject(doc.project.id)
    expect(stored.bytes).toBe(new TextEncoder().encode(json).length)
  })

  it('reads and validates one full project when it is opened', async () => {
    const doc = createDoc()
    await recordRecentProject(doc, '2026-01-02T00:00:00.000Z')
    const stored = await readRecentProject(doc.project.id)
    expect(stored.projectId).toBe(doc.project.id)
    expect(typeof stored.json).toBe('string')
    expect(stored.bytes).toBe(new TextEncoder().encode(stored.json).length)
  })

  it('returns the media hashes a retained copy needs for cleanup', async () => {
    const hash = 'c'.repeat(64)
    const doc = createDoc()
    doc.media = [
      createMediaAsset({ kind: 'video', name: 'a.mp4', url: 'blob:a', contentHash: hash }),
    ]
    await recordRecentProject(doc)
    await expect(listRecentProjectMediaHashes(doc.project.id)).resolves.toEqual([hash])
    await expect(listRecentProjectMediaHashes('missing-project')).resolves.toEqual([])
  })

  it('derives cleanup hashes from the payload instead of a stale cached list', async () => {
    const hash = 'd'.repeat(64)
    const doc = createDoc()
    doc.media = [
      createMediaAsset({ kind: 'video', name: 'd.mp4', url: 'blob:d', contentHash: hash }),
    ]
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 'Stale hashes',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json: JSON.stringify(serializeDoc(doc)),
      mediaHashes: [],
    })
    await expect(listRecentProjectMediaHashes(doc.project.id)).resolves.toEqual([hash])
  })

  it('protects payload hashes when a legacy row has no cached hash list', async () => {
    const hash = 'd'.repeat(64)
    const doc = createDoc()
    doc.media = [
      createMediaAsset({ kind: 'video', name: 'd.mp4', url: 'blob:d', contentHash: hash }),
    ]
    const row = recentRow(doc)
    delete row.mediaHashes
    rows.set(doc.project.id, row)
    const listed = await listRecentProjects()
    expect(listed[0]?.mediaHashes).toEqual([])
    await expect(listRecentProjectMediaHashes(doc.project.id)).resolves.toEqual([hash])
  })

  it('derives hashes when the cached list is invalid', async () => {
    const hash = 'e'.repeat(64)
    const doc = createDoc()
    doc.media = [
      createMediaAsset({ kind: 'video', name: 'e.mp4', url: 'blob:e', contentHash: hash }),
    ]
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 'Bad cached hashes',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json: JSON.stringify(serializeDoc(doc)),
      mediaHashes: ['not a hash'],
    })
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    await expect(listRecentProjectMediaHashes(doc.project.id)).resolves.toEqual([hash])
  })

  it('rejects a sparse cached hash list and derives the payload set', async () => {
    const hash = 'a'.repeat(64)
    const doc = createDoc()
    doc.media = [
      createMediaAsset({ kind: 'video', name: 'a.mp4', url: 'blob:a', contentHash: hash }),
    ]
    const sparse = new Array(2)
    sparse[1] = 'b'.repeat(64)
    rows.set(doc.project.id, recentRow(doc, { mediaHashes: sparse }))
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.mediaHashes).toEqual([])
    const stored = await readRecentProject(doc.project.id)
    expect(stored.mediaHashes).toEqual([hash])
  })

  it('copies a dense valid cached hash list', async () => {
    const hash = 'b'.repeat(64)
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc, { mediaHashes: [hash] }))
    const listed = await listRecentProjects()
    expect(listed[0]?.mediaHashes).toEqual([hash])
    const stored = await readRecentProject(doc.project.id)
    expect(stored.mediaHashes).toEqual([hash])
  })

  it('derives cleanup hashes when the row metadata is corrupt', async () => {
    const hash = 'f'.repeat(64)
    const doc = createDoc()
    doc.media = [
      createMediaAsset({ kind: 'video', name: 'f.mp4', url: 'blob:f', contentHash: hash }),
    ]
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 42,
      updatedAt: 'not a date',
      savedAt: 'not a date',
      json: JSON.stringify(serializeDoc(doc)),
      mediaHashes: [],
    })
    await expect(listRecentProjects()).resolves.toEqual([])
    await expect(listRecentProjectMediaHashes(doc.project.id)).resolves.toEqual([hash])
  })

  it('lists a row whose payload names another project and refuses it on open', async () => {
    const doc = createDoc()
    doc.project.id = 'other-project'
    rows.set('row-project', {
      projectId: 'row-project',
      name: 'Wrong project',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json: JSON.stringify(serializeDoc(doc)),
      mediaHashes: [],
    })
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ projectId: 'row-project', name: 'Wrong project' })
    expect('json' in (listed[0] ?? {})).toBe(false)
    await expect(readRecentProject('row-project')).rejects.toThrow('another project')
    await expect(listRecentProjectMediaHashes('row-project')).rejects.toThrow('another project')
  })

  it('lists a future-version row and refuses it on open', async () => {
    const doc = createDoc()
    const json = JSON.stringify({ ...serializeDoc(doc), version: SERIALIZATION_VERSION + 1 })
    const bytes = new TextEncoder().encode(json).length
    rows.set(doc.project.id, recentRow(doc, { json, bytes, mediaHashes: [] }))
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ projectId: doc.project.id, bytes })
    expect('json' in (listed[0] ?? {})).toBe(false)
    await expect(readRecentProject(doc.project.id)).rejects.toThrow()
  })

  it('does not parse payloads while listing', async () => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc))
    await expect(listRecentProjects()).resolves.toHaveLength(1)
    expect(parseSerializedDocSpy).not.toHaveBeenCalled()
  })

  it('lists every metadata-valid row beyond the write caps without parsing payloads', async () => {
    for (let index = 0; index < 12; index += 1) {
      const doc = createDoc()
      doc.project.id = `project-${index}`
      const stamp = `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`
      rows.set(doc.project.id, recentRow(doc, { updatedAt: stamp, savedAt: stamp }))
    }
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(12)
    expect(parseSerializedDocSpy).not.toHaveBeenCalled()
  })

  it('refuses to open a corrupt stored payload', async () => {
    rows.set('broken', {
      projectId: 'broken',
      name: 'Broken',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json: 'not a serialized project',
      bytes: 24,
    })
    await expect(readRecentProject('broken')).rejects.toThrow('unreadable')
  })

  it('rejects an unreadable payload even when the cached hash list is valid', async () => {
    rows.set('broken', {
      projectId: 'broken',
      name: 'Broken',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json: 'not a serialized project',
      mediaHashes: ['a'.repeat(64)],
    })
    await expect(readRecentProject('broken')).rejects.toThrow('unreadable')
  })

  it('parses the opened payload once when deriving hashes from an invalid cache', async () => {
    const hash = 'a'.repeat(64)
    const doc = createDoc()
    doc.media = [
      createMediaAsset({ kind: 'video', name: 'a.mp4', url: 'blob:a', contentHash: hash }),
    ]
    rows.set(
      doc.project.id,
      recentRow(doc, {
        mediaHashes: ['not a hash'],
      }),
    )
    parseSerializedDocSpy.mockClear()
    const stored = await readRecentProject(doc.project.id)
    expect(stored.mediaHashes).toEqual([hash])
    expect(parseSerializedDocSpy).toHaveBeenCalledTimes(1)
  })
})

describe('recent-project recovery', () => {
  it('classifies missing, readable, corrupt, cross-project, and future-version rows', async () => {
    await expect(recentProjectReferenceStatus('missing')).resolves.toBe('missing')

    const readable = createDoc()
    rows.set(readable.project.id, recentRow(readable))
    await expect(recentProjectReferenceStatus(readable.project.id)).resolves.toBe('readable')

    const corrupt = createDoc()
    rows.set(corrupt.project.id, recentRow(corrupt, { json: 'not a project' }))
    await expect(recentProjectReferenceStatus(corrupt.project.id)).resolves.toBe('unreadable')

    const other = createDoc()
    other.project.id = 'other-project'
    rows.set('row-project', recentRow(other, { projectId: 'row-project' }))
    await expect(recentProjectReferenceStatus('row-project')).resolves.toBe('unreadable')

    const future = createDoc()
    rows.set(
      future.project.id,
      recentRow(future, {
        json: JSON.stringify({ ...serializeDoc(future), version: SERIALIZATION_VERSION + 1 }),
      }),
    )
    await expect(recentProjectReferenceStatus(future.project.id)).resolves.toBe('unreadable')
  })

  it('rejects when the storage read fails', async () => {
    readFailure = new Error('read failed')
    await expect(recentProjectReferenceStatus('any')).rejects.toThrow()
    readFailure = null
  })

  it('deletes only an unreadable current row', async () => {
    const readable = createDoc()
    rows.set(readable.project.id, recentRow(readable))
    await expect(deleteUnreadableRecentProject(readable.project.id)).resolves.toBe('readable')
    expect(rows.has(readable.project.id)).toBe(true)

    const corrupt = createDoc()
    rows.set(corrupt.project.id, recentRow(corrupt, { json: 'not a project' }))
    await expect(deleteUnreadableRecentProject(corrupt.project.id)).resolves.toBe('deleted')
    expect(rows.has(corrupt.project.id)).toBe(false)

    await expect(deleteUnreadableRecentProject('missing')).resolves.toBe('missing')
  })

  it('does not delete when the storage read fails', async () => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc, { json: 'not a project' }))
    readFailure = new Error('read failed')
    await expect(deleteUnreadableRecentProject(doc.project.id)).rejects.toThrow()
    readFailure = null
    expect(rows.has(doc.project.id)).toBe(true)
  })
})

describe('recent project boundaries', () => {
  it.each([
    ['a non-object row', null],
    ['an array row', []],
    ['a string row', 'not a row'],
    ['a numeric row', 42],
  ])('skips %s while listing', async (_label, row) => {
    rows.set('bad', row)
    await expect(listRecentProjects()).resolves.toEqual([])
  })

  it.each([
    ['a blank project id', { projectId: '' }],
    ['a non-string name', { name: 42 }],
    ['an unparseable updatedAt', { updatedAt: 'not a date' }],
    ['an unparseable savedAt', { savedAt: 'not a date' }],
    ['a non-string json', { json: 42 }],
    ['a blank json', { json: '   ' }],
  ])('skips a row with %s while listing', async (_label, override) => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc, override))
    await expect(listRecentProjects()).resolves.toEqual([])
  })

  it.each([
    ['a blank project id', { projectId: '' }],
    ['a non-string name', { name: 42 }],
    ['an unparseable updatedAt', { updatedAt: 'not a date' }],
    ['an unparseable savedAt', { savedAt: 'not a date' }],
    ['a non-string json', { json: 42 }],
    ['a blank json', { json: '   ' }],
  ])('refuses a row with %s on open', async (_label, override) => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc, override))
    await expect(readRecentProject(doc.project.id)).rejects.toThrow('unreadable')
  })

  it.each([
    ['null', null],
    ['an empty array', []],
    ['a string', 'not a row'],
    ['a non-string json', { json: 42 }],
    ['a blank json', { json: '   ' }],
  ] as const)('classifies %s as an unreadable cleanup reference', async (_label, row) => {
    rows.set('bad', row)
    await expect(recentProjectReferenceStatus('bad')).resolves.toBe('unreadable')
  })

  it.each([
    ['null', null],
    ['an empty array', []],
    ['a string', 'not a row'],
    ['a number', 42],
  ] as const)('refuses a %s row on open', async (_label, row) => {
    rows.set('bad', row)
    await expect(readRecentProject('bad')).rejects.toThrow('unreadable')
  })

  it('rejects every read in a browser without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined)
    await expect(listRecentProjects()).rejects.toThrow('cannot store recent projects')
    await expect(readRecentProject('missing')).rejects.toThrow('cannot store recent projects')
  })

  it('replaces a same-instant save without evicting the incoming row', async () => {
    const stamp = '2026-01-01T00:00:00.000Z'
    const other = createDoc()
    other.project.id = 'other'
    rows.set('other', recentRow(other, { updatedAt: stamp, savedAt: stamp }))
    const doc = createDoc()
    await recordRecentProject(doc, stamp)
    const replacement = structuredClone(doc)
    replacement.project.name = 'Same instant'
    await recordRecentProject(replacement, stamp)
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(2)
    expect(listed.find((row) => row.projectId === doc.project.id)?.name).toBe('Same instant')
  })

  it.each(['error', 'string'] as const)(
    'converts a %s thrown while recording into a failure',
    async (kind) => {
      putFailure = kind
      await expect(recordRecentProject(createDoc())).rejects.toThrow('boom')
    },
  )

  it.each(['error', 'string'] as const)(
    'converts a %s thrown while reading the cursor into a failure',
    async (kind) => {
      cursorRows = [
        new Proxy(
          {},
          {
            get() {
              if (kind === 'error') throw new Error('boom')
              throw 'boom'
            },
          },
        ),
      ]
      await expect(recordRecentProject(createDoc())).rejects.toThrow('boom')
    },
  )

  it.each(['error', 'string'] as const)(
    'converts a %s thrown while deleting an unreadable row into a failure',
    async (kind) => {
      const doc = createDoc()
      rows.set(doc.project.id, recentRow(doc, { json: 'not a project' }))
      deleteFailure = kind
      await expect(deleteUnreadableRecentProject(doc.project.id)).rejects.toThrow('boom')
    },
  )

  it('surfaces a defined read error from the recovery status', async () => {
    readFailure = new Error('read failed')
    readFailureError = readFailure
    await expect(recentProjectReferenceStatus('any')).rejects.toThrow('read failed')
    await expect(listRecentProjectMediaHashes('any')).rejects.toThrow('read failed')
    await expect(deleteUnreadableRecentProject('any')).rejects.toThrow('read failed')
  })

  it('uses the fallback message when the cleanup read fails without an error', async () => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc))
    readFailure = new Error('read failed')
    await expect(listRecentProjectMediaHashes(doc.project.id)).rejects.toThrow(
      'Recent project storage failed',
    )
  })

  it('uses the fallback message when opening fails without a request error', async () => {
    readFailure = new Error('read failed')
    await expect(readRecentProject('any')).rejects.toThrow('Recent project storage failed')
  })

  it('classifies a corrupt cleanup payload as unreadable', async () => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc, { json: 'not a project' }))
    await expect(listRecentProjectMediaHashes(doc.project.id)).rejects.toThrow('unreadable')
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)(
    'rejects an unreadable-row delete when the %s event fires (%s)',
    async (kind, error) => {
      const doc = createDoc()
      rows.set(doc.project.id, recentRow(doc, { json: 'not a project' }))
      transactionFailure = { kind, error }
      await expect(deleteUnreadableRecentProject(doc.project.id)).rejects.toThrow()
    },
  )

  it('ignores a non-string project id', async () => {
    const doc = createDoc()
    doc.project.id = 42 as unknown as string
    await recordRecentProject(doc)
    expect(rows.size).toBe(0)
  })

  it('ignores a blank project id', async () => {
    const doc = createDoc()
    doc.project.id = '   '
    await recordRecentProject(doc)
    expect(rows.size).toBe(0)
  })

  it('falls back to Untitled Project for an empty name', async () => {
    const doc = createDoc()
    doc.project.name = ''
    await recordRecentProject(doc)
    const listed = await listRecentProjects()
    expect(listed[0]?.name).toBe('Untitled Project')
  })

  it('replaces an existing row with a newer save', async () => {
    const doc = createDoc()
    await recordRecentProject(doc, '2026-01-01T00:00:00.000Z')
    const newer = structuredClone(doc)
    newer.project.name = 'Newer'
    await recordRecentProject(newer, '2026-01-02T00:00:00.000Z')
    const listed = await listRecentProjects()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.name).toBe('Newer')
  })

  it('refuses a save when the incoming row is older than every retained row', async () => {
    for (let index = 0; index < RECENT_PROJECTS_LIMIT; index += 1) {
      const doc = createDoc()
      doc.project.id = `kept-${index}`
      rows.set(
        doc.project.id,
        recentRow(doc, {
          savedAt: `2026-02-01T00:00:${String(index).padStart(2, '0')}.000Z`,
        }),
      )
    }
    const older = createDoc()
    older.project.id = 'older'
    await expect(recordRecentProject(older, '2020-01-01T00:00:00.000Z')).rejects.toThrow('full')
    expect(rows.size).toBe(RECENT_PROJECTS_LIMIT)
    expect(rows.has('older')).toBe(false)
  })

  it('evicts the oldest row when a newer save exceeds the count limit', async () => {
    for (let index = 0; index < RECENT_PROJECTS_LIMIT; index += 1) {
      const doc = createDoc()
      doc.project.id = `kept-${index}`
      const stamp = `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`
      rows.set(doc.project.id, recentRow(doc, { savedAt: stamp }))
    }
    const newer = createDoc()
    newer.project.id = 'newer'
    await recordRecentProject(newer, '2026-02-01T00:00:00.000Z')
    expect(rows.size).toBe(RECENT_PROJECTS_LIMIT)
    expect(rows.has('kept-0')).toBe(false)
    expect(rows.has('newer')).toBe(true)
  })

  it('evicts an unreadable row before readable projects at the count limit', async () => {
    const readableIds: string[] = []
    for (let index = 0; index < RECENT_PROJECTS_LIMIT - 1; index += 1) {
      const doc = createDoc()
      doc.project.id = `readable-${index}`
      readableIds.push(doc.project.id)
      const stamp = `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`
      rows.set(doc.project.id, recentRow(doc, { savedAt: stamp }))
    }
    const corrupt = createDoc()
    corrupt.project.id = 'corrupt-newest'
    rows.set(
      corrupt.project.id,
      recentRow(corrupt, {
        savedAt: '2026-03-01T00:00:00.000Z',
        updatedAt: '2026-03-01T00:00:00.000Z',
        json: 'not a serialized project',
      }),
    )
    const incoming = createDoc()
    incoming.project.id = 'incoming-readable'
    await recordRecentProject(incoming, '2026-02-01T00:00:00.000Z')

    expect(rows.size).toBe(RECENT_PROJECTS_LIMIT)
    expect(rows.has(corrupt.project.id)).toBe(false)
    expect(rows.has(incoming.project.id)).toBe(true)
    for (const id of readableIds) expect(rows.has(id)).toBe(true)
  })

  it.each([
    ['defined', new Error('read failed')],
    ['missing', undefined],
  ] as const)(
    'rejects when the newer same-project copy read fails (%s error)',
    async (_label, error) => {
      const doc = createDoc()
      rows.set(
        doc.project.id,
        recentRow(doc, {
          savedAt: '2026-02-01T00:00:00.000Z',
          updatedAt: '2026-02-01T00:00:00.000Z',
        }),
      )
      readFailure = new Error('read failed')
      readFailureError = error ?? null
      await expect(recordRecentProject(doc, '2026-01-01T00:00:00.000Z')).rejects.toThrow(
        error ? 'read failed' : 'Recent project storage failed',
      )
    },
  )

  it.each([
    ['defined', new Error('read failed')],
    ['missing', undefined],
  ] as const)(
    'rejects when an eviction readability read fails (%s error)',
    async (_label, error) => {
      for (let index = 0; index < RECENT_PROJECTS_LIMIT; index += 1) {
        const doc = createDoc()
        doc.project.id = `kept-${index}`
        const stamp = `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`
        rows.set(doc.project.id, recentRow(doc, { savedAt: stamp }))
      }
      readFailure = new Error('read failed')
      readFailureError = error ?? null
      const incoming = createDoc()
      incoming.project.id = 'incoming'
      await expect(recordRecentProject(incoming, '2026-02-01T00:00:00.000Z')).rejects.toThrow(
        error ? 'read failed' : 'Recent project storage failed',
      )
      expect(rows.size).toBe(RECENT_PROJECTS_LIMIT)
      expect(rows.has('incoming')).toBe(false)
    },
  )

  it('rolls back an aborted retention replacement and keeps the evicted candidate', async () => {
    for (let index = 0; index < RECENT_PROJECTS_LIMIT; index += 1) {
      const doc = createDoc()
      doc.project.id = `kept-${index}`
      const stamp = `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`
      rows.set(doc.project.id, recentRow(doc, { savedAt: stamp }))
    }
    const newer = createDoc()
    newer.project.id = 'newer'
    transactionFailure = { kind: 'abort' }
    await expect(recordRecentProject(newer, '2026-02-01T00:00:00.000Z')).rejects.toThrow()
    expect(rows.size).toBe(RECENT_PROJECTS_LIMIT)
    expect(rows.has('kept-0')).toBe(true)
    expect(rows.has('newer')).toBe(false)

    await recordRecentProject(newer, '2026-02-01T00:00:00.000Z')
    expect(rows.size).toBe(RECENT_PROJECTS_LIMIT)
    expect(rows.has('kept-0')).toBe(false)
    expect(rows.has('newer')).toBe(true)
  })

  it('keeps every row when the replacement put fails after eviction starts', async () => {
    for (let index = 0; index < RECENT_PROJECTS_LIMIT; index += 1) {
      const doc = createDoc()
      doc.project.id = `kept-${index}`
      const stamp = `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`
      rows.set(doc.project.id, recentRow(doc, { savedAt: stamp }))
    }
    const before = new Map(
      [...rows.entries()].map(([id, row]) => [id, structuredClone(row)] as const),
    )
    const newer = createDoc()
    newer.project.id = 'newer'
    putFailure = 'error'
    await expect(recordRecentProject(newer, '2026-02-01T00:00:00.000Z')).rejects.toThrow('boom')
    expect(rows).toEqual(before)

    putFailure = null
    await recordRecentProject(newer, '2026-02-01T00:00:00.000Z')
    expect(rows.size).toBe(RECENT_PROJECTS_LIMIT)
    expect(rows.has('kept-0')).toBe(false)
    expect(rows.has('newer')).toBe(true)
  })

  it('skips a corrupt row in the retention scan and leaves it in place', async () => {
    rows.set('corrupt', { projectId: 'corrupt', name: 42 })
    const doc = createDoc()
    await recordRecentProject(doc)
    expect(rows.has('corrupt')).toBe(true)
    expect(rows.has(doc.project.id)).toBe(true)
  })

  it('keeps a metadata-valid row in retention without parsing its payload', async () => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc, { mediaHashes: ['not a hash'] }))
    parseSerializedDocSpy.mockClear()
    await recordRecentProject(createDoc())
    expect(rows.has(doc.project.id)).toBe(true)
    expect(parseSerializedDocSpy).not.toHaveBeenCalled()
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)('rejects a save when the %s event fires (%s)', async (kind, error) => {
    transactionFailure = { kind, error }
    await expect(recordRecentProject(createDoc())).rejects.toThrow()
    expect(terminalEvents).toBe(1)
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)('rejects a list when the %s event fires (%s)', async (kind, error) => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc))
    transactionFailure = { kind, error }
    await expect(listRecentProjects()).rejects.toThrow()
  })

  it.each([undefined, new Error('cursor failed')])(
    'rejects a list when the cursor read fails (error payload: %s)',
    async (error) => {
      cursorFailure = { error }
      await expect(listRecentProjects()).rejects.toThrow(
        error ? 'cursor failed' : 'Recent project storage failed',
      )
    },
  )

  it.each([undefined, new Error('cursor failed')])(
    'rejects a save when the cursor read fails (error payload: %s)',
    async (error) => {
      cursorFailure = { error }
      await expect(recordRecentProject(createDoc())).rejects.toThrow(
        error ? 'cursor failed' : 'Recent project storage failed',
      )
    },
  )

  it('rejects a read with the storage error when present', async () => {
    const doc = createDoc()
    rows.set(doc.project.id, recentRow(doc))
    readFailure = new Error('read failed')
    readFailureError = readFailure
    await expect(readRecentProject(doc.project.id)).rejects.toThrow('read failed')
  })

  it('deletes and clears stored rows', async () => {
    const first = createDoc()
    const second = createDoc()
    rows.set(first.project.id, recentRow(first))
    rows.set(second.project.id, recentRow(second))
    await deleteRecentProject(first.project.id)
    expect(rows.has(first.project.id)).toBe(false)
    await clearRecentProjects()
    expect(rows.size).toBe(0)
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)('rejects a delete when the %s event fires (%s)', async (kind, error) => {
    transactionFailure = { kind, error }
    await expect(deleteRecentProject('missing')).rejects.toThrow()
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)('rejects a clear when the %s event fires (%s)', async (kind, error) => {
    transactionFailure = { kind, error }
    await expect(clearRecentProjects()).rejects.toThrow()
  })

  it.each([undefined, new Error('open failed')])(
    'rejects when the database open fails (error payload: %s)',
    async (error) => {
      openFailure = { error }
      await expect(listRecentProjects()).rejects.toThrow(
        error ? 'open failed' : 'Could not open recent projects',
      )
    },
  )

  it('creates the object store during an upgrade', async () => {
    needsUpgrade = true
    installDatabase()
    await expect(listRecentProjects()).resolves.toEqual([])
    expect(createStoreCalls).toBe(1)
  })

  it('keeps an existing object store during an upgrade', async () => {
    needsUpgrade = true
    storeExistsOnUpgrade = true
    installDatabase()
    await expect(listRecentProjects()).resolves.toEqual([])
    expect(createStoreCalls).toBe(0)
  })

  it('falls back to string length when TextEncoder is unavailable', async () => {
    vi.stubGlobal('TextEncoder', undefined)
    const doc = createDoc()
    const json = JSON.stringify(serializeDoc(doc))
    rows.set(doc.project.id, recentRow(doc, { json, bytes: undefined }))
    const listed = await listRecentProjects()
    expect(listed[0]?.bytes).toBe(json.length)
    const stored = await readRecentProject(doc.project.id)
    expect(stored.bytes).toBe(json.length)
  })

  it('breaks a same-instant sort tie with the raw timestamp text', async () => {
    const first = createDoc()
    first.project.id = 'first'
    const second = createDoc()
    second.project.id = 'second'
    rows.set(
      'first',
      recentRow(first, {
        updatedAt: '2026-01-01T00:00:00.000Z',
        savedAt: '2026-01-01T00:00:00.000Z',
      }),
    )
    rows.set(
      'second',
      recentRow(second, {
        updatedAt: '2026-01-01T00:00:00Z',
        savedAt: '2026-01-01T00:00:00Z',
      }),
    )
    const listed = await listRecentProjects()
    expect(listed.map((project) => project.projectId)).toEqual(['second', 'first'])
  })
})
