// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { MediaBin } from '@/components/editor/MediaBin'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'
import { useEditorStore, type EditorState } from '../store'
import { useWorkspaceStore } from '../workspace-store'
import type { Doc, MediaAsset } from '../types'

let h: MockHarness
const initialWorkspace = useWorkspaceStore.getInitialState()

beforeEach(() => {
  h = installBrowserMocks()
  document.body.innerHTML = ''
  useEditorStore.setState(useEditorStore.getInitialState())
  useWorkspaceStore.setState(initialWorkspace, true)
})

afterEach(() => {
  cleanup()
  h.uninstall()
})

function mediaAsset(id = 'm1'): MediaAsset {
  return createMediaAsset({
    id,
    kind: 'video',
    name: `${id}.mp4`,
    duration: 10,
    url: `blob:${id}`,
  })
}

function browserDoc(): Doc {
  const doc = createDoc()
  doc.project.id = 'p_sequences'
  doc.media = [mediaAsset()]
  const root = doc.project.tracks.find((track) => track.kind === 'video')!
  root.clips = [
    createClip({ id: 'root-s1', sequenceId: 's1', start: 0, duration: 2 }),
    createClip({ id: 'root-s2', sequenceId: 's2', start: 2, duration: 2 }),
    createClip({ id: 'root-s3', sequenceId: 's3', start: 4, duration: 2 }),
    createClip({ id: 'selectable', mediaId: 'm1', start: 6, duration: 2 }),
  ]
  doc.project.sequences = [
    {
      id: 's1',
      name: 'Alpha',
      tracks: [
        createTrack('video', 1, {
          id: 'st1',
          clips: [createClip({ id: 'leaf-container', sequenceId: 'leaf', duration: 1 })],
        }),
      ],
    },
    { id: 's2', name: 'Alpha', tracks: [] },
    { id: 's3', name: 'Alpha #1', tracks: [] },
    { id: 'leaf', name: 'Leaf', tracks: [] },
    { id: 'orphan', name: 'Orphan', tracks: [] },
  ]
  return doc
}

function renderBrowser(doc = browserDoc(), state: Partial<EditorState> = {}) {
  cleanup()
  useEditorStore.setState({
    doc,
    past: [],
    future: [],
    selections: [],
    selection: null,
    activeSequencePath: [],
    playhead: 0,
    ...state,
  })
  render(<MediaBin />)
  fireEvent.click(screen.getByRole('tab', { name: 'Project' }))
}

function rowFor(id: string) {
  return screen.getByTestId(`sequence-row-${id}`)
}

describe('SequenceBrowser rows', () => {
  it('renders the empty state without sequences', () => {
    renderBrowser(createDoc())
    expect(screen.getByTestId('sequence-browser-empty')).toHaveTextContent('No sequences yet')
  })

  it('shows paths, counts, Current and Unused states', () => {
    renderBrowser(browserDoc(), { activeSequencePath: ['s1'] })
    const s1 = rowFor('s1')
    expect(within(s1).getByText('Alpha #1')).toBeInTheDocument()
    expect(within(s1).getByText('Current')).toBeInTheDocument()
    expect(within(s1).getByText(/1 track/)).toHaveTextContent('1 container')
    expect(within(s1).getByRole('button', { name: 'Open Alpha #1' })).toBeDisabled()

    const leaf = rowFor('leaf')
    expect(within(leaf).getByText('Alpha #1 / Leaf')).toBeInTheDocument()
    expect(within(leaf).getByText(/1 container/)).toBeInTheDocument()

    const orphan = rowFor('orphan')
    expect(within(orphan).getByText('Unused')).toBeInTheDocument()
    expect(within(orphan).getByRole('button', { name: 'Open Orphan' })).toBeDisabled()
    expect(within(orphan).getByRole('button', { name: 'Rename Orphan' })).toBeDisabled()
    expect(within(orphan).getByRole('button', { name: 'Duplicate Orphan' })).toBeDisabled()
    expect(within(orphan).getByRole('button', { name: 'Delete Orphan' })).toBeEnabled()
  })

  it('escapes a literal ordinal suffix so labels stay distinct', () => {
    renderBrowser()
    expect(within(rowFor('s1')).getByText('Alpha #1')).toBeInTheDocument()
    expect(within(rowFor('s2')).getByText('Alpha #2')).toBeInTheDocument()
    expect(within(rowFor('s3')).getByText('Alpha ##1')).toBeInTheDocument()
  })

  it('opens a reachable sequence and marks it Current', () => {
    renderBrowser()
    fireEvent.click(screen.getByRole('button', { name: 'Open Alpha #1' }))
    expect(useEditorStore.getState().activeSequencePath).toEqual(['s1'])
    expect(within(rowFor('s1')).getByText('Current')).toBeInTheDocument()
  })
})

describe('SequenceBrowser actions', () => {
  it('renames a sequence, recomputes labels and shows the validation error', () => {
    renderBrowser()
    fireEvent.click(screen.getByRole('button', { name: 'Rename Alpha #1' }))
    act(() => {
      expect(
        useEditorStore
          .getState()
          .apply({ type: 'renameSequence', sequenceId: 's1', name: 'External' }),
      ).toBe(true)
    })
    expect(
      useEditorStore.getState().doc.project.sequences!.find((sequence) => sequence.id === 's1')!
        .name,
    ).toBe('External')
    expect(within(rowFor('s1')).getAllByText('External').length).toBeGreaterThan(0)
    expect(screen.getByRole('dialog')).toHaveTextContent('External')
    const input = screen.getByLabelText('Sequence name')
    fireEvent.change(input, { target: { value: 'x'.repeat(100) } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Sequence name is invalid')

    fireEvent.change(input, { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(within(rowFor('s1')).getAllByText('Renamed').length).toBeGreaterThan(0)
    expect(within(rowFor('leaf')).getByText('Renamed / Leaf')).toBeInTheDocument()
  })

  it('creates a default-named sequence from the selection', () => {
    const doc = browserDoc()
    renderBrowser(doc, { selections: ['selectable'], selection: 'selectable' })
    fireEvent.click(screen.getByTestId('sequence-new'))
    const sequences = useEditorStore.getState().doc.project.sequences!
    expect(sequences.some((sequence) => sequence.name === 'Compound Clip')).toBe(true)
    expect(screen.getAllByText('Compound Clip').length).toBeGreaterThan(0)
  })

  it('disables New for no selection, cross-sequence, no video lane and a short span', () => {
    renderBrowser(browserDoc())
    expect(screen.getByTestId('sequence-new')).toBeDisabled()
    expect(screen.getByText(/Select at least one clip/)).toBeInTheDocument()

    const cross = browserDoc()
    cross.project.sequences![0]!.tracks[0]!.clips.push(
      createClip({ id: 'inner', mediaId: 'm1', duration: 2 }),
    )
    renderBrowser(cross, { selections: ['selectable', 'inner'], selection: 'selectable' })
    expect(screen.getByTestId('sequence-new')).toBeDisabled()
    expect(screen.getByText(/spans more than one sequence/)).toBeInTheDocument()

    const audio = browserDoc()
    audio.project.sequences!.push({
      id: 'audio-only',
      name: 'Audio Only',
      tracks: [
        createTrack('audio', 1, {
          id: 'audio-track',
          clips: [createClip({ id: 'audio-clip', mediaId: 'm1', duration: 2 })],
        }),
      ],
    })
    renderBrowser(audio, {
      activeSequencePath: ['audio-only'],
      selections: ['audio-clip'],
      selection: 'audio-clip',
    })
    expect(screen.getByTestId('sequence-new')).toBeDisabled()
    expect(screen.getByText(/no video lane/)).toBeInTheDocument()

    const short = browserDoc()
    short.project.tracks
      .find((track) => track.kind === 'video')!
      .clips.push(createClip({ id: 'short', mediaId: 'm1', start: 8, duration: 0.05 }))
    renderBrowser(short, { selections: ['short'], selection: 'short' })
    expect(screen.getByTestId('sequence-new')).toBeDisabled()
    expect(screen.getByText(/too short/)).toBeInTheDocument()
  })

  it('refuses New from a locked selection without writing', () => {
    const doc = browserDoc()
    doc.project.tracks.find((track) => track.kind === 'video')!.locked = true
    renderBrowser(doc, { selections: ['selectable'], selection: 'selectable' })
    const before = useEditorStore.getState().doc
    fireEvent.click(screen.getByTestId('sequence-new'))
    expect(useEditorStore.getState().doc).toBe(before)
    expect(useEditorStore.getState().doc.project.sequences).toHaveLength(5)
  })

  it('duplicates a sequence, places a container and opens the clone', () => {
    renderBrowser()
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate Alpha #1' }))
    const state = useEditorStore.getState()
    const clone = state.doc.project.sequences!.find(
      (sequence) => !['s1', 's2', 's3', 'leaf', 'orphan'].includes(sequence.id),
    )!
    expect(state.doc.project.sequences).toHaveLength(5)
    expect(state.doc.project.sequences!.some((sequence) => sequence.id === 'orphan')).toBe(false)
    const videoLane = state.doc.project.tracks.find((track) => track.kind === 'video')!
    expect(videoLane.clips.some((clip) => clip.sequenceId === clone.id)).toBe(true)
    expect(state.activeSequencePath).toEqual([clone.id])
    expect(screen.getByText('Current')).toBeInTheDocument()
  })

  it('refuses duplicate into a locked destination without a write', () => {
    const doc = browserDoc()
    doc.project.tracks.find((track) => track.kind === 'video')!.locked = true
    renderBrowser(doc)
    const before = useEditorStore.getState().doc
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate Alpha #1' }))
    expect(useEditorStore.getState().doc).toBe(before)
    expect(useEditorStore.getState().doc.project.sequences).toHaveLength(5)
  })

  it('disables duplicate when the open sequence has no video lane', () => {
    const doc = browserDoc()
    doc.project.sequences!.push({
      id: 'audio-only',
      name: 'Audio Only',
      tracks: [createTrack('audio', 1, { id: 'audio-track' })],
    })
    renderBrowser(doc, { activeSequencePath: ['audio-only'] })
    expect(screen.getByRole('button', { name: 'Duplicate Alpha #1' })).toBeDisabled()
  })

  it('deletes an unreferenced sequence after confirmation and prunes descendants', () => {
    const doc = browserDoc()
    doc.project.sequences!.push(
      {
        id: 'parent',
        name: 'Parent',
        tracks: [
          createTrack('video', 1, {
            id: 'parent-track',
            clips: [createClip({ id: 'parent-child', sequenceId: 'child', duration: 1 })],
          }),
        ],
      },
      { id: 'child', name: 'Child', tracks: [] },
    )
    renderBrowser(doc)
    fireEvent.click(screen.getByRole('button', { name: 'Delete Parent' }))
    expect(screen.getByText(/Root-unreachable sequences will also be pruned/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete sequence' }))
    expect(
      useEditorStore.getState().doc.project.sequences!.some((entry) => entry.id === 'parent'),
    ).toBe(false)
    expect(
      useEditorStore.getState().doc.project.sequences!.some((entry) => entry.id === 'child'),
    ).toBe(false)
  })

  it('truncates an active path when its sequence is deleted', () => {
    renderBrowser(browserDoc(), { activeSequencePath: ['orphan'] })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Orphan' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete sequence' }))
    expect(useEditorStore.getState().activeSequencePath).toEqual([])
  })
})
