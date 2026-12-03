// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

import { useCaptionGeneration } from '@/hooks/editor/useCaptionGeneration'
import { createClip, createDoc, createTrack, docDuration } from '@/lib/editor/factories'
import { useEditorStore } from '@/lib/editor/store'
import type { Doc } from '@/lib/editor/types'

vi.mock('@/lib/editor/export/mp4', () => ({
  renderAudioMix: vi.fn(),
}))

vi.mock('@/lib/editor/media/caption-cache', () => ({
  hasCaptionEngineCache: vi.fn(),
  removeCaptionEngineCache: vi.fn(),
}))

import { renderAudioMix } from '@/lib/editor/export/mp4'
import { hasCaptionEngineCache, removeCaptionEngineCache } from '@/lib/editor/media/caption-cache'

const renderAudioMixMock = vi.mocked(renderAudioMix)
const hasCacheMock = vi.mocked(hasCaptionEngineCache)
const removeCacheMock = vi.mocked(removeCaptionEngineCache)

function fakeMix(channels = 2, length = 16_000): AudioBuffer {
  const data = Array.from({ length: channels }, (_, channel) =>
    Float32Array.from({ length }, () => (channel === 0 ? 1 : 0)),
  )
  return {
    length,
    numberOfChannels: channels,
    getChannelData: (channel: number) => data[channel]!,
  } as unknown as AudioBuffer
}

function captionDoc(duration = 5, id?: string): Doc {
  const doc = createDoc()
  if (id) doc.project.id = id
  doc.project.tracks[0]!.clips.push(createClip({ id: 'video-clip', start: 0, duration }))
  return doc
}

function compoundDoc(): Doc {
  const doc = captionDoc(5)
  doc.project.sequences = [{ id: 'seq_inner', name: 'Inner', tracks: [createTrack('video')] }]
  doc.project.tracks[0]!.clips = [
    createClip({ id: 'compound', sequenceId: 'seq_inner', start: 0, duration: 5 }),
  ]
  return doc
}

class FakeWorker {
  static instances: FakeWorker[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onmessageerror: (() => void) | null = null
  terminated = false
  posted: {
    message: Record<string, unknown>
    transferred: number
    audioLength: number
    firstSample: number | undefined
  }[] = []

  constructor(
    public url: URL,
    public options?: WorkerOptions,
  ) {
    FakeWorker.instances.push(this)
  }

  postMessage(message: Record<string, unknown>, transfer?: Transferable[]): void {
    const audio = message.audio as Float32Array | undefined
    this.posted.push({
      message,
      transferred: transfer?.length ?? 0,
      audioLength: audio?.length ?? 0,
      firstSample: audio?.[0],
    })
  }

  terminate(): void {
    this.terminated = true
  }

  emit(data: unknown): void {
    this.onmessage?.({ data })
  }
}

const flush = async () => {
  for (let index = 0; index < 10; index++) await Promise.resolve()
}

beforeEach(() => {
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useEditorStore.getState().replaceDoc(captionDoc())
  FakeWorker.instances = []
  renderAudioMixMock.mockReset()
  renderAudioMixMock.mockResolvedValue(fakeMix())
  hasCacheMock.mockReset()
  hasCacheMock.mockResolvedValue(false)
  removeCacheMock.mockReset()
  removeCacheMock.mockResolvedValue(true)
  vi.stubGlobal('Worker', FakeWorker)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useCaptionGeneration', () => {
  it('mixes 16 kHz mono, sends it, applies one batch, and one undo removes it', async () => {
    hasCacheMock.mockResolvedValue(true)
    const before = useEditorStore.getState().past.length
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.open())
    act(() => result.current.generate())

    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    expect(renderAudioMixMock).toHaveBeenCalledWith(expect.anything(), 5, {
      sampleRate: 16_000,
      numberOfChannels: 1,
    })
    const worker = FakeWorker.instances[0]!
    expect(worker.posted[0]).toMatchObject({
      transferred: 1,
      audioLength: 16_000,
      firstSample: 0.5,
    })
    expect(worker.posted[0]!.message).toMatchObject({
      type: 'transcribe',
      sampleRate: 16_000,
      language: 'english',
      modelId: 'onnx-community/whisper-base_timestamped',
    })

    act(() => worker.emit({ type: 'progress', phase: 'download', loaded: 10, total: 100 }))
    expect(result.current.state.phase).toBe('downloading')
    expect(result.current.state.progress).toEqual({ loaded: 10, total: 100 })

    act(() => worker.emit({ type: 'progress', phase: 'warmup' }))
    expect(result.current.state.phase).toBe('transcribing')

    act(() =>
      worker.emit({
        type: 'result',
        result: { chunks: [{ text: ' hello', timestamp: [0.25, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('done'))
    expect(result.current.state.cueCount).toBe(1)
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))
    expect(worker.terminated).toBe(true)

    const document = useEditorStore.getState().doc
    const captions = document.project.tracks.find((track) => track.kind === 'text')
    expect(captions?.clips).toHaveLength(1)
    expect(captions?.clips[0]?.text).toBe('hello')
    expect(useEditorStore.getState().past.length).toBe(before + 1)

    act(() => useEditorStore.getState().undo())
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
  })

  it('prepares the speech-to-text file without running inference and marks the engine ready', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.open())
    act(() => result.current.prepare())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    const worker = FakeWorker.instances[0]!
    expect(worker.posted[0]!.message).toMatchObject({
      type: 'prepare',
      modelId: 'onnx-community/whisper-base_timestamped',
    })

    act(() => worker.emit({ type: 'progress', phase: 'download', loaded: 10, total: 100 }))
    expect(result.current.state.phase).toBe('downloading')
    expect(result.current.state.progress).toEqual({ loaded: 10, total: 100 })

    act(() => worker.emit({ type: 'ready' }))
    expect(result.current.state.phase).toBe('setup')
    expect(result.current.state.engineReady).toBe(true)
    expect(result.current.state.engineChecked).toBe(true)
    expect(worker.terminated).toBe(true)
    expect(renderAudioMixMock).not.toHaveBeenCalled()
  })

  it('removes the cached files and returns to the setup state', async () => {
    hasCacheMock.mockResolvedValue(true)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))

    removeCacheMock.mockResolvedValue(true)
    let removed = false
    await act(async () => {
      removed = await result.current.removeEngine()
    })
    expect(removed).toBe(true)
    expect(result.current.state.engineReady).toBe(false)
    expect(result.current.state.engineChecked).toBe(true)
    expect(result.current.state.phase).toBe('idle')
  })

  it('keeps the ready state when the browser refuses to remove the cache', async () => {
    hasCacheMock.mockResolvedValue(true)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))

    removeCacheMock.mockResolvedValue(false)
    let removed = true
    await act(async () => {
      removed = await result.current.removeEngine()
    })
    expect(removed).toBe(false)
    expect(result.current.state.engineReady).toBe(true)
  })

  it('drops readiness when a partial removal leaves the model cache missing', async () => {
    hasCacheMock.mockResolvedValueOnce(true).mockResolvedValue(false)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))

    removeCacheMock.mockResolvedValue(false)
    let removed = true
    await act(async () => {
      removed = await result.current.removeEngine()
    })
    expect(removed).toBe(false)
    await waitFor(() => expect(result.current.state.engineReady).toBe(false))
    expect(result.current.state.engineChecked).toBe(true)
  })

  it('ignores a stale cache check that resolves during a partial removal', async () => {
    hasCacheMock.mockResolvedValueOnce(true).mockResolvedValue(false)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))

    let resolveRemoval!: (removed: boolean) => void
    removeCacheMock.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveRemoval = resolve
      }),
    )
    let removal!: Promise<boolean>
    act(() => {
      removal = result.current.removeEngine()
    })

    let resolveCheck!: (ready: boolean) => void
    hasCacheMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveCheck = resolve
      }),
    )
    act(() => result.current.checkEngine())

    await act(async () => {
      resolveRemoval(false)
      await removal
    })
    expect(result.current.state.engineReady).toBe(false)

    await act(async () => {
      resolveCheck(true)
      await flush()
    })
    expect(result.current.state.engineReady).toBe(false)
  })

  it('does not reset a newer generation when removal finishes', async () => {
    hasCacheMock.mockResolvedValue(true)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))
    act(() => result.current.open())

    let resolveRemoval!: (value: boolean) => void
    removeCacheMock.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveRemoval = resolve
      }),
    )
    let removal!: Promise<boolean>
    act(() => {
      removal = result.current.removeEngine()
    })

    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    expect(result.current.state.phase).toBe('preparing')

    await act(async () => {
      resolveRemoval(true)
      await removal
    })
    expect(result.current.state.phase).toBe('preparing')
    expect(result.current.state.engineReady).toBe(true)
  })

  it('re-checks the browser cache when asked', async () => {
    hasCacheMock.mockResolvedValue(true)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))

    hasCacheMock.mockResolvedValue(false)
    act(() => result.current.checkEngine())
    await waitFor(() => expect(result.current.state.engineReady).toBe(false))
    expect(result.current.state.engineChecked).toBe(true)
  })

  it('ignores a cache check that resolves after removal', async () => {
    hasCacheMock.mockResolvedValueOnce(true)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))
    act(() => result.current.open())

    let resolveCheck!: (ready: boolean) => void
    hasCacheMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveCheck = resolve
      }),
    )
    act(() => result.current.checkEngine())

    removeCacheMock.mockResolvedValue(true)
    await act(async () => {
      await result.current.removeEngine()
    })
    expect(result.current.state.engineReady).toBe(false)

    await act(async () => {
      resolveCheck(true)
      await flush()
    })
    expect(result.current.state.engineReady).toBe(false)
  })

  it('keeps the language chosen while removal is pending', async () => {
    hasCacheMock.mockResolvedValueOnce(true)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))
    act(() => result.current.open())

    let resolveRemoval!: (removed: boolean) => void
    removeCacheMock.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveRemoval = resolve
      }),
    )
    let removal!: Promise<boolean>
    act(() => {
      removal = result.current.removeEngine()
    })
    act(() => result.current.setLanguage('french'))

    await act(async () => {
      resolveRemoval(true)
      await removal
    })
    expect(result.current.state.language).toBe('french')
  })

  it('ignores a cache check that resolves after setup becomes ready', async () => {
    hasCacheMock.mockResolvedValueOnce(true)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))
    act(() => result.current.open())

    let resolveCheck!: (ready: boolean) => void
    hasCacheMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveCheck = resolve
      }),
    )
    act(() => result.current.checkEngine())

    act(() => result.current.prepare())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() => FakeWorker.instances[0]!.emit({ type: 'ready' }))
    expect(result.current.state.engineReady).toBe(true)

    await act(async () => {
      resolveCheck(false)
      await flush()
    })
    expect(result.current.state.engineReady).toBe(true)
  })

  it('cancels before the dynamic import resolves without mixing or creating a worker', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => {
      result.current.generate()
      result.current.cancel()
    })
    await act(async () => {
      await flush()
    })
    expect(renderAudioMixMock).not.toHaveBeenCalled()
    expect(FakeWorker.instances).toHaveLength(0)
    expect(result.current.state.phase).toBe('cancelled')
  })

  it('cancels during the mix, discards the resolved buffer, and never creates a worker', async () => {
    let resolveMix!: (value: AudioBuffer) => void
    renderAudioMixMock.mockReturnValue(
      new Promise<AudioBuffer | null>((resolve) => {
        resolveMix = resolve
      }),
    )
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(renderAudioMixMock).toHaveBeenCalled())
    act(() => result.current.cancel())
    await act(async () => {
      resolveMix(fakeMix())
      await flush()
    })
    expect(FakeWorker.instances).toHaveLength(0)
    expect(result.current.state.phase).toBe('cancelled')
  })

  it('ignores a result from a superseded worker after a new run starts', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    const stale = FakeWorker.instances[0]!
    act(() => result.current.cancel())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(2))

    act(() =>
      stale.emit({
        type: 'result',
        result: { chunks: [{ text: ' stale', timestamp: [0, 1] }] },
      }),
    )
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
    expect(result.current.state.phase).not.toBe('done')

    act(() =>
      FakeWorker.instances[1]!.emit({
        type: 'result',
        result: { chunks: [{ text: ' fresh', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('done'))
    const captions = useEditorStore
      .getState()
      .doc.project.tracks.find((track) => track.kind === 'text')
    expect(captions?.clips[0]?.text).toBe('fresh')
  })

  it('drops a result from a replaced project and writes nothing', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() => useEditorStore.getState().replaceDoc(captionDoc(5)))
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: ' hello', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('stale')
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
  })

  it('drops a result after a same-ID project replacement', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    const sameId = captionDoc(5, useEditorStore.getState().doc.project.id)
    act(() => useEditorStore.getState().replaceDoc(sameId))
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: ' hello', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('stale')
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
  })

  it('aborts when a compound sequence is opened mid-run', async () => {
    useEditorStore.getState().replaceDoc(compoundDoc())
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() => useEditorStore.getState().setActiveSequencePath(['seq_inner']))
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: ' hello', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('stale')
  })

  it('drops a result that no longer fits a shortened timeline', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    const epoch = useEditorStore.getState().projectEpoch
    let applied = false
    act(() => {
      applied = useEditorStore.getState().apply({
        type: 'trimClip',
        clipId: 'video-clip',
        start: 0,
        inPoint: 0,
        duration: 1,
        edge: 'tail',
      })
    })
    expect(applied).toBe(true)
    expect(useEditorStore.getState().projectEpoch).toBe(epoch)
    expect(docDuration(useEditorStore.getState().doc)).toBe(1)
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: ' hello', timestamp: [0, 4.5] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('stale')
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
  })

  it('drops a result after an audio edit that leaves the duration unchanged', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    let applied = false
    act(() => {
      applied = useEditorStore.getState().apply({
        type: 'setClipMuted',
        clipId: 'video-clip',
        muted: true,
      })
    })
    expect(applied).toBe(true)
    expect(docDuration(useEditorStore.getState().doc)).toBe(5)
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: ' hello', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('stale')
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
  })

  it('drops an empty result after an audio edit instead of reporting no speech', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() => {
      useEditorStore.getState().apply({
        type: 'setClipMuted',
        clipId: 'video-clip',
        muted: true,
      })
    })
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: '[BLANK_AUDIO]', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('stale')
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
  })

  it('shows the no-speech state without applying anything', async () => {
    hasCacheMock.mockResolvedValue(true)
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: '[BLANK_AUDIO]', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('no-speech'))
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(false)
  })

  it('keeps completed transcripts when the cache check fails', async () => {
    hasCacheMock.mockResolvedValueOnce(true).mockResolvedValue(false)
    const { result } = renderHook(() => useCaptionGeneration())
    await waitFor(() => expect(result.current.state.engineReady).toBe(true))
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() =>
      FakeWorker.instances[0]!.emit({
        type: 'result',
        result: { chunks: [{ text: ' hello', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('done'))
    await waitFor(() => expect(result.current.state.engineReady).toBe(false))
    expect(result.current.state.engineChecked).toBe(true)
    expect(
      useEditorStore.getState().doc.project.tracks.some((track) => track.kind === 'text'),
    ).toBe(true)

    const callsAfterDone = hasCacheMock.mock.calls.length
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(2))
    act(() =>
      FakeWorker.instances[1]!.emit({
        type: 'result',
        result: { chunks: [{ text: '[BLANK_AUDIO]', timestamp: [0, 1] }] },
      }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('no-speech'))
    await waitFor(() => expect(hasCacheMock.mock.calls.length).toBe(callsAfterDone + 1))
    expect(result.current.state.engineReady).toBe(false)
  })

  it('refuses an over-30-minute sequence before rendering the mix', async () => {
    useEditorStore.getState().replaceDoc(captionDoc(30 * 60 + 1))
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await act(async () => {
      await flush()
    })
    expect(renderAudioMixMock).not.toHaveBeenCalled()
    expect(result.current.state.error?.code).toBe('too-long')
  })

  it('refuses setup on an over-30-minute sequence before creating a worker', async () => {
    useEditorStore.getState().replaceDoc(captionDoc(30 * 60 + 1))
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.prepare())
    await act(async () => {
      await flush()
    })
    expect(FakeWorker.instances).toHaveLength(0)
    expect(result.current.state.error?.code).toBe('too-long')
  })

  it('refuses a browser without WebAssembly or Worker before the mix', async () => {
    const original = globalThis.WebAssembly
    vi.stubGlobal('WebAssembly', undefined)
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await act(async () => {
      await flush()
    })
    expect(renderAudioMixMock).not.toHaveBeenCalled()
    expect(result.current.state.error?.code).toBe('unsupported')
    vi.stubGlobal('WebAssembly', original)
  })

  it('refuses an invalid language before the worker', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.setLanguage('fr'))
    act(() => result.current.generate())
    await act(async () => {
      await flush()
    })
    expect(renderAudioMixMock).not.toHaveBeenCalled()
    expect(FakeWorker.instances).toHaveLength(0)
    expect(result.current.state.error?.code).toBe('invalid-language')
  })

  it('uses the language chosen in the same tick as generation', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => {
      result.current.setLanguage('french')
      result.current.generate()
    })
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    expect(FakeWorker.instances[0]!.posted[0]!.message).toMatchObject({
      type: 'transcribe',
      language: 'french',
    })
  })

  it('reports no audible audio when the mix is null', async () => {
    renderAudioMixMock.mockResolvedValue(null)
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('no-audio')
    expect(FakeWorker.instances).toHaveLength(0)
  })

  it('maps every worker error code and terminates the worker', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    for (const code of ['model', 'runtime', 'empty', 'unsupported', 'invalid-language'] as const) {
      act(() => result.current.generate())
      const expected = FakeWorker.instances.length
      await waitFor(() => expect(FakeWorker.instances).toHaveLength(expected + 1))
      const worker = FakeWorker.instances[expected]!
      act(() => worker.emit({ type: 'error', code, message: 'raw detail' }))
      await waitFor(() => expect(result.current.state.phase).toBe('error'))
      expect(result.current.state.error?.code).toBe(code)
      expect(worker.terminated).toBe(true)
    }
  })

  it('retries a failed setup as setup, not as a transcription', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.open())
    act(() => result.current.prepare())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() =>
      FakeWorker.instances[0]!.emit({ type: 'error', code: 'model', message: 'raw detail' }),
    )
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(renderAudioMixMock).not.toHaveBeenCalled()

    act(() => result.current.retry())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(2))
    expect(FakeWorker.instances[1]!.posted[0]!.message).toMatchObject({ type: 'prepare' })
    expect(renderAudioMixMock).not.toHaveBeenCalled()
  })

  it('retries a failed setup validation as setup', async () => {
    useEditorStore.getState().replaceDoc(captionDoc(30 * 60 + 1))
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.open())
    act(() => result.current.prepare())
    expect(result.current.state.error?.code).toBe('too-long')

    act(() => useEditorStore.getState().replaceDoc(captionDoc(5)))
    act(() => result.current.retry())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    expect(FakeWorker.instances[0]!.posted[0]!.message).toMatchObject({ type: 'prepare' })
    expect(renderAudioMixMock).not.toHaveBeenCalled()
  })

  it('retries a failed generation validation as generation', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.open())
    act(() => result.current.prepare())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    act(() => FakeWorker.instances[0]!.emit({ type: 'ready' }))

    act(() => result.current.setLanguage('auto'))
    act(() => result.current.generate())
    expect(result.current.state.error?.code).toBe('invalid-language')

    act(() => result.current.setLanguage('english'))
    act(() => result.current.retry())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(2))
    expect(FakeWorker.instances[1]!.posted[0]!.message).toMatchObject({ type: 'transcribe' })
  })

  it('moves an unexpected apply failure to error before rethrowing', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    const apply = vi.spyOn(useEditorStore.getState(), 'apply').mockImplementation(() => {
      throw new Error('boom')
    })
    try {
      let error: unknown
      act(() => {
        try {
          FakeWorker.instances[0]!.emit({
            type: 'result',
            result: { chunks: [{ text: ' hello', timestamp: [0, 1] }] },
          })
        } catch (caught) {
          error = caught
        }
      })
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('boom')
      expect(result.current.state.phase).toBe('error')
      expect(result.current.state.error?.code).toBe('apply')
    } finally {
      apply.mockRestore()
    }
  })

  it('reports a worker that cannot be constructed instead of staying in preparation', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('worker blocked')
        }
      },
    )
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('runtime')
  })

  it('treats a worker error event as a runtime failure and terminates it', async () => {
    const { result } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    const worker = FakeWorker.instances[0]!
    act(() => worker.onerror?.())
    await waitFor(() => expect(result.current.state.phase).toBe('error'))
    expect(result.current.state.error?.code).toBe('runtime')
    expect(worker.terminated).toBe(true)
  })

  it('terminates the worker on unmount', async () => {
    const { result, unmount } = renderHook(() => useCaptionGeneration())
    act(() => result.current.generate())
    await waitFor(() => expect(FakeWorker.instances).toHaveLength(1))
    unmount()
    expect(FakeWorker.instances[0]!.terminated).toBe(true)
  })
})
