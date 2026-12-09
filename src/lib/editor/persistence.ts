import { isTransientActive, editorStore } from './store'
import { parseSerializedDoc, serializeDoc } from './serialization'
import {
  clearPendingInstallRecord,
  readPendingInstallRecords,
  recordInstalledImport,
  readPendingInstallStatus,
  writePendingInstallRecord,
} from './media/installed-registry'
import type { PendingInstallRecord } from './media/installed-registry'
import type { Doc, PendingRestore } from './types'

/**
 * Local autosave, and the cross-tab ownership that makes an imported bundle
 * survive (0.28.0).
 *
 * The slot is one localStorage key shared by every window: importing a project
 * replaces it for good. An older tab that is still editing would otherwise
 * write its pre-import document back a moment later. Every writer therefore
 * takes the same Web Lock (or an IndexedDB transaction fallback), re-reads the
 * ownership record, and refuses to write when another tab owns the slot.
 *
 * Ownership is claimed by a bundle import before installation. It is held
 * until the page unloads (a heartbeat keeps the record fresh); other tabs pause
 * their autosave, acknowledge, and stay paused until they reload. A record that
 * stops being refreshed can be taken over by the next import. A reload of the
 * owner keeps its session id and resume token and reclaims the record only when
 * no old page answers and the epoch is unchanged.
 *
 * Object URLs are never persisted; restored assets start "missing".
 */

const AUTOSAVE_KEY = 'web-video-editor:autosave:v1'
const OWNER_KEY = 'web-video-editor:autosave-owner:v1'
/**
 * Generation marker written by a project-scoped slot write (a bundle import
 * or its retry). A tab that observed an older marker must not overwrite the
 * slot, even when it missed the pause and the owner record is gone.
 */
const IMPORT_KEY = 'web-video-editor:autosave-import:v1'
const SESSION_KEY = 'web-video-editor:autosave-session:v1'
const DEBOUNCE_MS = 800

/** Web Locks names and the BroadcastChannel used for pause/resume. */
export const AUTOSAVE_LOCK_NAME = 'videoh-autosave:v1'
export const AUTOSAVE_CHANNEL_NAME = 'web-video-editor:autosave-channel:v1'
const PRESENCE_PREFIX = 'videoh-autosave-tab:'
const LEASE_MS = 15_000
const HEARTBEAT_MS = 5_000
const PAUSE_TIMEOUT_MS = 2_000
const PROBE_TIMEOUT_MS = 250
const RETRY_MS = 3_000
const MAX_RETRIES = 5

/** Writes the doc to localStorage. Returns false on quota/serialization errors. */
export function writeAutosave(doc: Doc): boolean {
  try {
    const json = JSON.stringify(serializeDoc(doc))
    localStorage.setItem(AUTOSAVE_KEY, json)
    coordination.knownSlotRaw = json
    return true
  } catch {
    return false
  }
}

/** Reads the raw autosaved JSON (or null). */
export function readAutosave(): string | null {
  try {
    return localStorage.getItem(AUTOSAVE_KEY)
  } catch {
    return null
  }
}

/**
 * Reads the raw autosaved JSON, letting a storage failure throw. Callers that
 * compare ownership state must distinguish "no slot" from "cannot read the
 * slot"; the tolerant reader above would turn both into null.
 */
export function readAutosaveOrThrow(): string | null {
  return localStorage.getItem(AUTOSAVE_KEY)
}

function readImportFence(): string | null {
  try {
    return localStorage.getItem(IMPORT_KEY)
  } catch {
    return null
  }
}

function writeImportFence(token: string): boolean {
  try {
    localStorage.setItem(IMPORT_KEY, token)
    return true
  } catch {
    return false
  }
}

export async function clearAutosave(expectedRaw?: string): Promise<void> {
  // A paused tab must not erase the project another tab just imported: its
  // Discard button acts on a banner for the pre-import document.
  if (isAutosavePaused()) return
  try {
    await withAutosaveSection(() => {
      // A live record names the tab whose project owns the slot now.
      const record = readOwnerRecord()
      if (record && record.tabId !== tabId && recordIsFresh(record)) return
      const current = readAutosave()
      if (current === null) return
      // Discard acts on one banner. Never delete a newer restore that landed
      // after that banner was captured.
      if (expectedRaw !== undefined && current !== expectedRaw) return
      localStorage.removeItem(AUTOSAVE_KEY)
      coordination.knownSlotRaw = null
    })
  } catch {
    // A failed coordination section leaves the slot in place, which is safe.
  }
}

/**
 * Validates autosaved JSON and returns the parsed restore object, or null.
 * Parsing happens once here: the banner stores this typed object, and the
 * restore path installs its doc without re-parsing the raw text.
 */
export function readValidAutosave(): PendingRestore | null {
  const json = readAutosave()
  coordination.knownSlotRaw = json
  if (!json) return null
  try {
    const { doc, warnings } = parseSerializedDoc(json)
    return { doc, warnings, raw: json }
  } catch {
    return null
  }
}

// autosave ownership and the pause handshake

interface OwnerRecord {
  tabId: string
  sessionId: string
  tokenHash: string
  epoch: number
  heartbeatAt: number
}

interface SessionIdentity {
  sessionId: string
  tokenHash: string
}

export type AutosaveClaimResult = { ok: true; epoch: number } | { ok: false; reason: string }
export type AutosavePauseResult =
  { ok: true; requestId: string } | { ok: false; reason: string; requestId: string }
export type AutosaveWriteResult = 'saved' | 'read-only' | 'error' | 'superseded'

interface PendingPause {
  expected: Set<string>
  acked: Set<string>
  timer: ReturnType<typeof setTimeout>
  finish: (result: AutosavePauseResult) => void
}

interface PendingProbe {
  timer: ReturnType<typeof setTimeout>
  resolve: (present: boolean) => void
}

type AutosaveRetryKind = 'payload' | 'pending'

interface AutosaveRetry {
  kind: AutosaveRetryKind
  /** Captured payload for a slot-only retry; null for a pending-install pass. */
  json: string | null
  attempts: number
  seq: number
  /** The project the retry belongs to, or null for a plain slot retry. */
  projectId: string | null
  /** True when the caller explicitly asked this pass to write the live slot. */
  slotOwed: boolean
  /** Document epoch captured with an explicit slot request, or null. */
  slotEpoch: number | null
  /** True when the payload keeps project-scoped import write semantics. */
  importScoped: boolean
  /** A slot write requested while this pass is running, for its successor. */
  nextSlot: { projectId: string; epoch: number; seq?: number } | null
  /** True once the timer fired and the pass owns its completion. */
  running: boolean
  timer: ReturnType<typeof setTimeout>
}

/**
 * Everything one coordination session owns. Resetting disposes this record and
 * installs a fresh one, so a new field cannot be forgotten by a hand-maintained
 * reset list. `tabId` and `session` stay module constants.
 * `coordinationGeneration`, `heartbeatInstance`, and `claimSequence` are
 * monotonic sentinels and are carried forward by the factory. `ourEpoch` is
 * also carried, so a stale import cannot release a replacement claim after a
 * reset reuses the same epoch number.
 */
interface CoordinationState {
  knownSlotRaw: string | null | undefined
  knownImportFence: string | null | undefined
  initialized: boolean
  channel: BroadcastChannel | null
  detachListeners: (() => void) | null
  owns: boolean
  ourEpoch: number
  paused: boolean
  importedAway: boolean
  readOnly: boolean
  heartbeat: ReturnType<typeof setInterval> | null
  cancelPendingWrite: (() => void) | null
  localWrites: Promise<unknown>
  pendingPauses: Map<string, PendingPause>
  pendingProbes: Map<string, PendingProbe>
  ownershipProbeGeneration: number | null
  ownerWriteFailed: boolean
  ownershipRecheck: ReturnType<typeof setTimeout> | null
  resumeAfterTransient: boolean
  probeHeldSave: boolean
  transientWriteSeq: number | null
  claimSequence: number
  coordinationGeneration: number
  /** True between a mount teardown and the next mount; blocks new retry timers. */
  disposed: boolean
  pendingInstalls: Map<string, PendingInstallRecord>
  /**
   * Attempts consumed per pending install, keyed by project id and then
   * install id. Exhausted entries survive so a capped install keeps its budget
   * while a newer install starts fresh.
   */
  pendingInstallAttempts: Map<string, Map<string, number>>
  /**
   * Slot-only retry attempts per project, independent of per-install budgets.
   * A project reaches its own cap without closing another project's registry
   * work or install budget.
   */
  slotRetryAttempts: Map<string, number>
  pendingImportFence: { projectId: string; token: string } | null
  retry: AutosaveRetry | null
  writeSeq: number
  committedSeq: number
  activePauses: Map<string, number>
  pauseRecoveryTimers: Map<string, ReturnType<typeof setTimeout>>
  releasePresence: (() => void) | null
  heartbeatInstance: number
}

function createCoordinationState(previous?: CoordinationState): CoordinationState {
  return {
    knownSlotRaw: undefined,
    knownImportFence: undefined,
    initialized: false,
    channel: null,
    detachListeners: null,
    owns: false,
    ourEpoch: previous?.ourEpoch ?? 0,
    paused: false,
    importedAway: false,
    readOnly: false,
    heartbeat: null,
    cancelPendingWrite: null,
    localWrites: Promise.resolve(),
    pendingPauses: new Map(),
    pendingProbes: new Map(),
    ownershipProbeGeneration: null,
    ownerWriteFailed: false,
    ownershipRecheck: null,
    resumeAfterTransient: false,
    probeHeldSave: false,
    transientWriteSeq: null,
    claimSequence: previous?.claimSequence ?? 0,
    coordinationGeneration: previous?.coordinationGeneration ?? 0,
    disposed: false,
    pendingInstalls: new Map(),
    pendingInstallAttempts: new Map(),
    slotRetryAttempts: new Map(),
    pendingImportFence: null,
    retry: null,
    writeSeq: 0,
    committedSeq: 0,
    activePauses: new Map(),
    pauseRecoveryTimers: new Map(),
    releasePresence: null,
    heartbeatInstance: previous?.heartbeatInstance ?? 0,
  }
}

let tabId = `tab-${randomToken()}`
const session = readSessionIdentity()

/** A pause outlives the owner's lease by this long before recovery checks it. */
const PAUSE_RECOVERY_MS = LEASE_MS + 5_000

let coordination = createCoordinationState()
const locallyCreatedPending = new WeakSet<PendingInstallRecord>()
const mirroredPending = new WeakSet<PendingInstallRecord>()

function randomToken(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Test hook: simulate a full page load with a new tab identity. */
export function rotateTabIdForTests(): void {
  tabId = `tab-${randomToken()}`
}

/** A stable non-reversible tag for the session's resume token. */
function tokenHash(token: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < token.length; index += 1) {
    hash = Math.imul(hash ^ token.charCodeAt(index), 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function readSessionIdentity(): SessionIdentity {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as { sessionId?: unknown }).sessionId === 'string' &&
        typeof (parsed as { token?: unknown }).token === 'string'
      ) {
        const record = parsed as { sessionId: string; token: string }
        return { sessionId: record.sessionId, tokenHash: tokenHash(record.token) }
      }
    }
  } catch {
    // Private mode or blocked storage: fall back to a per-page identity.
  }
  const fresh = { sessionId: `session-${randomToken()}`, token: randomToken() }
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(fresh))
  } catch {
    // The in-memory identity still works for this page.
  }
  return { sessionId: fresh.sessionId, tokenHash: tokenHash(fresh.token) }
}

function now(): number {
  return Date.now()
}

function recordIsFresh(record: OwnerRecord): boolean {
  return now() - record.heartbeatAt < LEASE_MS
}

function readOwnerRecord(): OwnerRecord | null {
  try {
    const raw = localStorage.getItem(OWNER_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Partial<OwnerRecord>
    if (
      typeof record.tabId !== 'string' ||
      typeof record.sessionId !== 'string' ||
      typeof record.tokenHash !== 'string' ||
      typeof record.epoch !== 'number' ||
      !Number.isInteger(record.epoch) ||
      record.epoch < 0 ||
      typeof record.heartbeatAt !== 'number' ||
      !Number.isFinite(record.heartbeatAt)
    ) {
      return null
    }
    return record as OwnerRecord
  } catch {
    return null
  }
}

function writeOwnerRecord(record: OwnerRecord): boolean {
  try {
    localStorage.setItem(OWNER_KEY, JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

function clearOwnerRecordIfOurs(): void {
  const record = readOwnerRecord()
  if (record?.tabId !== tabId) return
  try {
    localStorage.removeItem(OWNER_KEY)
  } catch {
    // ignore
  }
}

function lockManager(): LockManager | null {
  if (typeof navigator === 'undefined') return null
  const locks = navigator.locks
  return locks && typeof locks.request === 'function' ? locks : null
}

/** True when a cross-tab section can be serialized by Web Locks or IndexedDB. */
function hasAutosaveSerialization(): boolean {
  return lockManager() !== null || typeof indexedDB !== 'undefined'
}

class AutosaveCoordinationError extends Error {
  constructor() {
    super('Autosave coordination is unavailable')
    this.name = 'AutosaveCoordinationError'
  }
}

interface SectionOptions {
  /**
   * Refuse to run outside a real lock or transaction when the section mutates
   * shared state. A function is re-evaluated at the fallback, so a requirement
   * that appeared while the IDB path was opening still fails closed.
   */
  requireSerialization?: boolean | (() => boolean)
}

/**
 * Serializes an ownership check and slot write across tabs. Web Locks is the
 * primary mechanism; without it, one IndexedDB readwrite transaction holds the
 * section so another tab's transaction cannot interleave. The section must be
 * synchronous: IDB transactions end when the task yields.
 *
 * `requireSerialization` fails closed when the IDB path cannot run the section
 * inside a transaction. It is used by ownership and registry mutations: the
 * old direct fallback let two tabs claim the same slot when IDB was present but
 * broken.
 */
async function withAutosaveSection<T>(section: () => T, options: SectionOptions = {}): Promise<T> {
  const locks = lockManager()
  if (locks) {
    return locks.request(AUTOSAVE_LOCK_NAME, { mode: 'exclusive' }, async () => section())
  }
  return withIdbSection(section, options)
}

function withIdbSection<T>(section: () => T, options: SectionOptions = {}): Promise<T> {
  const requireSerialization = () =>
    typeof options.requireSerialization === 'function'
      ? options.requireSerialization()
      : (options.requireSerialization ?? false)
  const direct = (): Promise<T> => {
    if (requireSerialization()) return Promise.reject(new AutosaveCoordinationError())
    try {
      return Promise.resolve(section())
    } catch (error) {
      return Promise.reject(error)
    }
  }
  if (typeof indexedDB === 'undefined') return direct()
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let ran = false
    let result: T
    const settle = (action: () => void) => {
      if (settled) return
      settled = true
      action()
    }
    const runDirect = () => {
      if (ran) return
      if (requireSerialization()) {
        settle(() => reject(new AutosaveCoordinationError()))
        return
      }
      ran = true
      try {
        result = section()
        settle(() => resolve(result))
      } catch (error) {
        settle(() => reject(error))
      }
    }
    const open = indexedDB.open('web-video-editor-autosave', 1)
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('sections')) {
        open.result.createObjectStore('sections')
      }
    }
    open.onerror = () => runDirect()
    open.onsuccess = () => {
      const db = open.result
      let transaction: IDBTransaction
      try {
        transaction = db.transaction('sections', 'readwrite')
      } catch {
        db.close()
        runDirect()
        return
      }
      const store = transaction.objectStore('sections')
      const read = store.get('autosave')
      read.onsuccess = () => {
        try {
          result = section()
          ran = true
          store.put({ at: now() }, 'autosave')
        } catch (error) {
          try {
            transaction.abort()
          } catch {
            // Already aborted.
          }
          db.close()
          settle(() => reject(error))
        }
      }
      // The section has already run when a late put or commit fails: resolve
      // its result instead of leaving the caller waiting forever. A failure
      // before the section runs falls back to a direct run.
      transaction.oncomplete = () => {
        db.close()
        if (ran) settle(() => resolve(result))
        else runDirect()
      }
      transaction.onerror = () => {
        db.close()
        if (ran) settle(() => resolve(result))
        else runDirect()
      }
      transaction.onabort = () => {
        db.close()
        if (ran) settle(() => resolve(result))
        else runDirect()
      }
    }
  })
}

function holdPresence(): void {
  const state = coordination
  if (state.releasePresence) return
  const locks = lockManager()
  if (!locks) return
  // Other tabs query the lock manager to learn who must acknowledge a pause.
  // The callback promise is settled by coordination teardown; otherwise an
  // unmount without a page unload would leave a presence no tab can answer.
  let release!: () => void
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  const releasePresence = () => {
    if (state.releasePresence === releasePresence) state.releasePresence = null
    release()
  }
  state.releasePresence = releasePresence
  void locks
    .request(`${PRESENCE_PREFIX}${tabId}`, { mode: 'shared' }, () => hold)
    .catch(() => {
      if (state.releasePresence === releasePresence) state.releasePresence = null
    })
}

async function otherAutosaveTabs(): Promise<string[]> {
  const locks = lockManager()
  if (!locks || typeof locks.query !== 'function') return []
  try {
    const snapshot = await locks.query()
    const ids = new Set<string>()
    for (const lock of [...(snapshot.held ?? []), ...(snapshot.pending ?? [])]) {
      if (typeof lock.name === 'string' && lock.name.startsWith(PRESENCE_PREFIX)) {
        const id = lock.name.slice(PRESENCE_PREFIX.length)
        if (id && id !== tabId) ids.add(id)
      }
    }
    return [...ids]
  } catch {
    return []
  }
}

function setPausedByOtherTab(): void {
  coordination.paused = true
  if (coordination.cancelPendingWrite) coordination.cancelPendingWrite()
  try {
    editorStore.getState().setAutosavePaused(true)
  } catch {
    // The store is always available in the app; a test can call the module alone.
  }
}

function setResumed(): void {
  const wasPaused = coordination.paused
  coordination.paused = false
  try {
    editorStore.getState().setAutosavePaused(false)
  } catch {
    // ignore
  }
  // A pause cancels the debounced write. Resume it from the live doc so a
  // failed import does not leave the tab's last edit unsaved.
  if (wasPaused) resumePendingAutosave()
}

function resumePendingAutosave(): void {
  try {
    const store = editorStore.getState()
    // A pending restore banner means the live doc is not the session the slot
    // holds. Do not replace that session before the user chooses Restore or
    // Discard.
    if (store.pendingRestore) return
    // A live gesture has not committed yet. Persisting its transient frame
    // would mix an unfinished preview into the slot, so mark the resume and
    // let the autosave subscription flush it when the gesture ends.
    if (isTransientActive()) {
      coordination.resumeAfterTransient = true
      return
    }
    coordination.resumeAfterTransient = false
    const savedDoc = store.doc
    const json = JSON.stringify(serializeDoc(savedDoc))
    const record = coordination
    const generation = record.coordinationGeneration
    void writeAutosaveCooperatively(json, undefined, undefined, savedDoc.project.id, savedDoc)
      .then((result) => {
        if (coordination !== record || record.coordinationGeneration !== generation) return
        const current = editorStore.getState()
        if (result === 'saved') {
          // A takeover or completed import can land after the slot write but
          // before this completion. Autosave is off then; leave the error
          // status instead of reporting saved.
          if (coordination.readOnly) return
          // A newer edit landed while this write was queued. Its own save is
          // already scheduled; reporting it saved would hide that.
          if (current.doc !== savedDoc) {
            current.setAutosaveStatus('pending')
            return
          }
          current.setAutosaveStatus('saved')
          current.markAutosaved()
        } else if (result === 'superseded') {
          // Only a live captured snapshot plus a committed slot proves this
          // write safe. A live reference alone can point at a newer document,
          // and a slot match alone can belong to the previous project.
          if (coordination.readOnly) return
          if (!autosaveSnapshotIsLive(current.doc, savedDoc, json)) {
            // A gesture can reject this write and then end without a doc
            // change, leaving no subscription event to schedule it again.
            if (current.doc === savedDoc && !isAutosavePaused()) {
              if (hasPendingInstall()) {
                queuePendingInstallRetry(savedDoc.project.id, undefined, undefined, true)
              } else {
                queueAutosaveRetry(json, undefined, savedDoc.project.id)
              }
            }
            return
          }
          current.setAutosaveStatus('saved')
          current.markAutosaved()
        } else if (result === 'error') {
          current.setAutosaveStatus('error')
        } else if (result === 'read-only') {
          // The tab resumed but another tab owns the slot now: report autosave
          // off instead of leaving the indicator pending forever.
          current.setAutosaveStatus('error')
        }
      })
      .catch(() => undefined)
  } catch {
    // A serialization failure is the autosave path's own error to report.
  }
}

/**
 * A provisional read-only state (another tab owned the slot at write time) is
 * cleared when the importer that paused this tab reports failure and no other
 * importer remains. A recorded takeover or a completed import stays read-only.
 */
async function recheckOwnershipAfterResume(): Promise<void> {
  if (coordination.importedAway || coordination.activePauses.size > 0) {
    if (!coordination.importedAway && coordination.readOnly) scheduleOwnershipRecheck()
    return
  }
  const generation = coordination.coordinationGeneration
  const wasPaused = coordination.paused
  let canResume = false
  let reloadRequired = false
  try {
    canResume = await withAutosaveSection(
      () => {
        // A teardown, a newer claim, or an owner-write failure makes this run
        // stale. Its callback must not touch shared state.
        if (
          generation !== coordination.coordinationGeneration ||
          coordination.owns ||
          coordination.ownerWriteFailed
        )
          return false
        // An import can land while this run waits for the lock. Keep autosave
        // off; the slot alone cannot prove the import is gone.
        if (coordination.importedAway) return false
        const record = readOwnerRecord()
        if (record && recordIsFresh(record) && record.tabId !== tabId) return false
        // A former owner must not resume against a newer epoch even after that
        // owner's lease went stale, matching the write path.
        if (record && coordination.ourEpoch > 0 && record.epoch > coordination.ourEpoch)
          return false
        if (record && record.tabId === tabId && record.epoch !== coordination.ourEpoch) return false
        // A different text means another tab replaced the slot. A failed read
        // proves nothing and stays read-only. The comparison and the resume
        // live inside the section so a claim cannot land in between.
        if (coordination.knownSlotRaw === undefined) return false
        let live: string | null
        try {
          live = readAutosaveOrThrow()
        } catch {
          return false
        }
        if (live !== coordination.knownSlotRaw) return false
        // An import marker that moved while this run waited means an import
        // landed without this tab seeing its pause. Stay read-only and stop
        // retrying: the observed marker can no longer match this session.
        if (
          coordination.knownImportFence !== undefined &&
          readImportFence() !== coordination.knownImportFence
        ) {
          reloadRequired = true
          clearOwnershipRecheck()
          return false
        }
        // A pause can arrive while this run waits for the lock. Leave the tab
        // paused so a save cannot land after it acknowledged that pause.
        if (coordination.activePauses.size > 0) return false
        coordination.readOnly = false
        coordination.paused = false
        try {
          editorStore.getState().setAutosavePaused(false)
        } catch {
          // The store is always available in the app; a test can call the module alone.
        }
        return true
      },
      { requireSerialization: true },
    )
  } catch {
    if (
      generation === coordination.coordinationGeneration &&
      !coordination.importedAway &&
      !coordination.ownerWriteFailed
    ) {
      scheduleOwnershipRecheck()
    }
    return
  }
  if (
    generation !== coordination.coordinationGeneration ||
    coordination.importedAway ||
    coordination.owns ||
    coordination.ownerWriteFailed
  )
    return
  if (!canResume) {
    if (coordination.readOnly && !reloadRequired) scheduleOwnershipRecheck()
    return
  }
  if (coordination.activePauses.size > 0) return
  // The probe held the debounced write the pause cancelled. Resume it now
  // that the slot check passed; a newer edit schedules its own save.
  if (wasPaused) resumePendingAutosave()
}

/** Clears the scheduled ownership recovery check. */
function clearOwnershipRecheck(state: CoordinationState = coordination): void {
  if (state.ownershipRecheck !== null) clearTimeout(state.ownershipRecheck)
  state.ownershipRecheck = null
}

/**
 * Arms one recovery check after the lease has expired. A peer that crashes
 * after answering (or after both failed probes) must not strand autosave until
 * reload; a strict slot-read failure is retried the same way.
 */
function scheduleOwnershipRecheck(): void {
  clearOwnershipRecheck()
  if (coordination.importedAway || coordination.ownerWriteFailed) return
  coordination.ownershipRecheck = setTimeout(() => {
    coordination.ownershipRecheck = null
    void recheckOwnershipAfterResume()
  }, PAUSE_RECOVERY_MS)
}

function markReadOnly(): void {
  coordination.owns = false
  stopHeartbeat()
  if (!coordination.importedAway && !coordination.ownerWriteFailed) scheduleOwnershipRecheck()
  coordination.readOnly = true
  coordination.paused = true
  try {
    const store = editorStore.getState()
    store.setAutosavePaused(true)
    // A permanent read-only state is autosave off. A temporary peer pause does
    // not pass through here, so its pending status survives until a resume.
    store.setAutosaveStatus('error')
  } catch {
    // ignore
  }
}

function startHeartbeat(): void {
  stopHeartbeat()
  const generation = coordination.coordinationGeneration
  const instance = ++coordination.heartbeatInstance
  coordination.heartbeat = setInterval(() => {
    if (!coordination.owns) return
    if (
      generation !== coordination.coordinationGeneration ||
      instance !== coordination.heartbeatInstance
    )
      return
    void withAutosaveSection(
      () => {
        if (
          generation !== coordination.coordinationGeneration ||
          instance !== coordination.heartbeatInstance ||
          !coordination.owns
        ) {
          return
        }
        const record = readOwnerRecord()
        if (!record || record.tabId !== tabId || record.epoch !== coordination.ourEpoch) {
          // A takeover moved the slot; this tab must not write again.
          if (
            generation !== coordination.coordinationGeneration ||
            instance !== coordination.heartbeatInstance
          )
            return
          coordination.owns = false
          stopHeartbeat()
          markReadOnly()
          return
        }
        if (!writeOwnerRecord({ ...record, heartbeatAt: now() })) {
          coordination.ownerWriteFailed = true
          coordination.owns = false
          stopHeartbeat()
          markReadOnly()
        }
      },
      { requireSerialization: true },
    ).catch(() => {
      // Without a serializable section this tab cannot prove it still owns the
      // slot. Stop writing rather than race a takeover. A stale section from
      // before teardown or a replacement claim must not touch the new session.
      if (
        generation !== coordination.coordinationGeneration ||
        instance !== coordination.heartbeatInstance
      )
        return
      coordination.ownerWriteFailed = true
      coordination.owns = false
      stopHeartbeat()
      markReadOnly()
    })
  }, HEARTBEAT_MS)
}

function stopHeartbeat(state: CoordinationState = coordination): void {
  if (state.heartbeat !== null) clearInterval(state.heartbeat)
  state.heartbeat = null
  state.heartbeatInstance += 1
}

function post(message: unknown): void {
  try {
    coordination.channel?.postMessage(message)
  } catch {
    // A closed channel loses the message; the fallback timeouts still apply.
  }
}

/** Settles one probe exactly once and clears its timer. */
function settleProbe(
  requestId: string,
  present: boolean,
  state: CoordinationState = coordination,
): void {
  const pending = state.pendingProbes.get(requestId)
  if (!pending) return
  clearTimeout(pending.timer)
  state.pendingProbes.delete(requestId)
  pending.resolve(present)
}

/** Clears every pending probe, resolving each absent. */
function clearPendingProbes(state: CoordinationState = coordination): void {
  for (const requestId of [...state.pendingProbes.keys()]) settleProbe(requestId, false, state)
}

function handlePause(requestId: string): void {
  coordination.activePauses.set(requestId, now())
  setPausedByOtherTab()
  schedulePauseRecovery(requestId)
  // Acknowledge only after this tab's in-flight write settles, so an older
  // document cannot land after the importer starts installing. The pause must
  // still belong to this coordination record when it does.
  const generation = coordination.coordinationGeneration
  void coordination.localWrites
    .catch(() => undefined)
    .then(() => {
      if (generation !== coordination.coordinationGeneration) return
      if (!coordination.activePauses.has(requestId)) return
      post({ type: 'paused', requestId, tabId })
    })
}

/** Drops one honored pause request and its recovery timer. */
function dropActivePause(requestId: string): void {
  coordination.activePauses.delete(requestId)
  const timer = coordination.pauseRecoveryTimers.get(requestId)
  if (timer !== undefined) {
    clearTimeout(timer)
    coordination.pauseRecoveryTimers.delete(requestId)
  }
}

/** Drops every honored pause request and its recovery timer. */
function clearActivePauses(state: CoordinationState = coordination): void {
  state.activePauses.clear()
  for (const timer of state.pauseRecoveryTimers.values()) clearTimeout(timer)
  state.pauseRecoveryTimers.clear()
}

interface CoordinationDisposeOptions {
  /** Settle pending pause promises with this reason. Omit to only clear timers. */
  pauseReason?: string
  /** Clear the editor paused flag when the tab is not imported or read-only. */
  resetPause?: boolean
}

/**
 * Releases everything one coordination record owns. The caller bumps
 * `coordinationGeneration` first, so a probe continuation resolved here cannot
 * touch the replacement record. A fresh reset then installs
 * `createCoordinationState(state)` to carry the monotonic sentinels forward.
 */
function disposeCoordination(
  state: CoordinationState,
  options: CoordinationDisposeOptions = {},
): void {
  state.disposed = true
  state.detachListeners?.()
  state.detachListeners = null
  state.cancelPendingWrite?.()
  state.cancelPendingWrite = null
  state.releasePresence?.()
  state.releasePresence = null
  stopHeartbeat(state)
  state.owns = false
  clearActivePauses(state)
  if (options.resetPause && !state.importedAway && !state.readOnly) {
    state.paused = false
    if (coordination === state) {
      try {
        editorStore.getState().setAutosavePaused(false)
      } catch {
        // The store is always available in the app; a test can call the module alone.
      }
    }
  }
  for (const [requestId, pending] of state.pendingPauses) {
    clearTimeout(pending.timer)
    if (options.pauseReason !== undefined) {
      pending.finish({ ok: false, reason: options.pauseReason, requestId })
    }
  }
  state.pendingPauses.clear()
  clearPendingProbes(state)
  state.ownershipProbeGeneration = null
  state.ownerWriteFailed = false
  state.resumeAfterTransient = false
  state.probeHeldSave = false
  state.transientWriteSeq = null
  clearOwnershipRecheck(state)
  if (state.retry) clearTimeout(state.retry.timer)
  state.retry = null
  // Attempt budgets belong to one mount. The pending records survive so an
  // in-page remount can resume them, but a fresh mount starts with fresh
  // budgets and allocates its own live-pass sequences.
  state.pendingInstallAttempts.clear()
  state.slotRetryAttempts.clear()
  state.channel?.removeEventListener('message', handleMessage)
  state.channel?.close()
  state.channel = null
  state.initialized = false
}

function schedulePauseRecovery(requestId: string): void {
  if (coordination.pauseRecoveryTimers.has(requestId)) return
  coordination.pauseRecoveryTimers.set(
    requestId,
    setTimeout(() => {
      coordination.pauseRecoveryTimers.delete(requestId)
      void recoverAbandonedPause(requestId)
    }, PAUSE_RECOVERY_MS),
  )
}

/**
 * Recovers a pause whose importer may have crashed after pausing but before
 * resuming. A live owner means the import (or a successor) still holds the
 * slot, so the pause stays and recovery is rescheduled. With no live owner
 * the slot decides: unchanged means no import completed, so the abandoned
 * request is dropped and the tab resumes; changed means an import may have
 * completed without its broadcast, so the tab stays paused and read-only
 * rather than overwrite it.
 */
async function recoverAbandonedPause(requestId: string): Promise<void> {
  if (!coordination.activePauses.has(requestId) || coordination.importedAway) return
  let owned = false
  try {
    owned = await withAutosaveSection(
      () => {
        const record = readOwnerRecord()
        return record !== null && recordIsFresh(record)
      },
      { requireSerialization: true },
    )
  } catch {
    // Coordination is unavailable: leave the pause and check again later.
    schedulePauseRecovery(requestId)
    return
  }
  if (!coordination.activePauses.has(requestId) || coordination.importedAway) return
  if (owned) {
    schedulePauseRecovery(requestId)
    return
  }
  if (coordination.knownSlotRaw === undefined || readAutosave() !== coordination.knownSlotRaw) {
    dropActivePause(requestId)
    markReadOnly()
    return
  }
  dropActivePause(requestId)
  if (coordination.activePauses.size > 0) return
  if (coordination.readOnly) {
    await recheckOwnershipAfterResume()
    return
  }
  setResumed()
}

function handleMessage(event: MessageEvent): void {
  const data = event.data as {
    type?: unknown
    requestId?: unknown
    tabId?: unknown
    sessionId?: unknown
  } | null
  if (!data || typeof data.type !== 'string') return
  switch (data.type) {
    case 'pause':
      if (typeof data.requestId === 'string') handlePause(data.requestId)
      break
    case 'paused': {
      if (typeof data.requestId !== 'string' || typeof data.tabId !== 'string') break
      const pending = coordination.pendingPauses.get(data.requestId)
      if (!pending) break
      // An acknowledgement from a tab the importer did not expect proves
      // nothing about the tabs it is waiting for.
      if (!pending.expected.has(data.tabId)) break
      pending.acked.add(data.tabId)
      if ([...pending.expected].every((id) => pending.acked.has(id))) {
        coordination.pendingPauses.delete(data.requestId)
        clearTimeout(pending.timer)
        pending.finish({ ok: true, requestId: data.requestId })
      }
      break
    }
    case 'imported':
      coordination.importedAway = true
      clearActivePauses()
      setPausedByOtherTab()
      markReadOnly()
      break
    case 'resume': {
      if (coordination.importedAway || typeof data.requestId !== 'string') break
      dropActivePause(data.requestId)
      if (coordination.activePauses.size > 0) break
      if (coordination.readOnly) {
        void recheckOwnershipAfterResume()
        break
      }
      setResumed()
      break
    }
    case 'probe-session':
      if (data.sessionId === session.sessionId && typeof data.requestId === 'string') {
        post({ type: 'session-present', requestId: data.requestId, sessionId: session.sessionId })
      }
      break
    case 'session-present':
      if (
        typeof data.requestId === 'string' &&
        data.sessionId === session.sessionId &&
        coordination.pendingProbes.has(data.requestId)
      ) {
        settleProbe(data.requestId, true)
      }
      break
    default:
      break
  }
}

function probeSession(): Promise<boolean> {
  if (!coordination.channel) return Promise.resolve(false)
  return new Promise((resolve) => {
    const requestId = randomToken()
    const timer = setTimeout(() => settleProbe(requestId, false), PROBE_TIMEOUT_MS)
    coordination.pendingProbes.set(requestId, { timer, resolve })
    post({ type: 'probe-session', requestId, sessionId: session.sessionId })
  })
}

async function initializeOwnership(generation: number): Promise<void> {
  if (coordination.importedAway) {
    markReadOnly()
    return
  }
  const record = readOwnerRecord()
  if (!record || !recordIsFresh(record)) {
    // A pause from an importer that arrived before this async check still
    // holds; do not clear a live request.
    if (coordination.activePauses.size > 0) {
      setPausedByOtherTab()
      return
    }
    // The slot may have changed while this tab had no live owner (an import
    // finished and its tab closed). A tab that is already read-only must not
    // resume over it; a fresh mount still reads the slot after this check and
    // must not be paused by state left from an earlier coordination session.
    if (coordination.readOnly && readAutosave() !== coordination.knownSlotRaw) {
      markReadOnly()
      return
    }
    // No live owner and an unchanged slot: normal multi-tab behavior, and this
    // tab may write. A provisional read-only state from a previous coordination
    // session is gone with its owner, and the stale ownership flag must not
    // survive it.
    coordination.owns = false
    coordination.readOnly = false
    coordination.paused = false
    try {
      editorStore.getState().setAutosavePaused(false)
    } catch {
      // The store is always available in the app; a test can call the module alone.
    }
    return
  }
  const sameSession =
    record.sessionId === session.sessionId && record.tokenHash === session.tokenHash
  if (!sameSession) {
    markReadOnly()
    return
  }

  const startingEpoch = coordination.ourEpoch
  const stillCurrent = () =>
    generation === coordination.coordinationGeneration &&
    coordination.ourEpoch === startingEpoch &&
    !coordination.importedAway
  const failClosed = () => {
    // An explicit claim in the same generation advances ourEpoch; a teardown
    // changes the generation. Neither may be revoked by this stale init.
    if (stillCurrent()) markReadOnly()
  }

  // Hold ordinary saves for the whole probe/reclaim so a write cannot advance
  // the slot the reclaim is about to compare. A stale probe from a torn-down
  // session cannot clear a newer session's marker because the generation
  // differs; teardown clears it explicitly.
  coordination.ownershipProbeGeneration = generation
  try {
    let probed = record
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // This page may be a reload of the owner. If an old page still answers,
      // the session is open elsewhere and this page must stay read-only.
      const present = await probeSession()
      if (generation !== coordination.coordinationGeneration) return
      if (present) {
        failClosed()
        return
      }
      let outcome: 'claimed' | 'retry' | 'stale' | 'failed' | 'paused' = 'stale'
      let refreshed: OwnerRecord | null = null
      try {
        outcome = await withAutosaveSection(
          () => {
            if (!stillCurrent()) return 'stale'
            // A pause that arrived during the probe still owns the tab. Stay
            // read-only after it ends so the resume path rechecks ownership
            // instead of restoring writes from a probe that never claimed.
            if (coordination.activePauses.size > 0) {
              coordination.readOnly = true
              return 'paused'
            }
            // A prior owner-write failure is final until a new claim or reinit.
            if (coordination.ownerWriteFailed) return 'stale'
            const current = readOwnerRecord()
            if (!current) return 'stale'
            // Another same-session tab reclaimed while this init probed.
            if (current.tabId !== probed.tabId) return 'stale'
            if (
              current.sessionId !== probed.sessionId ||
              current.tokenHash !== probed.tokenHash ||
              current.epoch !== probed.epoch
            ) {
              return 'stale'
            }
            // A live peer refreshed its heartbeat during the probe. Retry once
            // against that record; a crash then leaves it unchanged and lets
            // the second timeout reclaim it.
            if (current.heartbeatAt !== probed.heartbeatAt) {
              refreshed = current
              return 'retry'
            }
            // The slot must still be the one this tab knew. A failed read is
            // fail-closed, never an empty slot.
            if (coordination.knownSlotRaw !== undefined) {
              let live: string | null
              try {
                live = readAutosaveOrThrow()
              } catch {
                return 'stale'
              }
              if (live !== coordination.knownSlotRaw) return 'stale'
            }
            if (!writeOwnerRecord({ ...current, tabId, heartbeatAt: now() })) {
              coordination.ownerWriteFailed = true
              coordination.owns = false
              stopHeartbeat()
              markReadOnly()
              return 'failed'
            }
            coordination.owns = true
            coordination.ourEpoch = current.epoch
            coordination.readOnly = false
            coordination.paused = false
            try {
              editorStore.getState().setAutosavePaused(false)
            } catch {
              // The store is always available in the app; a test can call the module alone.
            }
            startHeartbeat()
            return 'claimed'
          },
          { requireSerialization: true },
        )
      } catch {
        failClosed()
        return
      }
      if (outcome === 'claimed') return
      if (outcome === 'paused') return
      if (outcome === 'retry' && attempt === 0 && refreshed) {
        probed = refreshed
        continue
      }
      failClosed()
      return
    }
    failClosed()
  } finally {
    if (coordination.ownershipProbeGeneration === generation)
      coordination.ownershipProbeGeneration = null
    // Flush only a save this probe actually held. A writable tab with nothing
    // held must not write its boot document over the slot it is about to
    // restore. Teardown (generation changed), a read-only outcome, a pause, an
    // import, and a restore banner all keep the save pending instead. A
    // stale-epoch return stays writable by design: the explicit claim already
    // took the slot and the held edit belongs to it.
    const held = generation === coordination.coordinationGeneration && coordination.probeHeldSave
    if (generation === coordination.coordinationGeneration) coordination.probeHeldSave = false
    if (held) {
      const store = editorStore.getState()
      if (
        !coordination.readOnly &&
        !coordination.paused &&
        !coordination.importedAway &&
        !store.pendingRestore
      ) {
        resumePendingAutosave()
      }
    }
  }
}

/**
 * Starts the cross-tab autosave listener. Safe to call once per page; returns a
 * cleanup that stops timers and closes the channel. An unmount does not release
 * ownership (a remount must not lose it); a pagehide does.
 */
export function initAutosaveCoordination(): () => void {
  const mount = coordination
  if (mount.initialized) return () => undefined
  mount.initialized = true
  mount.disposed = false
  // A fresh page adopts the marker it boots on. A coordination remount keeps
  // the marker the live document already observed, so an import that landed
  // while the editor was unmounted cannot make the old document writable.
  if (coordination.knownImportFence === undefined) coordination.knownImportFence = readImportFence()
  const generation = (coordination.coordinationGeneration += 1)
  if (typeof BroadcastChannel !== 'undefined') {
    coordination.channel = new BroadcastChannel(AUTOSAVE_CHANNEL_NAME)
    coordination.channel.addEventListener('message', handleMessage)
  }
  holdPresence()
  void initializeOwnership(generation).catch(() => undefined)
  const onPageHide = () => releaseAutosaveOwnership()
  // The storage event is the cross-tab signal when there is no
  // BroadcastChannel. Another tab clearing the owner record is observable
  // here, so a provisional read-only tab can recheck and save instead of
  // staying paused until reload. An acquisition is observable too: an idle
  // tab that sees a fresh foreign record becomes read-only now instead of
  // discovering the import at its next write.
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== OWNER_KEY) return
    if (event.key === OWNER_KEY && event.newValue !== null) {
      if (coordination.importedAway || coordination.readOnly) return
      try {
        const parsed = JSON.parse(event.newValue) as Partial<OwnerRecord>
        if (
          typeof parsed.tabId === 'string' &&
          parsed.tabId !== tabId &&
          typeof parsed.heartbeatAt === 'number' &&
          Number.isFinite(parsed.heartbeatAt)
        ) {
          markReadOnly()
          // A suspended tab receives queued storage events only after it
          // wakes, so the heartbeat can be older than the lease by then. A
          // stale record does not prove the import is gone: recheck once and
          // resume only if the slot is still the one this tab observed.
          if (now() - parsed.heartbeatAt >= LEASE_MS) {
            void recheckOwnershipAfterResume()
          }
        }
      } catch {
        // A malformed record proves nothing; the write path rechecks anyway.
      }
      return
    }
    if (!coordination.readOnly || coordination.importedAway || coordination.activePauses.size > 0)
      return
    void recheckOwnershipAfterResume()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('storage', onStorage)
    mount.detachListeners = () => {
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('storage', onStorage)
    }
  }
  return () => {
    // This cleanup owns only the record this mount initialized. A test reset
    // can install a replacement record before the old cleanup runs; disposing
    // the replacement would close the new channel and heartbeat.
    mount.coordinationGeneration += 1
    // The owner record may survive for a remount, but the in-memory claim does
    // not: otherwise a stale remount refreshes the record without a heartbeat.
    // A pause belongs to the coordination session. A remount starts a new
    // channel and may miss a resume sent while this one was closed, so drop
    // the transient pause and let initializeOwnership re-evaluate the record.
    // A completed import or a recorded takeover stays paused. Disposal also
    // detaches this mount's storage and pagehide listeners.
    disposeCoordination(mount, {
      pauseReason: 'This tab closed during the autosave pause.',
      resetPause: true,
    })
  }
}

/** True while this tab must not write the shared autosave slot. */
export function isAutosavePaused(): boolean {
  return coordination.paused || coordination.readOnly || coordination.importedAway
}

/** True while this tab holds the shared autosave ownership record. */
export function isAutosaveOwner(): boolean {
  return coordination.owns
}

/**
 * Claims the shared slot for a bundle import. A fresh record from another tab
 * refuses; a stale record (an unresponsive owner) is taken over with a new
 * epoch, so a former owner that resumes cannot overwrite this tab's write.
 */
export async function claimAutosaveOwnership(): Promise<AutosaveClaimResult> {
  if (coordination.importedAway) {
    return { ok: false, reason: 'This tab must reload before it can import a project.' }
  }
  if (!hasAutosaveSerialization()) {
    return {
      ok: false,
      reason:
        'This browser cannot coordinate autosave across tabs. Use a browser with Web Locks or IndexedDB, then try again.',
    }
  }
  if (coordination.activePauses.size > 0) {
    return {
      ok: false,
      reason: 'Another import is pausing this tab. Reload after it finishes, then try again.',
    }
  }
  // A later claim supersedes this one while it probes or waits for the lock.
  // Without it, an older import could write a higher epoch after the newer
  // claim succeeded and take the slot from it.
  const claimToken = ++coordination.claimSequence
  const generation = coordination.coordinationGeneration
  const entryEpoch = coordination.ourEpoch
  const initial = readOwnerRecord()
  let probedOwner: OwnerRecord | null = null
  if (initial && initial.tabId !== tabId && recordIsFresh(initial)) {
    const sameSession =
      initial.sessionId === session.sessionId && initial.tokenHash === session.tokenHash
    if (sameSession) {
      if (await probeSession()) {
        return {
          ok: false,
          reason: 'Another tab is saving this project. Close or reload it, then try again.',
        }
      }
      if (generation !== coordination.coordinationGeneration) {
        return { ok: false, reason: 'This tab closed during the autosave claim.' }
      }
      probedOwner = initial
    }
  }
  let result: AutosaveClaimResult
  try {
    result = await withAutosaveSection(
      (): AutosaveClaimResult => {
        if (generation !== coordination.coordinationGeneration) {
          return { ok: false, reason: 'This tab closed during the autosave claim.' }
        }
        if (coordination.importedAway) {
          return { ok: false, reason: 'This tab must reload before it can import a project.' }
        }
        if (claimToken !== coordination.claimSequence) {
          return {
            ok: false,
            reason: 'Another import took over the autosave claim. Reload, then try again.',
          }
        }
        if (coordination.activePauses.size > 0) {
          return {
            ok: false,
            reason: 'Another import is pausing this tab. Reload after it finishes, then try again.',
          }
        }
        const record = readOwnerRecord()
        if (record && record.tabId !== tabId && recordIsFresh(record)) {
          const sameSession =
            record.sessionId === session.sessionId && record.tokenHash === session.tokenHash
          if (!sameSession) {
            return {
              ok: false,
              reason: 'Another tab is saving this project. Close or reload it, then try again.',
            }
          }
          // The probe answered for one exact record. A record that appeared
          // or changed while this claim waited was never cleared, so replacing
          // it could take the slot from a live page of this same session.
          if (
            !probedOwner ||
            record.sessionId !== probedOwner.sessionId ||
            record.tokenHash !== probedOwner.tokenHash ||
            record.epoch !== probedOwner.epoch
          ) {
            return {
              ok: false,
              reason: 'Another tab is saving this project. Close or reload it, then try again.',
            }
          }
        }
        // The slot this tab observed must still be the live slot. The read is
        // strict: a storage failure is a conflict, not an empty slot. A stale
        // claim that already lost to a newer one must not revoke it.
        const slotConflict = (reason: string): AutosaveClaimResult => {
          if (
            generation === coordination.coordinationGeneration &&
            coordination.ourEpoch === entryEpoch
          ) {
            coordination.owns = false
            stopHeartbeat()
            markReadOnly()
          }
          return { ok: false, reason }
        }
        if (coordination.knownSlotRaw !== undefined) {
          let live: string | null
          try {
            live = readAutosaveOrThrow()
          } catch {
            return slotConflict(
              'This tab could not verify the autosave slot. Reload and try again.',
            )
          }
          if (live !== coordination.knownSlotRaw) {
            return slotConflict(
              'Another tab saved this project after this page loaded. Reload and try again.',
            )
          }
        }
        const epoch = Math.max(record?.epoch ?? 0, coordination.ourEpoch) + 1
        const wrote = writeOwnerRecord({
          tabId,
          sessionId: session.sessionId,
          tokenHash: session.tokenHash,
          epoch,
          heartbeatAt: now(),
        })
        if (!wrote) {
          if (
            generation === coordination.coordinationGeneration &&
            coordination.ourEpoch === entryEpoch
          ) {
            coordination.ownerWriteFailed = true
            coordination.owns = false
            stopHeartbeat()
            markReadOnly()
          }
          return { ok: false, reason: 'This browser could not record autosave ownership.' }
        }
        coordination.owns = true
        coordination.ourEpoch = epoch
        coordination.ownerWriteFailed = false
        coordination.readOnly = false
        coordination.paused = false
        clearActivePauses()
        startHeartbeat()
        return { ok: true, epoch }
      },
      { requireSerialization: true },
    )
  } catch {
    return {
      ok: false,
      reason:
        'This browser could not coordinate autosave across tabs. Close other tabs or reload, then try again.',
    }
  }
  return result
}

/**
 * Drops ownership (failed import, or page teardown). An operation passes the
 * epoch its claim received: a newer import in the same tab owns a newer epoch,
 * so an older import must not stop its heartbeat or delete its record. It also
 * passes the coordination generation it claimed in: a remount can reclaim the
 * same owner epoch for this tab, and a stale abort must not drop that
 * replacement claim.
 */
export function releaseAutosaveOwnership(epoch?: number, expectedGeneration?: number): void {
  if (
    expectedGeneration !== undefined &&
    expectedGeneration !== coordination.coordinationGeneration
  ) {
    return
  }
  if (epoch !== undefined) {
    if (coordination.ourEpoch !== epoch) return
    const record = readOwnerRecord()
    if (record && record.tabId === tabId && record.epoch !== epoch) return
  }
  stopHeartbeat()
  coordination.owns = false
  clearOwnerRecordIfOurs()
}

/**
 * Broadcasts a pause and waits for every known editor tab to acknowledge.
 * Without a channel this is a single tab, so it succeeds. Tabs that do not
 * answer within the timeout refuse the import instead of risking the slot.
 */
export async function pauseOtherAutosaveTabs(): Promise<AutosavePauseResult> {
  if (!coordination.channel) return { ok: true, requestId: 'local' }
  const requestId = randomToken()
  const generation = coordination.coordinationGeneration
  const expected = new Set(await otherAutosaveTabs())
  if (generation !== coordination.coordinationGeneration) {
    return {
      ok: false,
      reason: 'This tab closed during the autosave pause.',
      requestId,
    }
  }
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => {
        const pending = coordination.pendingPauses.get(requestId)
        if (!pending) return
        const missing = [...pending.expected].filter((id) => !pending.acked.has(id))
        coordination.pendingPauses.delete(requestId)
        resolve(
          missing.length > 0
            ? {
                ok: false,
                reason:
                  'Another editor tab did not pause autosave. Close or reload it, then try again.',
                requestId,
              }
            : { ok: true, requestId },
        )
      },
      expected.size > 0 ? PAUSE_TIMEOUT_MS : PROBE_TIMEOUT_MS,
    )
    coordination.pendingPauses.set(requestId, {
      expected,
      acked: new Set(),
      timer,
      finish: resolve,
    })
    post({ type: 'pause', requestId })
  })
}

/** Tells paused tabs this import failed before any slot write: resume editing. */
export function resumeAutosaveTabs(requestId: string): void {
  post({ type: 'resume', requestId })
}

/** Tells paused tabs a project was imported: stay paused until they reload. */
export function markAutosaveImported(): void {
  if (coordination.readOnly || coordination.importedAway) return
  // A takeover can land after the import's token check but before this
  // broadcast. Do not tell peers to stay paused for an import that no longer
  // owns the shared slot.
  const record = readOwnerRecord()
  if (record && record.tabId !== tabId && recordIsFresh(record)) return
  post({ type: 'imported' })
}

/**
 * Records an install id under the same cross-tab section as the slot, so two
 * tabs cannot lose each other's append. Used by bundle import and Save a copy.
 */
export async function recordInstallUnderLock(
  projectId: string,
  installId: string,
  hadInstallClaims = false,
  expectedGeneration?: number,
): Promise<boolean> {
  if (!hasAutosaveSerialization()) return false
  try {
    return await withAutosaveSection(
      () => {
        // The caller checked before waiting for this section, but a remount or
        // a newer install can land while it queues. Revalidate both identities
        // at the append boundary so a stale continuation cannot record an
        // install that no longer owns the project's pending record.
        if (expectedGeneration !== undefined) {
          if (expectedGeneration !== coordination.coordinationGeneration) return false
          if (coordination.pendingInstalls.get(projectId)?.installId !== installId) return false
        }
        return recordInstalledImport(projectId, installId, { hadInstallClaims })
      },
      { requireSerialization: true },
    )
  } catch {
    return false
  }
}

/**
 * Appends one pending install inside the autosave section. The record stays in
 * memory and on disk until the install no longer needs protection: a non-live
 * install clears after the registry append, while the live project's record
 * clears only after the slot write that names it succeeds.
 */
function appendPendingInstallInSection(pending: PendingInstallRecord): boolean {
  return recordInstalledImport(pending.projectId, pending.installId, {
    hadInstallClaims: pending.hadInstallClaims,
  })
}

/**
 * Queues the installed bundle in the durable registry for the next slot write.
 * A failed registry append must not leave the slot naming an install whose
 * claim shard recovery would retire.
 *
 * The durable mirror replaces the record only while the import that queued it
 * still owns this mount and the claimed owner record. A stale tab or a newer
 * install therefore cannot overwrite a newer durable record; the in-memory
 * record is always set synchronously and protects this session on its own.
 */
export async function markInstallPending(
  projectId: string,
  installId: string,
  hadInstallClaims = false,
  tokenEpoch?: number,
): Promise<void> {
  const origin = coordination
  const generation = origin.coordinationGeneration
  const epoch = origin.ourEpoch
  const previous = origin.pendingInstalls.get(projectId)
  if (previous && previous.installId !== installId) {
    // A newer install owns this project now. The older budget is dead.
    forgetPendingInstallAttempt(projectId, previous.installId)
  }
  const record: PendingInstallRecord = {
    projectId,
    installId,
    hadInstallClaims,
    tabId,
    ...(tokenEpoch !== undefined ? { tokenEpoch } : {}),
  }
  origin.pendingInstalls.set(projectId, record)
  locallyCreatedPending.add(record)
  // Mirror durably inside the same cross-tab section as every other pending
  // map write, so two tabs cannot read-modify-write the map past each other.
  // Best effort: when the section is unavailable the in-memory retry still
  // protects this session, and an unreadable registry keeps every shard.
  try {
    await withAutosaveSection(
      () => {
        if (coordination !== origin || origin.coordinationGeneration !== generation) return
        if (origin.pendingInstalls.get(projectId)?.installId !== installId) return
        // Only the tab that owns the shared slot may replace its durable
        // pending map: a delayed write from a former owner must not erase a
        // newer import's record.
        const owner = readOwnerRecord()
        if (!owner || owner.tabId !== tabId || owner.epoch !== epoch) return
        if (writePendingInstallRecord(record)) mirroredPending.add(record)
      },
      { requireSerialization: true },
    )
  } catch {
    // The in-memory retry still protects this session.
  }
}

/**
 * Marks an import before its doc becomes live. The next cooperative write for
 * that project, including the ordinary debounced save triggered by the
 * install, must land this marker before it writes the slot.
 */
export function requireAutosaveImportFence(projectId: string): void {
  coordination.pendingImportFence = { projectId, token: randomToken() }
}

/** Restores every durable pending install from a previous page into memory. */
function restorePendingInstalls(): void {
  for (const record of readPendingInstallRecords(true)) {
    if (!coordination.pendingInstalls.has(record.projectId))
      coordination.pendingInstalls.set(record.projectId, record)
  }
}

/** True when an install record still awaits its registry append or slot write. */
export function hasPendingInstall(): boolean {
  return coordination.pendingInstalls.size > 0
}

/** True while the captured install still owns that project's pending record. */
export function pendingInstallMatches(projectId: string, installId: string): boolean {
  return coordination.pendingInstalls.get(projectId)?.installId === installId
}

/**
 * True when the pending install still belongs to the live document. A project
 * id match with a different replaceDoc epoch is a replacement document, not
 * this install. A record from before the epoch was stored falls back to the id.
 */
function pendingInstallIsLive(pending: PendingInstallRecord): boolean {
  const state = editorStore.getState()
  if (state.doc.project.id !== pending.projectId) return false
  if (pending.tabId !== undefined && pending.tabId !== tabId) return false
  return pending.tokenEpoch === undefined || state.projectEpoch === pending.tokenEpoch
}

/** The current coordination generation, captured by an import continuation. */
export function currentCoordinationGeneration(): number {
  return coordination.coordinationGeneration
}

/** True while the captured generation still owns this mount. */
export function isCurrentCoordinationGeneration(generation: number): boolean {
  return coordination.coordinationGeneration === generation
}

function pendingInstallAttemptCount(record: PendingInstallRecord): number {
  return coordination.pendingInstallAttempts.get(record.projectId)?.get(record.installId) ?? 0
}

/** Consumes the pass's single attempt for this install. Returns false at the cap. */
function consumePendingInstallAttempt(record: PendingInstallRecord): boolean {
  const current = pendingInstallAttemptCount(record)
  if (current >= MAX_RETRIES) return false
  const byInstall =
    coordination.pendingInstallAttempts.get(record.projectId) ?? new Map<string, number>()
  byInstall.set(record.installId, current + 1)
  coordination.pendingInstallAttempts.set(record.projectId, byInstall)
  return true
}

function forgetPendingInstallAttempt(projectId: string, installId: string): void {
  const byInstall = coordination.pendingInstallAttempts.get(projectId)
  if (!byInstall) return
  byInstall.delete(installId)
  if (byInstall.size === 0) coordination.pendingInstallAttempts.delete(projectId)
}

/** Returns one charge when a write was deferred instead of attempted. */
function refundPendingInstallAttempt(record: PendingInstallRecord): void {
  const byInstall = coordination.pendingInstallAttempts.get(record.projectId)
  const current = byInstall?.get(record.installId) ?? 0
  if (!byInstall || current <= 0) return
  if (current === 1) byInstall.delete(record.installId)
  else byInstall.set(record.installId, current - 1)
  if (byInstall.size === 0) coordination.pendingInstallAttempts.delete(record.projectId)
}

/** Drops counters whose install no longer owns its project's pending record. */
function prunePendingInstallAttempts(): void {
  for (const [projectId, byInstall] of coordination.pendingInstallAttempts) {
    const current = coordination.pendingInstalls.get(projectId)
    for (const installId of [...byInstall.keys()]) {
      if (current?.installId !== installId) byInstall.delete(installId)
    }
    if (byInstall.size === 0) coordination.pendingInstallAttempts.delete(projectId)
  }
}

/** True when at least one pending install still has attempts left. */
function hasEligibleRegistryWork(): boolean {
  for (const record of coordination.pendingInstalls.values()) {
    if (pendingInstallAttemptCount(record) < MAX_RETRIES) return true
  }
  return false
}

/** What one install-id-scoped non-live bookkeeping attempt produced. */
export type PendingInstallBookkeepingOutcome =
  'cleared' | 'retained-live' | 'retained-owner' | 'replaced' | 'stale-generation' | 'append-failed'

/**
 * Finishes a pending install that is not the live project: appends the registry
 * record and clears only the captured install. The identity, generation, and
 * liveness checks all run inside the autosave section, so a newer install or a
 * project that became live while the section waited keeps its obligation.
 *
 * One invocation consumes at most one attempt. The attempt is counted
 * immediately before the registry persistence call, including a fail-closed
 * refusal, but not for replaced, already-capped, or newly live work.
 */
export async function finishNonLivePendingInstall(
  pending: PendingInstallRecord,
): Promise<PendingInstallBookkeepingOutcome> {
  const origin = coordination
  const generation = origin.coordinationGeneration
  if (pendingInstallAttemptCount(pending) >= MAX_RETRIES) return 'append-failed'
  if (!hasAutosaveSerialization()) {
    // The section cannot serialize, so the invocation fails closed. Recheck
    // liveness first: a project that installed while this call waited keeps its
    // slot obligation instead of burning a registry attempt.
    const current = origin.pendingInstalls.get(pending.projectId)
    if (!current || current.installId !== pending.installId) return 'replaced'
    if (pendingInstallIsLive(current)) return 'retained-live'
    // A persistent refusal must reach the cap instead of retrying forever.
    consumePendingInstallAttempt(pending)
    return 'append-failed'
  }
  let entered = false
  try {
    return await withAutosaveSection(
      (): PendingInstallBookkeepingOutcome => {
        entered = true
        if (coordination !== origin || origin.coordinationGeneration !== generation) {
          return 'stale-generation'
        }
        const current = origin.pendingInstalls.get(pending.projectId)
        if (!current) return 'cleared'
        if (current.installId !== pending.installId) {
          // A newer install owns the project key; this continuation must not
          // touch it or its budget.
          forgetPendingInstallAttempt(pending.projectId, pending.installId)
          return 'replaced'
        }
        // The entry check ran before the section. A project that installed
        // while this waited needs its slot write, which the next pass owns. A
        // same-id replacement document does not: its new epoch means this
        // install is no longer live and takes the registry-only path.
        if (pendingInstallIsLive(current)) return 'retained-live'
        // A creating tab that still holds a fresh owner record owns this
        // record's slot obligation. Leave the durable record for that tab.
        if (current.tabId !== undefined && current.tabId !== tabId) {
          const owner = readOwnerRecord()
          if (owner && owner.tabId === current.tabId && recordIsFresh(owner)) {
            // A locally created record that never mirrored has no durable copy
            // to reconcile. A restored or mirrored record is retired when a
            // successful read proves the durable map no longer has it.
            if (!locallyCreatedPending.has(current) || mirroredPending.has(current)) {
              const status = readPendingInstallStatus(current.projectId, current.installId)
              if (status === 'absent') {
                origin.pendingInstalls.delete(current.projectId)
                forgetPendingInstallAttempt(current.projectId, current.installId)
                return 'replaced'
              }
            }
            return 'retained-owner'
          }
        }
        // Recheck at the charge boundary: another bookkeeping call can reach
        // the cap while this section waits. Four attempts still get their
        // fifth; five do not get a sixth.
        if (!consumePendingInstallAttempt(pending)) return 'append-failed'
        if (!appendPendingInstallInSection(pending)) return 'append-failed'
        // The captured install is now registered through the registry-only
        // path. Retire an import fence that belongs to this project so a
        // replacement cannot inherit a stale marker requirement.
        if (origin.pendingImportFence?.projectId === pending.projectId) {
          origin.pendingImportFence = null
        }
        origin.pendingInstalls.delete(pending.projectId)
        forgetPendingInstallAttempt(pending.projectId, pending.installId)
        clearPendingInstallRecord(pending.projectId, pending.installId)
        return 'cleared'
      },
      { requireSerialization: true },
    )
  } catch {
    // A teardown or reset can replace the mount while the section request is
    // still pending. That old rejection belongs to the old generation and must
    // not charge the remounted install's fresh budget.
    if (coordination !== origin || origin.coordinationGeneration !== generation) {
      return 'stale-generation'
    }
    // A section that never ran failed closed before persistence, so count the
    // invocation unless the captured record is already gone.
    if (!entered) {
      const current = origin.pendingInstalls.get(pending.projectId)
      if (!current || current.installId !== pending.installId) return 'replaced'
      // The record can become live while this rejected request waited to be
      // rejected; the next pass owns its slot and this call must not charge.
      if (pendingInstallIsLive(current)) return 'retained-live'
      // The entry check can be stale when another call charged the same
      // install while this section request waited to be rejected.
      if (!consumePendingInstallAttempt(pending)) return 'append-failed'
    }
    return 'append-failed'
  }
}

function nextWriteSeq(): number {
  coordination.writeSeq += 1
  return coordination.writeSeq
}

function clearAutosaveRetry(): void {
  if (!coordination.retry) return
  clearTimeout(coordination.retry.timer)
  coordination.retry = null
}

/**
 * Writes the slot under the shared lock, refusing when another tab owns it.
 * Serialization happens before the call, so the section stays synchronous.
 * `seq` orders writes: an older retry that runs after a newer write committed
 * is superseded instead of replacing the newer document. `projectId` scopes a
 * bundle write: when another project became live while it was queued, the
 * imported snapshot must not replace that project's slot. `snapshotId` is the
 * captured doc's project id, passed by callers that already know it so the
 * write does not re-parse the serialized JSON; when omitted it is read from the
 * JSON. `snapshotDoc` is the captured document reference, when the caller has
 * one, so a write queued behind another can prove the live document is still
 * that same snapshot before it touches the registry, fence, or slot.
 */
export function writeAutosaveCooperatively(
  json: string,
  seq = nextWriteSeq(),
  projectId?: string,
  snapshotId?: string,
  snapshotDoc?: Doc,
): Promise<AutosaveWriteResult> {
  const origin = coordination
  const generation = origin.coordinationGeneration
  if (origin.disposed) return Promise.resolve('read-only')
  if (isAutosavePaused()) return Promise.resolve('read-only')
  // An ownership probe compares the slot it saw before the probe. A save that
  // advanced it would make a peer's newer slot look like this tab's own write.
  // A project-scoped import write rejected here is preserved by the caller's
  // pending-install retry; an ordinary save resumes from the probe finally.
  if (origin.ownershipProbeGeneration !== null) {
    if (projectId === undefined) origin.probeHeldSave = true
    return Promise.resolve('read-only')
  }
  // Re-evaluated at an IDB fallback: a pending install, scoped write, or fence
  // can arrive after this call while the database open or read is in flight.
  const requireSerialization = () =>
    origin.owns ||
    origin.pendingInstalls.size > 0 ||
    projectId !== undefined ||
    origin.pendingImportFence !== null
  const run = origin.localWrites
    .catch(() => undefined)
    .then(() =>
      withAutosaveSection(
        (): AutosaveWriteResult => {
          // A reset can replace the coordination record while this write waits
          // for the section. The old write must not touch the replacement
          // record's slot, sequence, or registry. This is a failure, not a
          // supersession by a newer committed write: a project-scoped import
          // must keep its retry obligation when the write never ran.
          if (coordination !== origin || origin.coordinationGeneration !== generation) {
            return 'read-only'
          }
          // A pause can arrive after the early check while this write waits
          // for its turn. Never persist a document for a tab that is paused.
          if (isAutosavePaused()) return 'read-only'
          if (origin.ownershipProbeGeneration !== null) {
            if (projectId === undefined) origin.probeHeldSave = true
            return 'read-only'
          }
          // The captured document can be replaced while this write waits for
          // the section. Its newer edit owns persistence, and using the stale
          // snapshot here would consume an install or fence for old content. A
          // gesture that opened after the snapshot was serialized has the same
          // problem: its live frame is not committed yet.
          if (
            snapshotDoc !== undefined &&
            (editorStore.getState().doc !== snapshotDoc || isTransientActive())
          ) {
            if (isTransientActive()) origin.transientWriteSeq = seq
            return 'superseded'
          }
          const record = readOwnerRecord()
          if (record && record.tabId !== tabId && recordIsFresh(record)) {
            origin.owns = false
            stopHeartbeat()
            markReadOnly()
            return 'read-only'
          }
          // A former owner must not write against a newer epoch even after that
          // owner's lease went stale: a stale lease must not make an old epoch
          // valid again.
          if (record && origin.ourEpoch > 0 && record.epoch > origin.ourEpoch) {
            origin.owns = false
            markReadOnly()
            return 'read-only'
          }
          if (record && record.tabId === tabId && record.epoch !== origin.ourEpoch) {
            origin.owns = false
            markReadOnly()
            return 'read-only'
          }
          const liveProjectId = editorStore.getState().doc.project.id
          // The JSON was captured for one project. Selecting the pending
          // install or the fence by the live project would let a stale
          // snapshot consume another project's install and overwrite its slot.
          const snapshotProjectId =
            snapshotId ?? serializedProjectId(json) ?? projectId ?? liveProjectId
          // A project-scoped write is an import or its retry. A tab that
          // observed an older import marker must not overwrite the slot even
          // when it missed the pause and no owner record remains.
          const fence = readImportFence()
          if (origin.knownImportFence === undefined) {
            origin.knownImportFence = fence
          } else if (fence !== origin.knownImportFence) {
            markReadOnly()
            return 'read-only'
          }
          // A bundle import can finish after another project became live. Its
          // snapshot must not replace that project's slot or report it saved.
          if (projectId !== undefined && liveProjectId !== projectId) {
            return 'superseded'
          }
          if (snapshotProjectId !== liveProjectId) {
            // A pending install for this snapshot keeps its record for the
            // retry path, which appends it without touching another slot.
            return 'superseded'
          }
          if (seq < origin.committedSeq) return 'superseded'
          // Append the pending install for an eligible snapshot, but keep the
          // record until the slot write below succeeds. A superseded save
          // leaves it in memory, so the next eligible save still appends the
          // install and lands its marker. A same-id replacement document has a
          // new epoch, so it must not append or clear this install's record.
          const candidate = origin.pendingInstalls.get(snapshotProjectId)
          const pending = candidate && pendingInstallIsLive(candidate) ? candidate : null
          if (pending && !appendPendingInstallInSection(pending)) return 'error'
          // The marker must be durable before the slot names the imported
          // project: a project-scoped save without it leaves a tab that missed
          // the pause free to replace the slot after the lease expires. The
          // requirement outlives the call that started it, so an ordinary
          // autosave for the same project cannot write the slot without it.
          const fenceProjectId = snapshotProjectId
          if (
            origin.pendingImportFence !== null &&
            origin.pendingImportFence.projectId !== fenceProjectId
          ) {
            // The imported project no longer owns the live slot, so its
            // unfinished marker cannot protect another project's write.
            origin.pendingImportFence = null
          }
          // A pending install proves an install is mid-flight even when the
          // caller is the ordinary resume save. Establish the marker here so
          // neither the slot nor its retry can advance ahead of the fence.
          if ((projectId !== undefined || pending !== null) && origin.pendingImportFence === null) {
            origin.pendingImportFence = { projectId: fenceProjectId, token: randomToken() }
          }
          if (origin.pendingImportFence !== null) {
            if (!writeImportFence(origin.pendingImportFence.token)) {
              // The install append is durable, but the slot is not. An
              // ordinary save has no caller-owned retry, so schedule one bound
              // to this snapshot and sequence. With another project's append
              // still owed, the combined retry must keep both obligations
              // instead of replacing that project's timer.
              if (projectId === undefined) {
                if (origin.pendingInstalls.size > 0) {
                  queuePendingInstallRetry(snapshotProjectId, seq, undefined, true)
                } else {
                  queueAutosaveRetry(json, seq, snapshotProjectId, true, true)
                }
              }
              return 'error'
            }
            origin.knownImportFence = origin.pendingImportFence.token
          }
          try {
            localStorage.setItem(AUTOSAVE_KEY, json)
          } catch {
            return 'error'
          }
          // The import is now complete: the registry append landed earlier in
          // this section and the slot names the project. Clear only the record
          // this write consumed. A refused durable clear is a safe stale
          // record; the in-memory obligation is over, so this tab's clean gate
          // opens while claim recovery stays conservative until the record is
          // retried and cleared.
          origin.committedSeq = Math.max(origin.committedSeq, seq)
          // Newly allocated sequences must stay above every committed write,
          // otherwise a fresh live-pass sequence can be born superseded.
          origin.writeSeq = Math.max(origin.writeSeq, seq)
          // A successful slot write satisfies every earlier slot obligation for
          // this project, so its slot-only budget starts fresh.
          origin.slotRetryAttempts.delete(slotBudgetKey(snapshotProjectId))
          origin.knownSlotRaw = json
          if (pending) {
            if (origin.pendingInstalls.get(snapshotProjectId)?.installId === pending.installId) {
              origin.pendingInstalls.delete(snapshotProjectId)
            }
            forgetPendingInstallAttempt(snapshotProjectId, pending.installId)
            clearPendingInstallRecord(snapshotProjectId, pending.installId)
          }
          // An ordinary save keeps the requirement so the import's own
          // project-scoped write can reuse the same marker instead of fencing
          // the slot a second time.
          if (projectId !== undefined) origin.pendingImportFence = null
          // A live save clears only its own slot retry. Another project's
          // pending-install retry must survive until its append completes. A
          // pending-install pass owns its own completion and rescans the map
          // there, so it is never replaced from inside a write.
          if (
            origin.retry &&
            origin.retry.kind === 'payload' &&
            origin.retry.seq < seq &&
            (origin.retry.projectId === null || origin.retry.projectId === snapshotProjectId)
          ) {
            if (origin.pendingInstalls.size > 0) {
              // The slot is saved, but another project's registry append is
              // still owed. Keep its budget and reschedule that work without a
              // slot target instead of dropping the combined retry's timer.
              const attempts = origin.retry.attempts
              clearAutosaveRetry()
              queuePendingInstallRetry(undefined, undefined, attempts)
            } else {
              clearAutosaveRetry()
            }
          }
          if (origin.owns) {
            const current = readOwnerRecord()
            if (current && current.tabId === tabId) {
              if (!writeOwnerRecord({ ...current, heartbeatAt: now() })) {
                // Fail the claim this refresh actually targeted closed. A
                // superseded record's failure leaves the newer claim alone.
                if (current.epoch === origin.ourEpoch) {
                  origin.ownerWriteFailed = true
                  origin.owns = false
                  stopHeartbeat()
                  markReadOnly()
                }
              }
            } else if (!current) {
              // The record vanished (storage eviction, manual clear): re-establish
              // it before another tab can claim the slot this write just changed.
              const epoch = origin.ourEpoch + 1
              if (
                !writeOwnerRecord({
                  tabId,
                  sessionId: session.sessionId,
                  tokenHash: session.tokenHash,
                  epoch,
                  heartbeatAt: now(),
                })
              ) {
                origin.ownerWriteFailed = true
                origin.owns = false
                stopHeartbeat()
                markReadOnly()
                return 'error'
              }
              origin.ourEpoch = epoch
            }
          }
          return 'saved'
        },
        { requireSerialization },
      ).catch(() => 'error' as AutosaveWriteResult),
    )
  origin.localWrites = run
  return run
}

/** Reads a serialized snapshot's project id without hydrating the document. */
function serializedProjectId(json: string): string | null {
  try {
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    const project = (parsed as { project?: unknown }).project
    if (typeof project !== 'object' || project === null) return null
    const id = (project as { id?: unknown }).id
    // A malformed id cannot name a live project, so return a value no project
    // matches. The write is superseded instead of replacing the live slot.
    return typeof id === 'string' ? id : ''
  } catch {
    return null
  }
}

/**
 * Compares autosaved document content, not its text: `serializeDoc` stamps a
 * fresh `savedAt` on every call, so a text comparison would discard an
 * unchanged document on every retry.
 */
function autosaveContentOf(text: string | null): string | null {
  try {
    const parsed: unknown = JSON.parse(String(text))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const content = { ...(parsed as Record<string, unknown>) }
    delete content.savedAt
    return JSON.stringify(content)
  } catch {
    return null
  }
}

/** True when the committed slot contains exactly this serialized snapshot. */
function autosaveSlotMatches(json: string): boolean {
  const expected = autosaveContentOf(json)
  const committed = autosaveContentOf(readAutosave())
  return expected !== null && committed !== null && expected === committed
}

/** True when the live document and the committed slot both match the snapshot. */
function autosaveSnapshotIsLive(doc: Doc, savedDoc: Doc, json: string): boolean {
  if (doc !== savedDoc) return false
  return autosaveSlotMatches(json)
}

/** Drops a stale payload retry, keeping any eligible registry work alive. */
function finishStalePayloadRetry(scheduled: AutosaveRetry): void {
  if (coordination.retry !== scheduled) return
  const live = editorStore.getState()
  const liveProjectId = live.doc.project.id
  const request = scheduled.nextSlot
  scheduled.nextSlot = null
  const liveRequest =
    request !== null && request.projectId === liveProjectId && request.epoch === live.projectEpoch
      ? request
      : null
  if (liveRequest !== null) {
    armPendingInstallRetry(liveRequest.projectId, liveRequest.seq, undefined, true)
    return
  }
  if (hasEligibleRegistryWork()) {
    armPendingInstallRetry(null, undefined, undefined, false)
  } else {
    coordination.retry = null
  }
}

/** True when the captured payload still names the live document. */
function payloadSnapshotStillLive(
  target: string | null,
  content: string | null,
  json: string,
): boolean {
  const store = editorStore.getState()
  if (store.doc.project.id !== target) return false
  try {
    return autosaveContentOf(JSON.stringify(serializeDoc(store.doc))) === content
  } catch {
    return false
  }
}

/**
 * Retries a slot write that failed after installation (storage full, registry
 * append refused). Retries are bounded; a later edit schedules its own write.
 */
export function queueAutosaveRetry(
  json: string,
  seq?: number,
  projectId?: string,
  chargeAttempt = true,
  importScoped = false,
): void {
  if (coordination.disposed) return
  const previous = coordination.retry
  const target = projectId ?? previous?.projectId ?? null
  const sameTarget = previous?.projectId === target
  // A slot request is independent of the payload target. Carry it while it
  // still names the live project and document epoch.
  const live = editorStore.getState()
  const candidateSlot = previous?.nextSlot ?? null
  const pendingSlot =
    candidateSlot !== null &&
    candidateSlot.projectId === live.doc.project.id &&
    candidateSlot.epoch === live.projectEpoch
      ? candidateSlot
      : null
  if (previous) clearTimeout(previous.timer)
  // Payload retries are charged per target. A different project starts a fresh
  // chain instead of inheriting another project's near-cap scalar.
  const attempt = (sameTarget ? (previous?.attempts ?? 0) : 0) + (chargeAttempt ? 1 : 0)
  if (attempt > MAX_RETRIES) {
    finishStalePayloadRetry(previous as AutosaveRetry)
    return
  }
  // Retain the original sequence across attempts: allocating a newer sequence
  // per retry would let an old document overwrite a newer edit that committed
  // between attempts. A newer edit allocates a higher sequence and supersedes
  // this retry instead.
  const useSeq = seq ?? nextWriteSeq()
  const content = target !== null ? autosaveContentOf(json) : null
  const scheduled: AutosaveRetry = {
    kind: 'payload',
    json,
    attempts: attempt,
    seq: useSeq,
    projectId: target,
    slotOwed: false,
    slotEpoch: null,
    importScoped,
    nextSlot: pendingSlot,
    running: false,
    timer: setTimeout(() => {
      if (coordination.retry !== scheduled) return
      scheduled.running = true
      const live = editorStore.getState()
      if (target !== null) {
        // A bundle slot retry belongs to the project it was captured for. Once
        // another project is live, writing it would replace that project's
        // slot and report it saved, so the retry is dropped.
        if (live.doc.project.id !== target) {
          finishStalePayloadRetry(scheduled)
          return
        }
        // The same project id can come back with new content (a reopen or a
        // rename). A captured snapshot that no longer matches the live doc is
        // stale; the newer edit schedules its own write.
        let current: string
        try {
          current = JSON.stringify(serializeDoc(live.doc))
        } catch {
          finishStalePayloadRetry(scheduled)
          return
        }
        if (content !== null && autosaveContentOf(current) !== content) {
          finishStalePayloadRetry(scheduled)
          return
        }
      }
      void writeAutosaveCooperatively(
        json,
        useSeq,
        importScoped ? (target ?? undefined) : undefined,
        target ?? undefined,
        target !== null ? live.doc : undefined,
      ).then((result) => {
        scheduled.running = false
        // A newer retry was queued while this write was in flight. Clearing or
        // replacing it here would erase that payload; its own completion owns
        // the slot and the status.
        if (coordination.retry !== scheduled) return
        // A slot write can be requested while a payload retry runs. It has no
        // pending record to rescan, so carry it into the successor before this
        // pass decides what remains.
        const gestureDeferred = coordination.transientWriteSeq === useSeq
        if (gestureDeferred) coordination.transientWriteSeq = null
        const nextSlot = scheduled.nextSlot
        scheduled.nextSlot = null
        // A takeover or completed import turned autosave off. It must not
        // restore a saved/pending status or arm writes for this tab.
        if (coordination.readOnly) {
          coordination.retry = null
          return
        }
        const live = editorStore.getState()
        if (
          nextSlot &&
          nextSlot.projectId === live.doc.project.id &&
          nextSlot.epoch === live.projectEpoch
        ) {
          armPendingInstallRetry(nextSlot.projectId, nextSlot.seq, undefined, true)
          return
        }
        if (result === 'saved' || result === 'superseded') {
          // A sequence supersede proves this snapshot safe only when the
          // committed slot still contains it, not when another project won.
          const committed = result === 'saved' || autosaveSlotMatches(json)
          if (committed) {
            const store = editorStore.getState()
            // An edit landed while this write was queued: its own save is
            // scheduled, so do not report the newer document saved. The
            // content check also covers a project switch because the project
            // id is part of the serialized content.
            let unchanged = true
            if (target !== null) {
              let current: string | null = null
              try {
                current = autosaveContentOf(JSON.stringify(serializeDoc(store.doc)))
              } catch {
                current = null
              }
              unchanged = content === null || current === content
            }
            if (unchanged) {
              store.setAutosaveStatus('saved')
              store.markAutosaved()
            }
          } else if (result === 'superseded' && payloadSnapshotStillLive(target, content, json)) {
            // The write was rejected, not replaced by a newer commit. Keep a
            // successor while the captured snapshot is still the live one. A
            // pending pass can write the slot and finish its registry work;
            // otherwise the payload retry owns the snapshot again.
            if (hasEligibleRegistryWork()) {
              armPendingInstallRetry(target, useSeq, undefined, true)
            } else {
              // A gesture supersede is not a failed attempt. Requeue without
              // charging so repeated drags cannot exhaust the payload budget.
              queueAutosaveRetry(
                json,
                useSeq,
                target ?? undefined,
                !gestureDeferred,
                scheduled.importScoped,
              )
            }
            return
          }
          // The payload slot work is resolved. A pending install still owes
          // its registry append or the slot that names it, so this completion
          // arms the identity-aware successor instead of dropping the
          // obligation with the retry object.
          if (hasEligibleRegistryWork()) {
            armPendingInstallRetry(null, undefined, undefined, false)
          } else {
            coordination.retry = null
          }
          return
        }
        // The slot write failed. A pending-install pass subsumes the live slot
        // work and visits every pending record, so convert when registry work
        // remains; otherwise keep the payload-only retry and its snapshot.
        if (hasEligibleRegistryWork()) {
          armPendingInstallRetry(target, useSeq, undefined, true)
        } else {
          queueAutosaveRetry(json, useSeq, target ?? undefined, true, scheduled.importScoped)
        }
      })
    }, RETRY_MS),
  }
  coordination.retry = scheduled
}

/**
 * Retries a pending install record whose JSON could not even be serialized (or
 * whose write failed before a payload existed). The live doc is serialized when
 * the timer fires, not when the failure happened, so clearing the failure
 * completes the registry append and the slot write with no further edit.
 *
 * Each pending install has its own five-attempt budget. `attempts` carries an
 * existing retry's scalar budget when its timer is moved from a combined pass
 * to registry-only work, so a reschedule does not reset that cap.
 */
export function queuePendingInstallRetry(
  projectId?: string,
  seq?: number,
  attempts?: number,
  slotOwed = false,
): void {
  const origin = coordination
  const previous = origin.retry
  // A queued pending-install pass snapshots the live document and the map when
  // it fires, so a record inserted before then is already covered. Its slot
  // target is merged because a slot-only obligation is not in the map and
  // would otherwise be dropped; its budget, timer, and sequence stay intact.
  // A non-live request must not replace a live target, or the pass would skip
  // the only slot write that can save the live project.
  const target = mergePendingRetryTarget(projectId ?? null, previous?.projectId ?? null)
  // A running pass owns its object and timer. Registry work is covered by its
  // rescan, but a slot write has no pending record to rescan: keep the request
  // on the running pass so its successor can perform it.
  if (previous?.running) {
    const live = editorStore.getState()
    // A deferred slot request keeps the caller's explicit target and the
    // document epoch it was made for. A non-live or replaced target is stale.
    if (slotOwed && projectId !== null && projectId === live.doc.project.id) {
      previous.nextSlot = {
        projectId,
        epoch: live.projectEpoch,
        ...(seq !== undefined ? { seq } : {}),
      }
    }
    return
  }
  if (previous?.kind === 'pending') {
    const live = editorStore.getState()
    // Only an explicit slot request for the selected live target upgrades this
    // pass. A registry-only or different-project request must not authorize a
    // write of the selected target's slot.
    const explicitLiveSlot =
      slotOwed && projectId !== null && projectId === target && projectId === live.doc.project.id
    if (target !== previous.projectId) {
      // A request that retargets the pass carries only its own slot obligation.
      previous.projectId = target
      previous.slotOwed = explicitLiveSlot
    } else if (explicitLiveSlot) {
      previous.slotOwed = true
    }
    return
  }
  // A queued payload retry owns a slot write for its captured project. Keep
  // that obligation only when the merged target is the same project and the
  // request did not retarget the pass to a different document.
  const keepPayloadSlot = previous?.kind === 'payload' && target === previous.projectId
  armPendingInstallRetry(target, seq, attempts, slotOwed || keepPayloadSlot)
}

/** Slot-only attempt budget keyed by the live document identity, not just id. */
function slotBudgetKey(projectId: string): string {
  return `${projectId}:${editorStore.getState().projectEpoch}`
}

/**
 * Picks the slot target for a pending-install pass. The live project wins over
 * a request for another project; otherwise a queued pass keeps its existing
 * target so a non-live request cannot preempt it.
 */
function mergePendingRetryTarget(proposed: string | null, existing: string | null): string | null {
  const liveProjectId = editorStore.getState().doc.project.id
  if (proposed === liveProjectId) return proposed
  if (existing === liveProjectId) return existing
  return existing ?? proposed
}

/**
 * Arms one pending-install pass. Registry work is governed by each install's
 * own budget; slot-only work (a live target with no pending record) keeps a
 * per-project slot budget, so one project's cap cannot close another's retry.
 * A pass with neither kind of work clears the timer instead of claiming a
 * capped record is complete.
 */
function armPendingInstallRetry(
  target: string | null,
  seq: number | undefined,
  attempts: number | undefined,
  slotOwed: boolean,
): void {
  const origin = coordination
  if (origin.disposed) return
  const previous = origin.retry
  const attempt = attempts ?? (previous?.attempts ?? 0) + 1
  const liveProjectId = editorStore.getState().doc.project.id
  const registryWork = hasEligibleRegistryWork()
  const slotAttempts =
    target !== null ? (origin.slotRetryAttempts.get(slotBudgetKey(target)) ?? 0) : 0
  const liveCandidate = origin.pendingInstalls.get(liveProjectId)
  const hasLivePending = liveCandidate !== undefined && pendingInstallIsLive(liveCandidate)
  const slotOnlyWork =
    slotOwed && target === liveProjectId && !hasLivePending && slotAttempts < MAX_RETRIES
  if (!registryWork && !slotOnlyWork) {
    if (previous) clearTimeout(previous.timer)
    origin.retry = null
    return
  }
  if (previous) clearTimeout(previous.timer)
  const useSeq = seq ?? previous?.seq ?? nextWriteSeq()
  const scheduled: AutosaveRetry = {
    kind: 'pending',
    json: null,
    attempts: attempt,
    seq: useSeq,
    projectId: target,
    slotOwed,
    slotEpoch: slotOwed ? editorStore.getState().projectEpoch : null,
    importScoped: false,
    nextSlot: null,
    running: false,
    timer: setTimeout(() => {
      if (coordination.retry !== scheduled) return
      scheduled.running = true
      void runPendingInstallRetry(scheduled)
    }, RETRY_MS),
  }
  origin.retry = scheduled
}

/**
 * One retry pass for every pending install record and the live slot.
 *
 * Records for projects that are not live only need the registry append; their
 * slot belongs to another session. The live project's record, or a plain slot
 * retry, also serializes the live doc at fire time, so clearing the failure
 * completes the append and the slot write with no further edit.
 *
 * A pass consumes at most one attempt per install. A record that becomes live
 * after its registry attempt is deferred to the successor pass. A stale slot
 * target skips only its own slot write: the map rescan and successor scheduling
 * always run.
 */
async function runPendingInstallRetry(scheduled: AutosaveRetry): Promise<void> {
  const origin = coordination
  const consumedThisPass = new Set<PendingInstallRecord>()
  // A durable pending install outlives the page that imported it. On a later
  // boot the live doc can be a different project (the failed slot write is
  // what made the record durable), so never replace the slot with a doc the
  // install does not own. A same-id replacement with a new epoch is also not
  // this install and takes the registry-only path.
  for (const pending of [...origin.pendingInstalls.values()]) {
    if (coordination.retry !== scheduled) return
    if (!pendingInstallMatches(pending.projectId, pending.installId)) continue
    if (pendingInstallIsLive(pending)) continue
    if (pendingInstallAttemptCount(pending) >= MAX_RETRIES) continue
    consumedThisPass.add(pending)
    await finishNonLivePendingInstall(pending)
    if (coordination.retry !== scheduled) return
  }
  if (coordination.retry !== scheduled) return
  // Re-read both the live project and the pending map after every await.
  const liveProjectId = editorStore.getState().doc.project.id
  const liveCandidate = coordination.pendingInstalls.get(liveProjectId)
  const livePending = liveCandidate && pendingInstallIsLive(liveCandidate) ? liveCandidate : null
  if (livePending) {
    if (
      consumedThisPass.has(livePending) ||
      pendingInstallAttemptCount(livePending) >= MAX_RETRIES
    ) {
      // One attempt per install per pass: the successor owns this obligation.
      finishRetryPass(scheduled, false)
      return
    }
  }
  const slotProjectId = livePending ? liveProjectId : scheduled.projectId
  if (slotProjectId === null || (!livePending && slotProjectId !== liveProjectId)) {
    // Only registry appends remain in this pass.
    finishRetryPass(scheduled, false)
    return
  }
  // A queued project id is a registry hint, not a slot obligation. The live
  // slot is written only when a live install owns it or the caller explicitly
  // requested that slot.
  if (!livePending && !scheduled.slotOwed) {
    finishRetryPass(scheduled, false)
    return
  }
  if (
    !livePending &&
    scheduled.slotOwed &&
    scheduled.slotEpoch !== null &&
    scheduled.slotEpoch !== editorStore.getState().projectEpoch
  ) {
    finishRetryPass(scheduled, false)
    return
  }
  // The boot document has not chosen Restore or Discard yet. Writing it would
  // overwrite the slot the banner is about, so defer without charging.
  if (editorStore.getState().pendingRestore) {
    finishRetryPass(scheduled, true, liveProjectId)
    return
  }
  // A transient gesture has not committed yet. Writing its preview would mix
  // an unfinished frame into the slot, so defer without consuming either
  // budget; the successor retries after the gesture ends.
  if (isTransientActive()) {
    finishRetryPass(scheduled, true, liveProjectId)
    return
  }
  if (!livePending) {
    const slotAttempts = origin.slotRetryAttempts.get(slotBudgetKey(slotProjectId)) ?? 0
    if (slotAttempts >= MAX_RETRIES) {
      finishRetryPass(scheduled, false)
      return
    }
    origin.slotRetryAttempts.set(slotBudgetKey(slotProjectId), slotAttempts + 1)
  }
  let savedDoc: Doc
  let json: string
  // Consume the live attempt before preparing the payload: a serialization
  // failure is one failed attempt, not a free retry. The helper rechecks the
  // cap at the charge boundary, so a concurrent bookkeeping call cannot push
  // the install past five.
  let chargedLive = false
  if (livePending) {
    if (!consumePendingInstallAttempt(livePending)) {
      finishRetryPass(scheduled, false)
      return
    }
    chargedLive = true
  }
  try {
    savedDoc = editorStore.getState().doc
    json = JSON.stringify(serializeDoc(savedDoc))
  } catch {
    finishRetryPass(scheduled, true, slotProjectId)
    return
  }
  if (coordination.retry !== scheduled) return
  // A live pending pass serializes the current document and passes it as the
  // snapshot, so stale-document protection does not depend on an older global
  // sequence. Allocate a fresh one so a predecessor's superseded sequence can
  // never strand this pass.
  const seq = nextWriteSeq()
  const result = await writeAutosaveCooperatively(
    json,
    seq,
    livePending !== null ? slotProjectId : undefined,
    savedDoc.project.id,
    savedDoc,
  )
  if (coordination.retry !== scheduled) return
  const store = editorStore.getState()
  const stillTarget = store.doc.project.id === slotProjectId
  if (result === 'saved') {
    const committed = autosaveSlotMatches(json)
    // The write completed, so a later slot obligation for this project starts
    // with a fresh slot budget.
    origin.slotRetryAttempts.delete(slotBudgetKey(slotProjectId))
    if (stillTarget && !coordination.readOnly) {
      // A newer edit that landed while the retry was queued owns its own save.
      // Reporting it saved here would hide the unsaved document. A takeover or
      // completed import has already reported autosave off, and a late retry
      // completion must not restore saved or pending.
      if (store.doc !== savedDoc || !committed) {
        store.setAutosaveStatus('pending')
      } else {
        store.setAutosaveStatus('saved')
        store.markAutosaved()
      }
    }
    finishRetryPass(scheduled, false)
    return
  }
  if (result === 'read-only') {
    // A peer pause can arrive after the attempt was charged. Refund it so
    // repeated pauses cannot strand the install; a permanent takeover stays
    // charged because this tab can no longer write the slot.
    if (
      chargedLive &&
      livePending &&
      coordination.paused &&
      !coordination.readOnly &&
      !coordination.importedAway
    ) {
      refundPendingInstallAttempt(livePending)
    }
    if (
      !livePending &&
      coordination.paused &&
      !coordination.readOnly &&
      !coordination.importedAway
    ) {
      const slotAttempts = origin.slotRetryAttempts.get(slotBudgetKey(slotProjectId)) ?? 0
      origin.slotRetryAttempts.set(slotBudgetKey(slotProjectId), Math.max(0, slotAttempts - 1))
    }
    finishRetryPass(scheduled, true, liveProjectId)
    return
  }
  if (result === 'superseded') {
    const committed = autosaveSlotMatches(json)
    // A superseded write never reached storage. Give the charge back so a
    // gesture or a newer edit cannot exhaust an install that still owes its
    // slot, while serialization and storage failures stay charged.
    if (chargedLive && livePending) refundPendingInstallAttempt(livePending)
    // Another write owns the slot now, so this retry chain is over and its
    // slot budget resets for the next obligation.
    origin.slotRetryAttempts.delete(slotBudgetKey(slotProjectId))
    if (stillTarget && !coordination.readOnly) {
      if (store.doc === savedDoc && committed) {
        store.setAutosaveStatus('saved')
        store.markAutosaved()
      } else {
        store.setAutosaveStatus('pending')
      }
    }
    finishRetryPass(scheduled, stillTarget && !committed, slotProjectId)
    return
  }
  finishRetryPass(scheduled, stillTarget && !autosaveSlotMatches(json), slotProjectId)
}

/**
 * Completes a pass: drop stale counters, then arm the successor only when
 * registry or slot work actually remains. A capped install keeps its durable
 * record without claiming another timer. A slot request recorded while the
 * pass ran is carried into the successor instead of being lost with this
 * object.
 */
function finishRetryPass(scheduled: AutosaveRetry, slotOwed: boolean, slotTarget?: string): void {
  if (coordination.retry !== scheduled) return
  scheduled.running = false
  prunePendingInstallAttempts()
  const live = editorStore.getState()
  const liveProjectId = live.doc.project.id
  const request = scheduled.nextSlot
  scheduled.nextSlot = null
  // Keep a deferred request only when it still names the live project and the
  // same document epoch. When it is stale, preserve the failed write for the
  // live project instead so the successor does not drop the only slot that can
  // save it.
  const liveRequest =
    request !== null && request.projectId === liveProjectId && request.epoch === live.projectEpoch
      ? request
      : null
  const failedTarget = slotTarget ?? scheduled.projectId
  const slotEpochCurrent = scheduled.slotEpoch === null || scheduled.slotEpoch === live.projectEpoch
  const liveFailedTarget =
    slotOwed && slotEpochCurrent && failedTarget === liveProjectId ? failedTarget : null
  const target = liveRequest?.projectId ?? liveFailedTarget
  const wantsSlot = liveRequest !== null || liveFailedTarget !== null
  armPendingInstallRetry(target, liveRequest?.seq, undefined, wantsSlot)
}

/** Registers the callback a pause uses to cancel this tab's pending timer. */
export function setAutosaveCancel(cancel: (() => void) | null): void {
  coordination.cancelPendingWrite = cancel
}

/** Test hook: dispose the live record and install a fresh one. */
export function resetAutosaveCoordinationForTests(): void {
  const previous = coordination
  previous.coordinationGeneration += 1
  disposeCoordination(previous, {
    pauseReason: 'The editor was reset during the autosave pause.',
  })
  coordination = createCoordinationState(previous)
  try {
    localStorage.removeItem(OWNER_KEY)
    localStorage.removeItem(SESSION_KEY)
  } catch {
    // ignore
  }
}

/**
 * Subscribes to the store and autosaves (debounced) after every committed change.
 * Transient drag frames are skipped; the final commit triggers one save.
 * Returns an unsubscribe function (call on unmount).
 */
export function initAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  setAutosaveCancel(cancel)

  // A remount or reload after a failed registry append or slot write must
  // finish the obligation with no further edit: restore durable pending
  // installs plus any in-memory fallback, then retry them on the timer.
  restorePendingInstalls()
  if (coordination.pendingInstalls.size > 0) queuePendingInstallRetry()

  const unsubscribe = editorStore.subscribe((state, prevState) => {
    // Save when the doc changes (commands) OR when a transient gesture commits
    // (commitTransient only moves `past` — the doc reference is already final).
    const docChanged =
      state.doc !== prevState.doc ||
      state.past !== prevState.past ||
      state.future !== prevState.future
    if (!docChanged) {
      // A resume can arrive while a gesture is live. A cancel with no frame
      // leaves no doc change, so the ending transition owns that flush.
      if (coordination.resumeAfterTransient && !isTransientActive() && !isAutosavePaused()) {
        coordination.resumeAfterTransient = false
        resumePendingAutosave()
      }
      return
    }
    if (isTransientActive()) return
    if (isAutosavePaused()) return
    coordination.resumeAfterTransient = false
    if (timer) clearTimeout(timer)
    editorStore.getState().setAutosaveStatus('pending')
    const seq = nextWriteSeq()
    const record = coordination
    const generation = record.coordinationGeneration
    timer = setTimeout(() => {
      timer = null
      const savedDoc = editorStore.getState().doc
      const json = JSON.stringify(serializeDoc(savedDoc))
      void writeAutosaveCooperatively(json, seq, undefined, savedDoc.project.id, savedDoc).then(
        (result) => {
          if (coordination !== record || record.coordinationGeneration !== generation) return
          const store = editorStore.getState()
          if (result === 'saved') {
            // A takeover or completed import can land after the slot write but
            // before this completion. Autosave is off then; leave the error
            // status instead of restoring pending or saved.
            if (coordination.readOnly) return
            // A newer edit landed while this write was queued. Its own save is
            // already scheduled; marking it saved here would hide that.
            if (store.doc !== savedDoc) {
              store.setAutosaveStatus('pending')
              return
            }
            store.setAutosaveStatus('saved')
            store.markAutosaved()
          } else if (result === 'superseded') {
            // Only a live captured snapshot plus a committed slot proves this
            // write safe. A live reference alone can point at a newer document,
            // and a slot match alone can belong to the previous project.
            if (coordination.readOnly) return
            if (!autosaveSnapshotIsLive(store.doc, savedDoc, json)) {
              // A gesture can reject this write after the debounce fired and
              // then end without a doc change, so the subscription never runs
              // again. Requeue the unchanged committed snapshot so that save
              // is not lost.
              if (store.doc === savedDoc && !isAutosavePaused()) {
                if (hasPendingInstall()) {
                  queuePendingInstallRetry(savedDoc.project.id, undefined, undefined, true)
                } else {
                  queueAutosaveRetry(json, seq, savedDoc.project.id)
                }
              }
              return
            }
            store.setAutosaveStatus('saved')
            store.markAutosaved()
          } else if (result === 'error') {
            store.setAutosaveStatus('error')
          } else if (result === 'read-only') {
            // A permanent refusal (takeover or completed import) is autosave
            // off; a temporary peer pause leaves the document pending for the
            // resume handler.
            store.setAutosaveStatus(coordination.readOnly ? 'error' : 'pending')
          }
        },
      )
    }, DEBOUNCE_MS)
  })

  return () => {
    cancel()
    setAutosaveCancel(null)
    unsubscribe()
  }
}
