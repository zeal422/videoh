// @vitest-environment jsdom
/**
 * Export effect-stack execution against the mocked 2D canvas
 * (export/mp4.ts): consumed crops, blend composites, motion-blur
 * accumulation and matte skip behavior. Needs a document for the export
 * scratch surfaces, so it lives here rather than in offline-plan.test.ts
 * (plain Node, no canvas).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { compositeFrame, exportTimeline } from '../export/mp4'
import { exportFrameCount, planVideoFrame } from '../export/offline'
import {
  FakeAudioBuffer,
  FakeOfflineContext,
  createFake2DContext,
  installBrowserMocks,
  type MockHarness,
} from './mocks/browser-mocks'
import { createClip, createDoc, createMediaAsset, createTextClip, createTrack } from '../factories'
import type { Clip, Doc, MediaAsset } from '../types'

const mediabunnyState = vi.hoisted(() => ({
  inputs: [] as Array<{ disposed: boolean }>,
  mode: 'track' as 'track' | 'none' | 'rejectSecond',
  finalizeCalls: 0,
  cancelCalls: 0,
  startCalls: 0,
  /** When set, every start() waits for it (tests hold the setup await). */
  startGate: null as Promise<void> | null,
  /** Canvas handed to CanvasSource, for delivery-matte assertions. */
  videoCanvas: null as HTMLCanvasElement | null,
  /** Called with the 1-based submission count of every CanvasSource.add. */
  onAdd: null as ((count: number) => void) | null,
  samples: [] as Array<{ closed: boolean; timestamp: number }>,
  /** Every video frame and audio chunk in submission order, output-relative. */
  submissions: [] as Array<
    | { kind: 'video'; time: number; duration: number }
    | {
        kind: 'audio'
        start: number
        end: number
        firstSample: number | null
        lastSample: number | null
      }
  >,
  /** When set, the audio codec probe waits for it. */
  audioGate: null as Promise<boolean> | null,
  audioProbeCalls: 0,
}))

vi.mock('mediabunny', async (importOriginal) => {
  const actual = await importOriginal<typeof import('mediabunny')>()
  class FakeInput {
    disposed = false
    private readonly index: number
    constructor() {
      this.index = mediabunnyState.inputs.length
      mediabunnyState.inputs.push(this)
    }
    getPrimaryVideoTrack() {
      if (mediabunnyState.mode === 'none') return Promise.resolve(undefined)
      if (mediabunnyState.mode === 'rejectSecond' && this.index === 1) {
        return Promise.reject(new Error('probe failed'))
      }
      return Promise.resolve({})
    }
    dispose() {
      this.disposed = true
    }
  }
  class FakeOutput {
    addVideoTrack(): void {}
    addAudioTrack(): void {}
    async start(): Promise<void> {
      mediabunnyState.startCalls += 1
      if (mediabunnyState.startGate) await mediabunnyState.startGate
    }
    async finalize(): Promise<void> {
      mediabunnyState.finalizeCalls += 1
    }
    async cancel(): Promise<void> {
      mediabunnyState.cancelCalls += 1
    }
  }
  class FakeCanvasSource {
    private adds = 0
    constructor(canvas?: unknown) {
      mediabunnyState.videoCanvas = (canvas as HTMLCanvasElement) ?? null
    }
    async add(time = 0, duration = 0): Promise<void> {
      this.adds += 1
      mediabunnyState.submissions.push({ kind: 'video', time, duration })
      mediabunnyState.onAdd?.(this.adds)
    }
    close(): void {}
  }
  class FakeAudioBufferSource {
    private frames = 0
    constructor(_options?: unknown) {}
    async add(buffer: {
      length: number
      sampleRate: number
      getChannelData?: (channel: number) => Float32Array
    }): Promise<void> {
      const start = this.frames / buffer.sampleRate
      this.frames += buffer.length
      const data = buffer.getChannelData?.(0)
      mediabunnyState.submissions.push({
        kind: 'audio',
        start,
        end: this.frames / buffer.sampleRate,
        firstSample: data?.[0] ?? null,
        lastSample: data && data.length > 0 ? data[data.length - 1] : null,
      })
    }
    close(): void {}
  }
  class FakeVideoSampleSink {
    async getSample(time = 0) {
      const sample: {
        timestamp: number
        closed: boolean
        toCanvasImageSource: () => CanvasImageSource
        close: () => void
      } = {
        // Snap like a real decoder: the requested read resolves to the frame
        // that starts at or before it.
        timestamp: Math.floor(time * 30) / 30,
        closed: false,
        toCanvasImageSource: () => document.createElement('canvas') as unknown as CanvasImageSource,
        close: () => {
          sample.closed = true
        },
      }
      mediabunnyState.samples.push(sample)
      return sample
    }
  }
  return {
    ...actual,
    Input: FakeInput,
    Output: FakeOutput,
    CanvasSource: FakeCanvasSource,
    AudioBufferSource: FakeAudioBufferSource,
    VideoSampleSink: FakeVideoSampleSink,
    canEncodeAudio: (
      codec: Parameters<typeof actual.canEncodeAudio>[0],
      options?: Parameters<typeof actual.canEncodeAudio>[1],
    ) => {
      if (mediabunnyState.audioGate) {
        mediabunnyState.audioProbeCalls += 1
        return mediabunnyState.audioGate
      }
      return actual.canEncodeAudio(codec, options)
    },
  }
})

let h: MockHarness

/**
 * Every detached scratch canvas the exporter mints (pools never attach to
 * the document, so the suite tracks creation instead of querying the DOM).
 */
const mintedCanvases: HTMLCanvasElement[] = []
const pristineCreateElement = document.createElement.bind(document)

function trackCanvases(tagName: string, options?: ElementCreationOptions): HTMLElement {
  const el = pristineCreateElement(tagName, options)
  if (tagName === 'canvas' && !mintedCanvases.includes(el as unknown as HTMLCanvasElement)) {
    mintedCanvases.push(el as unknown as HTMLCanvasElement)
  }
  return el
}

beforeEach(() => {
  h = installBrowserMocks()
  document.createElement = trackCanvases as typeof document.createElement
})

afterEach(() => {
  h.uninstall()
  document.createElement = pristineCreateElement
})

/** Clear recorded calls on all minted scratch canvases. */
function resetScratchCalls(): void {
  for (const c of mintedCanvases) {
    const fake = (c as unknown as { __fakeCtx?: { calls: unknown[] } }).__fakeCtx
    if (fake) fake.calls.length = 0
  }
}

type ScratchCall = { op: string; args: unknown[] }

/** Recorded calls per minted scratch canvas. */
function scratchOps(): ScratchCall[][] {
  return mintedCanvases.map(
    (c) => (c as unknown as { __fakeCtx?: { calls: ScratchCall[] } }).__fakeCtx?.calls ?? [],
  )
}

function doc(tracks: { kind: 'video' | 'audio' | 'text'; clips: Clip[] }[]): Doc {
  return {
    project: {
      id: 'p',
      name: 'n',
      width: 1920,
      height: 1080,
      fps: 30,
      tracks: tracks.map((t, i) =>
        createTrack(t.kind, i + 1, { id: `track_${i}`, clips: t.clips }),
      ),
    },
    media: [] as MediaAsset[],
  }
}

const textClip = (over: Partial<Clip> = {}) =>
  createTextClip({ id: 'tx', start: 0, duration: 4, text: 'Hi', ...over })

function composite(d: Doc): { op: string; args: unknown[] }[] {
  const ctx = createFake2DContext()
  compositeFrame(
    ctx as unknown as CanvasRenderingContext2D,
    d,
    planVideoFrame(d, 0),
    new Map(),
    1920,
    1080,
    new Map(),
  )
  return ctx.calls as { op: string; args: unknown[] }[]
}

describe('export effect execution (0.8.6, mocked 2D context)', () => {
  it('skips consumed crops and composites blends with the mode', () => {
    const eaten = textClip({
      id: 'eaten',
      effects: [{ id: 'fx', type: 'crop', left: 50, right: 50 }],
    })
    const dblend = doc([
      { kind: 'text', clips: [textClip({ id: 'blended', blendMode: 'multiply' })] },
    ])
    const calls = composite(dblend)
    expect(
      calls.filter((c) => c.op === 'set:globalCompositeOperation').map((c) => c.args[0]),
    ).toContain('multiply')
    // Text draws offscreen in the effect path: one composite on the canvas.
    expect(calls.filter((c) => c.op === 'drawImage')).toHaveLength(1)

    const deaten = doc([{ kind: 'text', clips: [eaten] }])
    expect(composite(deaten).filter((c) => c.op === 'drawImage')).toHaveLength(0)
  })

  it('accumulates motion blur offscreen into one composite', () => {
    const blurred = textClip({
      id: 'blur',
      effects: [{ id: 'fx', type: 'motionBlur', shutter: 360 }],
    })
    const calls = composite(doc([{ kind: 'text', clips: [blurred] }]))
    // One composite on the export canvas; the 8 samples accumulate on scratch.
    expect(calls.filter((c) => c.op === 'drawImage')).toHaveLength(1)
  })

  it('skips unresolvable mattes without crashing', () => {
    const matted = textClip({
      id: 'mat',
      effects: [{ id: 'fx', type: 'trackMatte', trackId: 'ghost' }],
    })
    const calls = composite(doc([{ kind: 'text', clips: [matted] }]))
    expect(calls.filter((c) => c.op === 'drawImage')).toHaveLength(1)
  })

  it('accumulates blur samples additively at 1/N (exact mean with transparency)', () => {
    const blurred = textClip({
      id: 'blur',
      keyframes: {
        positionX: [
          { time: 0, value: 0, interpolation: 'linear' },
          { time: 4, value: 400, interpolation: 'linear' },
        ],
      },
      effects: [{ id: 'fx', type: 'motionBlur', shutter: 360 }],
    })
    resetScratchCalls()
    // Frame 1: the trailing window samples locals around 1, where the ramp
    // runs (at the helper's frame 0 the window would sit on the flat head).
    const ctx = createFake2DContext()
    const d = doc([{ kind: 'text', clips: [blurred] }])
    compositeFrame(
      ctx as unknown as CanvasRenderingContext2D,
      d,
      planVideoFrame(d, 1),
      new Map(),
      1920,
      1080,
      new Map(),
    )
    // Shutter 360 takes 8 samples: the accumulator must sum them at 1/8
    // under 'lighter', mirroring the preview (source-over would leave
    // transparent samples uncounted while counting their weight).
    const accumSurfaces = scratchOps().filter((calls) => {
      const gcos = calls
        .filter((c) => c.op === 'set:globalCompositeOperation')
        .map((c) => c.args[0])
      const alphas = calls.filter((c) => c.op === 'set:globalAlpha').map((c) => c.args[0])
      return gcos.includes('lighter') && alphas.includes(1 / 8)
    })
    expect(accumSurfaces.length).toBeGreaterThan(0)
  })

  it('a single-sample shutter skips the accumulator entirely', () => {
    const blurred = textClip({
      id: 'blur',
      animStatics: { positionX: 100 },
      effects: [{ id: 'fx', type: 'motionBlur', shutter: 30 }],
    })
    resetScratchCalls()
    const calls = composite(doc([{ kind: 'text', clips: [blurred] }]))
    // One sample at t is identical to no blur: the frame still composites
    // once, but no accumulator surface may run.
    const draws = calls.filter((c) => c.op === 'drawImage')
    expect(draws).toHaveLength(1)
    const gcos = scratchOps()
      .flat()
      .filter((c) => c.op === 'set:globalCompositeOperation')
      .map((c) => c.args[0])
    expect(gcos).not.toContain('lighter')
    // The collapsed image is untransformed, so Motion must still land via
    // the transformed blit (a bare 3-arg draw would silently drop positionX).
    expect(draws[0].args).toEqual([expect.any(HTMLCanvasElement), -960, -540, 1920, 1080])
  })

  it('a static multi-sample window skips the accumulator (static bypass)', () => {
    const still = textClip({
      id: 'still',
      animStatics: { positionX: 100 },
      effects: [{ id: 'fx', type: 'motionBlur', shutter: 360 }],
    })
    resetScratchCalls()
    const calls = composite(doc([{ kind: 'text', clips: [still] }]))
    // Static window: identical to the collapsed path, so the frame still
    // composites once but no accumulator surface may run.
    const draws = calls.filter((c) => c.op === 'drawImage')
    expect(draws).toHaveLength(1)
    const gcos = scratchOps()
      .flat()
      .filter((c) => c.op === 'set:globalCompositeOperation')
      .map((c) => c.args[0])
    expect(gcos).not.toContain('lighter')
    // The bypassed image is untransformed, so Motion must still land via
    // the transformed blit.
    expect(draws[0].args).toEqual([expect.any(HTMLCanvasElement), -960, -540, 1920, 1080])
  })

  it('a static outer level over an animated inner level keeps the flag (raw composite)', () => {
    const mixed = textClip({
      id: 'mixed',
      keyframes: {
        positionX: [
          { time: 0, value: 0, interpolation: 'linear' },
          { time: 4, value: 400, interpolation: 'linear' },
        ],
      },
      effects: [
        { id: 'fx0', type: 'motionBlur', shutter: 90 },
        { id: 'fx1', type: 'motionBlur', shutter: 360 },
      ],
    })
    resetScratchCalls()
    // Frame 1, not the helper's frame 0: the trailing windows sample local
    // times around 1, where the ramp runs. At frame 0 the windows would
    // reach negative locals where the curve constant-extends to 0.
    const ctx = createFake2DContext()
    const d = doc([{ kind: 'text', clips: [mixed] }])
    compositeFrame(
      ctx as unknown as CanvasRenderingContext2D,
      d,
      planVideoFrame(d, 1),
      new Map(),
      1920,
      1080,
      new Map(),
    )
    const calls = ctx.calls as { op: string; args: unknown[] }[]
    // The animated inner level accumulates, so the flag stays true and the
    // frame composites the baked accumulation raw (no Motion blit).
    const draws = calls.filter((c) => c.op === 'drawImage')
    expect(draws).toHaveLength(1)
    const gcos = scratchOps()
      .flat()
      .filter((c) => c.op === 'set:globalCompositeOperation')
      .map((c) => c.args[0])
    expect(gcos).toContain('lighter')
    expect(draws[0].args).toEqual([expect.any(HTMLCanvasElement), 0, 0])
  })

  it('a feathered wipe composites the incoming draw with its blend mode', () => {
    const a = textClip({ id: 'a', duration: 4 })
    a.transitionOut = { type: 'wipe', duration: 1, direction: 'left', edge: 'feathered' }
    const b = textClip({ id: 'b', start: 3, duration: 4, blendMode: 'multiply' })
    const d = doc([{ kind: 'text', clips: [a, b] }])
    const ctx = createFake2DContext()
    compositeFrame(
      ctx as unknown as CanvasRenderingContext2D,
      d,
      planVideoFrame(d, 3.5),
      new Map(),
      1920,
      1080,
      new Map(),
    )
    const calls = ctx.calls as { op: string; args: unknown[] }[]
    let lastGco: unknown = 'source-over'
    const canvasComposites: unknown[] = []
    for (const call of calls) {
      if (call.op === 'set:globalCompositeOperation') lastGco = call.args[0]
      else if (call.op === 'drawImage' && call.args[0] instanceof HTMLCanvasElement) {
        canvasComposites.push(lastGco)
      }
    }
    expect(canvasComposites).toContain('multiply')
  })

  it('a zero-shutter blur takes the direct draw (no scratch round-trip)', () => {
    const inert = textClip({
      id: 'inert',
      effects: [{ id: 'fx', type: 'motionBlur', shutter: 0 }],
    })
    const calls = composite(doc([{ kind: 'text', clips: [inert] }]))
    // Inert stack: text draws directly (fillText), no scratch canvas blit.
    expect(calls.filter((c) => c.op === 'drawImage')).toHaveLength(0)
    expect(calls.filter((c) => c.op === 'fillText').length).toBeGreaterThan(0)
  })
})

describe('exportTimeline Input ownership (H6)', () => {
  function videoDoc(count: number): Doc {
    const doc = createDoc()
    doc.media = Array.from({ length: count }, (_, index) =>
      createMediaAsset({
        id: `media_${index}`,
        kind: 'video',
        name: `clip_${index}.mp4`,
        duration: 10,
        width: 640,
        height: 360,
        url: `blob:${index}`,
        file: new File(['x'], `clip_${index}.mp4`, { type: 'video/mp4' }),
      }),
    )
    doc.project.tracks = [
      createTrack('video', 1, {
        id: 'v1',
        clips: [createClip({ id: 'clip', mediaId: 'media_0', start: 0, duration: 1, inPoint: 0 })],
      }),
    ]
    return doc
  }

  function videoDocWithAudio(): Doc {
    const doc = videoDoc(1)
    const audio = createMediaAsset({
      id: 'audio_1',
      kind: 'audio',
      name: 'a.wav',
      duration: 1,
      url: 'blob:audio',
      file: new File(['x'], 'a.wav', { type: 'audio/wav' }),
    })
    doc.media.push(audio)
    doc.project.tracks.push(
      createTrack('audio', 2, {
        id: 'a1',
        clips: [createClip({ id: 'ca', mediaId: audio.id, start: 0, duration: 1 })],
      }),
    )
    return doc
  }

  function sink() {
    const calls: string[] = []
    return {
      calls,
      write: async () => {
        calls.push('write')
      },
      close: async () => {
        calls.push('close')
      },
      abort: async () => {
        calls.push('abort')
      },
    }
  }

  beforeEach(() => {
    mediabunnyState.inputs.length = 0
    mediabunnyState.mode = 'track'
    mediabunnyState.finalizeCalls = 0
    mediabunnyState.cancelCalls = 0
    mediabunnyState.startCalls = 0
    mediabunnyState.startGate = null
    mediabunnyState.onAdd = null
    mediabunnyState.samples.length = 0
    mediabunnyState.submissions.length = 0
    mediabunnyState.audioGate = null
    mediabunnyState.audioProbeCalls = 0
    FakeOfflineContext.renderSample = null
    FakeOfflineContext.decodeSeconds = 1
    vi.stubGlobal('VideoEncoder', class {})
    vi.stubGlobal('VideoFrame', class {})
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {} }))
  })

  afterEach(() => {
    FakeOfflineContext.renderSample = null
    FakeOfflineContext.decodeSeconds = 1
    vi.unstubAllGlobals()
  })

  it('wraps a same-size export in the opaque delivery matte', async () => {
    await exportTimeline(videoDoc(1), { fileStream: sink() as never })
    const delivery = mediabunnyState.videoCanvas
    expect(delivery).toBeDefined()
    const calls = (
      delivery as unknown as { __fakeCtx: { calls: { op: string; args: unknown[] }[] } }
    ).__fakeCtx.calls
    const fill = calls.findIndex(
      (call) =>
        call.op === 'fillRect' &&
        call.args[0] === 0 &&
        call.args[1] === 0 &&
        call.args[2] === 1920 &&
        call.args[3] === 1080,
    )
    expect(fill).toBeGreaterThan(-1)
    const fillStyle = calls
      .slice(0, fill)
      .reverse()
      .find((call) => call.op === 'set:fillStyle')
    expect(fillStyle?.args[0]).toBe('#000000')
    const draw = calls.findIndex((call, index) => index > fill && call.op === 'drawImage')
    expect(draw).toBeGreaterThan(fill)
  })

  it('disposes the input whose video track is missing', async () => {
    mediabunnyState.mode = 'none'
    await exportTimeline(videoDoc(1), { fileStream: sink() as never })
    expect(mediabunnyState.inputs).toHaveLength(1)
    expect(mediabunnyState.inputs[0].disposed).toBe(true)
  })

  it('disposes the input after a successful export', async () => {
    await exportTimeline(videoDoc(1), { fileStream: sink() as never })
    expect(mediabunnyState.inputs).toHaveLength(1)
    expect(mediabunnyState.inputs[0].disposed).toBe(true)
  })

  it('disposes earlier inputs when a later track probe rejects', async () => {
    mediabunnyState.mode = 'rejectSecond'
    await expect(exportTimeline(videoDoc(2), { fileStream: sink() as never })).rejects.toThrow(
      'probe failed',
    )
    expect(mediabunnyState.inputs).toHaveLength(2)
    expect(mediabunnyState.inputs.every((input) => input.disposed)).toBe(true)
  })

  it('rechecks cancellation at the commit boundary on the video path', async () => {
    const fileSink = sink()
    const handle = { cancelled: false }
    let reads = 0
    const options = {
      get fileStream() {
        reads += 1
        // Read 1 creates the export output; read 2 is the commit boundary.
        if (reads === 2) handle.cancelled = true
        return fileSink
      },
    }
    await expect(exportTimeline(videoDoc(1), options, handle)).rejects.toThrow('Export cancelled')
    expect(fileSink.calls).toEqual(['abort'])
  })

  it('closes the primary decoded sample when its bitmap conversion rejects', async () => {
    vi.stubGlobal('createImageBitmap', async () => {
      throw new Error('primary bitmap failed')
    })
    await expect(exportTimeline(videoDoc(1), { fileStream: sink() as never })).rejects.toThrow(
      'primary bitmap failed',
    )
    expect(mediabunnyState.samples).toHaveLength(1)
    expect(mediabunnyState.samples[0].closed).toBe(true)
  })

  it('closes both decoded samples when a blend bitmap conversion rejects', async () => {
    let bitmaps = 0
    vi.stubGlobal('createImageBitmap', async () => {
      bitmaps += 1
      // Frame 0 decodes a primary and a partner; reject the partner's bitmap.
      if (bitmaps === 2) throw new Error('bitmap failed')
      return { close: () => {} }
    })
    const doc = videoDoc(1)
    // Half speed reads below the source frame rate, so the export blends.
    doc.project.tracks[0].clips[0].speed = 0.5
    await expect(exportTimeline(doc, { fileStream: sink() as never })).rejects.toThrow(
      'bitmap failed',
    )
    expect(mediabunnyState.samples.length).toBeGreaterThanOrEqual(2)
    expect(mediabunnyState.samples.every((sample) => sample.closed)).toBe(true)
  })

  it('does not finalize when cancellation lands during the last frame submit', async () => {
    const total = exportFrameCount(1, 30)
    const handle = { cancelled: false }
    mediabunnyState.onAdd = (count) => {
      if (count === total) handle.cancelled = true
    }
    await expect(
      exportTimeline(videoDoc(1), { fileStream: sink() as never }, handle),
    ).rejects.toThrow('Export cancelled')
    expect(mediabunnyState.finalizeCalls).toBe(0)
    expect(mediabunnyState.cancelCalls).toBe(1)
  })

  it('stops after the sink-start await when cancelled before image preload', async () => {
    class HangingImage {
      src = ''
      complete = false
      decode(): Promise<void> {
        return new Promise(() => undefined)
      }
    }
    vi.stubGlobal('Image', HangingImage)
    let releaseStart!: () => void
    mediabunnyState.startGate = new Promise<void>((resolve) => {
      releaseStart = resolve
    })
    const imageDoc = createDoc()
    imageDoc.media = [
      createMediaAsset({
        id: 'still',
        kind: 'image',
        name: 'still.png',
        duration: 0,
        width: 64,
        height: 64,
        url: 'blob:still',
      }),
    ]
    imageDoc.project.tracks = [
      createTrack('video', 1, {
        id: 'v1',
        clips: [createClip({ id: 'img', mediaId: 'still', start: 0, duration: 1 })],
      }),
    ]
    const handle = { cancelled: false }
    const run = exportTimeline(imageDoc, { fileStream: sink() as never }, handle).then(
      () => 'resolved',
      (error) => (error instanceof Error ? error.message : String(error)),
    )
    await vi.waitFor(() => expect(mediabunnyState.startCalls).toBe(1))
    handle.cancelled = true
    releaseStart()
    mediabunnyState.startGate = null
    const outcome = await Promise.race([
      run,
      new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 250)),
    ])
    expect(outcome).toBe('Export cancelled')
    expect(mediabunnyState.finalizeCalls).toBe(0)
    expect(mediabunnyState.cancelCalls).toBe(1)
  })

  it('checks cancellation after the audio source is created before starting the encoder', async () => {
    vi.stubGlobal('AudioBuffer', FakeAudioBuffer)
    vi.stubGlobal('OfflineAudioContext', FakeOfflineContext)
    let release!: (supported: boolean) => void
    mediabunnyState.audioProbeCalls = 0
    mediabunnyState.audioGate = new Promise<boolean>((resolve) => {
      release = resolve
    })
    try {
      const handle = { cancelled: false }
      const run = exportTimeline(videoDocWithAudio(), { fileStream: sink() as never }, handle)
      await vi.waitFor(() => expect(mediabunnyState.audioProbeCalls).toBeGreaterThan(0))
      handle.cancelled = true
      release(true)
      await expect(run).rejects.toThrow('Export cancelled')
      expect(mediabunnyState.startCalls).toBe(0)
      expect(mediabunnyState.cancelCalls).toBe(1)
    } finally {
      mediabunnyState.audioGate = null
    }
  })

  it('submits ranged audio inside the video loop with output-relative times', async () => {
    vi.stubGlobal('AudioBuffer', FakeAudioBuffer)
    vi.stubGlobal('OfflineAudioContext', FakeOfflineContext)
    const ranged = createDoc()
    const video = createMediaAsset({
      id: 'mv',
      kind: 'video',
      name: 'v.mp4',
      duration: 10,
      width: 640,
      height: 360,
      url: 'blob:v',
      file: new File(['x'], 'v.mp4', { type: 'video/mp4' }),
    })
    const audio = createMediaAsset({
      id: 'ma',
      kind: 'audio',
      name: 'a.wav',
      duration: 10,
      url: 'blob:a',
      file: new File(['x'], 'a.wav', { type: 'audio/wav' }),
    })
    ranged.media = [video, audio]
    ranged.project.tracks = [
      createTrack('video', 1, {
        id: 'v1',
        clips: [createClip({ id: 'cv', mediaId: 'mv', start: 0, duration: 4, inPoint: 0 })],
      }),
      createTrack('audio', 2, {
        id: 'a1',
        clips: [createClip({ id: 'ca', mediaId: 'ma', start: 0, duration: 4 })],
      }),
    ]
    ranged.project.sequenceIn = 2
    ranged.project.sequenceOut = 4
    const progress: Array<{ elapsed: number; total: number }> = []

    // A distinguishable ramp proves each submitted chunk carries the mix
    // samples at its own offset, not a reused or absolute-time slice.
    FakeOfflineContext.renderSample = (index) => index
    // The decoded source must cover the 2..4s window the ranged mix reads.
    FakeOfflineContext.decodeSeconds = 5
    await exportTimeline(ranged, {
      fileStream: sink() as never,
      onProgress: (elapsed, total) => progress.push({ elapsed, total }),
    })

    const submissions = mediabunnyState.submissions
    const videos = submissions.filter((entry) => entry.kind === 'video')
    const audios = submissions.filter((entry) => entry.kind === 'audio')
    // Video timestamps and progress are output-relative: the first frame is 0
    // even though the In mark is 2, and the last lands one frame before the
    // 2s end. The dialog divides this elapsed seconds value by 2.
    expect(videos).toHaveLength(exportFrameCount(2, 30))
    expect(videos[0]).toMatchObject({ kind: 'video', time: 0 })
    expect(videos[videos.length - 1]?.time).toBeCloseTo(2 - 1 / 30)
    expect(videos.every((entry, index) => Math.abs(entry.time - index / 30) < 1e-9)).toBe(true)
    // The first source read is timeline second 2, while the output timestamp
    // above is 0: the exporter uses the marks for source sampling and rebases
    // the delivered timestamps.
    expect(mediabunnyState.samples[0]?.timestamp).toBe(2)
    expect(progress[0]?.total).toBe(2)
    expect(progress[0]?.elapsed).toBeCloseTo(1 / 30)
    expect(progress[progress.length - 1]?.elapsed).toBeCloseTo(2)
    // The mix is sliced from its own zero, not from the absolute timeline.
    // The ramp starts at 0 in the first chunk and at mix frame 48000 in the
    // second, proving each chunk is the correct slice of the rendered mix.
    expect(audios).toHaveLength(2)
    expect(audios[0]).toMatchObject({
      kind: 'audio',
      start: 0,
      end: 1,
      firstSample: 0,
      lastSample: 47_999,
    })
    expect(audios[1]).toMatchObject({
      kind: 'audio',
      start: 1,
      end: 2,
      firstSample: 48_000,
      lastSample: 95_999,
    })

    // The second chunk is queued before the final video frame, proving audio
    // is interleaved inside the render loop rather than submitted after it.
    const firstVideoAt = submissions.findIndex((entry) => entry.kind === 'video')
    const secondAudioAt = submissions.findIndex(
      (entry) => entry.kind === 'audio' && entry.start === 1,
    )
    const lastVideoAt = submissions.reduce(
      (last, entry, index) => (entry.kind === 'video' ? index : last),
      -1,
    )
    expect(firstVideoAt).toBeGreaterThan(-1)
    expect(secondAudioAt).toBeGreaterThan(-1)
    // A frame must precede the second chunk and follow it: that rejects both
    // audio submitted entirely before the loop and audio submitted after it.
    expect(firstVideoAt).toBeLessThan(secondAudioAt)
    expect(secondAudioAt).toBeLessThan(lastVideoAt)
  })
})

describe('adjustment export (0.36.0, mocked 2D context)', () => {
  function setup() {
    const doc = createDoc()
    const asset = createMediaAsset({
      kind: 'video',
      duration: 10,
      width: 640,
      height: 360,
      url: 'blob:v',
    })
    doc.media = [asset]
    doc.project.width = 320
    doc.project.height = 180
    const track = createTrack('video', 1, { id: 'v' })
    doc.project.tracks = [track]
    return { doc, asset, track }
  }

  it('plans an assetless adjustment draw and consumes its evaluated opacity once', () => {
    const { doc, track } = setup()
    track.clips = [
      createClip({
        id: 'adj',
        adjustment: true,
        start: 0,
        duration: 4,
        keyframes: { opacity: [{ time: 0, value: 0.5 }] },
      }),
    ]
    const plan = planVideoFrame(doc, 1)
    expect(plan.draws).toHaveLength(1)
    expect(plan.draws[0].asset).toBeUndefined()
    expect(plan.draws[0].alpha).toBe(0.5)
    const ctx = createFake2DContext()
    compositeFrame(ctx, doc, plan, new Map(), doc.project.width, doc.project.height, new Map())
    expect(
      (ctx as unknown as { calls: { op: string; args: unknown[] }[] }).calls.some(
        (c) =>
          c.op === 'getImageData' &&
          c.args[2] === doc.project.width &&
          c.args[3] === doc.project.height,
      ),
    ).toBe(false)
    const calls = (ctx as unknown as { calls: { op: string; args: unknown[] }[] }).calls
    let alpha = 1
    const saved: number[] = []
    const blits: Array<{ alpha: number; source: unknown }> = []
    for (const call of calls) {
      if (call.op === 'save') saved.push(alpha)
      else if (call.op === 'restore') alpha = saved.pop() ?? 1
      else if (call.op === 'set:globalAlpha') alpha = Number(call.args[0])
      else if (call.op === 'drawImage') blits.push({ alpha, source: call.args[0] })
    }
    // Exactly one adjustment blit targets the destination, at the evaluated
    // opacity, rather than merely finding 0.5 somewhere in the call trace.
    expect(blits).toHaveLength(1)
    expect(blits[0].alpha).toBe(0.5)
  })

  it('skips a tainted target and discards the export adjustment pool', () => {
    const { doc, track } = setup()
    track.clips = [
      createClip({
        id: 'adj',
        adjustment: true,
        start: 0,
        duration: 4,
        temperature: 20,
      }),
    ]
    const plan = planVideoFrame(doc, 1)
    const base = createFake2DContext()
    const tainted = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'getImageData') {
          return () => {
            throw new Error('tainted canvas')
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as unknown as CanvasRenderingContext2D
    compositeFrame(tainted, doc, plan, new Map(), doc.project.width, doc.project.height, new Map())
    expect(
      (base as unknown as { calls: { op: string; args: unknown[] }[] }).calls.filter(
        (call) => call.op === 'set:globalCompositeOperation' && call.args[0] === 'copy',
      ),
    ).toHaveLength(0)
    const clean = createFake2DContext()
    compositeFrame(clean, doc, plan, new Map(), doc.project.width, doc.project.height, new Map())
    expect(
      (clean as unknown as { calls: { op: string; args: unknown[] }[] }).calls.filter(
        (call) => call.op === 'set:globalCompositeOperation' && call.args[0] === 'copy',
      ).length,
    ).toBeGreaterThan(0)
  })

  it('takes the per-pixel replacement path for a partially transparent consumed crop', () => {
    const { doc, track } = setup()
    track.clips = [
      createClip({
        id: 'adj',
        adjustment: true,
        start: 0,
        duration: 4,
        opacity: 0.5,
        effects: [{ id: 'c', type: 'crop', left: 50, right: 50, top: 0, bottom: 0, feather: 0 }],
      }),
    ]
    const plan = planVideoFrame(doc, 1)
    const width = doc.project.width
    const height = doc.project.height
    const base = createFake2DContext()
    const opaque = {
      data: new Uint8ClampedArray(width * height * 4).fill(255),
      width,
      height,
    }
    const ctx = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'getImageData') {
          return (x: unknown, y: unknown, w: unknown, h: unknown) => {
            ;(base as unknown as { calls: { op: string; args: unknown[] }[] }).calls.push({
              op: 'getImageData',
              args: [x, y, w, h],
            })
            return opaque
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as typeof base
    compositeFrame(ctx, doc, plan, new Map(), width, height, new Map())
    const ops = (ctx as unknown as { calls: { op: string; args: unknown[] }[] }).calls
    expect(ops.some((c) => c.op === 'getImageData')).toBe(true)
    expect(ops.some((c) => c.op === 'set:globalCompositeOperation' && c.args[0] === 'copy')).toBe(
      true,
    )
    // The consumed crop makes P transparent; at half opacity the committed
    // result must keep half of the opaque lower pixel, not 0 or 255.
    const draws = ops.filter((call) => call.op === 'drawImage')
    const resultCanvas = draws[draws.length - 1]?.args[0] as HTMLCanvasElement | undefined
    const resultCtx = (
      resultCanvas as unknown as { __fakeCtx?: { calls: { op: string; args: unknown[] }[] } }
    )?.__fakeCtx
    const puts = resultCtx?.calls.filter((call) => call.op === 'putImageData') ?? []
    const committed = puts[puts.length - 1]?.args[0] as ImageData | undefined
    expect(committed?.data[3]).toBe(128)
  })

  it('never plans an adjustment for video decode', () => {
    const { doc, track } = setup()
    track.clips.push(createClip({ id: 'adj', adjustment: true, start: 0, duration: 4 }))
    const plan = planVideoFrame(doc, 1)
    expect(plan.draws[0].asset).toBeUndefined()
  })
})
