// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MixerPanel } from '@/components/editor/MixerPanel'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'
import { createClip, createDoc, createTrack } from '../factories'
import { playbackRef, type PlaybackController } from '../playback/engine-ref'
import type { MixerLevels } from '../playback/core'
import { isTransientActive, useEditorStore } from '../store'

let h: MockHarness
const initialStore = useEditorStore.getInitialState()

beforeEach(() => {
  h = installBrowserMocks()
  useEditorStore.setState(initialStore)
  playbackRef.current = null
})

afterEach(() => {
  playbackRef.current = null
  cleanup()
  h.uninstall()
})

const AUDIO_ID = () =>
  useEditorStore.getState().doc.project.tracks.find((t) => t.kind === 'audio')!.id

function levels(overrides: Partial<MixerLevels> = {}): MixerLevels {
  const id = useEditorStore.getState().doc.project.tracks.find((t) => t.kind === 'audio')?.id
  return {
    status: 'ready',
    panAvailable: true,
    metersAvailable: true,
    master: { left: 0.5, right: 0.5 },
    tracks: id ? { [id]: { left: 0.25, right: 0.25 } } : {},
    ...overrides,
  }
}

function mockController(next: MixerLevels): void {
  playbackRef.current = {
    getMixerLevels: () => next,
  } as unknown as PlaybackController
}

async function pump(): Promise<void> {
  await act(async () => {
    await h.pump.pump(1)
  })
}

describe('MixerPanel (0.35.0)', () => {
  it('renders track and master controls with distinct names and value text', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)
    await pump()

    const id = AUDIO_ID()
    expect(screen.getByTestId('mixer-panel')).toBeInTheDocument()
    expect(screen.getByTestId(`mixer-strip-${id}`)).toBeInTheDocument()
    expect(screen.getByTestId(`mixer-meter-${id}`)).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId(`mixer-meter-value-${id}`)).toHaveAttribute('aria-label', 'A1 level')
    expect(screen.getByTestId('mixer-master-meter')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('mixer-master-meter-value')).toHaveAttribute(
      'aria-label',
      'Master level',
    )
    expect(screen.getByRole('slider', { name: 'A1 gain' })).toHaveAttribute(
      'aria-valuetext',
      '0.0 dB',
    )
    expect(screen.getByRole('slider', { name: 'A1 pan' })).toHaveAttribute('aria-valuetext', 'C')
    expect(screen.getByRole('slider', { name: 'Mixer master volume' })).toHaveAttribute(
      'aria-valuetext',
      '100%',
    )
    expect(screen.getByTestId('mixer-scale-db')).toHaveTextContent('+6')
    expect(screen.getByTestId('mixer-scale-percent')).toHaveTextContent('100')
    expect(screen.getByRole('button', { name: 'Mixer mute A1' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: 'Mixer solo A1' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('toggles track mute and solo from the strip', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)
    await pump()
    const id = AUDIO_ID()
    fireEvent.click(screen.getByRole('button', { name: 'Mixer mute A1' }))
    await waitFor(() =>
      expect(useEditorStore.getState().doc.project.tracks.find((t) => t.id === id)?.muted).toBe(
        true,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Mixer solo A1' }))
    await waitFor(() =>
      expect(useEditorStore.getState().doc.project.tracks.find((t) => t.id === id)?.solo).toBe(
        true,
      ),
    )
  })

  it('changes track gain and pan through one undoable command each', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)

    await pump()
    const id = AUDIO_ID()
    const gain = screen.getByRole('slider', { name: 'A1 gain' })
    fireEvent.keyDown(gain, { key: 'ArrowDown' })
    await waitFor(() =>
      expect(
        useEditorStore.getState().doc.project.tracks.find((t) => t.id === id)?.gain,
      ).toBeLessThan(1),
    )
    const pan = screen.getByRole('slider', { name: 'A1 pan' })
    fireEvent.keyDown(pan, { key: 'ArrowRight' })
    await waitFor(() =>
      expect(
        useEditorStore.getState().doc.project.tracks.find((t) => t.id === id)?.pan,
      ).toBeGreaterThan(0),
    )
    expect(useEditorStore.getState().past.length).toBeGreaterThanOrEqual(2)
  })

  it('shares the master volume with the store', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)
    await pump()
    const master = screen.getByRole('slider', { name: 'Mixer master volume' })
    fireEvent.keyDown(master, { key: 'ArrowDown' })
    await waitFor(() => expect(useEditorStore.getState().masterVolume).toBeLessThan(1))
  })

  it('shows the empty state ahead of a status note when there are no audio tracks', async () => {
    const doc = createDoc()
    doc.project.tracks = doc.project.tracks.filter((track) => track.kind !== 'audio')
    useEditorStore.setState({ doc })
    mockController(levels({ status: 'detached', panAvailable: false }))
    render(<MixerPanel />)
    await pump()
    expect(screen.getByTestId('mixer-empty')).toHaveTextContent('No audio tracks')
    expect(screen.queryByTestId('mixer-status')).not.toBeInTheDocument()
  })

  it('shows a status note and disables pan when the meter engine is unavailable', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    mockController(levels({ status: 'no-web-audio', panAvailable: false, metersAvailable: false }))
    render(<MixerPanel />)
    await pump()
    const id = AUDIO_ID()
    expect(screen.getByTestId('mixer-status')).toHaveTextContent('Audio meters unavailable')
    expect(screen.getByRole('slider', { name: 'A1 pan' })).toHaveAttribute('data-disabled', '')
    expect(screen.getByTestId(`mixer-pan-unavailable-${id}`)).toHaveTextContent('Pan unavailable')
  })

  it('synthesizes detached when no preview controller exists', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    render(<MixerPanel />)
    await pump()
    expect(screen.getByTestId('mixer-status')).toHaveTextContent('Open Preview to use meters')
  })

  it('expands the collapsible FX row and toggles track effects', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)
    await pump()
    const id = AUDIO_ID()
    expect(screen.queryByTestId(`mixer-fx-${id}`)).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId(`mixer-fx-toggle-${id}`))
    expect(screen.getByTestId(`mixer-fx-${id}`)).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'A1 low EQ' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId(`mixer-compressor-${id}`))
    await waitFor(() =>
      expect(
        useEditorStore.getState().doc.project.tracks.find((track) => track.id === id)?.compressor,
      ).toBe(true),
    )
    fireEvent.click(screen.getByTestId(`mixer-denoise-${id}`))
    await waitFor(() => {
      const updated = useEditorStore.getState().doc.project.tracks.find((track) => track.id === id)
      expect(updated?.denoise).toBe(true)
      // Toggling Denoise must not clear the compressor clicked just before it.
      expect(updated?.compressor).toBe(true)
    })
    expect(screen.getByTestId(`mixer-fx-active-${id}`)).toBeInTheDocument()
  })

  it('commits a keyboard EQ step once with the new band and keeps the other bands', async () => {
    const doc = createDoc()
    const track = doc.project.tracks.find((candidate) => candidate.kind === 'audio')!
    track.eq = { low: 0, mid: 3, high: 0 }
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)
    await pump()
    const id = AUDIO_ID()
    fireEvent.click(screen.getByTestId(`mixer-fx-toggle-${id}`))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'A1 low EQ' }), {
      key: 'ArrowRight',
    })
    await waitFor(() => {
      const updated = useEditorStore
        .getState()
        .doc.project.tracks.find((candidate) => candidate.id === id)
      expect(updated?.eq).toEqual({ low: 0.5, mid: 3, high: 0 })
    })
    // One keyboard step is one history entry, and it leaves no open gesture.
    expect(isTransientActive()).toBe(false)
    expect(useEditorStore.getState().past).toHaveLength(1)
    act(() => useEditorStore.getState().undo())
    const restored = useEditorStore
      .getState()
      .doc.project.tracks.find((candidate) => candidate.id === id)
    expect(restored?.eq).toEqual({ low: 0, mid: 3, high: 0 })
  })

  it('does not reintroduce an undone band on a later keyboard step', async () => {
    const doc = createDoc()
    const track = doc.project.tracks.find((candidate) => candidate.kind === 'audio')!
    track.eq = { low: 0, mid: 3, high: 0 }
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)
    await pump()
    const id = AUDIO_ID()
    fireEvent.click(screen.getByTestId(`mixer-fx-toggle-${id}`))
    const midSlider = screen.getByRole('slider', { name: 'A1 mid EQ' })
    fireEvent.keyDown(midSlider, { key: 'ArrowRight' })
    fireEvent.keyDown(midSlider, { key: 'ArrowRight' })
    await waitFor(() => {
      const updated = useEditorStore
        .getState()
        .doc.project.tracks.find((candidate) => candidate.id === id)
      expect(updated?.eq).toEqual({ low: 0, mid: 4, high: 0 })
    })
    act(() => useEditorStore.getState().undo())
    const restored = useEditorStore
      .getState()
      .doc.project.tracks.find((candidate) => candidate.id === id)
    expect(restored?.eq).toEqual({ low: 0, mid: 3.5, high: 0 })

    // One step after the undo must read the installed 3.5, not a cached 4.
    fireEvent.keyDown(screen.getByRole('slider', { name: 'A1 low EQ' }), {
      key: 'ArrowRight',
    })
    await waitFor(() => {
      const updated = useEditorStore
        .getState()
        .doc.project.tracks.find((candidate) => candidate.id === id)
      expect(updated?.eq).toEqual({ low: 0.5, mid: 3.5, high: 0 })
    })
    expect(isTransientActive()).toBe(false)
    // Two mid steps plus the low step, minus the undone mid step.
    expect(useEditorStore.getState().past).toHaveLength(2)
  })

  it('commits a nested sequence EQ drag against the live nested track', async () => {
    const doc = createDoc()
    const nested = createTrack('audio', 1, {
      id: 'nested-audio',
      name: 'A9',
      eq: { low: 0, mid: 3, high: 0 },
    })
    doc.project.sequences = [{ id: 'seq-nested', name: 'Nested', tracks: [nested] }]
    // The sequence must stay reachable or the store prunes it after the edit.
    doc.project.tracks[0]!.clips.push(
      createClip({ id: 'compound', start: 0, duration: 2, sequenceId: 'seq-nested' }),
    )
    useEditorStore.setState({ doc, activeSequencePath: ['seq-nested'] })
    mockController(levels())
    render(<MixerPanel />)
    await pump()
    fireEvent.click(screen.getByTestId('mixer-fx-toggle-nested-audio'))
    const thumb = screen.getByRole('slider', { name: 'A9 low EQ' })
    const trackElement = thumb.parentElement!
    const root = trackElement.parentElement!
    Object.defineProperty(root, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }),
    })
    Object.defineProperty(thumb, 'setPointerCapture', { configurable: true, value: () => {} })
    Object.defineProperty(thumb, 'releasePointerCapture', { configurable: true, value: () => {} })
    Object.defineProperty(thumb, 'hasPointerCapture', { configurable: true, value: () => true })
    fireEvent.pointerDown(thumb, { pointerId: 1, clientX: 50, clientY: 10 })
    fireEvent.pointerMove(thumb, { pointerId: 1, clientX: 80, clientY: 10 })
    fireEvent.pointerUp(thumb, { pointerId: 1, clientX: 80, clientY: 10 })
    await waitFor(() => {
      const updated = useEditorStore
        .getState()
        .doc.project.sequences?.find((sequence) => sequence.id === 'seq-nested')
        ?.tracks.find((candidate) => candidate.id === 'nested-audio')
      expect(updated?.eq?.mid).toBe(3)
      expect(updated?.eq?.high).toBe(0)
      expect(updated?.eq?.low).not.toBe(0)
    })
    expect(isTransientActive()).toBe(false)
  })

  it('shows the collapsed active dot when a track already carries effects', async () => {
    const doc = createDoc()
    const track = doc.project.tracks.find((candidate) => candidate.kind === 'audio')!
    track.eq = { low: 6, mid: 0, high: 0 }
    useEditorStore.setState({ doc })
    mockController(levels())
    render(<MixerPanel />)
    await pump()
    expect(screen.getByTestId(`mixer-fx-active-${track.id}`)).toBeInTheDocument()
    // The dot reports effects while the row stays collapsed.
    expect(screen.queryByTestId(`mixer-fx-${track.id}`)).not.toBeInTheDocument()
  })

  it('writes meter readouts without store updates', async () => {
    const doc = createDoc()
    useEditorStore.setState({ doc })
    const liveLevels = levels({
      tracks: { [AUDIO_ID()]: { left: 0.25, right: 0.25 } },
      master: { left: 0.5, right: 0.5 },
    })
    mockController(liveLevels)
    render(<MixerPanel />)
    await pump()
    const id = AUDIO_ID()
    expect(screen.getByTestId(`mixer-meter-value-${id}`).textContent).not.toBe('-inf dBFS')
    expect(screen.getByTestId('mixer-master-meter-value').textContent).not.toBe('-inf dBFS')

    const withoutAudio = {
      ...doc,
      project: {
        ...doc.project,
        tracks: doc.project.tracks.filter((track) => track.kind !== 'audio'),
      },
    }
    // A removed lane must not leave a decayed peak that the same id resurrects.
    liveLevels.tracks[id] = { left: 0, right: 0 }
    useEditorStore.setState({ doc: withoutAudio })
    await pump()
    expect(screen.getByTestId('mixer-empty')).toBeInTheDocument()

    useEditorStore.setState({ doc })
    await pump()
    await pump()
    expect(screen.getByTestId(`mixer-meter-value-${id}`).textContent).toBe('L -inf\nR -inf')
  })
})
