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
import { useShortcutStore } from '../shortcut-store'
import { useEditorStore } from '../store'
import { UI_EVENTS } from '../ui-contracts'

const toastMock = vi.hoisted(() => vi.fn())
const recentListMock = vi.hoisted(() => vi.fn())
const recentReadMock = vi.hoisted(() => vi.fn())
const clearRecentMock = vi.hoisted(() => vi.fn())
const listSnapshotsMock = vi.hoisted(() => vi.fn())
const clearSnapshotsMock = vi.hoisted(() => vi.fn())
const recordSnapshotMock = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-toast', () => ({ toast: toastMock }))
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
  clearSnapshots: clearSnapshotsMock,
  recordSnapshot: recordSnapshotMock,
  deleteSnapshot: vi.fn(),
  snapshotDoc: vi.fn(),
}))

const initialStore = useEditorStore.getInitialState()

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
  clearSnapshotsMock.mockReset()
  clearSnapshotsMock.mockResolvedValue(undefined)
  recordSnapshotMock.mockReset()
  recordSnapshotMock.mockResolvedValue('snap-1')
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
        json: '{}',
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
        json: '{}',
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
