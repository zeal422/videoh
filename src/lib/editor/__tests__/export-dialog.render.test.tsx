// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { ExportDialog } from '@/components/editor/ExportDialog'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'
import { useEditorStore } from '../store'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'

const mocks = vi.hoisted(() => ({
  exportTimeline: vi.fn(),
  downloadBlob: vi.fn(),
  codecs: { aac: false, mp3: false },
  audioSupported: true,
  offlineAll: false,
  offlineAudio: [] as string[],
  offlineRanges: [] as Array<{ kind: 'all' | 'audio'; start?: number; end?: number }>,
  audible: true,
}))

vi.mock('../export/mp4', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../export/mp4')>()
  return {
    ...actual,
    webCodecsSupported: () => true,
    audioCodecSupported: () => mocks.audioSupported,
    probeExportCodecs: async () => mocks.codecs,
    hasAudibleMix: () => mocks.audible,
    exportTimeline: mocks.exportTimeline,
    downloadBlob: mocks.downloadBlob,
  }
})

vi.mock('../offline', () => ({
  hasOfflineMedia: (_doc: unknown, range?: { start: number; end: number }) => {
    mocks.offlineRanges.push({ kind: 'all', start: range?.start, end: range?.end })
    return mocks.offlineAll
  },
  offlineAudibleMedia: (_doc: unknown, range?: { start: number; end: number }) => {
    mocks.offlineRanges.push({ kind: 'audio', start: range?.start, end: range?.end })
    return mocks.offlineAudio
  },
}))

function doc() {
  const asset = createMediaAsset({
    id: 'ma',
    kind: 'audio',
    name: 'voice.wav',
    duration: 4,
    url: 'blob:x',
  })
  const clip = createClip({ id: 'ca', mediaId: 'ma', audioOnly: true, start: 0, duration: 4 })
  const next = createDoc()
  next.project.tracks = [createTrack('audio', 1, { clips: [clip] })]
  next.media = [asset]
  return next
}

let h: MockHarness

beforeEach(() => {
  h = installBrowserMocks()
  // Radix Select queries pointer capture and scrollIntoView; jsdom has neither.
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => undefined
  Element.prototype.releasePointerCapture = () => undefined
  Element.prototype.scrollIntoView = () => undefined
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }))
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:result'),
  })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  useEditorStore.setState({ doc: doc(), phase: 'idle' } as never)
  mocks.codecs = { aac: false, mp3: false }
  mocks.audioSupported = true
  mocks.offlineAll = false
  mocks.offlineAudio = []
  mocks.offlineRanges = []
  mocks.audible = true
  mocks.exportTimeline.mockReset()
  mocks.downloadBlob.mockReset()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  h.uninstall()
})

async function openFormatMenu() {
  const user = userEvent.setup()
  await user.click(screen.getByLabelText('Export format'))
  return user
}

describe('export dialog containers (0.21.0)', () => {
  it('offers every container and disables MP3 and M4A without their encoders', async () => {
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    expect(screen.getByRole('option', { name: 'MP4 video' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('option', { name: 'MOV video' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('option', { name: 'MKV video' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('option', { name: 'WAV audio' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'MP3 audio' })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )
    expect(screen.getByRole('option', { name: 'M4A audio' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.keyboard('{Escape}')
  })

  it('enables MP3 and M4A when both encoder probes pass', async () => {
    mocks.codecs = { aac: true, mp3: true }
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'MP3 audio' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )
    expect(screen.getByRole('option', { name: 'M4A audio' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.keyboard('{Escape}')
  })

  it('shows the MOV audio compatibility note when MOV is selected', async () => {
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'MOV video' }))
    expect(
      screen.getByText(/strict QuickTime players may not read the Opus fallback/),
    ).toBeInTheDocument()
  })

  it('keeps WAV enabled without AudioEncoder while disabling MP3 and M4A', async () => {
    mocks.audioSupported = false
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    expect(screen.getByRole('option', { name: 'WAV audio' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'MP3 audio' })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )
    expect(screen.getByRole('option', { name: 'M4A audio' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.keyboard('{Escape}')
  })
})

describe('export dialog offline gate (0.21.0)', () => {
  it('allows WAV when only non-audio media is offline', async () => {
    mocks.offlineAll = true
    mocks.offlineAudio = []
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'WAV audio' }))
    expect(screen.getByRole('button', { name: 'Start export' })).not.toBeDisabled()
    expect(screen.queryByTestId('export-offline-warning')).not.toBeInTheDocument()
  })

  it('blocks WAV and names the offline audio file', async () => {
    mocks.offlineAudio = ['missing.mp3']
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'WAV audio' }))
    expect(screen.getByRole('button', { name: 'Start export' })).toBeDisabled()
    expect(screen.getByTestId('export-offline-warning')).toHaveTextContent('missing.mp3')
  })

  it('keeps the document-wide offline check for video export', () => {
    mocks.offlineAll = true
    mocks.offlineAudio = []
    render(<ExportDialog open onOpenChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Start export' })).toBeDisabled()
    expect(screen.getByTestId('export-offline-warning')).toBeInTheDocument()
  })
})

describe('export dialog no-audio copy', () => {
  it('names the selected range when it has no audible audio', async () => {
    const ranged = doc()
    ranged.project.sequenceIn = 0.5
    ranged.project.sequenceOut = 1.5
    useEditorStore.setState({ doc: ranged })
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'WAV audio' }))

    // Flip the mix to silent without changing the selected audio container.
    mocks.audible = false
    act(() => useEditorStore.setState({ doc: { ...ranged } }))
    expect(screen.getByTestId('export-container-unsupported')).toHaveTextContent(
      'The selected range (0:00.5 to 0:01.5) has no audible audio. Move the marks or clear them to export the full timeline.',
    )
  })

  it('keeps the timeline copy when the full sequence has no audible audio', async () => {
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'WAV audio' }))

    mocks.audible = false
    act(() => useEditorStore.setState({ doc: doc() }))
    expect(screen.getByTestId('export-container-unsupported')).toHaveTextContent(
      'The timeline has no audible audio. Add audio or export a video.',
    )
  })
})

describe('export dialog validation and start (0.21.0)', () => {
  it('requires both output dimensions and a positive bitrate', async () => {
    render(<ExportDialog open onOpenChange={() => {}} />)
    const start = screen.getByRole('button', { name: 'Start export' })
    expect(start).not.toBeDisabled()

    fireEvent.change(screen.getByLabelText('Output width (px)'), { target: { value: '1280' } })
    expect(screen.getByTestId('export-size-error')).toBeInTheDocument()
    expect(start).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Output height (px)'), { target: { value: '720' } })
    expect(screen.queryByTestId('export-size-error')).not.toBeInTheDocument()
    expect(start).not.toBeDisabled()

    fireEvent.change(screen.getByLabelText('Video bitrate (Mbps, optional)'), {
      target: { value: '-1' },
    })
    expect(screen.getByTestId('export-bitrate-error')).toBeInTheDocument()
    expect(start).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Video bitrate (Mbps, optional)'), {
      target: { value: '8' },
    })
    expect(screen.queryByTestId('export-bitrate-error')).not.toBeInTheDocument()
    expect(start).not.toBeDisabled()
  })

  it('passes the container, size and bitrate to the exporter', async () => {
    mocks.exportTimeline.mockResolvedValue({
      kind: 'blob',
      blob: new Blob(['x'], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      duration: 4,
    })
    render(<ExportDialog open onOpenChange={() => {}} />)
    fireEvent.change(screen.getByLabelText('Output width (px)'), { target: { value: '1280' } })
    fireEvent.change(screen.getByLabelText('Output height (px)'), { target: { value: '720' } })
    fireEvent.change(screen.getByLabelText('Video bitrate (Mbps, optional)'), {
      target: { value: '8' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(mocks.exportTimeline).toHaveBeenCalledTimes(1))
    const [, options] = mocks.exportTimeline.mock.calls[0] as [unknown, Record<string, unknown>]
    expect(options).toMatchObject({
      container: 'mp4',
      width: 1280,
      height: 720,
      videoBitrate: 8_000_000,
      quality: 'medium',
    })
    expect(await screen.findByTestId('export-result-video')).toBeInTheDocument()
  })

  it('renders an audio player for an audio-only result', async () => {
    mocks.exportTimeline.mockResolvedValue({
      kind: 'blob',
      blob: new Blob(['x'], { type: 'audio/wav' }),
      mimeType: 'audio/wav',
      duration: 4,
    })
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'WAV audio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(mocks.exportTimeline).toHaveBeenCalledTimes(1))
    const [, options] = mocks.exportTimeline.mock.calls[0] as [unknown, Record<string, unknown>]
    expect(options.container).toBe('wav')
    expect(options.width).toBeUndefined()
    expect(options.height).toBeUndefined()
    expect(await screen.findByTestId('export-result-audio')).toBeInTheDocument()
  })

  it('keeps the invoked container when the format changes while createWritable is pending', async () => {
    let resolveWritable!: (sink: {
      write: () => Promise<void>
      close: () => Promise<void>
      abort: () => Promise<void>
    }) => void
    const writable = new Promise<{
      write: () => Promise<void>
      close: () => Promise<void>
      abort: () => Promise<void>
    }>((resolve) => {
      resolveWritable = resolve
    })
    const picker = vi.fn(async () => ({
      name: 'movie.mp4',
      createWritable: () => writable,
    }))
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: picker,
    })
    mocks.exportTimeline.mockResolvedValue({
      kind: 'blob',
      blob: new Blob(['x'], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      duration: 4,
    })
    render(<ExportDialog open onOpenChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Export to file/ }))
    await waitFor(() => expect(picker).toHaveBeenCalled())

    // The dialog stays in setup while createWritable() is pending, so the
    // format selector is still live. Switching it must not rewrite the result.
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'WAV audio' }))
    resolveWritable({ write: async () => {}, close: async () => {}, abort: async () => {} })

    await waitFor(() => expect(mocks.exportTimeline).toHaveBeenCalledTimes(1))
    const [, options] = mocks.exportTimeline.mock.calls[0] as [unknown, Record<string, unknown>]
    expect(options.container).toBe('mp4')
    expect(await screen.findByTestId('export-result-video')).toBeInTheDocument()
    expect(screen.queryByTestId('export-result-audio')).not.toBeInTheDocument()
    expect(screen.getByText(/· MP4$/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Download/ }))
    expect(mocks.downloadBlob).toHaveBeenCalledWith(
      expect.any(Blob),
      expect.stringMatching(/\.mp4$/),
    )
  })

  it('does not report a result when cancellation lands as the export resolves', async () => {
    mocks.exportTimeline.mockImplementation(
      async (_doc: unknown, _options: unknown, handle: { cancelled: boolean }) => {
        handle.cancelled = true
        return {
          kind: 'blob' as const,
          blob: new Blob(['x'], { type: 'video/mp4' }),
          mimeType: 'video/mp4',
          duration: 4,
        }
      },
    )
    render(<ExportDialog open onOpenChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(mocks.exportTimeline).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('export-result-video')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start export' })).toBeInTheDocument()
  })
})

describe('export project guard (0.25.0)', () => {
  it('cancels the export when the live project changes mid-export', async () => {
    let resolveExport!: (result: {
      kind: 'blob'
      blob: Blob
      mimeType: string
      duration: number
    }) => void
    const pending = new Promise<{
      kind: 'blob'
      blob: Blob
      mimeType: string
      duration: number
    }>((resolve) => {
      resolveExport = resolve
    })
    // Mirror the real engine contract: it polls the handle and throws once
    // the export is no longer wanted.
    mocks.exportTimeline.mockImplementation(
      (_doc: unknown, _options: unknown, handle: { cancelled: boolean }) =>
        pending.then((result) => {
          if (handle.cancelled) throw new Error('Export cancelled')
          return result
        }),
    )
    render(<ExportDialog open onOpenChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(mocks.exportTimeline).toHaveBeenCalledTimes(1))
    const handle = mocks.exportTimeline.mock.calls[0][2] as { cancelled: boolean }
    expect(handle.cancelled).toBe(false)

    // A same-project edit must not disturb the running export.
    useEditorStore.setState((state) => ({ doc: { ...state.doc } }))
    expect(handle.cancelled).toBe(false)

    // A keyboard undo that crosses projects swaps the live doc (and, via the
    // shell subscription, the font registry) while the export is in flight.
    const other = doc()
    expect(other.project.id).not.toBe(useEditorStore.getState().doc.project.id)
    useEditorStore.setState({ doc: other } as never)
    expect(handle.cancelled).toBe(true)

    resolveExport({
      kind: 'blob',
      blob: new Blob(['x'], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      duration: 4,
    })
    // The cancellation surfaces as a return to setup, not a result or error.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start export' })).toBeInTheDocument(),
    )
    expect(screen.queryByTestId('export-result-video')).not.toBeInTheDocument()
  })

  it('cancels the export when the same project is reinstalled mid-export', async () => {
    let resolveExport!: (result: {
      kind: 'blob'
      blob: Blob
      mimeType: string
      duration: number
    }) => void
    const pending = new Promise<{
      kind: 'blob'
      blob: Blob
      mimeType: string
      duration: number
    }>((resolve) => {
      resolveExport = resolve
    })
    mocks.exportTimeline.mockImplementation(
      (_doc: unknown, _options: unknown, handle: { cancelled: boolean }) =>
        pending.then((result) => {
          if (handle.cancelled) throw new Error('Export cancelled')
          return result
        }),
    )
    render(<ExportDialog open onOpenChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(mocks.exportTimeline).toHaveBeenCalledTimes(1))
    const handle = mocks.exportTimeline.mock.calls[0][2] as { cancelled: boolean }
    const before = useEditorStore.getState().doc
    expect(handle.cancelled).toBe(false)

    // Reinstalling the SAME saved project swaps staged font faces into the
    // registry without changing the id, so only the install generation sees it.
    useEditorStore.getState().replaceDoc(structuredClone(before))
    expect(useEditorStore.getState().doc.project.id).toBe(before.project.id)
    expect(handle.cancelled).toBe(true)

    resolveExport({
      kind: 'blob',
      blob: new Blob(['x'], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      duration: 4,
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start export' })).toBeInTheDocument(),
    )
  })

  it('a cancelled export cannot clear a newer export view or handle', async () => {
    const pending: Array<{
      handle: { cancelled: boolean }
      resolve: (result: { kind: 'blob'; blob: Blob; mimeType: string; duration: number }) => void
    }> = []
    mocks.exportTimeline.mockImplementation(
      (_doc: unknown, _options: unknown, handle: { cancelled: boolean }) =>
        new Promise((resolve) => {
          pending.push({ handle, resolve })
        }),
    )
    render(<ExportDialog open onOpenChange={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(pending).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start export' })).toBeInTheDocument(),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(pending).toHaveLength(2))
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()

    // Export A settles after B took over. Its cancellation completion must not
    // return the dialog to setup or clear B's handle.
    await act(async () => {
      pending[0].resolve({
        kind: 'blob',
        blob: new Blob(['a'], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
        duration: 4,
      })
    })
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start export' })).not.toBeInTheDocument()

    // B's Cancel still owns B's handle.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(pending[1].handle.cancelled).toBe(true)

    await act(async () => {
      pending[1].resolve({
        kind: 'blob',
        blob: new Blob(['b'], { type: 'video/mp4' }),
        mimeType: 'video/mp4',
        duration: 4,
      })
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start export' })).toBeInTheDocument(),
    )
  })

  it('does not start a file export when the project changes while createWritable is pending', async () => {
    let resolveWritable!: (sink: {
      write: () => Promise<void>
      close: () => Promise<void>
      abort: () => Promise<void>
    }) => void
    const writable = new Promise<{
      write: () => Promise<void>
      close: () => Promise<void>
      abort: () => Promise<void>
    }>((resolve) => {
      resolveWritable = resolve
    })
    const abort = vi.fn(async () => {})
    const picker = vi.fn(async () => ({
      name: 'movie.mp4',
      createWritable: () => writable,
    }))
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: picker,
    })
    mocks.exportTimeline.mockResolvedValue({
      kind: 'blob',
      blob: new Blob(['x'], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      duration: 4,
    })
    render(<ExportDialog open onOpenChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Export to file/ }))
    await waitFor(() => expect(picker).toHaveBeenCalled())

    // A keyboard undo crosses projects while the writable is pending, before
    // the mid-export switch listener exists. Starting now would load the
    // stale snapshot's fonts into the registry the live project owns.
    const other = doc()
    expect(other.project.id).not.toBe(useEditorStore.getState().doc.project.id)
    useEditorStore.setState({ doc: other } as never)
    resolveWritable({ write: async () => {}, close: async () => {}, abort })

    // Flush start()'s continuations past the writable: unfixed code calls
    // exportTimeline here.
    await act(async () => {
      await writable
    })
    expect(mocks.exportTimeline).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalled()
    // The dialog never left setup: no result, still ready to start.
    expect(screen.getByRole('button', { name: 'Start export' })).toBeInTheDocument()
    expect(screen.queryByTestId('export-result-video')).not.toBeInTheDocument()
  })
})

describe('export dialog range and delivery presets (0.33.0)', () => {
  function videoDoc() {
    const next = createDoc()
    const asset = createMediaAsset({
      id: 'mv',
      kind: 'video',
      name: 'clip.mp4',
      duration: 10,
      width: 1920,
      height: 1080,
      url: 'blob:v',
    })
    next.media = [asset]
    next.project.tracks[0] = createTrack('video', 1, {
      clips: [createClip({ id: 'cv', mediaId: 'mv', start: 0, duration: 10 })],
    })
    return next
  }

  it('shows the full sequence and a ranged summary', () => {
    useEditorStore.setState({ doc: videoDoc() })
    const first = render(<ExportDialog open onOpenChange={() => {}} />)
    expect(screen.getByTestId('export-range-summary')).toHaveTextContent('Full sequence (0:10.0)')
    first.unmount()

    const ranged = videoDoc()
    ranged.project.sequenceIn = 1
    ranged.project.sequenceOut = 3
    useEditorStore.setState({ doc: ranged })
    render(<ExportDialog open onOpenChange={() => {}} />)
    expect(screen.getByTestId('export-range-summary')).toHaveTextContent(
      'Range 0:01.0 to 0:03.0 (0:02.0)',
    )
  })

  it('blocks Start and explains an invalid range', () => {
    const ranged = videoDoc()
    ranged.project.sequenceIn = 5
    ranged.project.sequenceOut = 5
    useEditorStore.setState({ doc: ranged })
    render(<ExportDialog open onOpenChange={() => {}} />)
    expect(screen.getByTestId('export-range-error')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start export' })).toBeDisabled()
  })

  it('fills all four fields from a preset and falls back to Custom on edit', async () => {
    useEditorStore.setState({ doc: videoDoc() })
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = userEvent.setup()
    await user.click(screen.getByTestId('export-delivery-preset'))
    await user.click(screen.getByRole('option', { name: '9:16, 1080 x 1920, 12 Mbps' }))
    expect(screen.getByLabelText('Output width (px)')).toHaveValue(1080)
    expect(screen.getByLabelText('Output height (px)')).toHaveValue(1920)
    expect(screen.getByLabelText('Video bitrate (Mbps, optional)')).toHaveValue(12)
    expect(screen.getByTestId('export-delivery-preset')).toHaveTextContent(
      '9:16, 1080 x 1920, 12 Mbps',
    )

    fireEvent.change(screen.getByLabelText('Output width (px)'), { target: { value: '1280' } })
    expect(screen.getByTestId('export-delivery-preset')).toHaveTextContent('Custom')
  })

  it('checks the offline gate against the selected range', async () => {
    const ranged = videoDoc()
    ranged.project.sequenceIn = 2
    ranged.project.sequenceOut = 4
    useEditorStore.setState({ doc: ranged })
    render(<ExportDialog open onOpenChange={() => {}} />)
    const user = await openFormatMenu()
    await user.click(screen.getByRole('option', { name: 'WAV audio' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Start export' })).not.toBeDisabled(),
    )
    expect(mocks.offlineRanges).toContainEqual({ kind: 'audio', start: 2, end: 4 })
  })

  it('checks the video offline gate against the selected range', () => {
    const ranged = videoDoc()
    ranged.project.sequenceIn = 2
    ranged.project.sequenceOut = 4
    useEditorStore.setState({ doc: ranged })
    render(<ExportDialog open onOpenChange={() => {}} />)
    expect(mocks.offlineRanges).toContainEqual({ kind: 'all', start: 2, end: 4 })
  })

  it('passes the persisted range to the exporter on the doc', async () => {
    const ranged = videoDoc()
    ranged.project.sequenceIn = 1
    ranged.project.sequenceOut = 3
    useEditorStore.setState({ doc: ranged })
    mocks.exportTimeline.mockResolvedValue({
      kind: 'blob',
      blob: new Blob(['x'], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
      duration: 2,
    })
    render(<ExportDialog open onOpenChange={() => {}} />)
    expect(screen.getByTestId('export-size-estimate')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start export' }))
    await waitFor(() => expect(mocks.exportTimeline).toHaveBeenCalledTimes(1))
    const [doc] = mocks.exportTimeline.mock.calls[0] as [
      { project: { sequenceIn?: number; sequenceOut?: number } },
    ]
    expect(doc.project.sequenceIn).toBe(1)
    expect(doc.project.sequenceOut).toBe(3)
  })
})
