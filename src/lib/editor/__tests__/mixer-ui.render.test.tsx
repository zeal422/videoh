// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MixerPanel } from '@/components/editor/MixerPanel'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'
import { createDoc } from '../factories'
import { playbackRef, type PlaybackController } from '../playback/engine-ref'
import type { MixerLevels } from '../playback/core'
import { useEditorStore } from '../store'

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
