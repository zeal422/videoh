import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDoc, createMediaAsset } from '../factories'
import {
  deleteUnreadableRecentProject,
  listRecentProjectMediaHashes,
  listRecentProjects,
  readRecentProject,
  recentProjectReferenceStatus,
  recordRecentProject,
} from '../recent-projects-store'
import { serializeDoc, SERIALIZATION_VERSION } from '../serialization'

/**
 * Recent-project store (0.37.0): a corrupt payload is not offered as an
 * openable project, a slow older save cannot replace a newer same-project
 * entry, and listing/retention walk metadata without materializing every
 * payload at once.
 */

let rows: Map<string, Record<string, unknown>>
let readFailure: Error | null = null

function installDatabase(): void {
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    transaction: () => {
      const transaction = {
        objectStore: () => store,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
      }
      const finish = () => queueMicrotask(() => transaction.oncomplete?.())
      const store = {
        openCursor: () => {
          const request: {
            result: { value: unknown; continue: () => void } | null
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          } = { result: null, onsuccess: null, onerror: null }
          const values = [...rows.values()].map((row) => structuredClone(row))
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
            request.result = { value, continue: () => queueMicrotask(step) }
            queueMicrotask(() => request.onsuccess?.())
          }
          step()
          return request
        },
        get: (projectId: string) => {
          const request: {
            result: unknown
            onsuccess: (() => void) | null
            onerror: (() => void) | null
          } = {
            result: rows.has(projectId) ? structuredClone(rows.get(projectId)) : undefined,
            onsuccess: null,
            onerror: null,
          }
          queueMicrotask(() => {
            if (readFailure) {
              request.onerror?.()
              return
            }
            request.onsuccess?.()
            finish()
          })
          return request
        },
        put: (value: Record<string, unknown> & { projectId: string }) => {
          rows.set(value.projectId, structuredClone(value))
          finish()
          return { result: undefined }
        },
        delete: (projectId: string) => {
          rows.delete(projectId)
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
        onupgradeneeded: (() => void) | null
        onsuccess: (() => void) | null
        onerror: (() => void) | null
      } = {
        result: database,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      }
      queueMicrotask(() => request.onsuccess?.())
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
  installDatabase()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('recent project store', () => {
  it('skips a row whose payload is not a serialized project', async () => {
    rows.set('bad', {
      projectId: 'bad',
      name: 'Broken',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json: 'not a serialized project',
      bytes: 24,
    })
    await expect(listRecentProjects()).resolves.toEqual([])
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

  it('reports the payload byte size instead of trusting stored metadata', async () => {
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
    expect(listed[0]?.bytes).toBeGreaterThan(0)
    expect(listed[0]?.bytes).toBe(new TextEncoder().encode(json).length)
  })

  it('ignores a forged stamped size and derives the payload size', async () => {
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
      jsonLength: json.length,
      mediaHashes: [],
    })
    const listed = await listRecentProjects()
    expect(listed[0]?.bytes).toBe(bytes)
  })

  it('recomputes when the stored length stamp does not match the payload', async () => {
    const doc = createDoc()
    const json = JSON.stringify(serializeDoc(doc))
    rows.set(doc.project.id, {
      projectId: doc.project.id,
      name: 'Bad stamp',
      updatedAt: '2026-01-01T00:00:00.000Z',
      savedAt: '2026-01-01T00:00:00.000Z',
      json,
      bytes: 1,
      jsonLength: 1,
      mediaHashes: [],
    })
    const listed = await listRecentProjects()
    expect(listed[0]?.bytes).toBe(new TextEncoder().encode(json).length)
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

  it('refuses a row whose payload names another project', async () => {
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
    await expect(listRecentProjects()).resolves.toEqual([])
    await expect(readRecentProject('row-project')).rejects.toThrow('another project')
    await expect(listRecentProjectMediaHashes('row-project')).rejects.toThrow('another project')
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
