/**
 * autosave-history-store.ts (0.37.0): the browser-bound IndexedDB snapshot
 * ring behind File > Version History.
 *
 * A snapshot is a full serialized project plus small metadata. Records are
 * scoped by project id AND durable document identity: a same-id replacement
 * starts a new document and must not reuse the previous document's rows.
 * `projectEpoch` is stored as metadata so a reload does not look like a new
 * document. Budgets are per project. Corrupt records are refused on read,
 * never thrown into the UI.
 */
import { AUTOSAVE_HISTORY_BYTES, AUTOSAVE_HISTORY_LIMIT } from './constants'
import { collectMediaHashes } from './media-cleanup-plan'
import { beginMediaActivityWhenIdle, endMediaActivity } from './media/persist'
import { planRetention, snapshotDedupeHash, stableTextHash } from './retention'
import { parseSerializedDoc, serializeDoc, SERIALIZATION_VERSION } from './serialization'
import type { Doc } from './types'

const DB_NAME = 'videoh-autosave-history'
const DB_VERSION = 1
const STORE_NAME = 'snapshots'

export type SnapshotReason = 'manual' | 'install' | 'checkpoint' | 'snapshot'

export interface SnapshotRecord {
  id: string
  projectId: string
  /** Durable document identity; absent on records written before 0.37.0. */
  documentId?: string
  projectEpoch: number
  name: string
  savedAt: string
  reason: SnapshotReason
  version: number
  json: string
  bytes: number
  /** Hashes the snapshot references, so cleanup need not parse the whole JSON. */
  mediaHashes?: string[]
  /** Stable hash of the savedAt-free JSON, so dedupe need not re-parse it. */
  dedupeKey?: string
}

const REASONS: readonly SnapshotReason[] = ['manual', 'install', 'checkpoint', 'snapshot']

/** The metadata retention needs; never the payload. */
interface SnapshotSummary {
  id: string
  projectId: string
  documentId?: string
  savedAt: string
  bytes: number
  dedupeKey?: string
}

function summaryOf(record: SnapshotRecord): SnapshotSummary {
  return {
    id: record.id,
    projectId: record.projectId,
    documentId: record.documentId,
    savedAt: record.savedAt,
    bytes: record.bytes,
    dedupeKey: record.dedupeKey,
  }
}

/**
 * The record key and metadata are a trust boundary too. A row seeded for
 * project P must not install or shield a valid project Q, and a row for one
 * document must not claim another document's payload.
 */
function snapshotIdentityMatches(
  projectId: string,
  documentId: string | undefined,
  doc: Doc,
  json: string,
): boolean {
  if (doc.project.id !== projectId) return false
  // A row without a stored document id belongs to the project itself. An
  // explicit payload id must match that effective row id, never just any row
  // for the same project. The parser derives a stable id for a legacy payload
  // with no explicit id; that derived value is not a conflicting claim.
  const rowDocumentId = documentId ?? projectId
  const payloadDocumentId = doc.project.documentId
  // A legacy payload with no explicit id gets a stable derived id from the
  // parser. That value is not a conflicting claim when the row belongs to the
  // project itself, including a row that stored the project id as its document.
  if (payloadDocumentId?.startsWith('doc_legacy_')) {
    if (payloadDocumentId === `doc_legacy_${stableTextHash(json)}`) {
      return rowDocumentId === projectId
    }
  }
  return payloadDocumentId === rowDocumentId
}

export function snapshotHistorySupported(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!snapshotHistorySupported()) {
      reject(new Error('This browser cannot store version history'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' })
        store.createIndex('projectId', 'projectId')
        store.createIndex('projectEpoch', 'projectEpoch')
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open the version history'))
  })
}

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  return text.length
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `snap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

interface SnapshotShape {
  id: string
  projectId: string
  documentId?: string
  projectEpoch: number
  name: string
  savedAt: string
  reason: SnapshotReason
  version: number
  json: string
  storedBytes: unknown
  dedupeKey?: string
}

/** The record shape check every read pays before touching the UI. */
function snapshotShapeOf(raw: unknown): SnapshotShape | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id.trim() === '') return null
  if (typeof record.projectId !== 'string' || record.projectId.trim() === '') return null
  if (record.documentId !== undefined && typeof record.documentId !== 'string') return null
  if (typeof record.projectEpoch !== 'number' || !Number.isInteger(record.projectEpoch)) return null
  if (typeof record.name !== 'string') return null
  if (typeof record.savedAt !== 'string' || !Number.isFinite(Date.parse(record.savedAt)))
    return null
  if (typeof record.reason !== 'string' || !REASONS.includes(record.reason as SnapshotReason)) {
    return null
  }
  if (typeof record.version !== 'number' || !Number.isInteger(record.version)) return null
  if (typeof record.json !== 'string' || record.json.trim() === '') return null
  if (
    record.dedupeKey !== undefined &&
    (typeof record.dedupeKey !== 'string' || !/^[0-9a-f]{16}$/.test(record.dedupeKey))
  ) {
    return null
  }
  return {
    id: record.id,
    projectId: record.projectId,
    documentId: record.documentId,
    projectEpoch: record.projectEpoch,
    name: record.name,
    savedAt: record.savedAt,
    reason: record.reason as SnapshotReason,
    version: record.version,
    json: record.json,
    storedBytes: record.bytes,
    dedupeKey: record.dedupeKey,
  }
}

function parseSnapshotRecord(raw: unknown, validatePayload = true): SnapshotRecord | null {
  const shape = snapshotShapeOf(raw)
  if (!shape) return null
  if (validatePayload) {
    // A non-empty string is not a serialized project. Validate the payload on
    // reads so a corrupt or future-version row is refused when opened or
    // restored. Checkpoint writes use the shape check only.
    try {
      const doc = parseSerializedDoc(shape.json).doc
      if (!snapshotIdentityMatches(shape.projectId, shape.documentId, doc, shape.json)) return null
    } catch {
      return null
    }
  }
  // `mediaHashes` is only a cached cross-check. A stale or malformed list must
  // not make an otherwise readable snapshot unopenable or block cleanup; the
  // payload is the reference set.
  // The byte budget is a trust boundary: derive the size from the payload
  // instead of accepting an understated stored value.
  // The cached list is write-only: reads expose only validated fields, so an
  // untrusted value cannot masquerade as a checked string array.
  return {
    id: shape.id,
    projectId: shape.projectId,
    documentId: shape.documentId,
    projectEpoch: shape.projectEpoch,
    name: shape.name,
    savedAt: shape.savedAt,
    reason: shape.reason,
    version: shape.version,
    json: shape.json,
    bytes: byteLength(shape.json),
    dedupeKey: shape.dedupeKey,
  }
}

export type SnapshotListRecord = Omit<SnapshotRecord, 'json' | 'mediaHashes' | 'dedupeKey'>

/**
 * Metadata-only listing parse. The shape gate is shared with
 * `parseSnapshotRecord`, but the payload is not parsed. `bytes` is the stored
 * display value when finite and non-negative, else derived; the read path
 * still derives its own size.
 */
function parseSnapshotListRecord(raw: unknown): SnapshotListRecord | null {
  const shape = snapshotShapeOf(raw)
  if (!shape) return null
  const stored = shape.storedBytes
  return {
    id: shape.id,
    projectId: shape.projectId,
    documentId: shape.documentId,
    projectEpoch: shape.projectEpoch,
    name: shape.name,
    savedAt: shape.savedAt,
    reason: shape.reason,
    version: shape.version,
    bytes:
      typeof stored === 'number' && Number.isFinite(stored) && stored >= 0
        ? stored
        : byteLength(shape.json),
  }
}

export interface RecordSnapshotInput {
  doc: Doc
  projectEpoch: number
  name?: string
  reason: SnapshotReason
  savedAt?: string
}

/**
 * Serialize and record one snapshot. Returns the existing id when a snapshot
 * for the same project and epoch already holds an identical document (with
 * `savedAt` removed), so a restore or a repeated save does not add an
 * invisible duplicate. A record larger than the whole per-project budget is
 * skipped rather than evicting every older snapshot.
 */
export async function recordSnapshot(input: RecordSnapshotInput): Promise<string | null> {
  // A clean re-scans retained snapshot hashes before deleting. Hold media
  // activity from before the payload is captured until the row is committed,
  // so the scan cannot miss this snapshot and delete bytes it references.
  await beginMediaActivityWhenIdle()
  try {
    return await recordSnapshotLocked(input)
  } finally {
    endMediaActivity()
  }
}

async function recordSnapshotLocked(input: RecordSnapshotInput): Promise<string | null> {
  const savedAt = input.savedAt ?? new Date().toISOString()
  const json = JSON.stringify(serializeDoc(input.doc, savedAt))
  // Capture the reference set with the serialized text. The record write
  // awaits IndexedDB; recomputing later could pair this JSON with a doc that
  // an in-place caller changed in the meantime.
  const mediaHashes = collectMediaHashes(input.doc)
  // Capture the identity with the payload. The record write awaits
  // IndexedDB, and a caller that mutated its doc in place could otherwise
  // look up or store a different project than the serialized text.
  const projectId = input.doc.project.id
  const documentId = input.doc.project.documentId ?? projectId
  const name = (input.name ?? input.doc.project.name ?? 'Snapshot').trim() || 'Snapshot'
  const bytes = byteLength(json)
  if (bytes > AUTOSAVE_HISTORY_BYTES) return null
  const dedupeKey = snapshotDedupeHash(json)
  if (dedupeKey === null) throw new Error('Could not serialize the snapshot')
  const database = await openDatabase()
  try {
    return await new Promise<string | null>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const request = store.index('projectId').openCursor(projectId)
      const summaries: SnapshotSummary[] = []
      const duplicateRaw = new Map<string, unknown>()
      let failure: Error | null = null
      let resultId: string | null = null
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor) {
          try {
            const raw = cursor.value
            const parsed = parseSnapshotRecord(raw, false)
            if (parsed) {
              const key = parsed.dedupeKey ?? snapshotDedupeHash(parsed.json)
              summaries.push(summaryOf({ ...parsed, dedupeKey: key ?? undefined }))
              if (key === dedupeKey) duplicateRaw.set(parsed.id, raw)
            }
          } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error))
            return
          }
          cursor.continue()
          return
        }
        try {
          // Dedupe within the durable document, not one session epoch: epochs
          // are in-memory and reset on reload. A same-id replacement carries a
          // different documentId and must not reuse the old document's rows.
          const duplicates = summaries.filter(
            (record) =>
              record.projectId === projectId &&
              (record.documentId ?? record.projectId) === documentId &&
              record.dedupeKey === dedupeKey,
          )
          // A cached dedupe key only shortlists. The payload must still hash to
          // the same savedAt-free document before its id can stand for this
          // save, so a stale key cannot return another document's id.
          const invalid = new Set<string>()
          for (const candidate of duplicates) {
            const raw = duplicateRaw.get(candidate.id)
            if (raw === undefined) {
              invalid.add(candidate.id)
              continue
            }
            const readable = parseSnapshotRecord(raw)
            if (readable === null) {
              // A corrupt row with a matching key cannot stand for this save.
              invalid.add(candidate.id)
              continue
            }
            if (snapshotDedupeHash(readable.json) !== dedupeKey) continue
            resultId = candidate.id
            return
          }
          if (invalid.size > 0) {
            for (let index = summaries.length - 1; index >= 0; index -= 1) {
              if (invalid.has(summaries[index]!.id)) summaries.splice(index, 1)
            }
            for (const id of invalid) store.delete(id)
          }
          const record: SnapshotRecord = {
            id: randomId(),
            projectId,
            documentId,
            projectEpoch: input.projectEpoch,
            name,
            savedAt,
            reason: input.reason,
            version: SERIALIZATION_VERSION,
            json,
            bytes,
            mediaHashes,
            dedupeKey,
          }
          // Per-project cap: keep the newest by savedAt within both budgets.
          const { keep, evict } = planRetention(
            [...summaries, summaryOf(record)],
            AUTOSAVE_HISTORY_LIMIT,
            AUTOSAVE_HISTORY_BYTES,
            (candidate) => candidate.id === record.id,
          )
          // A refused write must not commit evictions for a replacement that
          // will not be stored. Check the incoming record first, then delete.
          if (!keep.some((candidate) => candidate.id === record.id)) {
            resultId = null
            return
          }
          for (const candidate of evict) store.delete(candidate.id)
          store.put(record)
          resultId = record.id
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
        }
      }
      request.onerror = () => reject(request.error ?? new Error('Version history storage failed'))
      transaction.oncomplete = () => {
        if (failure) reject(failure)
        else resolve(resultId)
      }
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Version history storage failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Version history storage aborted'))
    })
  } finally {
    database.close()
  }
}

/**
 * The parser-derived document id inside a stored payload, or null when the
 * payload cannot parse or fails the same project/document identity check as
 * `readSnapshot`. A listing fallback must not add a row that Restore refuses.
 */
function payloadDocumentIdOf(
  entry: unknown,
  projectId: string,
  storedDocumentId: string | undefined,
): string | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null
  const json = (entry as { json?: unknown }).json
  if (typeof json !== 'string') return null
  try {
    const doc = parseSerializedDoc(json).doc
    if (!snapshotIdentityMatches(projectId, storedDocumentId, doc, json)) return null
    return doc.project.documentId ?? null
  } catch {
    return null
  }
}

/** Snapshots for one project document, newest first. Listing reads metadata,
 * except a project-id legacy row, whose parsed payload must derive the requested
 * document id; an unreadable candidate goes to Storage recovery. Listed rows
 * with unreadable payloads are refused by `readSnapshot` on Restore and deletable.
 */
export async function listSnapshots(
  projectId: string,
  documentId?: string,
): Promise<SnapshotListRecord[]> {
  const database = await openDatabase()
  try {
    const raw = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).index('projectId').getAll(projectId)
      request.onsuccess = () => resolve(request.result as unknown[])
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Version history storage failed'))
    })
    const records: SnapshotListRecord[] = []
    for (const entry of raw) {
      const parsed = parseSnapshotListRecord(entry)
      if (!parsed || parsed.projectId !== projectId) continue
      // Records from before the durable identity fall back to the project id.
      const rowDocumentId = parsed.documentId ?? parsed.projectId
      if (documentId && rowDocumentId !== documentId) {
        // A project-id row predates the durable identity. Its payload's derived
        // id is the document it restores as, so check only those candidates.
        if (rowDocumentId !== projectId || !documentId.startsWith('doc_legacy_')) continue
        if (payloadDocumentIdOf(entry, projectId, parsed.documentId) !== documentId) continue
      }
      records.push(parsed)
    }
    return records.sort((a, b) => {
      const at = Date.parse(a.savedAt)
      const bt = Date.parse(b.savedAt)
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at
      if (Number.isFinite(at) !== Number.isFinite(bt)) return Number.isFinite(at) ? -1 : 1
      return b.savedAt.localeCompare(a.savedAt)
    })
  } finally {
    database.close()
  }
}

/**
 * Every media hash a project's retained snapshots need, for the cleanup
 * reference set. The payload is always parsed: a cached `mediaHashes` list is
 * only a cross-check, because an empty or stale list could otherwise omit a
 * reference and let cleanup delete a restorable snapshot's media. Any row for
 * the project that cannot be read throws, so the caller blocks cleanup instead
 * of deleting on a partial reference set.
 */
export async function listSnapshotMediaHashes(projectId: string): Promise<string[]> {
  const database = await openDatabase()
  try {
    const raw = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).index('projectId').getAll(projectId)
      request.onsuccess = () => resolve(request.result as unknown[])
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Version history storage failed'))
    })
    const hashes = new Set<string>()
    for (const entry of raw) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new Error('A saved version row is unreadable')
      }
      if ((entry as { projectId?: unknown }).projectId !== projectId) continue
      const record = parseSnapshotRecord(entry, false)
      if (!record) throw new Error('A saved version row is unreadable')
      // The payload is the complete reference set. A cached list is not
      // trusted on its own; a corrupt payload or one whose identity disagrees
      // with the row fails the whole scan closed, so the explicit recovery
      // action can remove that row.
      const doc = snapshotDoc(record)
      if (!snapshotIdentityMatches(record.projectId, record.documentId, doc, record.json)) {
        throw new Error('A saved version row does not match its project identity')
      }
      for (const hash of collectMediaHashes(doc)) hashes.add(hash)
    }
    return [...hashes]
  } finally {
    database.close()
  }
}

/**
 * Delete rows for one project that cannot be read as a snapshot. A corrupt or
 * future-version row is listed by `listSnapshots` and refused on Restore, but
 * still blocks cleanup through `listSnapshotMediaHashes`; this is the explicit
 * UI recovery path. Readable rows, including other retained documents, are left
 * alone.
 */
export async function clearUnreadableSnapshots(projectId: string): Promise<number> {
  const database = await openDatabase()
  try {
    return await new Promise<number>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const request = store.index('projectId').openCursor(projectId)
      let removed = 0
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        let readable = false
        try {
          readable = parseSnapshotRecord(cursor.value) !== null
        } catch {
          readable = false
        }
        if (!readable) {
          cursor.delete()
          removed += 1
        }
        cursor.continue()
      }
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Version history storage failed'))
      transaction.oncomplete = () => resolve(removed)
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Version history storage failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Version history storage aborted'))
    })
  } finally {
    database.close()
  }
}

/** One snapshot by id, validated, or null. */
export async function readSnapshot(id: string): Promise<SnapshotRecord | null> {
  const database = await openDatabase()
  try {
    const raw = await new Promise<unknown>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).get(id)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () =>
        reject(request.error ?? transaction.error ?? new Error('Version history storage failed'))
    })
    return parseSnapshotRecord(raw)
  } finally {
    database.close()
  }
}

/** Delete one snapshot. */
export async function deleteSnapshot(id: string): Promise<void> {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).delete(id)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Version history delete failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Version history delete aborted'))
    })
  } finally {
    database.close()
  }
}

/** Delete every snapshot for a project (all epochs). */
export async function clearSnapshots(projectId: string, documentId?: string): Promise<void> {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      // The projectId index limits the scan to this project's rows; the parsed
      // filter below still guards a malformed or mismatched record.
      const request = store.index('projectId').getAll(projectId)
      request.onsuccess = () => {
        for (const raw of request.result as unknown[]) {
          // Delete by the primary key without validating the payload: a row
          // whose JSON or hash list is corrupt is exactly what Clear needs to
          // remove. The index already scoped the scan to this project.
          if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
          const record = raw as Record<string, unknown>
          if (record.projectId !== projectId) continue
          if (documentId) {
            const recordDocument =
              typeof record.documentId === 'string' ? record.documentId : record.projectId
            if (recordDocument !== documentId) continue
          }
          // A corrupt row can carry any valid IndexedDB key, not only the
          // string ids this store mints. The index row always has one, so
          // delete every match instead of leaving a numeric key behind.
          const key = record.id
          if (key !== undefined && key !== null) store.delete(key as IDBValidKey)
        }
      }
      transaction.oncomplete = () => resolve()
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Version history clear failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Version history clear aborted'))
    })
  } finally {
    database.close()
  }
}

/**
 * Parse a stored snapshot back into a Doc with the same validation the open
 * path applies. The dialog uses this to build the restore File; a corrupt
 * record refuses instead of installing garbage.
 */
export function snapshotDoc(record: SnapshotRecord): Doc {
  return parseSerializedDoc(record.json).doc
}
