/**
 * recent-projects-store.ts (0.37.0): the browser-bound IndexedDB recent list.
 *
 * Records are keyed by project id and hold a full serialized project, so a
 * recent project opens without a file picker. Budgets are global: 10 entries
 * and 200 MB. A corrupt payload is listed and refused on open, while a
 * metadata-invalid row or oversized record is skipped without evicting the rest.
 *
 * Listing walks a cursor and returns stored metadata without parsing payloads;
 * the dialog reads one payload through `readRecentProject` when it opens it,
 * which validates the payload and its project identity. Retention also works
 * from metadata.
 */
import { RECENT_PROJECTS_BYTES, RECENT_PROJECTS_LIMIT } from './constants'
import { collectMediaHashes } from './media-cleanup-plan'
import { isValidContentHash } from './project-validation'
import { planRetention } from './retention'
import { parseSerializedDoc, serializeDoc } from './serialization'
import type { Doc } from './types'

const DB_NAME = 'videoh-recent-projects'
const DB_VERSION = 1
const STORE_NAME = 'projects'

/** The fields the recent list renders and retains; no project payload. */
export interface RecentProjectSummary {
  projectId: string
  name: string
  updatedAt: string
  savedAt: string
  bytes: number
  /**
   * Cached content hashes for the retained copy. Listing copies them only when
   * the cache is fully valid, so they may be empty for a readable legacy row.
   * Cleanup must use `listRecentProjectMediaHashes`, which derives the set from
   * the payload.
   */
  mediaHashes: string[]
}

export interface RecentProjectRecord extends RecentProjectSummary {
  json: string
}

export function recentProjectsSupported(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!recentProjectsSupported()) {
      reject(new Error('This browser cannot store recent projects'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'projectId' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open recent projects'))
  })
}

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  return text.length
}

/**
 * A cached hash list is usable only when it is dense and every entry is a
 * valid hash. Copy and validate in one pass so a sparse hole reads as
 * undefined and an invalid entry stops the copy.
 */
function cachedContentHashes(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const hashes: string[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const value: unknown = raw[index]
    if (!isValidContentHash(value)) return null
    hashes.push(value)
  }
  return hashes
}

interface RecentProjectShape {
  projectId: string
  name: string
  updatedAt: string
  savedAt: string
  json: string
  storedBytes: unknown
  cachedHashes: unknown
}

/** The metadata and payload fields both the listing and open parsers require. */
function recentProjectShapeOf(raw: unknown): RecentProjectShape | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.projectId !== 'string' || record.projectId.trim() === '') return null
  if (typeof record.name !== 'string') return null
  if (typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt))) {
    return null
  }
  if (typeof record.savedAt !== 'string' || !Number.isFinite(Date.parse(record.savedAt))) {
    return null
  }
  if (typeof record.json !== 'string' || record.json.trim() === '') return null
  return {
    projectId: record.projectId,
    name: record.name,
    updatedAt: record.updatedAt,
    savedAt: record.savedAt,
    json: record.json,
    storedBytes: record.bytes,
    cachedHashes: record.mediaHashes,
  }
}

/** Retention only needs validated metadata and the actual payload byte size. */
function parseRecentProjectRetention(raw: unknown): RecentProjectSummary | null {
  const shape = recentProjectShapeOf(raw)
  if (!shape) return null
  return {
    projectId: shape.projectId,
    name: shape.name,
    updatedAt: shape.updatedAt,
    savedAt: shape.savedAt,
    bytes: byteLength(shape.json),
    mediaHashes: cachedContentHashes(shape.cachedHashes) ?? [],
  }
}

/** Parse the selected copy once for open, reusing its doc for hashes and identity. */
function parseRecentProjectForOpen(raw: unknown): { record: RecentProjectRecord; doc: Doc } | null {
  const shape = recentProjectShapeOf(raw)
  if (!shape) return null
  let doc: Doc
  try {
    doc = parseSerializedDoc(shape.json).doc
  } catch {
    return null
  }
  const cached = cachedContentHashes(shape.cachedHashes)
  return {
    record: {
      projectId: shape.projectId,
      name: shape.name,
      updatedAt: shape.updatedAt,
      savedAt: shape.savedAt,
      json: shape.json,
      bytes: byteLength(shape.json),
      mediaHashes: cached ?? collectMediaHashes(doc),
    },
    doc,
  }
}

/**
 * Shape-only listing parse. The field checks mirror `parseRecentProject`, but
 * the payload is not parsed: a row is listed from metadata and validated only
 * when `readRecentProject` opens it. `bytes` is the stored display value when
 * finite and non-negative, else derived; `mediaHashes` is copied only when the
 * cached list is fully valid.
 */
function parseRecentProjectSummary(raw: unknown): RecentProjectSummary | null {
  const shape = recentProjectShapeOf(raw)
  if (!shape) return null
  const bytes =
    typeof shape.storedBytes === 'number' &&
    Number.isFinite(shape.storedBytes) &&
    shape.storedBytes >= 0
      ? shape.storedBytes
      : byteLength(shape.json)
  const mediaHashes = cachedContentHashes(shape.cachedHashes) ?? []
  return {
    projectId: shape.projectId,
    name: shape.name,
    updatedAt: shape.updatedAt,
    savedAt: shape.savedAt,
    bytes,
    mediaHashes,
  }
}

function summaryOf(record: RecentProjectRecord): RecentProjectSummary {
  return {
    projectId: record.projectId,
    name: record.name,
    updatedAt: record.updatedAt,
    savedAt: record.savedAt,
    bytes: record.bytes,
    mediaHashes: record.mediaHashes,
  }
}

export type RecentProjectReferenceStatus = 'missing' | 'readable' | 'unreadable'

type RecentProjectReference =
  | { status: 'missing' }
  | { status: 'unreadable'; reason: 'corrupt' | 'project' }
  | { status: 'readable'; doc: Doc }

/**
 * The cleanup reference set only needs the stored payload and its project
 * identity. Metadata such as the display name or date does not block cleanup,
 * so this deliberately matches `listRecentProjectMediaHashes`.
 */
function recentProjectReference(raw: unknown, projectId: string): RecentProjectReference {
  if (raw === undefined) return { status: 'missing' }
  if (typeof raw !== 'object' || raw === null) {
    return { status: 'unreadable', reason: 'corrupt' }
  }
  const json = (raw as { json?: unknown }).json
  if (typeof json !== 'string' || json.trim() === '') {
    return { status: 'unreadable', reason: 'corrupt' }
  }
  try {
    const doc = parseSerializedDoc(json).doc
    if (doc.project.id !== projectId) return { status: 'unreadable', reason: 'project' }
    return { status: 'readable', doc }
  } catch {
    return { status: 'unreadable', reason: 'corrupt' }
  }
}

/**
 * Record one project, replacing the entry with the same id. Evicts the oldest
 * entries until both the count and byte budgets hold.
 */
export async function recordRecentProject(
  doc: Doc,
  savedAt = new Date().toISOString(),
): Promise<void> {
  if (typeof doc.project.id !== 'string' || doc.project.id.trim() === '') return
  const json = JSON.stringify(serializeDoc(doc, savedAt))
  const bytes = byteLength(json)
  if (bytes > RECENT_PROJECTS_BYTES) return
  const record: RecentProjectRecord = {
    projectId: doc.project.id,
    name: doc.project.name || 'Untitled Project',
    updatedAt: savedAt,
    savedAt,
    json,
    bytes,
    mediaHashes: collectMediaHashes(doc),
  }
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const request = store.openCursor()
      const existing: RecentProjectSummary[] = []
      let failure: Error | null = null
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor) {
          try {
            const parsed = parseRecentProjectRetention(cursor.value)
            if (parsed) existing.push(parsed)
          } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error))
            return
          }
          cursor.continue()
          return
        }
        try {
          const previous = existing.find((candidate) => candidate.projectId === record.projectId)
          const merged = [
            summaryOf(record),
            ...existing.filter((candidate) => candidate.projectId !== record.projectId),
          ]
          const incoming = (candidate: RecentProjectSummary) =>
            candidate.projectId === record.projectId
          const commit = (keep: RecentProjectSummary[], evict: RecentProjectSummary[]) => {
            // A refused write must not commit evictions for a replacement that
            // will not be stored. Check the incoming record first, then delete.
            if (!keep.some((candidate) => candidate.projectId === record.projectId)) {
              failure = new Error('The recent project list is full')
              return
            }
            for (const candidate of evict) store.delete(candidate.projectId)
            store.put(record)
          }
          const planAndStore = () => {
            const first = planRetention(
              merged,
              RECENT_PROJECTS_LIMIT,
              RECENT_PROJECTS_BYTES,
              incoming,
            )
            if (first.evict.length === 0) {
              commit(first.keep, first.evict)
              return
            }
            // Eviction is the only time retention needs payload readability.
            // Read one stored copy at a time, then prefer readable projects
            // over unreadable rows while both budgets still apply.
            const candidates = merged.filter(
              (candidate) => candidate.projectId !== record.projectId,
            )
            const unreadable = new Set<string>()
            const classify = (index: number) => {
              if (index >= candidates.length) {
                const plan = planRetention(
                  merged,
                  RECENT_PROJECTS_LIMIT,
                  RECENT_PROJECTS_BYTES,
                  incoming,
                  (candidate) => !unreadable.has(candidate.projectId),
                )
                commit(plan.keep, plan.evict)
                return
              }
              const candidate = candidates[index]!
              const read = store.get(candidate.projectId)
              read.onsuccess = () => {
                if (
                  recentProjectReference(read.result, candidate.projectId).status !== 'readable'
                ) {
                  unreadable.add(candidate.projectId)
                }
                classify(index + 1)
              }
              read.onerror = () => {
                failure = read.error ?? new Error('Recent project storage failed')
              }
            }
            classify(0)
          }
          // A slow older save can finish after a newer save. Its captured
          // savedAt is earlier, so it must not replace a readable newer payload.
          // A corrupt newer row is not worth keeping over this readable copy.
          if (previous && Date.parse(previous.savedAt) > Date.parse(record.savedAt)) {
            const read = store.get(record.projectId)
            read.onsuccess = () => {
              if (recentProjectReference(read.result, record.projectId).status === 'readable') {
                return
              }
              planAndStore()
            }
            read.onerror = () => {
              failure = read.error ?? new Error('Recent project storage failed')
            }
            return
          }
          planAndStore()
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
        }
      }
      request.onerror = () => reject(request.error ?? new Error('Recent project storage failed'))
      transaction.oncomplete = () => {
        if (failure) reject(failure)
        else resolve()
      }
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Recent project storage failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Recent project storage aborted'))
    })
  } finally {
    database.close()
  }
}

/**
 * Every metadata-valid recent project, newest first. The payload is not parsed
 * here; a corrupt, future-version, or cross-project copy is listed and refused
 * by `readRecentProject`, so Remove can recover the row.
 */
export async function listRecentProjects(): Promise<RecentProjectSummary[]> {
  const database = await openDatabase()
  try {
    const records = await new Promise<RecentProjectSummary[]>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).openCursor()
      const listed: RecentProjectSummary[] = []
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        const parsed = parseRecentProjectSummary(cursor.value)
        if (parsed) listed.push(parsed)
        cursor.continue()
      }
      request.onerror = () => reject(request.error ?? new Error('Recent project storage failed'))
      transaction.oncomplete = () => resolve(listed)
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Recent project storage failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Recent project storage aborted'))
    })
    return records.sort((a, b) => {
      const at = Date.parse(a.updatedAt)
      const bt = Date.parse(b.updatedAt)
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at
      if (Number.isFinite(at) !== Number.isFinite(bt)) return Number.isFinite(at) ? -1 : 1
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  } finally {
    database.close()
  }
}

/** Read and validate one stored project when the user chooses to open it. */
export async function readRecentProject(projectId: string): Promise<RecentProjectRecord> {
  const database = await openDatabase()
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).get(projectId)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Recent project storage failed'))
    })
    const parsed = parseRecentProjectForOpen(raw)
    if (!parsed) throw new Error('The recent project copy is unreadable')
    if (parsed.doc.project.id !== parsed.record.projectId) {
      throw new Error('The recent project copy belongs to another project')
    }
    return parsed.record
  } finally {
    database.close()
  }
}

/** Media hashes a retained recent copy still needs, for cleanup protection. */
export async function listRecentProjectMediaHashes(projectId: string): Promise<string[]> {
  const database = await openDatabase()
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).get(projectId)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Recent project storage failed'))
    })
    if (raw === undefined) return []
    const reference = recentProjectReference(raw, projectId)
    if (reference.status === 'missing') return []
    if (reference.status === 'unreadable') {
      throw new Error(
        reference.reason === 'project'
          ? 'The recent project copy belongs to another project'
          : 'The recent project copy is unreadable',
      )
    }
    // The payload is the reference set. Metadata and the cached hash list are
    // not trusted here: a row that listing skips for a bad name or date must
    // still not block cleanup.
    return collectMediaHashes(reference.doc)
  } finally {
    database.close()
  }
}

/**
 * Whether the retained copy can supply cleanup references. A read failure
 * rejects; only a successfully read row can be classified unreadable.
 */
export async function recentProjectReferenceStatus(
  projectId: string,
): Promise<RecentProjectReferenceStatus> {
  const database = await openDatabase()
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).get(projectId)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Recent project storage failed'))
    })
    return recentProjectReference(raw, projectId).status
  } finally {
    database.close()
  }
}

export type RecentProjectRecovery = 'deleted' | 'readable' | 'missing'

/**
 * Remove the retained copy for one project only when it still cannot supply
 * cleanup references. Re-reads and revalidates inside the write transaction,
 * so a copy repaired after the preflight is kept. A storage failure rejects
 * before any delete.
 */
export async function deleteUnreadableRecentProject(
  projectId: string,
): Promise<RecentProjectRecovery> {
  const database = await openDatabase()
  try {
    return await new Promise<RecentProjectRecovery>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const request = store.get(projectId)
      let result: RecentProjectRecovery = 'missing'
      request.onsuccess = () => {
        try {
          const reference = recentProjectReference(request.result, projectId)
          if (reference.status === 'readable') {
            result = 'readable'
            return
          }
          if (reference.status === 'missing') return
          store.delete(projectId)
          result = 'deleted'
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Recent project storage failed'))
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Recent project storage failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Recent project storage aborted'))
    })
  } finally {
    database.close()
  }
}

/** Remove one entry. */
export async function deleteRecentProject(projectId: string): Promise<void> {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).delete(projectId)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Recent project delete failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Recent project delete aborted'))
    })
  } finally {
    database.close()
  }
}

/** Remove every entry. */
export async function clearRecentProjects(): Promise<void> {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).clear()
      transaction.oncomplete = () => resolve()
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Recent project clear failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Recent project clear aborted'))
    })
  } finally {
    database.close()
  }
}
