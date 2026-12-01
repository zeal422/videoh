import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  AUTOSAVE_CHANNEL_NAME,
  AUTOSAVE_LOCK_NAME,
  claimAutosaveOwnership,
  clearAutosave,
  currentCoordinationGeneration,
  finishNonLivePendingInstall,
  hasPendingInstall,
  initAutosave,
  initAutosaveCoordination,
  isAutosavePaused,
  markAutosaveImported,
  markInstallPending,
  pauseOtherAutosaveTabs,
  pendingInstallMatches,
  queueAutosaveRetry,
  queuePendingInstallRetry,
  readAutosave,
  readValidAutosave,
  recordInstallUnderLock,
  releaseAutosaveOwnership,
  rotateTabIdForTests,
  requireAutosaveImportFence,
  resetAutosaveCoordinationForTests,
  resumeAutosaveTabs,
  setAutosaveCancel,
  writeAutosaveCooperatively,
} from '../persistence'
import {
  clearPendingInstallRecord,
  readInstalledRegistry,
  readPendingInstallRecords,
  writePendingInstallRecord,
} from '../media/installed-registry'
import { useEditorStore } from '../store'
import { createDoc } from '../factories'
import { parseSerializedDoc, serializeDoc } from '../serialization'
import { FakeLockManager, createFakeIndexedDb, type FakeIdbDatabase } from './mocks/opfs'

const OWNER_KEY = 'web-video-editor:autosave-owner:v1'
const AUTOSAVE_KEY = 'web-video-editor:autosave:v1'
const IMPORT_KEY = 'web-video-editor:autosave-import:v1'
const storage = new Map<string, string>()

const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => void storage.clear(),
}

class FakeChannel {
  static all = new Set<FakeChannel>()
  private listeners = new Set<(event: MessageEvent) => void>()
  received: unknown[] = []
  constructor(readonly name: string) {
    FakeChannel.all.add(this)
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    if (type === 'message') this.listeners.add(listener)
  }
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void {
    if (type === 'message') this.listeners.delete(listener)
  }
  postMessage(data: unknown): void {
    for (const channel of FakeChannel.all) {
      if (channel === this || channel.name !== this.name) continue
      channel.received.push(data)
      for (const listener of channel.listeners) listener({ data } as MessageEvent)
    }
  }
  close(): void {
    FakeChannel.all.delete(this)
    this.listeners.clear()
  }
}

function writeRecord(record: {
  tabId: string
  sessionId?: string
  tokenHash?: string
  epoch?: number
  heartbeatAt?: number
}): void {
  storage.set(
    OWNER_KEY,
    JSON.stringify({
      sessionId: 'other-session',
      tokenHash: 'deadbeef',
      epoch: 1,
      heartbeatAt: Date.now(),
      ...record,
    }),
  )
}

function readRecord(): { tabId: string; epoch: number; heartbeatAt: number } {
  return JSON.parse(storage.get(OWNER_KEY)!) as {
    tabId: string
    epoch: number
    heartbeatAt: number
  }
}

/**
 * Seeds a pending install the way a bundle import does: the writing tab owns
 * the shared slot, which the durable mirror verifies before it replaces the
 * map. Tests that simulate a reload need the durable copy.
 */
async function ownPendingInstall(
  projectId: string,
  installId: string,
  hadInstallClaims = false,
): Promise<void> {
  const claim = await claimAutosaveOwnership()
  expect(claim.ok).toBe(true)
  await markInstallPending(projectId, installId, hadInstallClaims)
}

beforeEach(() => {
  storage.clear()
  FakeChannel.all.clear()
  vi.stubGlobal('localStorage', localStorageMock)
  vi.stubGlobal('BroadcastChannel', FakeChannel)
  const locks = Object.assign(new FakeLockManager(), {
    query: async () => ({ held: [], pending: [] }),
  })
  vi.stubGlobal('navigator', { locks })
  resetAutosaveCoordinationForTests()
})

afterEach(() => {
  // A failed or early-returning test may leave fake timers installed. Restore
  // them unconditionally so the next test and its teardown run in real time.
  vi.useRealTimers()
  resetAutosaveCoordinationForTests()
  vi.unstubAllGlobals()
})

describe('coverage: autosave completion', () => {
  it('reports an error when the debounced save is refused by another tab', async () => {
    vi.useFakeTimers()
    const unsubscribe = initAutosave()
    try {
      const doc = createDoc()
      useEditorStore.setState({ doc: { ...doc, project: { ...doc.project, name: 'edit' } } })
      writeRecord({ tabId: 'other-tab' })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      unsubscribe()
      vi.useRealTimers()
    }
  })

  it('reports an error when the debounced save hits quota', async () => {
    vi.useFakeTimers()
    const unsubscribe = initAutosave()
    try {
      vi.stubGlobal('localStorage', {
        ...localStorageMock,
        setItem: () => {
          throw new Error('quota')
        },
      })
      const doc = createDoc()
      useEditorStore.setState({ doc: { ...doc, project: { ...doc.project, name: 'edit' } } })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      unsubscribe()
      vi.useRealTimers()
    }
  })

  it('drops a superseded retry pass', async () => {
    vi.useFakeTimers()
    const setItem = vi.spyOn(localStorageMock, 'setItem')
    try {
      queueAutosaveRetry('{"old":true}')
      queueAutosaveRetry('{"new":true}')
      await vi.advanceTimersByTimeAsync(3_100)
      const writes = setItem.mock.calls
        .filter(([key]) => key === AUTOSAVE_KEY)
        .map(([, value]) => value)
      expect(writes).toContain('{"new":true}')
      expect(writes).not.toContain('{"old":true}')
      expect(readAutosave()).toBe('{"new":true}')
    } finally {
      setItem.mockRestore()
      vi.useRealTimers()
    }
  })
})

async function pauseWithPeer(seed?: string): Promise<{
  requestId: string
  other: FakeChannel
  cleanup: () => void
}> {
  const cleanup = initAutosaveCoordination()
  if (seed !== undefined) {
    expect(await writeAutosaveCooperatively(seed)).toBe('saved')
  }
  const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
  const requestId = 'r-local-pause'
  // Pause this tab from the peer side, so the following resume exercises the
  // local resume path rather than the peer's.
  other.postMessage({ type: 'pause', requestId })
  expect(isAutosavePaused()).toBe(true)
  return { requestId, other, cleanup }
}

describe('coverage: resume paths', () => {
  it('defers the resume write while a transient gesture is active', async () => {
    const seed = '{"seed":true}'
    const { requestId, other, cleanup } = await pauseWithPeer(seed)
    try {
      useEditorStore.getState().beginTransient(1)
      other.postMessage({ type: 'resume', requestId })
      expect(isAutosavePaused()).toBe(false)
      await settleRealTimers()
      expect(readAutosave()).toBe(seed)
    } finally {
      useEditorStore.getState().cancelTransient()
      cleanup()
    }
  })

  it('skips the resume write while a restore banner is pending', async () => {
    const seed = '{"seed":true}'
    const { requestId, other, cleanup } = await pauseWithPeer(seed)
    try {
      useEditorStore.getState().setPendingRestore({ doc: createDoc(), warnings: [] })
      other.postMessage({ type: 'resume', requestId })
      await settleRealTimers()
      expect(readAutosave()).toBe(seed)
      expect(useEditorStore.getState().pendingRestore).toBeTruthy()
    } finally {
      useEditorStore.getState().setPendingRestore(null)
      cleanup()
    }
  })
})

describe('coverage: pending install budgets', () => {
  it('caps a pending install budget and forgets it on replacement', async () => {
    await markInstallPending('proj_cap', 'install-a')
    const pending = {
      projectId: 'proj_cap',
      installId: 'install-a',
      hadInstallClaims: false,
    } as never
    let registryWrites = 0
    vi.stubGlobal('localStorage', {
      ...localStorageMock,
      setItem: (key: string, value: string) => {
        if (key.includes('installed-installs')) {
          registryWrites += 1
          throw new Error('quota')
        }
        storage.set(key, value)
      },
    })
    for (let i = 0; i < 5; i += 1) {
      expect(await finishNonLivePendingInstall(pending)).toBe('append-failed')
    }
    expect(registryWrites).toBe(5)
    expect(await finishNonLivePendingInstall(pending)).toBe('append-failed')
    // The capped install must not attempt a sixth registry append.
    expect(registryWrites).toBe(5)
    await markInstallPending('proj_cap', 'install-b')
    expect(hasPendingInstall()).toBe(true)
    vi.stubGlobal('localStorage', localStorageMock)
    expect(
      await finishNonLivePendingInstall({
        projectId: 'proj_cap',
        installId: 'install-b',
        hadInstallClaims: false,
      } as never),
    ).toBe('cleared')
    expect(hasPendingInstall()).toBe(false)
  })
})

function ownerNow(): { tabId: string; epoch: number; sessionId: string } | null {
  const raw = storage.get(OWNER_KEY)
  return raw ? (JSON.parse(raw) as { tabId: string; epoch: number; sessionId: string }) : null
}

async function seededOwner(): Promise<Record<string, unknown>> {
  expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
  const record = JSON.parse(storage.get(OWNER_KEY)!) as Record<string, unknown>
  resetAutosaveCoordinationForTests()
  storage.set(
    OWNER_KEY,
    JSON.stringify({ ...record, tabId: 'prior-page', epoch: 7, heartbeatAt: Date.now() }),
  )
  return record
}

function gateFirstAutosaveLock(after?: () => void): {
  entered: Promise<void>
  release: () => void
  restore: () => void
} {
  const locks = (navigator as unknown as { locks: FakeLockManager }).locks
  const original = locks.request.bind(locks)
  let releaseGate: (() => void) | null = null
  let settleGate: ((value: unknown) => void) | null = null
  let resolveEntered: (() => void) | null = null
  const entered = new Promise<void>((resolve) => {
    resolveEntered = resolve
  })
  let gated = false
  locks.request = ((
    name: string,
    options: never,
    callback: (lock: object | null) => Promise<unknown>,
  ) => {
    if (name !== AUTOSAVE_LOCK_NAME || gated) return original(name, options, callback)
    gated = true
    return new Promise<unknown>((resolve, reject) => {
      settleGate = resolve
      releaseGate = () => {
        void original(name, options, async (lock) => {
          const result = await callback(lock)
          after?.()
          return result
        }).then(resolve, reject)
      }
      resolveEntered?.()
    })
  }) as typeof locks.request
  return {
    entered,
    release: () => {
      const release = releaseGate
      if (!release) return
      releaseGate = null
      settleGate = null
      release()
    },
    restore: () => {
      if (releaseGate) {
        releaseGate = null
        settleGate?.(undefined)
        settleGate = null
      }
      locks.request = original as typeof locks.request
    },
  }
}

async function flushCompletion(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(0)
}

async function settleRealTimers(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function expectSavedSlot(): void {
  const live = useEditorStore.getState().doc
  const raw = readAutosave()
  expect(raw).not.toBeNull()
  const saved = parseSerializedDoc(raw!).doc
  expect(saved.project.id).toBe(live.project.id)
  expect(saved.project.name).toBe(live.project.name)
}

describe('coverage: resume completion races', () => {
  it('drops a saved resume completion after a takeover', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock(() => {
      expectSavedSlot()
      other.postMessage({ type: 'imported' })
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      other.postMessage({ type: 'pause', requestId: 'r1' })
      other.postMessage({ type: 'resume', requestId: 'r1' })
      await gate!.entered
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(isAutosavePaused()).toBe(true)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps a saved resume completion pending when a newer edit lands', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock(() => {
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'newer edit' } },
      })
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      other.postMessage({ type: 'pause', requestId: 'r2' })
      other.postMessage({ type: 'resume', requestId: 'r2' })
      await gate!.entered
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(useEditorStore.getState().autosaveStatus).toBe('pending')
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('drops a superseded resume completion when a takeover lands', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock(() => other.postMessage({ type: 'imported' }))
    try {
      await vi.advanceTimersByTimeAsync(0)
      other.postMessage({ type: 'pause', requestId: 'r3' })
      other.postMessage({ type: 'resume', requestId: 'r3' })
      await gate!.entered
      // A live edit replaces the snapshot the resume captured, so the queued
      // write is superseded; the takeover then refuses the saved completion.
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'superseding edit' } },
      })
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(isAutosavePaused()).toBe(true)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('drops a superseded resume whose snapshot no longer matches', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock()
    try {
      await vi.advanceTimersByTimeAsync(0)
      other.postMessage({ type: 'pause', requestId: 'r4' })
      other.postMessage({ type: 'resume', requestId: 'r4' })
      await gate!.entered
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'newer snapshot' } },
      })
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(readAutosave()).toBeNull()
      expect(isAutosavePaused()).toBe(false)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('reports an error for a resume write that hits quota', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      other.postMessage({ type: 'pause', requestId: 'r5' })
      vi.stubGlobal('localStorage', {
        ...localStorageMock,
        setItem: (key: string, value: string) => {
          if (key === AUTOSAVE_KEY) throw new Error('quota')
          storage.set(key, value)
        },
      })
      other.postMessage({ type: 'resume', requestId: 'r5' })
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: ownership recheck guards', () => {
  it('stays paused when another tab owns the slot on resume', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      other.postMessage({ type: 'pause', requestId: 'r-readonly' })
      writeRecord({ tabId: 'other-tab' })
      other.postMessage({ type: 'resume', requestId: 'r-readonly' })
      await vi.advanceTimersByTimeAsync(0)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
      expect(isAutosavePaused()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps the recheck inert when the mount already owns the slot', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      storage.delete(OWNER_KEY)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(isAutosavePaused()).toBe(false)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('reconciles the slot before a recheck with no known text', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      storage.delete(OWNER_KEY)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(isAutosavePaused()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('stays paused when the same tab holds an older epoch', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const claim = await claimAutosaveOwnership()
      expect(claim.ok).toBe(true)
      const record = ownerNow()
      if (!record) throw new Error('missing owner')
      expect(await writeAutosaveCooperatively('{"known":true}')).toBe('saved')
      storage.set(OWNER_KEY, JSON.stringify({ ...record, epoch: record.epoch - 1 }))
      expect(await writeAutosaveCooperatively('{"next":true}')).toBe('read-only')
      await vi.advanceTimersByTimeAsync(20_000)
      expect(isAutosavePaused()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('rechecks after an abandoned pause on a read-only tab', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      const claim = await claimAutosaveOwnership()
      expect(claim.ok).toBe(true)
      expect(await writeAutosaveCooperatively('{"known":true}')).toBe('saved')
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{"next":true}')).toBe('read-only')
      other.postMessage({ type: 'pause', requestId: 'r-abandoned' })
      storage.delete(OWNER_KEY)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(isAutosavePaused()).toBe(false)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: resume supersede and retry guards', () => {
  it('treats a gesture-superseded resume as non-live and requeues', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    let gate: ReturnType<typeof gateFirstAutosaveLock> | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      const slotJson = JSON.stringify(serializeDoc(useEditorStore.getState().doc))
      expect(await writeAutosaveCooperatively(slotJson)).toBe('saved')
      gate = gateFirstAutosaveLock()
      other.postMessage({ type: 'pause', requestId: 'r-gesture' })
      other.postMessage({ type: 'resume', requestId: 'r-gesture' })
      await gate!.entered
      useEditorStore.getState().beginTransient(1)
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      // A frame-less commit keeps the live document reference unchanged.
      useEditorStore.getState().commitTransient()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(useEditorStore.getState().autosaveStatus).toBe('saved')
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('requeues a superseded resume through a pending install', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    let gate: ReturnType<typeof gateFirstAutosaveLock> | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await writeAutosaveCooperatively('{"other":true}')).toBe('saved')
      await markInstallPending('proj_resume', 'install-resume')
      gate = gateFirstAutosaveLock()
      other.postMessage({ type: 'pause', requestId: 'r-gesture-pending' })
      other.postMessage({ type: 'resume', requestId: 'r-gesture-pending' })
      await gate!.entered
      useEditorStore.getState().beginTransient(1)
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      useEditorStore.getState().commitTransient()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(hasPendingInstall()).toBe(true)
      // The requeue is real: the successor pass appends the non-live install
      // and clears it rather than leaving the record pending forever.
      await vi.advanceTimersByTimeAsync(3_000)
      await flushCompletion()
      expect(hasPendingInstall()).toBe(false)
      expect(readInstalledRegistry()?.['proj_resume'] ?? []).toContain('install-resume')
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('cancels a resume retry whose target no longer matches', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    let gate: ReturnType<typeof gateFirstAutosaveLock> | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await writeAutosaveCooperatively('{"other":true}')).toBe('saved')
      gate = gateFirstAutosaveLock()
      other.postMessage({ type: 'pause', requestId: 'r-gesture-target' })
      other.postMessage({ type: 'resume', requestId: 'r-gesture-target' })
      await gate!.entered
      useEditorStore.getState().beginTransient(1)
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      useEditorStore.getState().commitTransient()
      await vi.advanceTimersByTimeAsync(0)
      // The superseded resume armed a payload retry. Observe it before the
      // target changes, so the unchanged slot below cannot pass on no retry.
      expect(vi.getTimerCount()).toBe(1)
      // Install a distinct live document for the same project after the retry
      // is queued. The retry's captured content no longer matches it, so the
      // stale snapshot must not reach the slot.
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'newer target' } },
      })
      await vi.advanceTimersByTimeAsync(3_000)
      await flushCompletion()
      expect(readAutosave()).toBe('{"other":true}')
      expect(isAutosavePaused()).toBe(false)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: recheck catch and pending pass guards', () => {
  it('reschedules a recheck whose section cannot run', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const locks = (navigator as unknown as { locks: FakeLockManager }).locks
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      let ownerReads = 0
      const getItem = vi.spyOn(localStorageMock, 'getItem')
      getItem.mockImplementation((key: string) => {
        if (key === OWNER_KEY) ownerReads += 1
        return storage.get(key) ?? null
      })
      try {
        vi.stubGlobal('navigator', {})
        vi.stubGlobal('indexedDB', undefined)
        await vi.advanceTimersByTimeAsync(20_000)
        expect(isAutosavePaused()).toBe(true)
        // The failed section never reached the owner read.
        expect(ownerReads).toBe(0)
        vi.stubGlobal('navigator', { locks })
        await vi.advanceTimersByTimeAsync(20_000)
        // The restored section runs, proves the recheck reached its owner check,
        // and reschedules because the foreign record still blocks a resume.
        expect(ownerReads).toBeGreaterThan(0)
        expect(isAutosavePaused()).toBe(true)
      } finally {
        getItem.mockRestore()
      }
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('stops rescheduling a recheck after an import', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      other.postMessage({ type: 'imported' })
      vi.stubGlobal('navigator', {})
      vi.stubGlobal('indexedDB', undefined)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(isAutosavePaused()).toBe(true)
      // The import stopped the recheck chain instead of arming a successor.
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(isAutosavePaused()).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('drops an abandoned pause recovery after an import', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock()
    try {
      await vi.advanceTimersByTimeAsync(0)
      other.postMessage({ type: 'pause', requestId: 'r-recovery-import' })
      await vi.advanceTimersByTimeAsync(20_000)
      await gate!.entered
      other.postMessage({ type: 'imported' })
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(isAutosavePaused()).toBe(true)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps a recheck paused when a pause lands during its section', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      expect(await writeAutosaveCooperatively('{"known":true}')).toBe('saved')
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{"next":true}')).toBe('read-only')
      const gate = gateFirstAutosaveLock()
      try {
        await vi.advanceTimersByTimeAsync(20_000)
        await gate!.entered
        other.postMessage({ type: 'pause', requestId: 'r-recheck-pause' })
        gate!.release()
        await vi.advanceTimersByTimeAsync(0)
        expect(isAutosavePaused()).toBe(true)
      } finally {
        gate?.restore()
      }
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('waits for every known tab before a pause succeeds', async () => {
    vi.useFakeTimers()
    const locks = (
      navigator as unknown as {
        locks: FakeLockManager & {
          query: () => Promise<{ held: { name: string }[]; pending: never[] }>
        }
      }
    ).locks
    const originalQuery = locks.query.bind(locks)
    locks.query = async () => ({
      held: [{ name: 'videoh-autosave-tab:tab-a' }, { name: 'videoh-autosave-tab:tab-b' }],
      pending: [],
    })
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    let requestId: string | null = null
    other.addEventListener('message', (event) => {
      const data = event.data as { type?: string; requestId?: string }
      if (data.type === 'pause' && data.requestId) requestId = data.requestId
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      let settled = false
      const pause = pauseOtherAutosaveTabs()
      void pause.then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(requestId).not.toBeNull()
      other.postMessage({ type: 'paused', requestId, tabId: 'tab-a' })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await pause).toMatchObject({ ok: false })
      expect(settled).toBe(true)

      // Control: the same expected tabs succeed once both acknowledge. The
      // first acknowledgement alone must leave the request pending.
      requestId = null
      settled = false
      const acknowledged = pauseOtherAutosaveTabs()
      void acknowledged.then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(requestId).not.toBeNull()
      other.postMessage({ type: 'paused', requestId, tabId: 'tab-a' })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      other.postMessage({ type: 'paused', requestId, tabId: 'tab-b' })
      await expect(acknowledged).resolves.toMatchObject({ ok: true, requestId })
      expect(settled).toBe(true)
    } finally {
      locks.query = originalQuery
      cleanup()
      vi.useRealTimers()
    }
  })

  it('ignores an imported broadcast once this tab is read-only', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      other.postMessage({ type: 'imported' })
      expect(isAutosavePaused()).toBe(true)
      markAutosaveImported()
      expect(isAutosavePaused()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('queues an import-scoped retry with no project target', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      queueAutosaveRetry('{"retry":true}', 1, undefined, true, true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(readAutosave()).toBe('{"retry":true}')
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: ownership probe record races', () => {
  it('stays read-only when the owner record disappears during the probe', async () => {
    await seededOwner()
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      storage.delete(OWNER_KEY)
      await vi.advanceTimersByTimeAsync(250)
      expect(isAutosavePaused()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('stays read-only when another tab reclaims during the probe', async () => {
    await seededOwner()
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const record = JSON.parse(storage.get(OWNER_KEY)!) as Record<string, unknown>
      storage.set(OWNER_KEY, JSON.stringify({ ...record, tabId: 'replacement-page' }))
      await vi.advanceTimersByTimeAsync(250)
      expect(isAutosavePaused()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('stays read-only when the owner epoch advances during the probe', async () => {
    await seededOwner()
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const record = JSON.parse(storage.get(OWNER_KEY)!) as Record<string, unknown>
      storage.set(OWNER_KEY, JSON.stringify({ ...record, epoch: 99 }))
      await vi.advanceTimersByTimeAsync(250)
      expect(isAutosavePaused()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps a held save pending when an import lands during the probe', async () => {
    await seededOwner()
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      other.postMessage({ type: 'imported' })
      await vi.advanceTimersByTimeAsync(250)
      expect(isAutosavePaused()).toBe(true)
      expect(readAutosave()).toBeNull()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: retry epoch and subscription guards', () => {
  it('drops a slot retry whose document epoch changed', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const projectId = useEditorStore.getState().doc.project.id
      queuePendingInstallRetry(projectId, undefined, undefined, true)
      useEditorStore.setState({ projectEpoch: useEditorStore.getState().projectEpoch + 1 })
      await vi.advanceTimersByTimeAsync(3_000)
      expect(readAutosave()).toBeNull()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('resumes a deferred save after a frame-less gesture ends', async () => {
    vi.useFakeTimers()
    const coordination = initAutosaveCoordination()
    const cleanup = initAutosave()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      useEditorStore.getState().setPendingRestore(null)
      other.postMessage({ type: 'pause', requestId: 'r-deferred' })
      useEditorStore.getState().beginTransient(1)
      other.postMessage({ type: 'resume', requestId: 'r-deferred' })
      useEditorStore.getState().commitTransient()
      useEditorStore.getState().setAutosaveStatus('pending')
      await vi.advanceTimersByTimeAsync(800)
      await vi.advanceTimersByTimeAsync(0)
      expect(readAutosave()).not.toBeNull()
    } finally {
      cleanup()
      coordination()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })

  it('skips a save while a transient gesture owns the frame', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosave()
    try {
      useEditorStore.getState().beginTransient(1)
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'gesture frame' } },
      })
      await vi.advanceTimersByTimeAsync(800)
      expect(readAutosave()).toBeNull()
    } finally {
      useEditorStore.getState().cancelTransient()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps a saved subscription pending when a newer edit lands', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const coordination = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    const gate = gateFirstAutosaveLock(() => {
      expectSavedSlot()
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'newer after save' } },
      })
    })
    const cleanup = initAutosave()
    try {
      const live = useEditorStore.getState().doc
      useEditorStore.setState({ doc: { ...live, project: { ...live.project, name: 'save me' } } })
      await vi.advanceTimersByTimeAsync(800)
      await gate!.entered
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(useEditorStore.getState().autosaveStatus).toBe('pending')
    } finally {
      gate?.restore()
      cleanup()
      coordination()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })

  it('keeps a saved subscription off after a takeover', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const coordination = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock(() => {
      expectSavedSlot()
      other.postMessage({ type: 'imported' })
    })
    const cleanup = initAutosave()
    try {
      const live = useEditorStore.getState().doc
      useEditorStore.setState({ doc: { ...live, project: { ...live.project, name: 'save me' } } })
      await vi.advanceTimersByTimeAsync(800)
      await gate!.entered
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(isAutosavePaused()).toBe(true)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      gate?.restore()
      cleanup()
      coordination()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })

  it('queues a pending retry for a superseded subscription save', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const coordination = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    await markInstallPending('proj_sub', 'install-sub')
    const cleanup = initAutosave()
    try {
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'older save' } },
      })
      // A newer, different slot commits before the debounce fires, superseding
      // the queued save while the live document reference stays unchanged.
      expect(await writeAutosaveCooperatively('{"newer":true}')).toBe('saved')
      await vi.advanceTimersByTimeAsync(800)
      await vi.advanceTimersByTimeAsync(0)
      expect(hasPendingInstall()).toBe(true)
      await vi.advanceTimersByTimeAsync(3_000)
      await flushCompletion()
      expect(parseSerializedDoc(readAutosave()!).doc.project.name).toBe(
        useEditorStore.getState().doc.project.name,
      )
      expect(hasPendingInstall()).toBe(false)
    } finally {
      cleanup()
      coordination()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })
})

describe('coverage: claim section races and heartbeat staleness', () => {
  it('refuses a claim whose mount changed while its section waited', async () => {
    vi.useFakeTimers()
    const gate = gateFirstAutosaveLock()
    try {
      const claim = claimAutosaveOwnership()
      await gate!.entered
      resetAutosaveCoordinationForTests()
      gate!.release()
      expect(await claim).toMatchObject({ ok: false })
    } finally {
      gate?.restore()
      vi.useRealTimers()
    }
  })

  it('refuses a claim when a pause lands while its section waits', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const claim = claimAutosaveOwnership()
      await gate!.entered
      other.postMessage({ type: 'pause', requestId: 'r-claim-pause' })
      gate!.release()
      expect(await claim).toMatchObject({ ok: false })
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('ignores a heartbeat that lost its interval while waiting', async () => {
    vi.useFakeTimers()
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    const gate = gateFirstAutosaveLock()
    try {
      await vi.advanceTimersByTimeAsync(5_000)
      await gate!.entered
      releaseAutosaveOwnership()
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(storage.has(OWNER_KEY)).toBe(false)
    } finally {
      gate?.restore()
      vi.useRealTimers()
    }
  })

  it('ignores a failed heartbeat after its interval was replaced', async () => {
    vi.useFakeTimers()
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    const locks = (navigator as unknown as { locks: FakeLockManager }).locks
    const original = locks.request.bind(locks)
    let rejectHeartbeat: ((error: Error) => void) | null = null
    let holdNextHeartbeat = true
    locks.request = ((name: string, options: never, callback: never) => {
      if (name === AUTOSAVE_LOCK_NAME && holdNextHeartbeat) {
        holdNextHeartbeat = false
        return new Promise((_resolve, reject) => {
          rejectHeartbeat = (error) => reject(error)
        })
      }
      return original(name, options, callback)
    }) as typeof locks.request
    try {
      await vi.advanceTimersByTimeAsync(5_000)
      expect(rejectHeartbeat).not.toBeNull()
      // Replace the claim while the old heartbeat is still waiting.
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      rejectHeartbeat!(new Error('stale heartbeat'))
      await flushCompletion()
      // The stale rejection must not mark the replacement read-only.
      expect(isAutosavePaused()).toBe(false)
      expect(await writeAutosaveCooperatively('{"replacement":true}')).toBe('saved')
      expect(readAutosave()).toBe('{"replacement":true}')
    } finally {
      locks.request = original as typeof locks.request
      vi.useRealTimers()
    }
  })
})

describe('coverage: write probe and install budget boundaries', () => {
  it('refuses an ordinary save while an ownership probe is pending', async () => {
    await seededOwner()
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      const write = writeAutosaveCooperatively('{}')
      expect(await write).toBe('read-only')
      await vi.advanceTimersByTimeAsync(300)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('refuses a project-scoped save while an ownership probe is pending', async () => {
    await seededOwner()
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      const projectId = useEditorStore.getState().doc.project.id
      const write = writeAutosaveCooperatively('{}', 1, projectId)
      expect(await write).toBe('read-only')
      await vi.advanceTimersByTimeAsync(300)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('retains a locally created install owned by a fresh peer', async () => {
    const claim = await claimAutosaveOwnership()
    expect(claim.ok).toBe(true)
    const record = JSON.parse(storage.get(OWNER_KEY)!) as {
      tabId: string
      sessionId: string
      tokenHash: string
    }
    const locks = (navigator as unknown as { locks: FakeLockManager }).locks
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('indexedDB', undefined)
    await markInstallPending('proj_local', 'install_local')
    rotateTabIdForTests()
    vi.stubGlobal('navigator', { locks })
    storage.set(
      OWNER_KEY,
      JSON.stringify({
        tabId: record.tabId,
        sessionId: record.sessionId,
        tokenHash: record.tokenHash,
        epoch: 5,
        heartbeatAt: Date.now(),
      }),
    )
    expect(
      await finishNonLivePendingInstall({
        projectId: 'proj_local',
        installId: 'install_local',
        hadInstallClaims: false,
      } as never),
    ).toBe('retained-owner')
  })

  it('reports a capped install when a serializing section cannot run', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('indexedDB', undefined)
    await markInstallPending('proj_cap2', 'install_cap2')
    const pending = {
      projectId: 'proj_cap2',
      installId: 'install_cap2',
      hadInstallClaims: false,
    } as never
    for (let i = 0; i < 5; i += 1) {
      expect(await finishNonLivePendingInstall(pending)).toBe('append-failed')
    }
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request: { onerror?: () => void } = {}
        queueMicrotask(() => request.onerror?.())
        return request
      },
    })
    expect(await finishNonLivePendingInstall(pending)).toBe('append-failed')
  })
})

describe('coverage: retry completion identities', () => {
  it('keeps a retry saved completion pending after an edit', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const doc = useEditorStore.getState().doc
      const projectId = doc.project.id
      const json = JSON.stringify(serializeDoc(doc))
      const gate = gateFirstAutosaveLock(() => {
        expectSavedSlot()
        const live = useEditorStore.getState().doc
        useEditorStore.setState({
          doc: { ...live, project: { ...live.project, name: 'edited during retry' } },
        })
      })
      try {
        useEditorStore.getState().setAutosaveStatus('pending')
        queueAutosaveRetry(json, undefined, projectId)
        await vi.advanceTimersByTimeAsync(3_000)
        await gate!.entered
        gate!.release()
        await vi.advanceTimersByTimeAsync(0)
        await vi.advanceTimersByTimeAsync(0)
        expect(useEditorStore.getState().autosaveStatus).toBe('pending')
      } finally {
        gate?.restore()
      }
    } finally {
      cleanup()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })

  it('upgrades a queued pending pass with a live slot request', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      const projectId = useEditorStore.getState().doc.project.id
      await markInstallPending(projectId, 'install-upgrade')
      queuePendingInstallRetry(projectId)
      queuePendingInstallRetry(projectId, undefined, undefined, true)
      // A later registry-only request must not remove the live slot obligation.
      queuePendingInstallRetry(projectId)
      await vi.advanceTimersByTimeAsync(3_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(parseSerializedDoc(readAutosave()!).doc.project.id).toBe(projectId)
      expect(hasPendingInstall()).toBe(false)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('drops a pending pass whose retry was replaced during bookkeeping', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    await markInstallPending('proj_other', 'install_other')
    const gate = gateFirstAutosaveLock()
    try {
      queuePendingInstallRetry('proj_other')
      await vi.advanceTimersByTimeAsync(3_000)
      await gate!.entered
      queueAutosaveRetry('{"replaced":true}')
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(hasPendingInstall()).toBe(true)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('drops a live pending pass whose retry was replaced during the write', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    const projectId = useEditorStore.getState().doc.project.id
    await markInstallPending(projectId, 'install-live')
    const gate = gateFirstAutosaveLock()
    try {
      queuePendingInstallRetry(projectId)
      await vi.advanceTimersByTimeAsync(3_000)
      await gate!.entered
      expect(readAutosave()).toBeNull()
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'replaced target' } },
      })
      const replacementJson = JSON.stringify(serializeDoc(useEditorStore.getState().doc))
      queueAutosaveRetry(replacementJson)
      gate!.release()
      await flushCompletion()
      // The obsolete pass is superseded by the newer document, so its write
      // never reaches the slot. Only the replacement retry may write.
      expect(readAutosave()).toBeNull()
      await vi.advanceTimersByTimeAsync(3_000)
      await flushCompletion()
      expect(parseSerializedDoc(readAutosave()!).doc.project.name).toBe('replaced target')
      expect(hasPendingInstall()).toBe(false)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps a live pending retry off when a takeover lands during its write', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    const projectId = useEditorStore.getState().doc.project.id
    await markInstallPending(projectId, 'install-takeover')
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock(() => {
      expectSavedSlot()
      other.postMessage({ type: 'imported' })
    })
    try {
      queuePendingInstallRetry(projectId)
      await vi.advanceTimersByTimeAsync(3_000)
      await gate!.entered
      gate!.release()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(isAutosavePaused()).toBe(true)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: init after an owner write failure', () => {
  it('refuses the reclaim when a prior owner write failed', async () => {
    vi.useFakeTimers()
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    vi.stubGlobal('localStorage', {
      ...localStorageMock,
      setItem: (key: string, value: string) => {
        if (key === OWNER_KEY) throw new Error('owner write failed')
        storage.set(key, value)
      },
    })
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: false })
    vi.stubGlobal('localStorage', localStorageMock)
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(250)
      expect(isAutosavePaused()).toBe(true)
      // The owner-write failure is permanent, so no recheck may be armed.
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(isAutosavePaused()).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: owned probe and pass completions', () => {
  it('holds an owned queued save during an ownership probe', async () => {
    vi.useFakeTimers()
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    const gate = gateFirstAutosaveLock()
    let cleanup: (() => void) | null = null
    try {
      const write = writeAutosaveCooperatively('{}')
      await gate!.entered
      cleanup = initAutosaveCoordination()
      gate!.release()
      expect(await write).toBe('read-only')
      await vi.advanceTimersByTimeAsync(300)
      await flushCompletion()
    } finally {
      gate?.restore()
      cleanup?.()
      vi.useRealTimers()
    }
  })

  it('holds an owned project save during an ownership probe', async () => {
    vi.useFakeTimers()
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    const gate = gateFirstAutosaveLock()
    let cleanup: (() => void) | null = null
    try {
      const projectId = useEditorStore.getState().doc.project.id
      const write = writeAutosaveCooperatively('{}', 1, projectId)
      await gate!.entered
      cleanup = initAutosaveCoordination()
      gate!.release()
      expect(await write).toBe('read-only')
      await vi.advanceTimersByTimeAsync(300)
      await flushCompletion()
    } finally {
      gate?.restore()
      cleanup?.()
      vi.useRealTimers()
    }
  })

  it('skips the saved report when a slot pass is taken over', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    let gate: ReturnType<typeof gateFirstAutosaveLock> | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      const projectId = useEditorStore.getState().doc.project.id
      gate = gateFirstAutosaveLock(() => {
        expectSavedSlot()
        other.postMessage({ type: 'imported' })
      })
      queuePendingInstallRetry(projectId, undefined, undefined, true)
      await vi.advanceTimersByTimeAsync(3_000)
      await gate!.entered
      gate!.release()
      await flushCompletion()
      expect(isAutosavePaused()).toBe(true)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('drops a live pending write whose retry was replaced', async () => {
    vi.useFakeTimers()
    const cleanup = initAutosaveCoordination()
    let gate: ReturnType<typeof gateFirstAutosaveLock> | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      const projectId = useEditorStore.getState().doc.project.id
      await markInstallPending(projectId, 'install-live-replaced')
      gate = gateFirstAutosaveLock()
      queuePendingInstallRetry(projectId)
      await vi.advanceTimersByTimeAsync(3_000)
      await gate!.entered
      expect(readAutosave()).toBeNull()
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'replaced target' } },
      })
      const replacementJson = JSON.stringify(serializeDoc(useEditorStore.getState().doc))
      queueAutosaveRetry(replacementJson)
      gate!.release()
      await flushCompletion()
      // The obsolete pass is superseded by the newer document, so its write
      // never reaches the slot. Only the replacement retry may write.
      expect(readAutosave()).toBeNull()
      await vi.advanceTimersByTimeAsync(3_000)
      await flushCompletion()
      expect(parseSerializedDoc(readAutosave()!).doc.project.name).toBe('replaced target')
      expect(hasPendingInstall()).toBe(false)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps a saved subscription off after a takeover with a claim', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const coordination = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock(() => {
      expectSavedSlot()
      other.postMessage({ type: 'imported' })
    })
    const cleanup = initAutosave()
    try {
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'save takeover' } },
      })
      await vi.advanceTimersByTimeAsync(800)
      await gate!.entered
      expect(readAutosave()).toBeNull()
      gate!.release()
      await flushCompletion()
      expect(isAutosavePaused()).toBe(true)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      gate?.restore()
      cleanup()
      coordination()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })
})

describe('coverage: recheck imports and presence failures', () => {
  it('stops a recheck that sees an import after it starts', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      let ownerReads = 0
      const getItem = vi.spyOn(localStorageMock, 'getItem')
      getItem.mockImplementation((key: string) => {
        if (key === OWNER_KEY) ownerReads += 1
        return storage.get(key) ?? null
      })
      const gate = gateFirstAutosaveLock()
      try {
        await vi.advanceTimersByTimeAsync(20_000)
        await gate.entered
        other.postMessage({ type: 'imported' })
        gate.release()
        await flushCompletion()
        expect(isAutosavePaused()).toBe(true)
        // The release does not arm a successor or read the owner record.
        expect(ownerReads).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(20_000)
        expect(isAutosavePaused()).toBe(true)
        expect(ownerReads).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        getItem.mockRestore()
        gate.restore()
      }
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('handles a recheck whose section throws after an import', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      const gate = gateFirstAutosaveLock()
      const getItem = vi.spyOn(localStorageMock, 'getItem')
      try {
        getItem.mockImplementation((key: string) => {
          if (key === OWNER_KEY) throw new Error('storage blocked')
          return storage.get(key) ?? null
        })
        await vi.advanceTimersByTimeAsync(20_000)
        await gate.entered
        other.postMessage({ type: 'imported' })
        gate.release()
        await flushCompletion()
        expect(isAutosavePaused()).toBe(true)
      } finally {
        getItem.mockRestore()
        gate.restore()
      }
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('clears a rejected presence request', async () => {
    vi.useFakeTimers()
    const locks = (navigator as unknown as { locks: FakeLockManager }).locks
    const original = locks.request.bind(locks)
    locks.request = ((name: string, options: never, callback: never) => {
      if (name.startsWith('videoh-autosave-tab:')) return Promise.reject(new Error('no presence'))
      return original(name, options, callback)
    }) as typeof locks.request
    try {
      const cleanup = initAutosaveCoordination()
      await flushCompletion()
      cleanup()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      locks.request = original as typeof locks.request
      vi.useRealTimers()
    }
  })

  it('fails a heartbeat closed when its section cannot run', async () => {
    vi.useFakeTimers()
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request: { onerror?: () => void } = {}
        queueMicrotask(() => request.onerror?.())
        return request
      },
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await flushCompletion()
    expect(isAutosavePaused()).toBe(true)
    vi.useRealTimers()
  })
})

describe('coverage: install refund counters', () => {
  it('refunds a deferred install without a counter', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    let gate: ReturnType<typeof gateFirstAutosaveLock> | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      const projectId = useEditorStore.getState().doc.project.id
      await markInstallPending(projectId, 'install_old')
      gate = gateFirstAutosaveLock()
      queuePendingInstallRetry(projectId)
      await vi.advanceTimersByTimeAsync(3_000)
      await gate.entered
      other.postMessage({ type: 'pause', requestId: 'r-refund-none' })
      const replacement = markInstallPending(projectId, 'install_new')
      gate.release()
      await replacement
      await flushCompletion()
      expect(hasPendingInstall()).toBe(true)
      expect(pendingInstallMatches(projectId, 'install_new')).toBe(true)
      expect(pendingInstallMatches(projectId, 'install_old')).toBe(false)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })

  it('refunds the second of two charged attempts', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const cleanup = initAutosaveCoordination()
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const locks = (navigator as unknown as { locks: FakeLockManager }).locks
    const run = async (installId: string, extraFailClosed: number) => {
      const projectId = useEditorStore.getState().doc.project.id
      await markInstallPending(projectId, installId)
      const goodDoc = useEditorStore.getState().doc
      const badDoc = {
        ...goodDoc,
        project: {
          ...goodDoc.project,
          blocker: (globalThis as unknown as { BigInt: (v: number) => unknown }).BigInt(1) as never,
        },
      }
      useEditorStore.setState({ doc: badDoc })
      queuePendingInstallRetry(projectId)
      await vi.advanceTimersByTimeAsync(3_000)
      await vi.advanceTimersByTimeAsync(3_000)
      useEditorStore.setState({ doc: goodDoc })
      const requestId = `r-refund-${installId}`
      other.postMessage({ type: 'pause', requestId })
      await vi.advanceTimersByTimeAsync(3_000)
      await flushCompletion()
      expect(hasPendingInstall()).toBe(true)

      // Clear the pause while a restore banner suppresses the direct resume
      // write. Two serialization failures stay charged and the paused pass
      // refunds its own charge, leaving two of five attempts used.
      useEditorStore
        .getState()
        .setPendingRestore({ doc: useEditorStore.getState().doc, warnings: [] })
      other.postMessage({ type: 'resume', requestId })
      expect(isAutosavePaused()).toBe(false)
      useEditorStore.getState().setPendingRestore(null)
      useEditorStore.setState({
        doc: { ...goodDoc, project: { ...goodDoc.project, id: 'proj_refund_other' } },
      })
      vi.stubGlobal('navigator', {})
      vi.stubGlobal('indexedDB', undefined)
      const record = { projectId, installId, hadInstallClaims: false } as never
      for (let i = 0; i < 2 + extraFailClosed; i += 1) {
        expect(await finishNonLivePendingInstall(record)).toBe('append-failed')
      }
      vi.stubGlobal('navigator', { locks })
      const outcome = await finishNonLivePendingInstall(record)
      useEditorStore.setState({ doc: goodDoc })
      return { outcome, projectId }
    }
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      // Two charged attempts plus the refunded pause pass leave one attempt
      // spare: two fail-closed calls still allow the real append.
      const success = await run('install-two', 0)
      expect(success.outcome).toBe('cleared')
      expect(readInstalledRegistry()?.[success.projectId] ?? []).toContain('install-two')
      expect(hasPendingInstall()).toBe(false)

      // Control: one more fail-closed call exhausts the cap, so the same
      // restore cannot append. This proves the pause refunded exactly one.
      const capped = await run('install-three', 1)
      expect(capped.outcome).toBe('append-failed')
      expect(readInstalledRegistry()?.[capped.projectId] ?? []).not.toContain('install-three')
      expect(hasPendingInstall()).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('drops a live pending pass when the mount resets during its write', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    let gate: ReturnType<typeof gateFirstAutosaveLock> | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      const projectId = useEditorStore.getState().doc.project.id
      await markInstallPending(projectId, 'install_reset')
      gate = gateFirstAutosaveLock()
      queuePendingInstallRetry(projectId)
      await vi.advanceTimersByTimeAsync(3_000)
      await gate.entered
      resetAutosaveCoordinationForTests()
      gate.release()
      await flushCompletion()
      expect(hasPendingInstall()).toBe(false)
    } finally {
      gate?.restore()
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: subscription superseded completions', () => {
  it('drops a superseded subscription save after a takeover', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const coordination = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    const other = new FakeChannel(AUTOSAVE_CHANNEL_NAME)
    const gate = gateFirstAutosaveLock(() => other.postMessage({ type: 'imported' }))
    const cleanup = initAutosave()
    try {
      const live = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...live, project: { ...live.project, name: 'supersede me' } },
      })
      await vi.advanceTimersByTimeAsync(800)
      await gate.entered
      const changed = useEditorStore.getState().doc
      useEditorStore.setState({
        doc: { ...changed, project: { ...changed.project, name: 'changed again' } },
      })
      gate.release()
      await flushCompletion()
      expect(isAutosavePaused()).toBe(true)
      expect(useEditorStore.getState().autosaveStatus).toBe('error')
    } finally {
      gate.restore()
      cleanup()
      coordination()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })

  it('queues a pending retry for a superseded subscription save', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    const coordination = initAutosaveCoordination()
    await vi.advanceTimersByTimeAsync(0)
    expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
    await markInstallPending('proj_sub_pending', 'install-sub-pending')
    const cleanup = initAutosave()
    try {
      const live = useEditorStore.getState().doc
      useEditorStore.setState({ doc: { ...live, project: { ...live.project, name: 'older sub' } } })
      expect(await writeAutosaveCooperatively('{"newer-sub":true}')).toBe('saved')
      await vi.advanceTimersByTimeAsync(800)
      await flushCompletion()
      expect(hasPendingInstall()).toBe(true)
      await vi.advanceTimersByTimeAsync(3_000)
      await flushCompletion()
      expect(parseSerializedDoc(readAutosave()!).doc.project.id).toBe(
        useEditorStore.getState().doc.project.id,
      )
      expect(hasPendingInstall()).toBe(false)
    } finally {
      cleanup()
      coordination()
      useEditorStore.getState().setAutosaveStatus('idle')
      vi.useRealTimers()
    }
  })
})

describe('coverage: rejected recheck after owner failure', () => {
  it('handles a recheck rejected after an owner write failure', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    const locks = (navigator as unknown as { locks: FakeLockManager }).locks
    const original = locks.request.bind(locks)
    let rejectRecheck: (() => void) | null = null
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      storage.delete(OWNER_KEY)
      let held = false
      locks.request = ((name: string, options: never, callback: never) => {
        if (name === AUTOSAVE_LOCK_NAME && !held) {
          held = true
          return new Promise((_resolve, reject) => {
            rejectRecheck = () => reject(new Error('blocked'))
          })
        }
        return original(name, options, callback)
      }) as typeof locks.request
      await vi.advanceTimersByTimeAsync(20_000)
      expect(rejectRecheck).not.toBeNull()
      vi.stubGlobal('localStorage', {
        ...localStorageMock,
        setItem: (key: string, value: string) => {
          if (key === OWNER_KEY) throw new Error('owner blocked')
          storage.set(key, value)
        },
      })
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: false })
      vi.stubGlobal('localStorage', localStorageMock)
      rejectRecheck!()
      await flushCompletion()
      expect(isAutosavePaused()).toBe(true)
    } finally {
      locks.request = original as typeof locks.request
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: recheck after heartbeat owner failure', () => {
  it('stops rescheduling a recheck after an owner write failure', async () => {
    vi.useFakeTimers()
    useEditorStore.getState().setPendingRestore(null)
    useEditorStore.getState().cancelTransient()
    const cleanup = initAutosaveCoordination()
    try {
      await vi.advanceTimersByTimeAsync(0)
      writeRecord({ tabId: 'foreign' })
      expect(await writeAutosaveCooperatively('{}')).toBe('read-only')
      storage.delete(OWNER_KEY)
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      vi.stubGlobal('localStorage', {
        ...localStorageMock,
        setItem: (key: string, value: string) => {
          if (key === OWNER_KEY) throw new Error('owner blocked')
          storage.set(key, value)
        },
      })
      // The heartbeat fails the owner refresh while the earlier read-only
      // recheck is still armed.
      await vi.advanceTimersByTimeAsync(5_000)
      expect(isAutosavePaused()).toBe(true)
      vi.stubGlobal('localStorage', localStorageMock)
      let ownerReads = 0
      const getItem = vi.spyOn(localStorageMock, 'getItem')
      getItem.mockImplementation((key: string) => {
        if (key === OWNER_KEY) ownerReads += 1
        return storage.get(key) ?? null
      })
      try {
        await vi.advanceTimersByTimeAsync(15_000)
        await flushCompletion()
        expect(isAutosavePaused()).toBe(true)
        // The deadline fires no owner read and arms no successor.
        expect(ownerReads).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(20_000)
        expect(isAutosavePaused()).toBe(true)
        expect(ownerReads).toBe(0)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        getItem.mockRestore()
      }
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('coverage: durable pending record retirement', () => {
  it('retires a mirrored install whose durable record is gone', async () => {
    const cleanup = initAutosaveCoordination()
    try {
      expect(await claimAutosaveOwnership()).toMatchObject({ ok: true })
      const owner = JSON.parse(storage.get(OWNER_KEY)!) as {
        tabId: string
        sessionId: string
        tokenHash: string
        epoch: number
      }
      await markInstallPending('proj_a', 'install-test-1')
      rotateTabIdForTests()
      clearPendingInstallRecord('proj_a', 'install-test-1')
      storage.set(OWNER_KEY, JSON.stringify({ ...owner, heartbeatAt: Date.now() }))
      const outcome = await finishNonLivePendingInstall({
        projectId: 'proj_a',
        installId: 'install-test-1',
        hadInstallClaims: false,
      } as never)
      expect(outcome).toBe('replaced')
    } finally {
      cleanup()
    }
  })
})
