// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HistoryPanel } from '@/components/editor/HistoryPanel'
import { MarkerListPanel } from '@/components/editor/MarkerListPanel'
import { RecentProjectsDialog } from '@/components/editor/RecentProjectsDialog'
import { ReplaceClipDialog } from '@/components/editor/ReplaceClipDialog'
import { VersionHistoryDialog } from '@/components/editor/VersionHistoryDialog'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'
import type { RecentProjectSummary } from '../recent-projects-store'
import { parseSerializedDoc, serializeDoc } from '../serialization'
import { useShortcutDisplay, useShortcutStore } from '../shortcut-store'
import { useEditorStore } from '../store'
import { UI_EVENTS } from '../ui-contracts'

const toastMock = vi.hoisted(() => vi.fn())
const recentListMock = vi.hoisted(() => vi.fn())
const recentReadMock = vi.hoisted(() => vi.fn())
const clearRecentMock = vi.hoisted(() => vi.fn())
const listSnapshotsMock = vi.hoisted(() => vi.fn())
const readSnapshotMock = vi.hoisted(() => vi.fn())
const clearSnapshotsMock = vi.hoisted(() => vi.fn())
const recordSnapshotMock = vi.hoisted(() => vi.fn())
const openProjectFileMock = vi.hoisted(() => vi.fn())
const currentProjectTokenMock = vi.hoisted(() => vi.fn())
const bumpProjectGenerationMock = vi.hoisted(() => vi.fn())
const isCurrentProjectLoadMock = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-toast', () => ({ toast: toastMock }))
vi.mock('@/lib/editor/project-io', () => ({
  currentProjectToken: currentProjectTokenMock,
  openProjectFile: openProjectFileMock,
  bumpProjectGeneration: bumpProjectGenerationMock,
  isCurrentProjectLoad: isCurrentProjectLoadMock,
}))
vi.mock('@/lib/editor/recent-projects-store', () => ({
  recentProjectsSupported: () => true,
  recordRecentProject: vi.fn(),
  listRecentProjects: recentListMock,
  readRecentProject: recentReadMock,
  deleteRecentProject: vi.fn(),
  clearRecentProjects: clearRecentMock,
}))
vi.mock('@/lib/editor/autosave-history-store', () => ({
  listSnapshots: listSnapshotsMock,
  readSnapshot: readSnapshotMock,
  clearSnapshots: clearSnapshotsMock,
  recordSnapshot: recordSnapshotMock,
  deleteSnapshot: vi.fn(),
  snapshotDoc: vi.fn(),
}))

const initialStore = useEditorStore.getInitialState()
let projectLoadGeneration = 0

function snapshotListRow(projectId: string, documentId: string) {
  return {
    id: 's1',
    projectId,
    documentId,
    projectEpoch: 0,
    name: 'Snapshot one',
    savedAt: '2026-01-01T00:00:00.000Z',
    reason: 'manual' as const,
    version: 14,
    bytes: 2,
  }
}

beforeEach(() => {
  useEditorStore.setState(initialStore)
  toastMock.mockReset()
  recentListMock.mockReset()
  recentListMock.mockResolvedValue([])
  recentReadMock.mockReset()
  clearRecentMock.mockReset()
  clearRecentMock.mockResolvedValue(undefined)
  listSnapshotsMock.mockReset()
  listSnapshotsMock.mockResolvedValue([])
  readSnapshotMock.mockReset()
  readSnapshotMock.mockResolvedValue(null)
  clearSnapshotsMock.mockReset()
  clearSnapshotsMock.mockResolvedValue(undefined)
  recordSnapshotMock.mockReset()
  recordSnapshotMock.mockResolvedValue('snap-1')
  openProjectFileMock.mockReset()
  openProjectFileMock.mockResolvedValue(undefined)
  currentProjectTokenMock.mockReset()
  currentProjectTokenMock.mockReturnValue({ projectId: 'p1', epoch: 0 })
  projectLoadGeneration = 0
  bumpProjectGenerationMock.mockReset()
  bumpProjectGenerationMock.mockImplementation(() => ++projectLoadGeneration)
  isCurrentProjectLoadMock.mockReset()
  isCurrentProjectLoadMock.mockImplementation((id: number) => id === projectLoadGeneration)
})

afterEach(() => {
  cleanup()
  useEditorStore.setState(initialStore)
  useShortcutStore.getState().resetAll()
})

describe('HistoryPanel (0.37.0)', () => {
  it('renders the empty state', () => {
    render(<HistoryPanel />)
    expect(screen.getByTestId('history-empty')).toBeInTheDocument()
  })

  it('lists past, current, and future rows and jumps on click', () => {
    const doc = createDoc()
    const track = createTrack('video', 1, {
      clips: [createClip({ id: 'c1', start: 0, duration: 2 })],
    })
    doc.project.tracks = [track]
    useEditorStore.setState({
      doc,
      past: [createDoc(), createDoc()],
      pastLabels: ['Add clip', 'Trim clip'],
      future: [createDoc()],
      futureLabels: ['Move clip'],
    })
    render(<HistoryPanel />)
    expect(screen.getByTestId('history-list')).toBeInTheDocument()
    expect(screen.getByTestId('history-current')).toHaveTextContent('Current state')
    expect(screen.getByTestId('history-current')).toHaveTextContent('Trim clip')
    expect(screen.getByTestId('history-future')).toHaveTextContent('Move clip')
    // The newest edit's state is the current state; it must not get a second
    // clickable row that jumps nowhere.
    expect(screen.getAllByTestId('history-row')).toHaveLength(1)
    expect(screen.getAllByText(/Trim clip/)).toHaveLength(1)
    fireEvent.click(screen.getByText('Add clip'))
    expect(useEditorStore.getState().past).toHaveLength(1)
    expect(useEditorStore.getState().future).toHaveLength(2)
  })

  it('restores the document a future label names', () => {
    const current = createDoc()
    current.project.name = 'Current'
    const next = createDoc()
    next.project.name = 'Next'
    const later = createDoc()
    later.project.name = 'Later'
    useEditorStore.setState({
      doc: current,
      past: [createDoc()],
      pastLabels: ['First'],
      future: [next, later],
      futureLabels: ['Second', 'Third'],
    })
    render(<HistoryPanel />)
    fireEvent.click(screen.getAllByTestId('history-future')[0]!)
    expect(useEditorStore.getState().doc.project.name).toBe('Next')
  })

  it('reaches the original pre-edit state through its own row', () => {
    useEditorStore.setState({
      doc: createDoc(),
      past: [createDoc(), createDoc()],
      pastLabels: ['Add clip', 'Trim clip'],
      future: [createDoc()],
      futureLabels: ['Move clip'],
    })
    render(<HistoryPanel />)
    // The row is the oldest RETAINED snapshot: after the 100-entry trim it is
    // no longer the project's original state.
    expect(screen.getByTestId('history-original')).toHaveTextContent('Oldest retained state')
    fireEvent.click(screen.getByTestId('history-original'))
    expect(useEditorStore.getState().past).toHaveLength(0)
    expect(useEditorStore.getState().future).toHaveLength(3)
  })
})

describe('MarkerListPanel (0.37.0)', () => {
  function markerDoc() {
    const doc = createDoc()
    const clip = createClip({
      id: 'c1',
      start: 0,
      duration: 3,
      text: 'Caption text',
      markers: [{ id: 'cm1', time: 1, name: 'Clip marker', color: 'red' }],
    })
    doc.project.tracks = [
      createTrack('text', 1, { clips: [clip] }),
      createTrack('video', 1, { name: 'V1' }),
    ]
    doc.project.markers = [
      { id: 'sm1', time: 1.5, name: 'Sequence marker', notes: 'note' },
      { id: 'sm2', time: 99, name: 'Past end' },
    ]
    return doc
  }

  it('shows scope, owner, and disables seeking a past-end marker', () => {
    useEditorStore.setState({ doc: markerDoc(), activeSequencePath: [] })
    render(<MarkerListPanel />)
    expect(screen.getByText(/Sequence marker/)).toBeInTheDocument()
    expect(screen.getByText(/Caption text/)).toBeInTheDocument()
    const pastEnd = screen.getByTestId('marker-row-sequence::sm2')
    expect(pastEnd).toHaveTextContent('beyond sequence end')
    expect(screen.getByTestId('marker-seek-sequence::sm2')).toBeDisabled()
  })

  it('filters by search text and dispatches the shared marker edit event', () => {
    useEditorStore.setState({ doc: markerDoc(), activeSequencePath: [] })
    const edited = vi.fn()
    window.addEventListener(UI_EVENTS.MARKER_EDIT, edited)
    render(<MarkerListPanel />)
    fireEvent.change(screen.getByLabelText('Search markers'), { target: { value: 'clip' } })
    expect(screen.queryByText(/Sequence marker/)).not.toBeInTheDocument()
    expect(screen.getByText(/Clip marker/)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('marker-edit-clip:c1:cm1'))
    expect(edited).toHaveBeenCalledTimes(1)
    window.removeEventListener(UI_EVENTS.MARKER_EDIT, edited)
  })

  it('keeps local filters while inactive and rescans when active', () => {
    useEditorStore.setState({ doc: markerDoc(), activeSequencePath: [] })
    const { rerender } = render(<MarkerListPanel active />)
    fireEvent.change(screen.getByLabelText('Search markers'), { target: { value: 'clip' } })
    expect(screen.getByText(/Clip marker/)).toBeInTheDocument()
    expect(screen.queryByText(/Sequence marker/)).not.toBeInTheDocument()

    rerender(<MarkerListPanel active={false} />)
    expect(screen.queryByText(/Clip marker/)).not.toBeInTheDocument()
    rerender(<MarkerListPanel active />)
    expect(screen.getByLabelText('Search markers')).toHaveValue('clip')
    expect(screen.getByText(/Clip marker/)).toBeInTheDocument()
    expect(screen.queryByText(/Sequence marker/)).not.toBeInTheDocument()
  })

  it('shows the remapped marker shortcut in the empty state', () => {
    useEditorStore.setState({ doc: createDoc(), activeSequencePath: [] })
    act(() => {
      expect(useShortcutStore.getState().setCombos('marker.add', ['Ctrl+Alt+Shift+M']).ok).toBe(
        true,
      )
    })
    render(<MarkerListPanel />)
    expect(screen.getByTestId('marker-list-empty')).toHaveTextContent('Press Ctrl+Alt+Shift+M')
  })
})

describe('persistence dialogs (0.37.0)', () => {
  it('renders the empty Version History state', () => {
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    expect(screen.getByText('Version History')).toBeInTheDocument()
    expect(screen.getByTestId('version-history-empty')).toBeInTheDocument()
  })

  it('renders the empty Recent Projects state', () => {
    render(<RecentProjectsDialog open onOpenChange={() => {}} />)
    expect(screen.getByText('Recent Projects')).toBeInTheDocument()
    expect(screen.getByTestId('recent-projects-empty')).toBeInTheDocument()
  })

  it('requires confirmation before clearing the recent project list', async () => {
    recentListMock.mockResolvedValue([
      {
        projectId: 'p1',
        name: 'Saved project',
        updatedAt: '2026-01-01T00:00:00.000Z',
        savedAt: '2026-01-01T00:00:00.000Z',
        bytes: 2,
        mediaHashes: [],
      } satisfies RecentProjectSummary,
    ])
    render(<RecentProjectsDialog open onOpenChange={() => {}} />)
    await screen.findByText('Saved project')
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(clearRecentMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('recent-clear-confirm')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('recent-clear-confirm'))
    await waitFor(() => expect(clearRecentMock).toHaveBeenCalledTimes(1))
  })

  it('snapshots the committed document while a transient preview is live', async () => {
    const doc = createDoc()
    doc.project.name = 'Committed'
    useEditorStore.setState({ doc, dirty: false, docRevision: 0, past: [], future: [] })
    const store = useEditorStore.getState()
    store.beginTransient()
    store.applyTransient({ type: 'setProjectSettings', patch: { name: 'Preview' } })
    expect(useEditorStore.getState().doc.project.name).toBe('Preview')
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).toBeEnabled())
    try {
      fireEvent.click(screen.getByTestId('version-snapshot-now'))
      await waitFor(() => expect(recordSnapshotMock).toHaveBeenCalledTimes(1))
      expect(recordSnapshotMock.mock.calls[0]?.[0].doc.project.name).toBe('Committed')
    } finally {
      act(() => useEditorStore.getState().cancelTransient())
    }
  })

  it('reads one stored project when the user opens it', async () => {
    recentListMock.mockResolvedValue([
      {
        projectId: 'p1',
        name: 'Saved project',
        updatedAt: '2026-01-01T00:00:00.000Z',
        savedAt: '2026-01-01T00:00:00.000Z',
        bytes: 2,
        mediaHashes: [],
      } satisfies RecentProjectSummary,
    ])
    recentReadMock.mockRejectedValue(new Error('unreadable'))
    render(<RecentProjectsDialog open onOpenChange={() => {}} />)
    await screen.findByText('Saved project')
    fireEvent.click(screen.getByTestId('recent-open-p1'))
    await waitFor(() => expect(recentReadMock).toHaveBeenCalledWith('p1'))
  })

  it('toasts Open failed when the recent row can no longer be read', async () => {
    recentListMock.mockResolvedValue([
      {
        projectId: 'p1',
        name: 'Saved project',
        updatedAt: '2026-01-01T00:00:00.000Z',
        savedAt: '2026-01-01T00:00:00.000Z',
        bytes: 2,
        mediaHashes: [],
      } satisfies RecentProjectSummary,
    ])
    recentReadMock.mockRejectedValue(new Error('unreadable'))
    const onOpenChange = vi.fn()
    render(<RecentProjectsDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Saved project')
    fireEvent.click(screen.getByTestId('recent-open-p1'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Open failed',
          description: 'unreadable',
          variant: 'destructive',
        }),
      ),
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByTestId('recent-projects-dialog')).toBeInTheDocument()
    expect(screen.getByText('Saved project')).toBeInTheDocument()
    expect(screen.getByTestId('recent-open-p1')).toBeEnabled()
  })

  it('reports a snapshot that is too large to save', async () => {
    useEditorStore.setState({
      doc: createDoc(),
      dirty: false,
      docRevision: 0,
      past: [],
      future: [],
    })
    recordSnapshotMock.mockResolvedValueOnce(null)
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).toBeEnabled())
    fireEvent.click(screen.getByTestId('version-snapshot-now'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Snapshot was not saved',
          variant: 'destructive',
        }),
      ),
    )
    expect(toastMock).not.toHaveBeenCalledWith(expect.objectContaining({ title: 'Snapshot saved' }))
  })

  it('requires confirmation before clearing the version history', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    listSnapshotsMock.mockResolvedValue([
      {
        id: 's1',
        projectId,
        documentId,
        projectEpoch: 0,
        name: 'Snapshot one',
        savedAt: '2026-01-01T00:00:00.000Z',
        reason: 'manual',
        version: 14,
        bytes: 2,
      },
    ])
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(clearSnapshotsMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('version-clear-confirm')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('version-clear-confirm'))
    await waitFor(() => expect(clearSnapshotsMock).toHaveBeenCalledWith(projectId, documentId))
  })

  it('toasts Restore failed when the listed row can no longer be read', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    listSnapshotsMock.mockResolvedValue([snapshotListRow(projectId, documentId)])
    readSnapshotMock.mockResolvedValue(null)
    const onOpenChange = vi.fn()
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Restore failed', variant: 'destructive' }),
      ),
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(openProjectFileMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('version-history-dialog')).toBeInTheDocument()
  })

  it('restores through readSnapshot and closes on install', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    listSnapshotsMock.mockResolvedValue([snapshotListRow(projectId, documentId)])
    readSnapshotMock.mockResolvedValue({
      ...snapshotListRow(projectId, documentId),
      json: '{"restored":true}',
    })
    const onOpenChange = vi.fn()
    let token = { projectId, epoch: 0 }
    currentProjectTokenMock.mockImplementation(() => token)
    openProjectFileMock.mockImplementation(async () => {
      token = { projectId, epoch: 1 }
    })
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() => expect(openProjectFileMock).toHaveBeenCalledTimes(1))
    const file = openProjectFileMock.mock.calls[0]?.[0] as File
    await expect(file.text()).resolves.toBe('{"restored":true}')
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('restores a legacy row listed under the payload-derived document id', async () => {
    const legacy = createDoc()
    delete legacy.project.documentId
    const json = JSON.stringify(serializeDoc(legacy))
    const derivedId = parseSerializedDoc(json).doc.project.documentId!
    const active = createDoc()
    active.project.id = legacy.project.id
    active.project.documentId = derivedId
    useEditorStore.setState({ doc: active })
    const projectId = active.project.id
    const row = snapshotListRow(projectId, projectId)
    listSnapshotsMock.mockImplementation(async (target: string, documentId: string) =>
      target === projectId && documentId === derivedId ? [row] : [],
    )
    readSnapshotMock.mockResolvedValue({ ...row, json })
    const onOpenChange = vi.fn()
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    expect(listSnapshotsMock).toHaveBeenCalledWith(projectId, derivedId)
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() => expect(openProjectFileMock).toHaveBeenCalledTimes(1))
    const file = openProjectFileMock.mock.calls[0]?.[0] as File
    await expect(file.text()).resolves.toBe(json)
    expect(toastMock).not.toHaveBeenCalled()
  })

  it('scopes busy state to the document and keeps a newer operation owned', async () => {
    const projectId = 'shared-project'
    const first = createDoc()
    first.project.id = projectId
    first.project.documentId = 'doc-a'
    const second = createDoc()
    second.project.id = projectId
    second.project.documentId = 'doc-b'
    useEditorStore.setState({ doc: first })

    const firstRow = snapshotListRow(projectId, 'doc-a')
    const secondRow = {
      ...snapshotListRow(projectId, 'doc-b'),
      id: 's2',
      name: 'Snapshot two',
    }
    listSnapshotsMock.mockImplementation(async (_target: string, documentId: string) =>
      documentId === 'doc-a' ? [firstRow] : [secondRow],
    )
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    readSnapshotMock.mockImplementation((id: string) =>
      id === 's1'
        ? new Promise((resolve) => {
            resolveFirst = resolve
          })
        : new Promise((resolve) => {
            resolveSecond = resolve
          }),
    )
    const onOpenChange = vi.fn()
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('version-snapshot-now')).toBeDisabled()

    // A same-id document replacement owns new controls immediately, even while
    // the previous document's read is still pending.
    await act(async () => {
      useEditorStore.setState({ doc: second })
    })
    await screen.findByText('Snapshot two')
    expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled()

    fireEvent.click(screen.getByTestId('version-restore-s2'))
    await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('version-snapshot-now')).toBeDisabled()

    // The older read settles without clearing the newer operation's busy state.
    await act(async () => {
      resolveFirst(null)
      await Promise.resolve()
    })
    expect(screen.getByTestId('version-snapshot-now')).toBeDisabled()

    // The settled older document is usable again when the user returns to it.
    await act(async () => {
      useEditorStore.setState({ doc: first })
    })
    await screen.findByText('Snapshot one')
    expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled()

    await act(async () => {
      useEditorStore.setState({ doc: second })
    })
    await screen.findByText('Snapshot two')
    expect(screen.getByTestId('version-snapshot-now')).toBeDisabled()

    await act(async () => {
      resolveSecond(null)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled())
    expect(openProjectFileMock).not.toHaveBeenCalled()
  })

  it('does not let a stale refresh take the request slot from the active document', async () => {
    const projectId = 'shared-project'
    const first = createDoc()
    first.project.id = projectId
    first.project.documentId = 'doc-a'
    const second = createDoc()
    second.project.id = projectId
    second.project.documentId = 'doc-b'
    useEditorStore.setState({ doc: first })

    const firstRow = snapshotListRow(projectId, 'doc-a')
    const secondRow = {
      ...snapshotListRow(projectId, 'doc-b'),
      id: 's2',
      name: 'Snapshot two',
    }
    let resolveSecondList!: (rows: unknown[]) => void
    listSnapshotsMock.mockImplementation((_target: string, documentId: string) =>
      documentId === 'doc-a'
        ? Promise.resolve([firstRow])
        : new Promise((resolve) => {
            resolveSecondList = resolve
          }),
    )
    let resolveRecord!: (value: string | null) => void
    recordSnapshotMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRecord = resolve
        }),
    )
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await screen.findByText('Snapshot one')

    fireEvent.click(screen.getByTestId('version-snapshot-now'))
    await waitFor(() => expect(recordSnapshotMock).toHaveBeenCalledTimes(1))
    await act(async () => {
      useEditorStore.setState({ doc: second })
    })
    await waitFor(() => expect(listSnapshotsMock).toHaveBeenCalledWith(projectId, 'doc-b'))

    // The manual snapshot finishes under the previous document. Its refresh
    // must not invalidate the pending read for the active document.
    await act(async () => {
      resolveRecord(null)
      await Promise.resolve()
    })
    expect(listSnapshotsMock).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveSecondList([secondRow])
      await Promise.resolve()
    })
    await screen.findByText('Snapshot two')
  })

  it('suppresses a stale list failure after the active document changes', async () => {
    const projectId = 'shared-project'
    const first = createDoc()
    first.project.id = projectId
    first.project.documentId = 'doc-a'
    const second = createDoc()
    second.project.id = projectId
    second.project.documentId = 'doc-b'
    useEditorStore.setState({ doc: first })

    let rejectFirst!: (error: Error) => void
    listSnapshotsMock.mockImplementation((_target: string, documentId: string) =>
      documentId === 'doc-a'
        ? new Promise((_resolve, reject) => {
            rejectFirst = reject
          })
        : Promise.resolve([
            { ...snapshotListRow(projectId, 'doc-b'), id: 's2', name: 'Snapshot two' },
          ]),
    )
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await waitFor(() => expect(listSnapshotsMock).toHaveBeenCalledWith(projectId, 'doc-a'))

    await act(async () => {
      useEditorStore.setState({ doc: second })
    })
    await screen.findByText('Snapshot two')

    // The first document's read fails after the second document owns the
    // dialog. Its error must not replace the active listing or toast.
    await act(async () => {
      rejectFirst(new Error('stale read failed'))
      await Promise.resolve()
    })
    expect(screen.getByText('Snapshot two')).toBeInTheDocument()
    expect(toastMock).not.toHaveBeenCalled()
  })

  it('reports a list failure for the active document', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    listSnapshotsMock.mockRejectedValue(new Error('read failed'))
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Could not read version history',
          description: 'read failed',
          variant: 'destructive',
        }),
      ),
    )
  })

  it('keeps an older document busy after a newer document finishes', async () => {
    const projectId = 'shared-project'
    const first = createDoc()
    first.project.id = projectId
    first.project.documentId = 'doc-a'
    const second = createDoc()
    second.project.id = projectId
    second.project.documentId = 'doc-b'
    useEditorStore.setState({ doc: first })

    const firstRow = snapshotListRow(projectId, 'doc-a')
    const secondRow = {
      ...snapshotListRow(projectId, 'doc-b'),
      id: 's2',
      name: 'Snapshot two',
    }
    listSnapshotsMock.mockImplementation(async (_target: string, documentId: string) =>
      documentId === 'doc-a' ? [firstRow] : [secondRow],
    )
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    readSnapshotMock.mockImplementation((id: string) =>
      id === 's1'
        ? new Promise((resolve) => {
            resolveFirst = resolve
          })
        : new Promise((resolve) => {
            resolveSecond = resolve
          }),
    )
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledTimes(1))

    await act(async () => {
      useEditorStore.setState({ doc: second })
    })
    await screen.findByText('Snapshot two')
    fireEvent.click(screen.getByTestId('version-restore-s2'))
    await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledTimes(2))

    // The second document finishes first. Its completion removes only its own
    // token; the first document is still busy when the user returns to it.
    await act(async () => {
      resolveSecond(null)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled())

    await act(async () => {
      useEditorStore.setState({ doc: first })
    })
    await screen.findByText('Snapshot one')
    expect(screen.getByTestId('version-snapshot-now')).toBeDisabled()

    await act(async () => {
      resolveFirst(null)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled())
  })

  it('refuses a restore whose read record names another project', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    listSnapshotsMock.mockResolvedValue([snapshotListRow(projectId, documentId)])
    readSnapshotMock.mockResolvedValue({
      ...snapshotListRow(projectId, documentId),
      projectId: 'other-project',
      json: '{"restored":true}',
    })
    const onOpenChange = vi.fn()
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Restore failed', variant: 'destructive' }),
      ),
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(openProjectFileMock).not.toHaveBeenCalled()
  })

  it('refuses a restore whose read record names another document', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    const row = snapshotListRow(projectId, documentId)
    listSnapshotsMock.mockResolvedValue([row])
    readSnapshotMock.mockResolvedValue({
      ...row,
      documentId: 'other-document',
      json: '{"restored":true}',
    })
    const onOpenChange = vi.fn()
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledWith('s1'))
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Restore failed', variant: 'destructive' }),
      ),
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(openProjectFileMock).not.toHaveBeenCalled()
  })

  it('refuses a listed row for another project before reading it', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const other = createDoc()
    const row = snapshotListRow(other.project.id, other.project.documentId ?? other.project.id)
    listSnapshotsMock.mockResolvedValue([row])
    readSnapshotMock.mockResolvedValue({ ...row, json: '{"restored":true}' })
    const onOpenChange = vi.fn()
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled())
    expect(readSnapshotMock).not.toHaveBeenCalled()
    expect(openProjectFileMock).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(toastMock).not.toHaveBeenCalled()
  })

  it.each(['null', 'reject'] as const)(
    'suppresses a %s read failure after the active project changes',
    async (mode) => {
      const doc = createDoc()
      useEditorStore.setState({ doc })
      const projectId = doc.project.id
      const documentId = doc.project.documentId ?? projectId
      listSnapshotsMock.mockResolvedValue([snapshotListRow(projectId, documentId)])
      let resolveRead!: (value: unknown) => void
      let rejectRead!: (error: Error) => void
      readSnapshotMock.mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            resolveRead = resolve
            rejectRead = reject
          }),
      )
      const onOpenChange = vi.fn()
      render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
      await screen.findByText('Snapshot one')
      fireEvent.click(screen.getByTestId('version-restore-s1'))
      await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledTimes(1))
      const replacement = createDoc()
      await act(async () => {
        useEditorStore.setState({ doc: replacement })
        if (mode === 'null') resolveRead(null)
        else rejectRead(new Error('unreadable'))
        await Promise.resolve()
      })
      // Return to the document that started the read: its Snapshot now stays
      // disabled until the stale continuation reaches its finally block.
      await act(async () => {
        useEditorStore.setState({ doc })
      })
      await screen.findByText('Snapshot one')
      await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled())
      expect(openProjectFileMock).not.toHaveBeenCalled()
      expect(onOpenChange).not.toHaveBeenCalled()
      expect(toastMock).not.toHaveBeenCalled()
    },
  )

  it.each(['project', 'document'] as const)(
    'does not install a restore when the active %s identity changes during the read',
    async (mode) => {
      const doc = createDoc()
      useEditorStore.setState({ doc })
      const projectId = doc.project.id
      const documentId = doc.project.documentId ?? projectId
      const row = snapshotListRow(projectId, documentId)
      listSnapshotsMock.mockResolvedValue([row])
      let resolveRead!: (value: unknown) => void
      readSnapshotMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve
          }),
      )
      currentProjectTokenMock.mockReturnValue({ projectId, epoch: 0 })
      const onOpenChange = vi.fn()
      render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
      await screen.findByText('Snapshot one')
      fireEvent.click(screen.getByTestId('version-restore-s1'))
      await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledTimes(1))

      const replacement = createDoc()
      if (mode === 'project') replacement.project.id = 'replacement-project'
      else {
        replacement.project.id = projectId
        replacement.project.documentId = 'replacement-document'
      }
      await act(async () => {
        useEditorStore.setState({ doc: replacement })
        resolveRead({ ...row, json: '{"restored":true}' })
        await Promise.resolve()
      })
      // Return to the document that started the restore: its Snapshot now
      // stays disabled until the stale continuation reaches its finally block.
      await act(async () => {
        useEditorStore.setState({ doc })
      })
      await screen.findByText('Snapshot one')
      await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled())

      expect(openProjectFileMock).not.toHaveBeenCalled()
      expect(onOpenChange).not.toHaveBeenCalled()
      expect(toastMock).not.toHaveBeenCalled()
    },
  )

  it('does not let a pending restore invalidate a newer New Project request', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    const row = snapshotListRow(projectId, documentId)
    listSnapshotsMock.mockResolvedValue([row])
    let resolveRead!: (value: unknown) => void
    readSnapshotMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve
        }),
    )
    const onOpenChange = vi.fn()
    render(<VersionHistoryDialog open onOpenChange={onOpenChange} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByTestId('version-restore-s1'))
    await waitFor(() => expect(readSnapshotMock).toHaveBeenCalledTimes(1))

    // New Project invalidates in-flight loads before it waits on its own
    // confirmation. This older restore must not start an open afterwards.
    bumpProjectGenerationMock()
    await act(async () => {
      resolveRead({ ...row, json: '{"restored":true}' })
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByTestId('version-snapshot-now')).not.toBeDisabled())

    expect(openProjectFileMock).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(toastMock).not.toHaveBeenCalled()
  })

  it('drops a clear confirmation when the document identity changes', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const projectId = doc.project.id
    const documentId = doc.project.documentId ?? projectId
    listSnapshotsMock.mockResolvedValue([
      {
        id: 's1',
        projectId,
        documentId,
        projectEpoch: 0,
        name: 'Snapshot one',
        savedAt: '2026-01-01T00:00:00.000Z',
        reason: 'manual',
        version: 14,
        bytes: 2,
      },
    ])
    render(<VersionHistoryDialog open onOpenChange={() => {}} />)
    await screen.findByText('Snapshot one')
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(screen.getByTestId('version-clear-confirm')).toBeInTheDocument()
    await act(async () => {
      useEditorStore.setState({ doc: createDoc() })
    })
    await waitFor(() =>
      expect(screen.queryByTestId('version-clear-confirm')).not.toBeInTheDocument(),
    )
    expect(clearSnapshotsMock).not.toHaveBeenCalled()
  })

  it('ignores an older recent list that resolves after a newer one', async () => {
    function deferred<T>() {
      let resolve!: (value: T) => void
      const promise = new Promise<T>((done) => {
        resolve = done
      })
      return { promise, resolve }
    }
    const first = deferred<RecentProjectSummary[]>()
    const second = deferred<RecentProjectSummary[]>()
    recentListMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<RecentProjectsDialog open onOpenChange={() => {}} />)
    expect(recentListMock).toHaveBeenCalledTimes(1)
    rerender(<RecentProjectsDialog open={false} onOpenChange={() => {}} />)
    rerender(<RecentProjectsDialog open onOpenChange={() => {}} />)
    expect(recentListMock).toHaveBeenCalledTimes(2)

    const newer: RecentProjectSummary[] = [
      {
        projectId: 'p2',
        name: 'Newer project',
        updatedAt: '2026-01-02T00:00:00.000Z',
        savedAt: '2026-01-02T00:00:00.000Z',
        bytes: 2,
        mediaHashes: [],
      },
    ]
    await act(async () => {
      second.resolve(newer)
      await second.promise
    })
    expect(screen.getByText('Newer project')).toBeInTheDocument()

    const older: RecentProjectSummary[] = [
      {
        projectId: 'p1',
        name: 'Older project',
        updatedAt: '2026-01-01T00:00:00.000Z',
        savedAt: '2026-01-01T00:00:00.000Z',
        bytes: 2,
        mediaHashes: [],
      },
    ]
    await act(async () => {
      first.resolve(older)
      await first.promise
    })
    expect(screen.getByText('Newer project')).toBeInTheDocument()
    expect(screen.queryByText('Older project')).not.toBeInTheDocument()
  })
})

describe('ReplaceClipDialog (0.37.0)', () => {
  it('lists compatible sources and the current source', () => {
    const doc = createDoc()
    const current = createMediaAsset({
      kind: 'video',
      name: 'current.mp4',
      duration: 10,
      url: 'blob:current',
      hasAudio: true,
    })
    const replacement = createMediaAsset({
      kind: 'video',
      name: 'replacement.mp4',
      duration: 10,
      url: 'blob:replacement',
      hasAudio: true,
    })
    const clip = createClip({
      id: 'c1',
      mediaId: current.id,
      start: 0,
      duration: 4,
      inPoint: 0,
    })
    doc.media = [current, replacement]
    doc.project.tracks = [createTrack('video', 1, { clips: [clip] })]
    useEditorStore.setState({ doc, selections: ['c1'], selection: 'c1' })
    render(<ReplaceClipDialog open onOpenChange={() => {}} />)
    expect(screen.getAllByText('current.mp4').length).toBeGreaterThan(0)
    expect(screen.getByTestId(`replace-clip-asset-${replacement.id}`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace' })).toBeEnabled()
  })

  it('shows multiple sources and leaves the group choice empty', () => {
    const doc = createDoc()
    const firstAsset = createMediaAsset({
      kind: 'video',
      name: 'first.mp4',
      duration: 10,
      url: 'blob:first',
      hasAudio: true,
    })
    const secondAsset = createMediaAsset({
      kind: 'video',
      name: 'second.mp4',
      duration: 10,
      url: 'blob:second',
      hasAudio: true,
    })
    const replacement = createMediaAsset({
      kind: 'video',
      name: 'replacement.mp4',
      duration: 10,
      url: 'blob:replacement',
      hasAudio: true,
    })
    const first = createClip({
      id: 'first',
      mediaId: firstAsset.id,
      start: 0,
      duration: 2,
      inPoint: 0,
      linkId: 'pair',
    })
    const second = createClip({
      id: 'second',
      mediaId: secondAsset.id,
      start: 2,
      duration: 2,
      inPoint: 0,
      linkId: 'pair',
    })
    doc.media = [firstAsset, secondAsset, replacement]
    doc.project.tracks = [createTrack('video', 1, { clips: [first, second] })]
    useEditorStore.setState({ doc, selections: ['first'], selection: 'first' })
    render(<ReplaceClipDialog open onOpenChange={() => {}} />)
    expect(screen.getByText(/Current source:/)).toHaveTextContent('Multiple sources')
    expect(screen.getByRole('button', { name: 'Replace' })).toBeDisabled()
  })

  it('uses the clicked clip id over the primary selection', () => {
    const doc = createDoc()
    const primaryAsset = createMediaAsset({
      kind: 'video',
      name: 'primary.mp4',
      duration: 10,
      url: 'blob:primary',
      hasAudio: true,
    })
    const clickedAsset = createMediaAsset({
      kind: 'video',
      name: 'clicked.mp4',
      duration: 10,
      url: 'blob:clicked',
      hasAudio: true,
    })
    const replacement = createMediaAsset({
      kind: 'video',
      name: 'replacement.mp4',
      duration: 10,
      url: 'blob:replacement',
      hasAudio: true,
    })
    const primary = createClip({
      id: 'primary',
      mediaId: primaryAsset.id,
      start: 0,
      duration: 2,
      inPoint: 0,
    })
    const clicked = createClip({
      id: 'clicked',
      mediaId: clickedAsset.id,
      start: 2,
      duration: 2,
      inPoint: 0,
    })
    doc.media = [primaryAsset, clickedAsset, replacement]
    doc.project.tracks = [createTrack('video', 1, { clips: [primary, clicked] })]
    useEditorStore.setState({ doc, selections: ['primary'], selection: 'primary' })
    render(<ReplaceClipDialog open clipId="clicked" onOpenChange={() => {}} />)
    expect(screen.getByText(/Current source:/)).toHaveTextContent('clicked.mp4')
  })

  it('clears the previous source choice when the parent closes and reopens it', async () => {
    const doc = createDoc()
    const current = createMediaAsset({
      kind: 'video',
      name: 'current.mp4',
      duration: 10,
      url: 'blob:current',
      hasAudio: true,
    })
    const replacement = createMediaAsset({
      kind: 'video',
      name: 'replacement.mp4',
      duration: 10,
      url: 'blob:replacement',
      hasAudio: true,
    })
    const clip = createClip({
      id: 'c1',
      mediaId: current.id,
      start: 0,
      duration: 4,
      inPoint: 0,
    })
    doc.media = [current, replacement]
    doc.project.tracks = [createTrack('video', 1, { clips: [clip] })]
    useEditorStore.setState({ doc, selections: ['c1'], selection: 'c1' })
    const { rerender } = render(<ReplaceClipDialog open onOpenChange={() => {}} />)
    fireEvent.click(screen.getByTestId(`replace-clip-asset-${replacement.id}`))
    expect(screen.getByTestId(`replace-clip-asset-${replacement.id}`)).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // The menu can flip the controlled prop without calling onOpenChange.
    rerender(<ReplaceClipDialog open={false} onOpenChange={() => {}} />)
    rerender(<ReplaceClipDialog open onOpenChange={() => {}} />)
    await waitFor(() =>
      expect(screen.getByTestId(`replace-clip-asset-${replacement.id}`)).toHaveAttribute(
        'aria-pressed',
        'false',
      ),
    )
    expect(screen.getByTestId(`replace-clip-asset-${current.id}`)).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('disables replacement when any lane in the group is locked', () => {
    const doc = createDoc()
    const current = createMediaAsset({
      kind: 'video',
      name: 'current.mp4',
      duration: 10,
      url: 'blob:current',
      hasAudio: true,
    })
    const replacement = createMediaAsset({
      kind: 'video',
      name: 'replacement.mp4',
      duration: 10,
      url: 'blob:replacement',
      hasAudio: true,
    })
    const clip = createClip({
      id: 'c1',
      mediaId: current.id,
      start: 0,
      duration: 4,
      inPoint: 0,
    })
    const track = createTrack('video', 1, { clips: [clip], locked: true })
    doc.media = [current, replacement]
    doc.project.tracks = [track]
    useEditorStore.setState({ doc, selections: ['c1'], selection: 'c1' })
    render(<ReplaceClipDialog open onOpenChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Replace' })).toBeDisabled()
    expect(screen.getByTestId('replace-clip-reason')).toHaveTextContent(/is locked/)
  })
})

function ShortcutDisplayProbe() {
  const shortcut = useShortcutDisplay()
  return (
    <span data-testid="shortcut-display-probe">
      {`${shortcut('missing')}|${shortcut('empty')}|${shortcut('edit.undo')}`}
    </span>
  )
}

describe('shortcut display (0.37.0)', () => {
  it('renders empty text for a missing binding or an empty combo set', () => {
    useShortcutStore.setState({
      resolved: [
        ...useShortcutStore.getState().resolved,
        { id: 'empty', label: 'Empty', scope: 'global', combos: [] },
      ],
    })
    render(<ShortcutDisplayProbe />)
    expect(screen.getByTestId('shortcut-display-probe').textContent).toBe('||Ctrl+Z')
  })
})
