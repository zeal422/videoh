// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const toastMock = vi.hoisted(() => vi.fn())
const pendingInstallMock = vi.hoisted(() => ({ value: false }))
vi.mock('@/hooks/use-toast', () => ({ toast: toastMock }))

const listUnusedMock = vi.hoisted(() => vi.fn())
const cleanMock = vi.hoisted(() => vi.fn())
const clearMock = vi.hoisted(() => vi.fn())
const supportedMock = vi.hoisted(() => vi.fn())
const persistMock = vi.hoisted(() => vi.fn())
const listSnapshotHashesMock = vi.hoisted(() => vi.fn())
const recentHashesMock = vi.hoisted(() => vi.fn())
const recentStatusMock = vi.hoisted(() => vi.fn())
const deleteUnreadableRecentMock = vi.hoisted(() => vi.fn())
const clearUnreadableMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/editor/autosave-history-store', () => ({
  listSnapshotMediaHashes: listSnapshotHashesMock,
  clearUnreadableSnapshots: clearUnreadableMock,
}))
vi.mock('@/lib/editor/recent-projects-store', () => ({
  listRecentProjectMediaHashes: recentHashesMock,
  recentProjectReferenceStatus: recentStatusMock,
  deleteUnreadableRecentProject: deleteUnreadableRecentMock,
}))
vi.mock('@/lib/editor/media/persist', () => ({
  listUnusedMedia: listUnusedMock,
  cleanUnusedMedia: cleanMock,
  clearAllProjectMedia: clearMock,
}))
vi.mock('@/lib/editor/media/media-store', () => ({
  isMediaStoreSupported: supportedMock,
  projectMediaUsage: async () => 2048,
  estimateMediaStore: async () => ({ usage: 2048, quota: 1_000_000_000 }),
  isStoragePersistent: async () => false,
  requestPersistentStorage: persistMock,
}))
vi.mock('@/lib/editor/project-io', () => ({ currentProjectLock: () => ({}) }))
vi.mock('@/lib/editor/persistence', () => ({
  readAutosave: () => null,
  hasPendingInstall: () => pendingInstallMock.value,
}))

import { StorageDialog } from '@/components/editor/StorageDialog'
import { createDoc, createMediaAsset } from '../factories'
import { useEditorStore } from '../store'

beforeEach(() => {
  useEditorStore.setState({ doc: createDoc(), mediaCleanBlockReason: null })
  pendingInstallMock.value = false
  supportedMock.mockReturnValue(true)
  listUnusedMock.mockResolvedValue({
    candidates: [{ hash: 'a'.repeat(64), size: 2_000_000 }],
    reclaimed: 2_000_000,
    blocked: false,
  })
  cleanMock.mockResolvedValue({ status: 'ran', report: { deleted: ['h'], reclaimed: 2_000_000 } })
  clearMock.mockResolvedValue({ status: 'ran', result: { deleted: 2, reclaimed: 4_000_000 } })
  persistMock.mockResolvedValue(true)
  listSnapshotHashesMock.mockResolvedValue([])
  recentHashesMock.mockReset()
  recentHashesMock.mockResolvedValue([])
  recentStatusMock.mockReset()
  recentStatusMock.mockResolvedValue('missing')
  deleteUnreadableRecentMock.mockReset()
  deleteUnreadableRecentMock.mockResolvedValue('deleted')
  clearUnreadableMock.mockReset()
  clearUnreadableMock.mockResolvedValue(0)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderDialog() {
  render(<StorageDialog open onOpenChange={() => {}} />)
}

describe('StorageDialog', () => {
  it('explains an unsupported media store', async () => {
    supportedMock.mockReturnValue(false)
    renderDialog()
    expect(await screen.findByText(/cannot store media/i)).toBeInTheDocument()
    expect(screen.queryByTestId('storage-clean')).not.toBeInTheDocument()
  })

  it('blocks cleanup when saved versions cannot be read', async () => {
    listSnapshotHashesMock.mockRejectedValue(new Error('IndexedDB unavailable'))
    renderDialog()
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog')).toHaveTextContent(
        /Saved versions could not be read/,
      ),
    )
    expect(screen.getByTestId('storage-clean')).toBeDisabled()
    expect(cleanMock).not.toHaveBeenCalled()
    // Usage and Clear All do not depend on the snapshot scan: the dialog must
    // still offer the documented recovery path when saved versions are lost.
    expect(screen.getByTestId('storage-usage')).toHaveTextContent('2.0 KB')
    expect(screen.getByTestId('storage-clear')).toBeEnabled()
  })

  it('blocks cleanup when a legacy snapshot payload cannot parse', async () => {
    listSnapshotHashesMock.mockRejectedValue(new Error('corrupt snapshot'))
    renderDialog()
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog')).toHaveTextContent(
        /Saved versions could not be read/,
      ),
    )
    expect(screen.getByTestId('storage-clean')).toBeDisabled()
  })

  it('removes unreadable versions and rescans so cleanup can run', async () => {
    listSnapshotHashesMock
      .mockRejectedValueOnce(new Error('corrupt snapshot'))
      .mockResolvedValueOnce([])
    clearUnreadableMock.mockResolvedValue(1)
    renderDialog()
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog')).toHaveTextContent(
        /Saved versions could not be read/,
      ),
    )
    expect(screen.getByTestId('storage-remove-unreadable')).toHaveTextContent(
      'Delete unreadable versions',
    )
    fireEvent.click(screen.getByTestId('storage-remove-unreadable'))
    await waitFor(() => expect(clearUnreadableMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Removed 1 unreadable version' }),
    )
  })

  it('restarts the recent-copy preflight after unreadable versions are removed', async () => {
    let releaseFirst!: (status: 'missing' | 'readable' | 'unreadable') => void
    const heldFirst = new Promise<'missing' | 'readable' | 'unreadable'>((resolve) => {
      releaseFirst = resolve
    })
    // The snapshot removal retires the in-flight preflight. Without a restart
    // the dialog stays on "Checking the retained recent copy" forever.
    recentStatusMock.mockReturnValueOnce(heldFirst).mockResolvedValueOnce('missing')
    listSnapshotHashesMock
      .mockRejectedValueOnce(new Error('corrupt snapshot'))
      .mockResolvedValueOnce([])
    clearUnreadableMock.mockResolvedValue(1)
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-remove-unreadable')).toBeVisible())
    fireEvent.click(screen.getByTestId('storage-remove-unreadable'))
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    expect(recentStatusMock).toHaveBeenCalledTimes(2)

    // The retired first read must not overwrite the restarted result.
    releaseFirst('unreadable')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.getByTestId('storage-clean')).toBeEnabled()
    expect(screen.queryByTestId('storage-remove-recent-copy')).not.toBeInTheDocument()
  })

  it('blocks cleanup and recovers when the recent copy is unreadable', async () => {
    recentStatusMock.mockResolvedValueOnce('unreadable').mockResolvedValue('missing')
    deleteUnreadableRecentMock.mockResolvedValue('deleted')
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-remove-recent-copy')).toBeVisible())
    expect(screen.getByTestId('storage-clean')).toBeDisabled()
    // The snapshot scan and the recent preflight run in parallel; the notice
    // prefers the snapshot state until that scan settles.
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog')).toHaveTextContent(
        /retained recent copy for this project cannot be read/i,
      ),
    )

    fireEvent.click(screen.getByTestId('storage-remove-recent-copy'))
    await waitFor(() => expect(deleteUnreadableRecentMock).toHaveBeenCalledWith(expect.any(String)))
    await waitFor(() =>
      expect(screen.queryByTestId('storage-remove-recent-copy')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
  })

  it('does not offer deletion when the recent copy read fails', async () => {
    recentStatusMock.mockRejectedValue(new Error('recent read failed'))
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-retry-recent-copy')).toBeVisible())
    expect(screen.queryByTestId('storage-remove-recent-copy')).not.toBeInTheDocument()
    expect(screen.getByTestId('storage-clean')).toBeDisabled()
    expect(screen.getByTestId('storage-dialog')).toHaveTextContent(
      /recent copy could not be checked/i,
    )

    recentStatusMock.mockResolvedValue('missing')
    fireEvent.click(screen.getByTestId('storage-retry-recent-copy'))
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
  })

  it('drops a stale recent-copy result after the document identity changes', async () => {
    const docA = createDoc()
    docA.project.documentId = 'doc-a'
    const docB = createDoc()
    docB.project.id = docA.project.id
    docB.project.documentId = 'doc-b'
    useEditorStore.setState({ doc: docA })
    let releaseA!: (status: 'missing' | 'readable' | 'unreadable') => void
    const heldA = new Promise<'missing' | 'readable' | 'unreadable'>((resolve) => {
      releaseA = resolve
    })
    recentStatusMock.mockReturnValueOnce(heldA).mockResolvedValueOnce('unreadable')
    renderDialog()
    await waitFor(() => expect(recentStatusMock).toHaveBeenCalledTimes(1))

    act(() => useEditorStore.setState({ doc: docB }))
    await waitFor(() => expect(screen.getByTestId('storage-remove-recent-copy')).toBeVisible())

    releaseA('missing')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.getByTestId('storage-remove-recent-copy')).toBeVisible()
  })

  it('does not let a stale removal reset a newer phase or identity', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/editor/StorageDialog.tsx'),
      'utf8',
    )
    const start = source.indexOf('const removeUnreadable = async () => {')
    const end = source.indexOf('const requestKeep', start)
    const body = source.slice(start, end)
    expect(body).toContain('const documentId = live.doc.project.documentId ?? projectId')
    expect(body).toContain(
      '(current.doc.project.documentId ?? current.doc.project.id) === documentId',
    )
    expect(body).toContain("if (isCurrent()) setPhase('ready')")
  })

  async function expectWorkingPhaseReset(
    makeReplacement: (current: ReturnType<typeof createDoc>) => ReturnType<typeof createDoc>,
  ) {
    const docA = createDoc()
    docA.project.documentId = 'doc-a'
    useEditorStore.setState({ doc: docA })
    listSnapshotHashesMock.mockRejectedValueOnce(new Error('corrupt snapshot'))
    let releaseRemoval!: (removed: number) => void
    clearUnreadableMock.mockReturnValue(
      new Promise<number>((resolve) => {
        releaseRemoval = resolve
      }),
    )
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-remove-unreadable')).toBeVisible())
    fireEvent.click(screen.getByTestId('storage-remove-unreadable'))
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeDisabled())

    // The identity changes while the removal is still pending. Its retired
    // visit must not decide the new identity's phase, and the lifecycle reset
    // must leave the dialog usable.
    act(() => useEditorStore.setState({ doc: makeReplacement(docA) }))
    await waitFor(() => expect(listSnapshotHashesMock).toHaveBeenCalledTimes(2))
    releaseRemoval(0)
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
  }

  it('resets a working phase when the document identity changes', async () => {
    await expectWorkingPhaseReset((doc) => ({
      ...doc,
      project: { ...doc.project, documentId: 'doc-b' },
    }))
  })

  it('resets a working phase when the project identity changes', async () => {
    await expectWorkingPhaseReset((doc) => ({
      ...doc,
      project: { ...doc.project, id: `${doc.project.id}-next` },
    }))
  })

  it('invalidates snapshot hashes when the document identity changes', async () => {
    const docA = createDoc()
    docA.project.documentId = 'doc-a'
    const docB = createDoc()
    docB.project.documentId = 'doc-b'
    useEditorStore.setState({ doc: docA })
    listSnapshotHashesMock.mockResolvedValueOnce(['a'.repeat(64)])
    renderDialog()
    await waitFor(() => expect(listUnusedMock).toHaveBeenCalled())
    expect(listSnapshotHashesMock.mock.calls[0]).toHaveLength(1)
    const firstHashes = listUnusedMock.mock.calls.at(-1)?.[1] as Set<string>
    expect(firstHashes.has('a'.repeat(64))).toBe(true)

    listSnapshotHashesMock.mockResolvedValueOnce([])
    act(() => useEditorStore.setState({ doc: docB }))
    await waitFor(() => expect(listSnapshotHashesMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(listUnusedMock).toHaveBeenCalledTimes(2))
    const secondHashes = listUnusedMock.mock.calls.at(-1)?.[1] as Set<string>
    expect(secondHashes.has('a'.repeat(64))).toBe(false)
  })

  it('rescans snapshots immediately before cleaning and again inside the cleaner', async () => {
    const hash = 'b'.repeat(64)
    const finalHash = 'c'.repeat(64)
    listSnapshotHashesMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([hash])
      .mockResolvedValueOnce([finalHash])
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() => expect(cleanMock).toHaveBeenCalledTimes(1))
    const input = cleanMock.mock.calls[0][0]
    const hashes = await input.referenced()
    expect(hashes.has(hash)).toBe(true)
    expect(hashes.has(finalHash)).toBe(true)
    expect(listSnapshotHashesMock).toHaveBeenCalledTimes(3)
  })

  it('re-reads live references after the cleaner-time snapshot scan', async () => {
    const hash = 'e'.repeat(64)
    let releaseScan!: (hashes: string[]) => void
    const heldScan = new Promise<string[]>((resolve) => {
      releaseScan = resolve
    })
    listSnapshotHashesMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(heldScan)
    let captured!: ReadonlySet<string>
    cleanMock.mockImplementation(
      async (input: { referenced: () => Promise<ReadonlySet<string>> }) => {
        captured = await input.referenced()
        return { status: 'ran', report: { deleted: [], reclaimed: 0 } }
      },
    )
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() => expect(listSnapshotHashesMock).toHaveBeenCalledTimes(3))

    // The live document gains a stored reference while the final snapshot
    // scan is pending. The keep set must be read again after the await.
    const doc = useEditorStore.getState().doc
    const late = createMediaAsset({
      kind: 'video',
      name: 'late.mp4',
      duration: 2,
      url: 'blob:late',
      contentHash: hash,
    })
    act(() => useEditorStore.setState({ doc: { ...doc, media: [...doc.media, late] } }))
    releaseScan([])
    await waitFor(() => expect(captured).toBeDefined())
    expect(captured.has(hash)).toBe(true)
  })

  it('re-reads live references after the recent-copy scan', async () => {
    const hash = '9'.repeat(64)
    let releaseRecent!: (hashes: string[]) => void
    const heldRecent = new Promise<string[]>((resolve) => {
      releaseRecent = resolve
    })
    // The initial dialog scan reads live references through its own callback;
    // only the cleaner-time closure calls the recent-copy scan, so this held
    // promise cannot block the initial `storage-clean` readiness.
    recentHashesMock.mockReturnValue(heldRecent)
    let captured!: ReadonlySet<string>
    cleanMock.mockImplementation(
      async (input: { referenced: () => Promise<ReadonlySet<string>> }) => {
        captured = await input.referenced()
        return { status: 'ran', report: { deleted: [], reclaimed: 0 } }
      },
    )
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() => expect(recentHashesMock).toHaveBeenCalled())

    const doc = useEditorStore.getState().doc
    const late = createMediaAsset({
      kind: 'video',
      name: 'late-recent.mp4',
      duration: 2,
      url: 'blob:late-recent',
      contentHash: hash,
    })
    act(() => useEditorStore.setState({ doc: { ...doc, media: [...doc.media, late] } }))
    releaseRecent([])
    await waitFor(() => expect(captured).toBeDefined())
    expect(captured.has(hash)).toBe(true)
  })

  it('protects media referenced only by a retained recent copy', async () => {
    const hash = 'f'.repeat(64)
    recentHashesMock.mockResolvedValue([hash])
    let captured!: ReadonlySet<string>
    cleanMock.mockImplementation(
      async (input: { referenced: () => Promise<ReadonlySet<string>> }) => {
        captured = await input.referenced()
        return { status: 'ran', report: { deleted: [], reclaimed: 0 } }
      },
    )
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() => expect(captured).toBeDefined())
    expect(captured.has(hash)).toBe(true)
  })

  it('keeps the pre-clean snapshot hashes after the dialog closes mid-clean', async () => {
    const hash = 'd'.repeat(64)
    let releaseFinalScan!: (hashes: string[]) => void
    const finalScan = new Promise<string[]>((resolve) => {
      releaseFinalScan = resolve
    })
    listSnapshotHashesMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([hash])
      .mockReturnValueOnce(finalScan)
    let releaseReferences!: (set: ReadonlySet<string>) => void
    const references = new Promise<ReadonlySet<string>>((resolve) => {
      releaseReferences = resolve
    })
    cleanMock.mockImplementation(
      async (input: { referenced: () => Promise<ReadonlySet<string>> }) => {
        releaseReferences(await input.referenced())
        return { status: 'ran', report: { deleted: [], reclaimed: 0 } }
      },
    )
    const { rerender } = render(<StorageDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    // The cleaner's last scan is in flight when the dialog closes, which
    // clears the shared hash ref.
    await waitFor(() => expect(listSnapshotHashesMock).toHaveBeenCalledTimes(3))
    rerender(<StorageDialog open={false} onOpenChange={() => {}} />)
    releaseFinalScan([])
    const hashes = await references
    expect(hashes.has(hash)).toBe(true)
  })

  it('reads the pending-install state after Clean starts', async () => {
    // Exercise the callback the dialog passes at clean time, not just the
    // refusal copy: the obligation appears while Clean waits, after the
    // confirmation opened.
    let releaseClean!: () => void
    const cleanGate = new Promise<void>((resolve) => {
      releaseClean = resolve
    })
    cleanMock.mockImplementation(async (input: { pendingInstall?: () => boolean }) => {
      await cleanGate
      return input.pendingInstall?.()
        ? { status: 'pending' }
        : { status: 'ran', report: { deleted: [], reclaimed: 0 } }
    })
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() => expect(cleanMock).toHaveBeenCalledTimes(1))
    // The value appears only after Clean started. A callback captured at
    // confirmation would still see false here.
    pendingInstallMock.value = true
    releaseClean()
    await waitFor(() => expect(toastMock).toHaveBeenCalled())
    expect(typeof cleanMock.mock.calls[0][0].pendingInstall).toBe('function')
    const toast = toastMock.mock.calls[0]?.[0] as { description?: string }
    expect(toast.description).toMatch(/has not finished saving/i)
    expect(toast.description).not.toMatch(/wait a moment/i)
  })

  it('lists the usage and requires a confirmation before cleaning', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-usage')).toHaveTextContent('2.0 KB'))
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    expect(cleanMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('storage-clean')).toHaveTextContent('Clean Unused Media')

    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))

    await waitFor(() => expect(cleanMock).toHaveBeenCalledTimes(1))
    const input = cleanMock.mock.calls[0][0]
    expect(input.projectId).toBe(useEditorStore.getState().doc.project.id)
    expect(typeof input.referenced).toBe('function')
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reclaimed 2.0 MB' }))
  })

  it('drops a stale refresh that resolves after a newer one', async () => {
    const view = render(<StorageDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())

    // Hold the next listing read; reopening starts a newer pass for the same
    // project, so only the request token (not the project id) can tell the
    // stale pass to stay silent.
    let release!: (listing: {
      candidates: { hash: string; size: number }[]
      reclaimed: number
      blocked: boolean
    }) => void
    listUnusedMock.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    view.rerender(<StorageDialog open={false} onOpenChange={() => {}} />)
    view.rerender(<StorageDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(listUnusedMock.mock.calls.length).toBeGreaterThanOrEqual(2))

    // A second reopen starts a newer pass for the same project before the
    // held read lands.
    view.rerender(<StorageDialog open={false} onOpenChange={() => {}} />)
    view.rerender(<StorageDialog open onOpenChange={() => {}} />)
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog').textContent).toContain('2.0 MB'),
    )

    release({
      candidates: [{ hash: 'b'.repeat(64), size: 999_999 }],
      reclaimed: 999_999,
      blocked: false,
    })

    // The newer pass already published the fresh 2.0 MB figure; the stale
    // 1000.0 KB payload must never replace it.
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog').textContent).toContain('2.0 MB'),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByTestId('storage-dialog').textContent).not.toContain('1000.0 KB')
  })

  it('drops a stale refresh when the project changes mid-read', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())

    // Hold the listing read so the project can change underneath it.
    let release!: (listing: {
      candidates: { hash: string; size: number }[]
      reclaimed: number
      blocked: boolean
    }) => void
    listUnusedMock.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    act(() => useEditorStore.setState({ doc: createDoc() }))
    await waitFor(() => expect(listUnusedMock).toHaveBeenCalled())

    // The project moves on again before the stale read lands.
    act(() => useEditorStore.setState({ doc: createDoc() }))
    release({
      candidates: [{ hash: 'b'.repeat(64), size: 999_999 }],
      reclaimed: 999_999,
      blocked: false,
    })

    // The newer pass already published the fresh 2.0 MB figure; the stale
    // 1000.0 KB payload must never replace it.
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog').textContent).toContain('2.0 MB'),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByTestId('storage-dialog').textContent).not.toContain('1000.0 KB')
  })

  it('reports a refusal without deleting and keeps the dialog usable', async () => {
    cleanMock.mockResolvedValue({ status: 'claims' })
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Clean Unused Media is unavailable',
          description: expect.stringContaining('saved-copy records'),
          variant: 'destructive',
        }),
      ),
    )
  })

  it('disables cleaning when the project opened without a claim', async () => {
    useEditorStore.setState({ mediaCleanBlockReason: 'unclaimed' })
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeDisabled())
    expect(screen.getByTestId('storage-dialog')).toHaveTextContent(/without a saved-copy record/i)
  })

  it('shows the claims-missing guidance when the records were lost', async () => {
    useEditorStore.setState({ mediaCleanBlockReason: 'claims-missing' })
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeDisabled())
    const dialog = screen.getByTestId('storage-dialog')
    expect(dialog).toHaveTextContent(/lost its saved-copy records/i)
    expect(dialog).toHaveTextContent(/Clear All Stored Media/i)
    expect(dialog).not.toHaveTextContent(/opened without a saved-copy record/i)
  })

  it('shows the unsupported-storage message when storage is unavailable', async () => {
    useEditorStore.setState({ mediaCleanBlockReason: 'storage-unavailable' })
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeDisabled())
    const dialog = screen.getByTestId('storage-dialog')
    expect(dialog).toHaveTextContent(/unavailable in this browser/i)
    expect(dialog).not.toHaveTextContent(/lost its saved-copy records/i)
  })

  it('requires a second confirmation before clearing all media', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clear'))
    expect(clearMock).not.toHaveBeenCalled()
    const dialog = screen.getByTestId('storage-dialog')
    expect(dialog).toHaveTextContent(/every saved copy of this project/i)
    expect(dialog).toHaveTextContent(/stored media and fonts/i)
    expect(dialog).toHaveTextContent(/covers only this document/i)
    expect(dialog).toHaveTextContent(/keep the original media and font files/i)
    fireEvent.click(screen.getByTestId('storage-clear-confirm'))
    await waitFor(() => expect(clearMock).toHaveBeenCalledTimes(1))
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'Cleared 4.0 MB' }))
  })

  it('drops a clear confirmation when the project changes', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clear'))
    expect(screen.getByTestId('storage-clear-confirm')).toBeInTheDocument()

    act(() => useEditorStore.setState({ doc: createDoc() }))

    await waitFor(() =>
      expect(screen.queryByTestId('storage-clear-confirm')).not.toBeInTheDocument(),
    )
    fireEvent.click(screen.getByTestId('storage-clear'))
    expect(clearMock).not.toHaveBeenCalled()
  })

  it('reads references from the live store when the clean runs', async () => {
    const doc = createDoc()
    doc.media = [createMediaAsset({ kind: 'video', name: 'a.mp4', contentHash: 'a'.repeat(64) })]
    useEditorStore.setState({ doc, past: [], future: [] })
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() => expect(cleanMock).toHaveBeenCalledTimes(1))

    const referenced = cleanMock.mock.calls[0][0].referenced as () => Promise<ReadonlySet<string>>
    const later = createMediaAsset({ kind: 'video', name: 'b.mp4', contentHash: 'b'.repeat(64) })
    act(() => useEditorStore.setState({ doc: { ...doc, media: [...doc.media, later] } }))

    expect((await referenced()).has('b'.repeat(64))).toBe(true)
  })

  it('returns to ready when a clean rejects', async () => {
    cleanMock.mockRejectedValueOnce(new Error('storage read failed'))
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Clean Unused Media failed',
          description: 'storage read failed',
          variant: 'destructive',
        }),
      ),
    )
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
  })

  it.each([
    ['a non-array mediaHashes value', 'mediaHashes is not an array'],
    ['a non-string media hash', 'mediaHashes contains a non-string'],
    ['a wrong-case or wrong-length hash', 'mediaHashes contains an invalid content hash'],
  ])('blocks cleanup when a snapshot row has %s', async (_label, reason) => {
    listSnapshotHashesMock.mockRejectedValue(new Error(reason))
    renderDialog()
    await waitFor(() =>
      expect(screen.getByTestId('storage-dialog')).toHaveTextContent(
        /Saved versions could not be read/,
      ),
    )
    expect(screen.getByTestId('storage-clean')).toBeDisabled()
    expect(cleanMock).not.toHaveBeenCalled()
  })

  it('does not mark a reopened visit failed when an older pre-clean scan rejects', async () => {
    let rejectPreClean!: (error: Error) => void
    const preClean = new Promise<string[]>((_resolve, reject) => {
      rejectPreClean = reject
    })
    listSnapshotHashesMock
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(preClean)
      .mockResolvedValueOnce([])
    const view = render(<StorageDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() => expect(listSnapshotHashesMock).toHaveBeenCalledTimes(2))

    // Close and reopen while the old pre-clean scan is in flight. The reopen
    // starts a fresh visit and its own successful scan.
    view.rerender(<StorageDialog open={false} onOpenChange={() => {}} />)
    view.rerender(<StorageDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(listSnapshotHashesMock).toHaveBeenCalledTimes(3))
    await act(async () => {
      rejectPreClean(new Error('the previous visit failed'))
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    expect(screen.getByTestId('storage-dialog')).not.toHaveTextContent(
      /Saved versions could not be read/,
    )
    expect(toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.stringContaining('Saved versions could not be read'),
      }),
    )
  })

  it('blocks cleanup when the pre-clean rescan rejects', async () => {
    listSnapshotHashesMock
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('the snapshot store is unreadable'))
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Clean Unused Media is unavailable',
          description: expect.stringContaining('Saved versions could not be read'),
          variant: 'destructive',
        }),
      ),
    )
    expect(cleanMock).not.toHaveBeenCalled()
    // The failed final scan clears readiness, so the action stays blocked.
    expect(screen.getByTestId('storage-clean')).toBeDisabled()
  })

  it('returns to ready without deleting when the cleaner-time rescan rejects', async () => {
    const hash = 'e'.repeat(64)
    listSnapshotHashesMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([hash])
      .mockRejectedValueOnce(new Error('the snapshot store failed inside the lock'))
    cleanMock.mockImplementation(
      async (input: { referenced: () => Promise<ReadonlySet<string>> }) => {
        await input.referenced()
        return { status: 'ran', report: { deleted: [hash], reclaimed: 1 } }
      },
    )
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clean'))
    fireEvent.click(screen.getByTestId('storage-clean-confirm'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Clean Unused Media failed',
          description: 'the snapshot store failed inside the lock',
          variant: 'destructive',
        }),
      ),
    )
    expect(listSnapshotHashesMock).toHaveBeenCalledTimes(3)
    // No cleanup-success toast may surface, whatever the reclaimed amount or
    // formatted size would have been.
    expect(toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/^(Reclaimed |Nothing to clean$)/),
      }),
    )
    await waitFor(() => expect(screen.getByTestId('storage-clean')).toBeEnabled())
  })

  it('returns to ready when clear-all rejects', async () => {
    clearMock.mockRejectedValueOnce(new Error('the store is unavailable'))
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clear'))
    fireEvent.click(screen.getByTestId('storage-clear-confirm'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Clear All Stored Media failed',
          variant: 'destructive',
        }),
      ),
    )
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
  })

  it('drops an armed confirmation when the dialog closes and reopens', async () => {
    const view = render(<StorageDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clear'))
    expect(screen.getByTestId('storage-clear-confirm')).toBeInTheDocument()

    view.rerender(<StorageDialog open={false} onOpenChange={() => {}} />)
    view.rerender(<StorageDialog open onOpenChange={() => {}} />)

    await waitFor(() =>
      expect(screen.queryByTestId('storage-clear-confirm')).not.toBeInTheDocument(),
    )
    expect(screen.getByTestId('storage-clear')).toHaveTextContent('Clear All Stored Media')
  })

  it('reports a clear refusal while another tab has the project open', async () => {
    clearMock.mockResolvedValueOnce({ status: 'busy' })
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
    fireEvent.click(screen.getByTestId('storage-clear'))
    fireEvent.click(screen.getByTestId('storage-clear-confirm'))

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Clear All Stored Media is unavailable',
          description: expect.stringContaining('Another tab'),
          variant: 'destructive',
        }),
      ),
    )
    expect(toastMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining('Cleared') }),
    )
    await waitFor(() => expect(screen.getByTestId('storage-clear')).toBeEnabled())
  })

  it('asks the browser to keep the storage', async () => {
    renderDialog()
    await waitFor(() => expect(screen.getByTestId('storage-persist')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('storage-persist'))
    await waitFor(() => expect(persistMock).toHaveBeenCalledTimes(1))
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Storage will be kept' }),
    )
  })
})
