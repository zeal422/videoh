// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { TimelinePanel, TRACK_HEADER_WIDTH } from '@/components/editor/timeline/TimelinePanel'
import { Ruler } from '@/components/editor/timeline/Ruler'
import { applyCommands } from '@/lib/editor/commands'
import * as commandsModule from '@/lib/editor/commands'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'
import { currentTransientToken, editorStore, isTransientActive, useEditorStore } from '../store'
import { playbackRef } from '@/lib/editor/playback/engine-ref'
import { MAX_TIMELINE_SECONDS, PPS_DEFAULT } from '@/lib/editor/constants'
import { createClip, createDoc, createMediaAsset, createTrack, sourceTimeAt } from '../factories'
import { toast } from '@/hooks/use-toast'
import type { Clip, Doc, MediaAsset, Track } from '../types'

// Only `toast` is mocked (every other export stays real): the routing tests
// assert the one refusal toast, and no test in this file renders the Toaster.
vi.mock('@/hooks/use-toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-toast')>()
  return { ...actual, toast: vi.fn() }
})

/**
 * First React-render tests in the gate (jsdom + Testing Library): the timeline
 * renders its lanes from the store, and the drag commit path (transient
 * gesture begin/apply/commit) leaves one undo entry with the moved clip. This
 * closes part of the "green gate, broken UI" hole; the full UI remains covered
 * by the E2E battery.
 */

let h: MockHarness

beforeEach(() => {
  h = installBrowserMocks()
  document.body.innerHTML = ''
  // A fresh doc per test: the store is module-global, tests must not share state.
  useEditorStore.setState(useEditorStore.getInitialState())
})

afterEach(() => {
  cleanup()
  h.uninstall()
})

function docWithClips(): { doc: Doc; asset: MediaAsset; trackId: string } {
  const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'demo.mp4' })
  const track = createTrack('video', 1)
  return {
    doc: {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    },
    asset,
    trackId: track.id,
  }
}

/** Root is 10s; the open compound child is 2s. */
function nestedDoc(): Doc {
  const asset = createMediaAsset({ kind: 'video', duration: 10, name: 'nested.mp4' })
  const rootTrack = createTrack('video', 1)
  rootTrack.clips = [
    createClip({ id: 'root_clip', mediaId: asset.id, start: 0, duration: 10, inPoint: 0 }),
  ]
  const childTrack = createTrack('video', 1)
  childTrack.clips = [
    createClip({ id: 'child_clip', mediaId: asset.id, start: 0, duration: 2, inPoint: 0 }),
  ]
  return {
    project: {
      tracks: [rootTrack],
      sequences: [{ id: 'seq1', name: 'Inner', tracks: [childTrack] }],
      id: 'p_nested',
      name: 'nested',
      width: 1920,
      height: 1080,
      fps: 30,
    },
    media: [asset],
  }
}

describe('TimelinePanel render', () => {
  it('renders one lane per track with its header', () => {
    const { doc, trackId } = docWithClips()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)
    expect(screen.getByTestId(`track-header-${trackId}`)).toBeInTheDocument()
    expect(document.querySelectorAll('[data-lane-id]').length).toBe(1)
  })

  it('renders a clip inside its lane and an aria label with its span', () => {
    const { doc, asset, trackId } = docWithClips()
    doc.project.tracks[0].clips = [
      {
        id: 'clip_x',
        trackId,
        mediaId: asset.id,
        start: 1,
        duration: 5,
        inPoint: 0,
      } as Clip,
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)
    const clipEl = screen.getByTestId('clip-clip_x')
    expect(clipEl).toBeInTheDocument()
    expect(clipEl.getAttribute('aria-label')).toContain('from 1.00 to 6.00 seconds')
  })

  it('an empty doc renders zero lanes only after tracks exist (starter lanes render)', () => {
    useEditorStore.setState({ doc: createDoc() })
    render(<TimelinePanel />)
    // createDoc ships starter lanes; they must be visible without any clips.
    expect(document.querySelectorAll('[data-lane-id]').length).toBeGreaterThan(0)
  })
})

describe('timeline geometry contract', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

  function threeKindDoc(): Doc {
    return {
      project: {
        tracks: [createTrack('video', 1), createTrack('audio', 1), createTrack('text', 1)],
        id: 'p_geometry',
        name: 'geometry',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [],
    }
  }

  it('renders 44/40/36px rows and the 168px header', () => {
    useEditorStore.setState({ doc: threeKindDoc() })
    render(<TimelinePanel />)

    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-track-row]'))
    expect(rows.map((row) => row.style.height)).toEqual(['44px', '40px', '36px'])
    for (const row of rows) {
      expect(row.querySelector<HTMLElement>('[data-testid^="track-header-"]')?.style.width).toBe(
        '168px',
      )
    }
    expect(TRACK_HEADER_WIDTH).toBe(168)
  })

  it('paints a short sequence to the visible lane edge', () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return this.hasAttribute('data-timeline-scroll') ? 2400 : 0
      },
    })
    try {
      useEditorStore.setState({ doc: createDoc() })
      render(<TimelinePanel />)
      const scroll = document.querySelector('[data-timeline-scroll]') as HTMLElement
      const content = scroll.firstElementChild as HTMLElement
      const lane = document.querySelector('[data-lane-id]') as HTMLElement
      // 2400px scroll viewport - 168px header = a 2232px lane.
      expect(content.style.width).toBe('2400px')
      expect(lane.style.width).toBe('2232px')
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'clientWidth', original)
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
    }
  })

  it('locks the geometry constants in source', () => {
    const timeline = read('src/components/editor/timeline/TimelinePanel.tsx')
    expect(timeline).toMatch(/video:\s*44,/)
    expect(timeline).toMatch(/audio:\s*40,/)
    expect(timeline).toMatch(/text:\s*36,/)
    const constants = read('src/lib/editor/constants.ts')
    expect(constants).toContain('TRACK_HEADER_WIDTH = 168')
  })

  it('draws padded whole-second ruler labels and skips fractional majors', () => {
    const first = render(
      <Ruler
        width={800}
        pxPerSec={80}
        onScrubStart={() => {}}
        onScrub={() => {}}
        onScrubEnd={() => {}}
      />,
    )
    const canvas = document.querySelector('canvas') as HTMLCanvasElement & {
      __fakeCtx?: { calls: { op: string; args: unknown[] }[] }
    }
    const labels =
      canvas.__fakeCtx?.calls
        .filter((call) => call.op === 'fillText')
        .map((call) => call.args[0]) ?? []
    expect(labels).toContain('00:00')
    expect(labels).toContain('00:01')
    expect(labels).toContain('00:10')
    expect(labels.some((label) => String(label).includes('.'))).toBe(false)
    first.unmount()

    // At 800 px/s the major step is 0.1s. The formatter prints whole seconds,
    // so every fractional tick must keep its line but skip its label.
    render(
      <Ruler
        width={800}
        pxPerSec={800}
        onScrubStart={() => {}}
        onScrub={() => {}}
        onScrubEnd={() => {}}
      />,
    )
    const fineCanvas = document.querySelector('canvas') as HTMLCanvasElement & {
      __fakeCtx?: { calls: { op: string; args: unknown[] }[] }
    }
    const fineLabels =
      fineCanvas.__fakeCtx?.calls
        .filter((call) => call.op === 'fillText')
        .map((call) => String(call.args[0])) ?? []
    expect(fineLabels).toEqual(['00:00', '00:01'])
    expect(new Set(fineLabels).size).toBe(fineLabels.length)
  })

  it('uses the ruler formatter only in the ruler and the transport formatter only in the transport', () => {
    const ruler = read('src/components/editor/timeline/Ruler.tsx')
    expect(ruler).toContain('formatRulerTime(')
    expect(ruler).not.toContain('formatTime(')
    const preview = read('src/components/editor/PreviewPanel.tsx')
    expect(preview).toContain('formatTransportTime(')
    expect(preview).not.toContain('formatTime(')
    for (const path of [
      'src/components/editor/StatusBar.tsx',
      'src/components/editor/InspectorPanel.tsx',
      'src/components/editor/ExportDialog.tsx',
      'src/components/editor/timeline/MarkerDialog.tsx',
    ]) {
      const src = read(path)
      expect(src).not.toContain('formatTransportTime')
      expect(src).not.toContain('formatRulerTime')
    }
  })
})

describe('speed badge gating', () => {
  function clipDoc(over: Partial<Clip>) {
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'demo.mp4' })
    const track = createTrack('video', 1)
    track.clips = [createClip({ id: 'clip_s', mediaId: asset.id, start: 0, duration: 4, ...over })]
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    return doc
  }

  it('a 2x clip shows the speed badge, a 1x clip does not', () => {
    useEditorStore.setState({ doc: clipDoc({ speed: 2 }) })
    const { unmount } = render(<TimelinePanel />)
    expect(screen.getByTestId('clip-speed-badge')).toBeInTheDocument()
    unmount()
    useEditorStore.setState({ doc: clipDoc({}) })
    render(<TimelinePanel />)
    expect(screen.queryByTestId('clip-speed-badge')).not.toBeInTheDocument()
  })

  it('a clip with a timeScale curve hides the badge even with a stale static speed', () => {
    // The curve, not the static rate, decides a ramped clip's speed, so the
    // badge would advertise a rate that is not in effect.
    useEditorStore.setState({
      doc: clipDoc({
        speed: 2,
        keyframes: { timeScale: [{ time: 0, value: 1 }] },
      }),
    })
    render(<TimelinePanel />)
    expect(screen.queryByTestId('clip-speed-badge')).not.toBeInTheDocument()
  })
})

describe('alt-drag rate stretch', () => {
  const RULER_HEIGHT = 28

  it('applies neither half of the pair when the trim is rejected', () => {
    // A relink to shorter media can leave LESS than the minimum window
    // readable (0.01s here, against a 0.025s floor), so no span clamp can make
    // the pair legal. The speed half used to land alone with no feedback:
    // `applyTransient` swallows command errors (slider previews rely on it),
    // so the gesture's catch was unreachable and the drag silently slowed the
    // clip and cut its duration. Rejected pairs must still change nothing.
    const asset = createMediaAsset({ kind: 'video', duration: 3.5, name: 'short.mp4' })
    const track = createTrack('video', 1)
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_x', mediaId: asset.id, start: 0, duration: 3, inPoint: 3.49 }),
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    // +80px at 80px/s re-times the 3s span to 4s; the window cannot fit the
    // 0.01s the 3.5s asset has left, so the pair is rejected.
    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      altKey: true,
      pointerId: 3,
      clientX: 240,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 320, clientY: RULER_HEIGHT + 10 })
    fireEvent.pointerUp(window, { pointerId: 3 })

    const clip = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(clip.speed ?? 1).toBe(1) // the speed half never landed
    expect(clip.duration).toBe(3) // and the duration was never re-derived
    expect(useEditorStore.getState().past).toHaveLength(0)
  })

  it('a well-fitting alt-drag pays NO validation clone (the !fits gate stays shut)', () => {
    // Locks the gate structurally: hoisting the validation out of the `!s.fits`
    // branch (or dropping `fits` entirely) would clone the whole document on
    // EVERY pointermove of EVERY rate stretch, and only this spy notices. The
    // outcome-only tests below stay green through such a regression.
    vi.spyOn(commandsModule, 'applyCommands')
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'demo.mp4' })
    const track = createTrack('video', 1)
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_x', mediaId: asset.id, start: 0, duration: 3, inPoint: 0 }),
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      altKey: true,
      pointerId: 3,
      clientX: 240,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 320, clientY: RULER_HEIGHT + 10 })
    fireEvent.pointerUp(window, { pointerId: 3 })

    const clip = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(clip.speed).toBeCloseTo(3 / 4, 10)
    expect(commandsModule.applyCommands).not.toHaveBeenCalled()
  })

  it('the !fits corner validates ONCE per drag, not per move', () => {
    // The corner's outcome cannot change mid-drag (the clamped span is
    // pointer-independent), so the second move must not pay another
    // whole-document clone. Used to be one `applyCommands` per pointermove.
    vi.spyOn(commandsModule, 'applyCommands')
    const asset = createMediaAsset({ kind: 'video', duration: 3.5, name: 'short.mp4' })
    const track = createTrack('video', 1)
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_x', mediaId: asset.id, start: 0, duration: 3, inPoint: 3.49 }),
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      altKey: true,
      pointerId: 3,
      clientX: 240,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 300, clientY: RULER_HEIGHT + 10 })
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 320, clientY: RULER_HEIGHT + 10 })
    fireEvent.pointerUp(window, { pointerId: 3 })

    expect(commandsModule.applyCommands).toHaveBeenCalledTimes(1)
    // The pair still never lands: the rejection applies neither half.
    const clip = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(clip.speed ?? 1).toBe(1)
    expect(clip.duration).toBe(3)
  })

  it('recovers a readable-but-over-consuming clip instead of doing nothing', () => {
    // The same relink fixture one step less extreme: 1.5s of source is still
    // readable, so the decision clamps the span to the asset's tail and the
    // drag changes the pair instead of toasting from every pointer position.
    const asset = createMediaAsset({ kind: 'video', duration: 3.5, name: 'short.mp4' })
    const track = createTrack('video', 1)
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_x', mediaId: asset.id, start: 0, duration: 3, inPoint: 2 }),
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      altKey: true,
      pointerId: 3,
      clientX: 240,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 320, clientY: RULER_HEIGHT + 10 })
    fireEvent.pointerUp(window, { pointerId: 3 })

    const clip = useEditorStore.getState().doc.project.tracks[0].clips[0]
    // The 4s drag re-times the readable 1.5s of source (asset 3.5 from inPoint 2).
    expect(clip.speed).toBeCloseTo(1.5 / 4, 10)
    expect(clip.duration).toBeCloseTo(4, 10)
    expect(clip.inPoint).toBe(2)
    expect(clip.inPoint + clip.duration * (clip.speed ?? 1)).toBeLessThanOrEqual(3.5 + 1e-6)
  })
})

describe('reversed clip edges', () => {
  const RULER_HEIGHT = 28

  /** A reversed clip (source 0..4 of a 10s asset), end edge at 4s x 80px/s. */
  function reversedDoc(over: Partial<Clip> = {}) {
    const asset = createMediaAsset({ kind: 'video', duration: 10, name: 'demo.mp4' })
    const track = createTrack('video', 1)
    track.clips = [
      createClip({
        id: 'clip_r',
        mediaId: asset.id,
        start: 0,
        duration: 4,
        inPoint: 0,
        reverse: true,
        ...over,
      }),
    ]
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    useEditorStore.setState({ doc })
    return doc
  }

  it('the tail edge cuts source off the low end instead of sliding the picture', () => {
    // The wiring end to end (ClipView's dispatch through trimClip): a reversed
    // clip's tail shows the span's LOW source end, so the tail move has to hold
    // the high end the head displays. Pinning inPoint instead slid every kept
    // frame up the source by the trimmed second, since the reversed read maps
    // local time to `duration - local`.
    reversedDoc()
    render(<TimelinePanel />)
    const before = useEditorStore.getState().doc.project.tracks[0].clips[0]

    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      pointerId: 5,
      clientX: 4 * PPS_DEFAULT,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, {
      pointerId: 5,
      clientX: 3 * PPS_DEFAULT,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerUp(window, { pointerId: 5 })

    const after = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(after.duration).toBeCloseTo(3, 6)
    expect(after.inPoint).toBeCloseTo(1, 6) // the low anchor moved up by the cut
    for (const local of [0, 0.5, 1, 1.5, 2, 3]) {
      expect(sourceTimeAt(after, local)).toBeCloseTo(sourceTimeAt(before, local), 6)
    }
  })

  it('the head edge extends into the source above the span', () => {
    // The mirrored head room. This clip sits at 2s with inPoint 0, so the head
    // it shows (source 2) has the asset's remaining 8s above it: pulling the head
    // 1s left must extend the clip to 3s. The forward formula floored the pull at
    // inPoint, which is 0 here, and refused the move outright.
    reversedDoc({ start: 2, duration: 2 })
    render(<TimelinePanel />)
    const before = useEditorStore.getState().doc.project.tracks[0].clips[0]

    fireEvent.pointerDown(screen.getByLabelText('Trim clip start'), {
      button: 0,
      pointerId: 6,
      clientX: 2 * PPS_DEFAULT,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, {
      pointerId: 6,
      clientX: 1 * PPS_DEFAULT,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerUp(window, { pointerId: 6 })

    const after = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(after.start).toBeCloseTo(1, 6)
    expect(after.duration).toBeCloseTo(3, 6)
    // The old locals shifted one slot later, and the new first second reads the
    // source the extension revealed (one step further up the span's high end).
    for (const local of [0, 0.5, 1, 2]) {
      expect(sourceTimeAt(after, local + 1)).toBeCloseTo(sourceTimeAt(before, local), 6)
    }
    expect(sourceTimeAt(after, 0)).toBeCloseTo(3, 6)
  })
})

describe('adjustment trim drag', () => {
  const RULER_HEIGHT = 28

  it('keeps the last valid trim when the next frame is refused', () => {
    const start = MAX_TIMELINE_SECONDS - 4
    const clip = createClip({
      id: 'adj_cap',
      adjustment: true,
      start,
      duration: 4,
      inPoint: 0,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 3, value: 0.8 },
          { time: 4, value: 1 },
        ],
      },
      effects: [
        {
          id: 'crop_cap',
          type: 'crop',
          keyframes: {
            left: [
              { time: 0, value: 0 },
              { time: 4, value: 100 },
            ],
          },
        },
      ],
    })
    const track = createTrack('video', 1, { id: 'v_adj_cap', clips: [clip] })
    const doc: Doc = {
      project: {
        tracks: [track],
        id: 'p_adj_cap',
        name: 'adj cap',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [],
    }
    useEditorStore.setState({ doc, snapEnabled: false })
    render(<TimelinePanel />)

    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      pointerId: 41,
      clientX: 320,
      clientY: RULER_HEIGHT + 10,
    })
    // Valid shorten to 2s.
    fireEvent.pointerMove(window, {
      pointerId: 41,
      clientX: 160,
      clientY: RULER_HEIGHT + 10,
    })
    const shortened = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(shortened.duration).toBe(2)
    // 5s would end past the cap. The atomic from-base apply must leave the
    // last valid 2s frame and its windowed curves installed, not fall back
    // to the 4s pre-gesture base.
    fireEvent.pointerMove(window, {
      pointerId: 41,
      clientX: 400,
      clientY: RULER_HEIGHT + 10,
    })
    const afterReject = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(afterReject.duration).toBe(2)
    expect(afterReject.keyframes?.opacity?.at(-1)?.time).toBeCloseTo(2, 6)
    // Returning to the original edge still restores the full curves.
    fireEvent.pointerMove(window, {
      pointerId: 41,
      clientX: 320,
      clientY: RULER_HEIGHT + 10,
    })
    const restored = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(restored.duration).toBe(4)
    expect(restored.keyframes?.opacity?.at(-1)).toMatchObject({ time: 4, value: 1 })
    // A key strictly inside the lost span must also return from the base, not
    // only the tail endpoint.
    expect(restored.keyframes?.opacity?.find((key) => key.time === 3)).toMatchObject({
      time: 3,
      value: 0.8,
    })
    const crop = restored.effects?.find((entry) => entry.id === 'crop_cap')
    const left = crop?.type === 'crop' ? crop.keyframes?.left : undefined
    expect(left?.at(-1)).toMatchObject({ time: 4, value: 100 })
    fireEvent.pointerUp(window, { pointerId: 41 })
  })

  it('restores opacity and crop curves when a tail drag returns to its origin', () => {
    const clip = createClip({
      id: 'adj_drag',
      adjustment: true,
      start: 0,
      duration: 4,
      inPoint: 0,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 4, value: 1 },
        ],
      },
      effects: [
        {
          id: 'crop_drag',
          type: 'crop',
          keyframes: {
            left: [
              { time: 0, value: 0 },
              { time: 4, value: 100 },
            ],
          },
        },
      ],
    })
    const track = createTrack('video', 1, { id: 'v_adj_drag', clips: [clip] })
    const doc: Doc = {
      project: {
        tracks: [track],
        id: 'p_adj_drag',
        name: 'adj',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [],
    }
    useEditorStore.setState({ doc, snapEnabled: false })
    render(<TimelinePanel />)

    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      pointerId: 31,
      clientX: 320,
      clientY: RULER_HEIGHT + 10,
    })
    // Two seconds shorter: both curves window destructively on this frame.
    fireEvent.pointerMove(window, {
      pointerId: 31,
      clientX: 160,
      clientY: RULER_HEIGHT + 10,
    })
    const shortened = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(shortened.duration).toBe(2)
    expect(shortened.keyframes?.opacity?.at(-1)?.time).toBeLessThan(4)
    // Back to the original edge within the SAME gesture: the full curves must
    // return. Without a base reset the second frame windows the shortened key
    // set and the original tail values are gone for the rest of the drag.
    fireEvent.pointerMove(window, {
      pointerId: 31,
      clientX: 320,
      clientY: RULER_HEIGHT + 10,
    })
    const restored = useEditorStore.getState().doc.project.tracks[0].clips[0]
    expect(restored.duration).toBe(4)
    expect(restored.keyframes?.opacity?.at(-1)).toMatchObject({ time: 4, value: 1 })
    expect(restored.keyframes?.opacity).toHaveLength(2)
    const crop = restored.effects?.find((entry) => entry.id === 'crop_drag')
    const left = crop?.type === 'crop' ? crop.keyframes?.left : undefined
    expect(left?.at(-1)).toMatchObject({ time: 4, value: 100 })
    expect(left).toHaveLength(2)
    fireEvent.pointerUp(window, { pointerId: 31 })
  })

  it('restores an interior key on a ripple adjustment trim before release', () => {
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'ripple.mp4' })
    const clip = createClip({
      id: 'adj_ripple',
      adjustment: true,
      start: 0,
      duration: 4,
      inPoint: 0,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 3, value: 0.8 },
          { time: 4, value: 1 },
        ],
      },
    })
    const after = createClip({
      id: 'after_ripple',
      mediaId: asset.id,
      start: 5,
      duration: 2,
      inPoint: 0,
    })
    const track = createTrack('video', 1, {
      id: 'v_adj_ripple',
      clips: [clip, after],
    })
    const doc: Doc = {
      project: {
        tracks: [track],
        id: 'p_adj_ripple',
        name: 'adj ripple',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [asset],
    }
    useEditorStore.setState({ doc, snapEnabled: false })
    useEditorStore.getState().setActiveTool('ripple')
    render(<TimelinePanel />)

    fireEvent.pointerDown(
      within(screen.getByTestId('clip-adj_ripple')).getByLabelText('Trim clip end'),
      {
        button: 0,
        pointerId: 51,
        clientX: 4 * PPS_DEFAULT,
        clientY: RULER_HEIGHT + 10,
      },
    )
    fireEvent.pointerMove(window, {
      pointerId: 51,
      clientX: 2 * PPS_DEFAULT,
      clientY: RULER_HEIGHT + 10,
    })
    const shortened = useEditorStore.getState().doc.project.tracks[0].clips
    expect(shortened.find((entry) => entry.id === 'adj_ripple')?.duration).toBe(2)
    expect(
      shortened
        .find((entry) => entry.id === 'adj_ripple')
        ?.keyframes?.opacity?.some((key) => key.time === 3),
    ).toBe(false)
    expect(shortened.find((entry) => entry.id === 'after_ripple')?.start).toBe(3)
    fireEvent.pointerMove(window, {
      pointerId: 51,
      clientX: 4 * PPS_DEFAULT,
      clientY: RULER_HEIGHT + 10,
    })
    const restored = useEditorStore.getState().doc.project.tracks[0].clips
    const adjustment = restored.find((entry) => entry.id === 'adj_ripple')
    expect(adjustment?.duration).toBe(4)
    expect(adjustment?.keyframes?.opacity?.find((key) => key.time === 3)).toMatchObject({
      time: 3,
      value: 0.8,
    })
    expect(restored.find((entry) => entry.id === 'after_ripple')?.start).toBe(5)
    fireEvent.pointerUp(window, { pointerId: 51 })
  })
})

describe('marquee selection (box drag on empty lane space)', () => {
  /** jsdom reports zero-size rects, so the content origin is (0, 0) and lane
   *  coordinates map to client coordinates by adding the header/ruler offsets. */
  const RULER_HEIGHT = 28
  const LANE_Y = 10

  function twoClipDoc() {
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'demo.mp4' })
    const track = createTrack('video', 1)
    const a = createClip({ id: 'clip_a', mediaId: asset.id, start: 0, duration: 1, inPoint: 0 })
    const b = createClip({ id: 'clip_b', mediaId: asset.id, start: 2, duration: 1, inPoint: 0 })
    track.clips = [a, b]
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    return { doc, a, b }
  }

  function laneEl(): Element {
    const el = document.querySelector('[data-lane-id]')
    if (!el) throw new Error('lane not rendered')
    return el
  }

  function clientX(laneX: number) {
    return TRACK_HEADER_WIDTH + laneX
  }

  type DragOpts = { shiftKey?: boolean; ctrlKey?: boolean; laneY?: number; pointerId?: number }

  function beginDrag(fromLaneX: number, opts: DragOpts = {}) {
    const { laneY = LANE_Y, ...mods } = opts
    fireEvent.pointerDown(laneEl(), {
      button: 0,
      clientX: clientX(fromLaneX),
      clientY: RULER_HEIGHT + laneY,
      ...mods,
    })
  }

  function moveDrag(toLaneX: number, opts: DragOpts = {}) {
    const { laneY = LANE_Y, ...mods } = opts
    fireEvent.pointerMove(window, {
      clientX: clientX(toLaneX),
      clientY: RULER_HEIGHT + laneY,
      ...mods,
    })
  }

  function releaseDrag(toLaneX: number, opts: DragOpts = {}) {
    const { laneY = LANE_Y, ...mods } = opts
    fireEvent.pointerUp(window, {
      clientX: clientX(toLaneX),
      clientY: RULER_HEIGHT + laneY,
      ...mods,
    })
  }

  it('a drag across one clip selects exactly that clip (replace)', () => {
    const { doc, a, b } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().select(a.id)
    render(<TimelinePanel />)

    beginDrag(100)
    moveDrag(250)
    releaseDrag(250)

    expect(useEditorStore.getState().selections).toEqual([b.id])
  })

  it('a drag over the video half of a linked pair selects both halves', () => {
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'demo.mp4' })
    const videoTrack = createTrack('video', 1)
    const audioTrack = createTrack('audio', 1)
    const video = createClip({
      id: 'clip_v',
      linkId: 'link_1',
      mediaId: asset.id,
      start: 0,
      duration: 2,
      inPoint: 0,
    })
    const twin = createClip({
      id: 'clip_a',
      linkId: 'link_1',
      mediaId: asset.id,
      start: 0,
      duration: 2,
      inPoint: 0,
      audioOnly: true,
    })
    videoTrack.clips = [video]
    audioTrack.clips = [twin]
    const doc: Doc = {
      project: {
        tracks: [videoTrack, audioTrack],
        id: 'p_test',
        name: 'test',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [asset],
    }
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    // A rect inside the video clip's own span (0..2s at 80 pps).
    beginDrag(40)
    moveDrag(120)
    releaseDrag(120)

    expect(useEditorStore.getState().selections).toEqual([video.id, twin.id])
  })

  it('shift-drag adds the box contents to the selection', () => {
    const { doc, a, b } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().select(a.id)
    render(<TimelinePanel />)

    beginDrag(150, { shiftKey: true })
    moveDrag(250, { shiftKey: true })
    releaseDrag(250, { shiftKey: true })

    expect(useEditorStore.getState().selections).toEqual([a.id, b.id])
  })

  it('ctrl-drag toggles an already-selected clip out of the selection', () => {
    const { doc, a, b } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().setSelections([a.id, b.id])
    render(<TimelinePanel />)

    beginDrag(150, { ctrlKey: true })
    moveDrag(250, { ctrlKey: true })
    releaseDrag(250, { ctrlKey: true })

    expect(useEditorStore.getState().selections).toEqual([a.id])
  })

  it('a drag that hits no clip clears the selection (replace)', () => {
    const { doc, a } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().select(a.id)
    render(<TimelinePanel />)

    beginDrag(500)
    moveDrag(600)
    releaseDrag(600)

    expect(useEditorStore.getState().selections).toEqual([])
  })

  it('a drag in the empty strip below the rows selects nothing and still clears', () => {
    const { doc, a } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().select(a.id)
    render(<TimelinePanel />)

    // The single video row spans y 0..64; 200 is the empty strip below it, the
    // area a pointer lands on when the lanes leave room at the bottom.
    beginDrag(100, { laneY: 200 })
    moveDrag(250, { laneY: 200 })
    expect(screen.getByTestId('marquee-rect')).toBeInTheDocument()
    releaseDrag(250, { laneY: 200 })

    expect(useEditorStore.getState().selections).toEqual([])
    expect(screen.queryByTestId('marquee-rect')).toBeNull()
  })

  it('a click on empty space still deselects; a modifier click does not', () => {
    const { doc, a } = twoClipDoc()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    useEditorStore.getState().select(a.id)
    beginDrag(300)
    releaseDrag(300)
    expect(useEditorStore.getState().selections).toEqual([])

    useEditorStore.getState().select(a.id)
    beginDrag(300, { shiftKey: true })
    releaseDrag(300, { shiftKey: true })
    expect(useEditorStore.getState().selections).toEqual([a.id])
  })

  it('draws the marquee rect during the drag and removes it on release', () => {
    const { doc } = twoClipDoc()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    beginDrag(100)
    expect(screen.queryByTestId('marquee-rect')).toBeNull()
    moveDrag(200)
    expect(screen.getByTestId('marquee-rect')).toBeInTheDocument()
    releaseDrag(200)
    expect(screen.queryByTestId('marquee-rect')).toBeNull()
  })

  it('a second drag closes a stale gesture instead of being swallowed', () => {
    const { doc, b } = twoClipDoc()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    // First drag never releases (its pointerup was lost outside the window).
    beginDrag(300)
    moveDrag(400)
    expect(useEditorStore.getState().selections).toEqual([])

    // The next drag must not be ignored: it closes the stale gesture and wins.
    beginDrag(100)
    moveDrag(250)
    releaseDrag(250)

    expect(useEditorStore.getState().selections).toEqual([b.id])
  })

  it('pointercancel discards the box instead of committing the selection', () => {
    const { doc, a, b } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().select(a.id)
    render(<TimelinePanel />)

    // Arm and move: the box is live and spans clip_b.
    beginDrag(100)
    moveDrag(250)
    expect(screen.getByTestId('marquee-rect')).toBeInTheDocument()

    // The browser cancels the gesture (touch pan, native drag): no commit.
    fireEvent.pointerCancel(window)
    expect(screen.queryByTestId('marquee-rect')).toBeNull()
    expect(useEditorStore.getState().selections).toEqual([a.id])

    // The cancelled gesture is gone: a fresh drag commits normally.
    beginDrag(150)
    moveDrag(250)
    releaseDrag(250)
    expect(useEditorStore.getState().selections).toEqual([b.id])
  })

  it('a foreign pointer release does not end the box it does not own', () => {
    const { doc, a, b } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().select(a.id)
    render(<TimelinePanel />)

    beginDrag(100, { pointerId: 5 })
    moveDrag(250, { pointerId: 5 })
    expect(screen.getByTestId('marquee-rect')).toBeInTheDocument()

    // A second finger lifting must not resolve the box mid-drag (that would
    // commit a selection from a rect the first pointer is still dragging) nor
    // tear the box down. Its MOVE must not steer the rect either: left of the
    // anchor it would narrow the box onto clip a, so the owner's later release
    // is what proves the rect never moved.
    moveDrag(40, { pointerId: 9 })
    releaseDrag(250, { pointerId: 9 })
    expect(screen.getByTestId('marquee-rect')).toBeInTheDocument()
    expect(useEditorStore.getState().selections).toEqual([a.id])

    // The owner still drives the box and its release commits, still hitting b.
    releaseDrag(250, { pointerId: 5 })
    expect(screen.queryByTestId('marquee-rect')).toBeNull()
    expect(useEditorStore.getState().selections).toEqual([b.id])
  })

  it('the razor tool does not arm a marquee', () => {
    const { doc, a } = twoClipDoc()
    useEditorStore.setState({ doc })
    useEditorStore.getState().select(a.id)
    useEditorStore.getState().setActiveTool('razor')
    render(<TimelinePanel />)

    beginDrag(150)
    moveDrag(250)
    releaseDrag(250)

    // A razor click on empty space keeps its pre-marquee deselect behavior;
    // no box is ever drawn, so the drag cannot select either.
    expect(useEditorStore.getState().selections).toEqual([])
    expect(screen.queryByTestId('marquee-rect')).toBeNull()
  })
})

describe('playhead line scrub', () => {
  it('drags the playhead from the track area instead of the clip underneath', () => {
    const { doc, asset } = docWithClips()
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_a', mediaId: asset.id, start: 0, duration: 5, inPoint: 0 }),
    ]
    useEditorStore.setState({ doc, playhead: 1, pxPerSec: PPS_DEFAULT, selections: [] })
    const seek = vi.fn((t: number) => useEditorStore.getState().setPlayhead(t))
    playbackRef.current = { seek, pause: vi.fn() } as unknown as typeof playbackRef.current
    try {
      render(<TimelinePanel />)
      const content = document.querySelector('[data-timeline-scroll] > div') as HTMLElement
      content.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          right: 2000,
          bottom: 200,
          width: 2000,
          height: 200,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect
      const handle = document.querySelector('[data-playhead-hit]') as HTMLElement
      // No marker tab under the line, so the strip reaches the lane bottom.
      expect(handle.style.height).toBe('44px')

      fireEvent.pointerDown(handle, {
        button: 0,
        clientX: TRACK_HEADER_WIDTH + PPS_DEFAULT,
        clientY: 50,
        pointerId: 7,
      })
      expect(seek).toHaveBeenCalledWith(1)
      fireEvent.pointerMove(handle, {
        clientX: TRACK_HEADER_WIDTH + 3 * PPS_DEFAULT,
        clientY: 50,
        pointerId: 7,
        buttons: 1,
      })
      expect(seek).toHaveBeenLastCalledWith(3)
      fireEvent.pointerUp(handle, { pointerId: 7 })

      expect(useEditorStore.getState().playhead).toBe(3)
      expect(useEditorStore.getState().doc).toBe(doc)
      expect(useEditorStore.getState().selections).toEqual([])
    } finally {
      playbackRef.current = null
    }
  })

  it('keeps the bottom inset only for a marker tab that sits on the playhead', () => {
    const { doc, asset } = docWithClips()
    const clip = createClip({
      id: 'clip_marked',
      mediaId: asset.id,
      start: 0,
      duration: 5,
      inPoint: 0,
    })
    clip.markers = [{ id: 'm1', time: 1 }]
    doc.project.tracks[0].clips = [clip]
    useEditorStore.setState({ doc, playhead: 1, pxPerSec: PPS_DEFAULT, selections: [] })
    render(<TimelinePanel />)

    const handle = document.querySelector('[data-playhead-hit]') as HTMLElement
    expect(handle.style.height).toBe('28px')

    // Moving the line off the tab restores the full-lane grab surface.
    act(() => useEditorStore.getState().setPlayhead(2))
    expect(handle.style.height).toBe('44px')
  })

  it('removes the playhead strips while the razor tool is active', () => {
    const { doc, asset } = docWithClips()
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_razor', mediaId: asset.id, start: 0, duration: 5, inPoint: 0 }),
    ]
    useEditorStore.setState({
      doc,
      playhead: 1,
      pxPerSec: PPS_DEFAULT,
      activeTool: 'razor',
      selections: [],
    })
    render(<TimelinePanel />)

    expect(screen.getByTestId('clip-clip_razor')).toBeInTheDocument()
    expect(document.querySelector('[data-playhead-hit]')).toBeNull()
  })

  it('lets a left-edge grab reach zero after adding its offset', () => {
    const { doc, asset } = docWithClips()
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_edge', mediaId: asset.id, start: 0, duration: 5, inPoint: 0 }),
    ]
    useEditorStore.setState({ doc, playhead: 0.2, pxPerSec: 20, selections: [] })
    const seek = vi.fn((t: number) => useEditorStore.getState().setPlayhead(t))
    playbackRef.current = { seek, pause: vi.fn() } as unknown as typeof playbackRef.current
    try {
      render(<TimelinePanel />)
      const strip = document.querySelector('[data-playhead-hit]') as HTMLElement

      fireEvent.pointerDown(strip, {
        button: 0,
        clientX: TRACK_HEADER_WIDTH,
        clientY: 50,
        pointerId: 21,
      })
      fireEvent.pointerMove(strip, {
        clientX: TRACK_HEADER_WIDTH - 30,
        clientY: 50,
        pointerId: 21,
        buttons: 1,
      })
      fireEvent.pointerUp(strip, { pointerId: 21 })

      expect(useEditorStore.getState().playhead).toBe(0)
    } finally {
      playbackRef.current = null
    }
  })

  it('keeps the first pointer in control of the playhead scrub', () => {
    const { doc, asset } = docWithClips()
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_owner', mediaId: asset.id, start: 0, duration: 5, inPoint: 0 }),
    ]
    useEditorStore.setState({ doc, playhead: 1, pxPerSec: PPS_DEFAULT, selections: [] })
    const seek = vi.fn((t: number) => useEditorStore.getState().setPlayhead(t))
    playbackRef.current = { seek, pause: vi.fn() } as unknown as typeof playbackRef.current
    try {
      render(<TimelinePanel />)
      const strip = document.querySelector('[data-playhead-hit]') as HTMLElement

      fireEvent.pointerDown(strip, {
        button: 0,
        clientX: TRACK_HEADER_WIDTH + PPS_DEFAULT,
        clientY: 50,
        pointerId: 31,
      })
      // A second pointer must not replace the owner.
      fireEvent.pointerDown(strip, {
        button: 0,
        clientX: TRACK_HEADER_WIDTH + PPS_DEFAULT,
        clientY: 50,
        pointerId: 32,
      })
      fireEvent.pointerMove(strip, {
        clientX: TRACK_HEADER_WIDTH + 3 * PPS_DEFAULT,
        clientY: 50,
        pointerId: 31,
        buttons: 1,
      })
      fireEvent.pointerUp(strip, { pointerId: 31 })
      expect(useEditorStore.getState().playhead).toBe(3)

      fireEvent.pointerMove(strip, {
        clientX: TRACK_HEADER_WIDTH + 5 * PPS_DEFAULT,
        clientY: 50,
        pointerId: 32,
        buttons: 1,
      })
      fireEvent.pointerUp(strip, { pointerId: 32 })
      expect(useEditorStore.getState().playhead).toBe(3)
    } finally {
      playbackRef.current = null
    }
  })

  it('ends the scrub when a move arrives without the primary button', () => {
    const { doc, asset } = docWithClips()
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_lost', mediaId: asset.id, start: 0, duration: 5, inPoint: 0 }),
    ]
    useEditorStore.setState({ doc, playhead: 1, pxPerSec: PPS_DEFAULT, selections: [] })
    const seek = vi.fn((t: number) => useEditorStore.getState().setPlayhead(t))
    playbackRef.current = { seek, pause: vi.fn() } as unknown as typeof playbackRef.current
    try {
      render(<TimelinePanel />)
      const strip = document.querySelector('[data-playhead-hit]') as HTMLElement

      fireEvent.pointerDown(strip, {
        button: 0,
        clientX: TRACK_HEADER_WIDTH + PPS_DEFAULT,
        clientY: 50,
        pointerId: 41,
      })
      fireEvent.pointerMove(strip, {
        clientX: TRACK_HEADER_WIDTH + 3 * PPS_DEFAULT,
        clientY: 50,
        pointerId: 41,
        buttons: 0,
      })
      expect(useEditorStore.getState().playhead).toBe(1)

      // The cleared ref lets a fresh press start cleanly.
      fireEvent.pointerDown(strip, {
        button: 0,
        clientX: TRACK_HEADER_WIDTH + PPS_DEFAULT,
        clientY: 50,
        pointerId: 42,
      })
      fireEvent.pointerMove(strip, {
        clientX: TRACK_HEADER_WIDTH + 2 * PPS_DEFAULT,
        clientY: 50,
        pointerId: 42,
        buttons: 1,
      })
      fireEvent.pointerUp(strip, { pointerId: 42 })
      expect(useEditorStore.getState().playhead).toBe(2)
    } finally {
      playbackRef.current = null
    }
  })
})

describe('compound sequence playhead', () => {
  const breadcrumbRect = {
    x: 0,
    y: 0,
    top: 0,
    bottom: 24,
    left: 0,
    right: 0,
    width: 0,
    height: 24,
    toJSON: () => ({}),
  } as DOMRect

  it('starts the line and grab strip below the breadcrumb', () => {
    const original = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.dataset.testid === 'sequence-breadcrumb') return breadcrumbRect
      return original.call(this)
    }
    try {
      useEditorStore.setState({
        doc: nestedDoc(),
        activeSequencePath: ['seq1'],
        playhead: 1,
        pxPerSec: PPS_DEFAULT,
        selections: [],
      })
      render(<TimelinePanel />)

      expect(screen.getByTestId('sequence-breadcrumb')).toBeInTheDocument()
      expect(screen.getByTestId('playhead-line').style.top).toBe('52px')
      const strip = document.querySelector('[data-playhead-hit]') as HTMLElement
      expect(strip.style.top).toBe('52px')
      expect(strip.style.height).toBe('44px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original
    }
  })

  it('clamps the playhead drag to the open child sequence, not the root', () => {
    useEditorStore.setState({
      doc: nestedDoc(),
      activeSequencePath: ['seq1'],
      playhead: 1,
      pxPerSec: PPS_DEFAULT,
      selections: [],
    })
    const seek = vi.fn((t: number) => useEditorStore.getState().setPlayhead(t))
    playbackRef.current = { seek, pause: vi.fn() } as unknown as typeof playbackRef.current
    try {
      render(<TimelinePanel />)
      const strip = document.querySelector('[data-playhead-hit]') as HTMLElement

      fireEvent.pointerDown(strip, {
        button: 0,
        clientX: TRACK_HEADER_WIDTH + PPS_DEFAULT,
        clientY: 50,
        pointerId: 11,
      })
      fireEvent.pointerMove(strip, {
        clientX: TRACK_HEADER_WIDTH + 8 * PPS_DEFAULT,
        clientY: 50,
        pointerId: 11,
        buttons: 1,
      })
      fireEvent.pointerUp(strip, { pointerId: 11 })

      expect(seek).toHaveBeenLastCalledWith(2)
      expect(useEditorStore.getState().playhead).toBe(2)
    } finally {
      playbackRef.current = null
    }
  })
})

describe('work-area bar drag', () => {
  function rangeTimeline() {
    const { doc, asset } = docWithClips()
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_range', mediaId: asset.id, start: 0, duration: 5, inPoint: 0 }),
    ]
    return doc
  }

  function mockSeek() {
    const seek = vi.fn((t: number) => useEditorStore.getState().setPlayhead(t))
    playbackRef.current = { seek, pause: vi.fn() } as unknown as typeof playbackRef.current
    return seek
  }

  it('slides the range from the bar without moving the playhead', () => {
    const doc = rangeTimeline()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 3
    useEditorStore.setState({ doc, playhead: 1, pxPerSec: PPS_DEFAULT, selections: [] })
    const seek = mockSeek()
    try {
      render(<TimelinePanel />)
      const before = useEditorStore.getState().past.length
      const body = screen.getByTestId('sequence-range-body')

      fireEvent.pointerDown(body, { button: 0, clientX: 200, clientY: 20, pointerId: 7 })
      fireEvent.pointerMove(window, {
        clientX: 200 + PPS_DEFAULT,
        clientY: 20,
        pointerId: 7,
      })
      fireEvent.pointerUp(window, { pointerId: 7 })

      const state = useEditorStore.getState()
      expect(seek).not.toHaveBeenCalled()
      expect(state.playhead).toBe(1)
      expect(state.doc.project.sequenceIn).toBeCloseTo(2)
      expect(state.doc.project.sequenceOut).toBeCloseTo(4)
      expect(state.past.length).toBe(before + 1)
    } finally {
      playbackRef.current = null
    }
  })

  it('consumes a full-sequence bar drag instead of scrubbing the ruler', () => {
    const doc = rangeTimeline()
    useEditorStore.setState({ doc, playhead: 1, pxPerSec: PPS_DEFAULT, selections: [] })
    const seek = mockSeek()
    try {
      render(<TimelinePanel />)
      const before = useEditorStore.getState().past.length
      const body = screen.getByTestId('sequence-range-body')

      fireEvent.pointerDown(body, { button: 0, clientX: 200, clientY: 20, pointerId: 8 })
      fireEvent.pointerMove(window, { clientX: 400, clientY: 20, pointerId: 8 })
      fireEvent.pointerUp(window, { pointerId: 8 })

      const state = useEditorStore.getState()
      expect(seek).not.toHaveBeenCalled()
      expect(state.playhead).toBe(1)
      expect(state.doc.project.sequenceIn).toBeUndefined()
      expect(state.doc.project.sequenceOut).toBeUndefined()
      expect(state.past.length).toBe(before)
    } finally {
      playbackRef.current = null
    }
  })
})

describe('ruler scrub (playhead drag) pointer ownership', () => {
  it('a foreign pointer move and release do not drive or end the scrub', () => {
    const onScrubStart = vi.fn()
    const onScrub = vi.fn()
    const onScrubEnd = vi.fn()
    render(
      <Ruler
        width={800}
        pxPerSec={PPS_DEFAULT}
        onScrubStart={onScrubStart}
        onScrub={onScrub}
        onScrubEnd={onScrubEnd}
      />,
    )
    const rulerEl = document.querySelector('[role="slider"]')
    if (!rulerEl) throw new Error('ruler not rendered')

    fireEvent.pointerDown(rulerEl, { button: 0, clientX: 10, pointerId: 5 })
    expect(onScrubStart).toHaveBeenCalledTimes(1)

    // The owner's move seeks.
    fireEvent.pointerMove(rulerEl, { clientX: 40, pointerId: 5 })
    expect(onScrub).toHaveBeenCalledTimes(1)

    // A second finger over the ruler must not seek, and its release must not
    // end the scrub the first finger is still performing.
    fireEvent.pointerMove(rulerEl, { clientX: 200, pointerId: 9 })
    fireEvent.pointerUp(rulerEl, { pointerId: 9 })
    expect(onScrub).toHaveBeenCalledTimes(1)
    expect(onScrubEnd).not.toHaveBeenCalled()

    // The owner keeps driving and ends the scrub.
    fireEvent.pointerMove(rulerEl, { clientX: 60, pointerId: 5 })
    expect(onScrub).toHaveBeenCalledTimes(2)
    fireEvent.pointerUp(rulerEl, { pointerId: 5 })
    expect(onScrubEnd).toHaveBeenCalledTimes(1)
  })

  it('a new pointerdown reclaims a scrub whose pointer never released', () => {
    const onScrubEnd = vi.fn()
    const onScrub = vi.fn()
    const noop = vi.fn()
    render(
      <Ruler
        width={800}
        pxPerSec={PPS_DEFAULT}
        onScrubStart={noop}
        onScrub={onScrub}
        onScrubEnd={onScrubEnd}
      />,
    )
    const rulerEl = document.querySelector('[role="slider"]')
    if (!rulerEl) throw new Error('ruler not rendered')

    // Pointer 5 starts a scrub and is never released (its pointerup was lost).
    fireEvent.pointerDown(rulerEl, { button: 0, clientX: 10, pointerId: 5 })
    // A fresh pointer must recover rather than be refused, or the ruler would
    // stay dead for the rest of the session.
    fireEvent.pointerDown(rulerEl, { button: 0, clientX: 20, pointerId: 6 })
    fireEvent.pointerMove(rulerEl, { clientX: 30, pointerId: 6 })
    expect(onScrub).toHaveBeenCalledTimes(1)
    fireEvent.pointerUp(rulerEl, { pointerId: 6 })
    expect(onScrubEnd).toHaveBeenCalledTimes(1)
  })
})

describe('timeline snapping to the live playhead (0.29.5)', () => {
  const RULER_HEIGHT = 28
  const LANE_Y = 10
  const PPS = PPS_DEFAULT

  function snapDoc(start: number, duration: number) {
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'snap.mp4' })
    const track = createTrack('video', 1)
    track.clips = [createClip({ id: 'clip_snap', mediaId: asset.id, start, duration, inPoint: 0 })]
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [asset],
    }
    return { doc, asset }
  }

  it('a clip move lands its head exactly on the playhead and sets the guide', () => {
    const { doc } = snapDoc(5, 1)
    useEditorStore.setState({ doc, playhead: 3, snapEnabled: true, snapLine: null })
    render(<TimelinePanel />)

    // -2.08s at 80px/s puts the head at 2.92s: 6.4px from the playhead at 3s.
    fireEvent.pointerDown(screen.getByTestId('clip-clip_snap'), {
      button: 0,
      pointerId: 3,
      clientX: 400,
      clientY: RULER_HEIGHT + LANE_Y,
    })
    fireEvent.pointerMove(window, {
      pointerId: 3,
      clientX: 400 - 2.08 * PPS,
      clientY: RULER_HEIGHT + LANE_Y,
    })

    const state = useEditorStore.getState()
    expect(state.doc.project.tracks[0].clips[0].start).toBe(3)
    expect(state.snapLine).toBe(3)
    fireEvent.pointerUp(window, { pointerId: 3 })
  })

  it('a trim end lands on the playhead and sets the guide', () => {
    const { doc } = snapDoc(0.5, 2)
    useEditorStore.setState({ doc, playhead: 3, snapEnabled: true, snapLine: null })
    render(<TimelinePanel />)

    // The clip ends at 2.5s; +0.58s proposes 3.08s, 6.4px past the playhead.
    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      pointerId: 4,
      clientX: 400,
      clientY: RULER_HEIGHT + LANE_Y,
    })
    fireEvent.pointerMove(window, {
      pointerId: 4,
      clientX: 400 + 0.58 * PPS,
      clientY: RULER_HEIGHT + LANE_Y,
    })

    const state = useEditorStore.getState()
    expect(state.doc.project.tracks[0].clips[0].duration).toBe(2.5)
    expect(state.snapLine).toBe(3)
    fireEvent.pointerUp(window, { pointerId: 4 })
  })

  it('a media drop lands at the playhead, not the raw pointer time', () => {
    const { doc, asset } = snapDoc(6, 3)
    const incoming = createMediaAsset({ kind: 'video', name: 'drop.mp4', duration: 3 })
    doc.media.push(incoming)
    useEditorStore.setState({ doc, playhead: 2, snapEnabled: true, dropMode: 'place' })
    render(<TimelinePanel />)

    const content = document.querySelector('[data-timeline-scroll] > div')
    if (!content) throw new Error('timeline content not rendered')
    const dataTransfer = {
      types: ['application/x-media-id', `application/x-media-kind-${incoming.kind}`],
      getData: (key: string) => (key === 'application/x-media-id' ? incoming.id : '1'),
      dropEffect: 'copy',
      effectAllowed: 'copy',
    }
    // 2.08s is 6px from the playhead: inside the 8px threshold.
    const event = new MouseEvent('drop', {
      bubbles: true,
      cancelable: true,
      clientX: TRACK_HEADER_WIDTH + 2.08 * PPS,
      clientY: RULER_HEIGHT + 32,
    })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    fireEvent(content, event)

    const placed = useEditorStore
      .getState()
      .doc.project.tracks[0].clips.find((c) => c.mediaId === incoming.id)
    expect(placed?.start).toBe(2)
    expect(asset.id).not.toBe(incoming.id)
  })
})

describe('drag commit path (transient gesture -> one undo entry)', () => {
  it('commitTransient lands the moved clip and exactly one history entry', () => {
    const { doc, asset, trackId } = docWithClips()
    doc.project.tracks[0].clips = [
      { id: 'clip_x', trackId, mediaId: asset.id, start: 1, duration: 5, inPoint: 0 } as Clip,
    ]
    useEditorStore.setState({ doc })
    const before = editorStore.getState().past.length

    // The gesture lifecycle ClipView drives: begin, transient moves, commit.
    editorStore.getState().beginTransient()
    editorStore.getState().applyTransient({ type: 'moveClip', clipId: 'clip_x', trackId, start: 4 })
    editorStore.getState().commitTransient()

    const after = editorStore.getState()
    expect(after.past.length).toBe(before + 1)
    const clip = after.doc.project.tracks[0].clips[0]
    expect(clip.start).toBe(4)
  })

  it('cancelTransient restores the base doc (refused drop)', () => {
    const { doc, asset, trackId } = docWithClips()
    doc.project.tracks[0].clips = [
      { id: 'clip_x', trackId, mediaId: asset.id, start: 1, duration: 5, inPoint: 0 } as Clip,
    ]
    useEditorStore.setState({ doc })
    const before = editorStore.getState().past.length

    editorStore.getState().beginTransient()
    editorStore.getState().applyTransient({ type: 'moveClip', clipId: 'clip_x', trackId, start: 9 })
    editorStore.getState().cancelTransient()

    const after = editorStore.getState()
    expect(after.past.length).toBe(before) // no history entry for a refused drop
    expect(after.doc.project.tracks[0].clips[0].start).toBe(1)
  })

  it('a foreign pointer release does not end the clip drag it does not own', () => {
    const { doc, asset, trackId } = docWithClips()
    doc.project.tracks[0].clips = [
      { id: 'clip_x', trackId, mediaId: asset.id, start: 1, duration: 5, inPoint: 0 } as Clip,
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    const startNow = () => useEditorStore.getState().doc.project.tracks[0].clips[0].start
    const pastBefore = useEditorStore.getState().past.length
    const RULER_HEIGHT = 28

    fireEvent.pointerDown(screen.getByTestId('clip-clip_x'), {
      button: 0,
      pointerId: 5,
      clientX: 100,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 180, clientY: RULER_HEIGHT + 10 })
    expect(startNow()).toBe(2)

    // A second pointer lifts: the gesture survives, the owning pointer keeps
    // driving it and lands the commit.
    fireEvent.pointerUp(window, { pointerId: 9 })
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 260, clientY: RULER_HEIGHT + 10 })
    expect(startNow()).toBe(3)
    fireEvent.pointerUp(window, { pointerId: 5 })
    expect(useEditorStore.getState().past.length).toBe(pastBefore + 1)
  })

  it('a foreign commit mid-clip-drag rolls the clip back and refuses later frames', () => {
    const { doc, asset, trackId } = docWithClips()
    doc.project.tracks[0].clips = [
      { id: 'clip_x', trackId, mediaId: asset.id, start: 1, duration: 5, inPoint: 0 } as Clip,
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    const startNow = () => useEditorStore.getState().doc.project.tracks[0].clips[0].start
    const pastBefore = useEditorStore.getState().past.length
    const RULER_HEIGHT = 28

    fireEvent.pointerDown(screen.getByTestId('clip-clip_x'), {
      button: 0,
      clientX: 100,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, { clientX: 180, clientY: RULER_HEIGHT + 10 })
    expect(startNow()).toBe(2) // +80 px at 80 px/s

    // A foreign commit (keyboard delete, menu action, ...) resolves the gesture
    // first: the in-flight frame rolls back before the history snapshot.
    useEditorStore.getState().apply({ type: 'setClipMuted', clipId: 'clip_x', muted: true })
    expect(useEditorStore.getState().past.length).toBe(pastBefore + 1)
    expect(startNow()).toBe(1)

    // The stale drag's remaining frames must be refused, or they would mutate
    // the doc with no undo entry behind them.
    fireEvent.pointerMove(window, { clientX: 500, clientY: RULER_HEIGHT + 10 })
    expect(startNow()).toBe(1)
    expect(useEditorStore.getState().past.length).toBe(pastBefore + 1)
    fireEvent.pointerUp(window)
  })

  it('a stale clip release does not commit a replacement gesture', () => {
    const { doc, asset, trackId } = docWithClips()
    doc.project.tracks[0].clips = [
      createClip({ id: 'clip_x', mediaId: asset.id, start: 1, duration: 5, inPoint: 0 }),
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    const RULER_HEIGHT = 28
    fireEvent.pointerDown(screen.getByTestId('clip-clip_x'), {
      button: 0,
      pointerId: 5,
      clientX: 100,
      clientY: RULER_HEIGHT + 10,
    })
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 180, clientY: RULER_HEIGHT + 10 })
    expect(isTransientActive()).toBe(true)

    useEditorStore.getState().apply({ type: 'setClipMuted', clipId: 'clip_x', muted: true })
    expect(isTransientActive()).toBe(false)
    const pastAfterApply = useEditorStore.getState().past.length

    const replacement = useEditorStore.getState().beginTransient(99)
    expect(replacement).not.toBeNull()
    useEditorStore.getState().applyTransient({
      type: 'moveClip',
      clipId: 'clip_x',
      trackId,
      start: 4,
    })

    fireEvent.pointerUp(window, { pointerId: 5 })

    // The stale release neither commits nor cancels the replacement.
    expect(isTransientActive()).toBe(true)
    expect(currentTransientToken()).toBe(replacement)
    expect(useEditorStore.getState().past.length).toBe(pastAfterApply)
    expect(useEditorStore.getState().doc.project.tracks[0].clips[0].start).toBe(4)
    useEditorStore.getState().cancelTransient()
  })

  it('dragging via applyTransient does NOT push history until commit', () => {
    const { doc, asset, trackId } = docWithClips()
    doc.project.tracks[0].clips = [
      { id: 'clip_x', trackId, mediaId: asset.id, start: 1, duration: 5, inPoint: 0 } as Clip,
    ]
    useEditorStore.setState({ doc })
    const before = editorStore.getState().past.length

    editorStore.getState().beginTransient()
    for (const start of [2, 3, 4, 5]) {
      editorStore.getState().applyTransient({ type: 'moveClip', clipId: 'clip_x', trackId, start })
    }
    expect(editorStore.getState().past.length).toBe(before)
    editorStore.getState().commitTransient()
    expect(editorStore.getState().past.length).toBe(before + 1)
  })
})

describe('audio mute badge (0.29.5)', () => {
  const RULER_HEIGHT = 28
  const LANE_Y = 10

  function mutedPairDoc() {
    const asset = createMediaAsset({ kind: 'video', duration: 10, name: 'pair.mp4' })
    const videoTrack = createTrack('video', 1)
    const audioTrack = createTrack('audio', 1)
    videoTrack.clips = [
      createClip({
        id: 'clip_v',
        linkId: 'link_1',
        mediaId: asset.id,
        start: 0,
        duration: 2,
        inPoint: 0,
      }),
    ]
    audioTrack.clips = [
      createClip({
        id: 'clip_a',
        linkId: 'link_1',
        mediaId: asset.id,
        start: 0,
        duration: 2,
        inPoint: 0,
        audioOnly: true,
      }),
    ]
    const doc: Doc = {
      project: {
        tracks: [videoTrack, audioTrack],
        id: 'p_test',
        name: 'test',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [asset],
    }
    return { doc }
  }

  it('badges both link halves, survives a re-render, and clears with the store', () => {
    const { doc } = mutedPairDoc()
    useEditorStore.setState({ doc, audioMutedClipIds: ['clip_a'], selection: null, selections: [] })
    const { rerender } = render(<TimelinePanel />)

    expect(screen.getByTestId('clip-audio-muted-clip_a')).toHaveTextContent('AUDIO MUTED')
    expect(screen.getByTestId('clip-audio-muted-clip_v')).toHaveTextContent('AUDIO MUTED')
    // The label row is pointer-events-none; the badge must opt back in or a
    // real mouse click can never reach its handler.
    expect(screen.getByTestId('clip-audio-muted-clip_v')).toHaveClass('pointer-events-auto')

    rerender(<TimelinePanel />)
    expect(screen.getByTestId('clip-audio-muted-clip_v')).toBeInTheDocument()

    // Clicking the badge retries the carrier and never changes the selection.
    const before = useEditorStore.getState().selections
    fireEvent.pointerDown(screen.getByTestId('clip-audio-muted-clip_v'), {
      button: 0,
      clientX: TRACK_HEADER_WIDTH + 10,
      clientY: RULER_HEIGHT + LANE_Y,
    })
    fireEvent.click(screen.getByTestId('clip-audio-muted-clip_v'))
    expect(useEditorStore.getState().selections).toEqual(before)

    act(() => useEditorStore.getState().setAudioMuted('clip_a', false))
    expect(screen.queryByTestId('clip-audio-muted-clip_a')).not.toBeInTheDocument()
    expect(screen.queryByTestId('clip-audio-muted-clip_v')).not.toBeInTheDocument()
  })
})

describe('timeline content width', () => {
  it('reaches a sequence marker parked past the last clip', () => {
    const { doc } = docWithClips()
    doc.project.tracks[0].clips = [createClip({ id: 'clip_x', start: 1, duration: 5, inPoint: 0 })]
    // 40 s is far past the 6 s sequence end (and past the 20 s tail padding):
    // without the markersEnd term the tab would be parked off-screen.
    doc.project.markers = [{ id: 'm1', time: 40 }]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    const content = document.querySelector('[data-timeline-scroll]')!
      .firstElementChild as HTMLElement
    expect(Number.parseFloat(content.style.width)).toBeGreaterThanOrEqual(
      TRACK_HEADER_WIDTH + 40 * PPS_DEFAULT,
    )
  })
})

describe('track targeting UI', () => {
  function pairDoc() {
    const asset = createMediaAsset({ kind: 'video', duration: 4, name: 'pair.mp4' })
    const videoTrack = createTrack('video', 1)
    const audioTrack = createTrack('audio', 1)
    const video = createClip({
      id: 'ui_v',
      linkId: 'link_ui',
      mediaId: asset.id,
      start: 0,
      duration: 2,
      inPoint: 0,
    })
    const twin = createClip({
      id: 'ui_a',
      linkId: 'link_ui',
      mediaId: asset.id,
      start: 0,
      duration: 2,
      inPoint: 0,
      audioOnly: true,
    })
    videoTrack.clips = [video]
    audioTrack.clips = [twin]
    const doc: Doc = {
      project: {
        tracks: [videoTrack, audioTrack],
        id: 'p_test',
        name: 'test',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [asset],
    }
    return { doc, videoTrack, audioTrack, video, twin }
  }

  function openTrackMenu(trackId: string) {
    fireEvent.contextMenu(screen.getByTestId(`track-header-${trackId}`))
  }

  function clickMenuItem(testId: string) {
    const item = screen.getByTestId(testId)
    fireEvent.pointerDown(item, { button: 0 })
    fireEvent.pointerUp(item, { button: 0 })
    fireEvent.click(item, { button: 0 })
  }

  it('the header exposes the target state and dims the kind icon', () => {
    const { doc, videoTrack } = pairDoc()
    useEditorStore.setState({ doc, untargetedTracks: [] })
    render(<TimelinePanel />)
    const header = screen.getByTestId(`track-header-${videoTrack.id}`)
    expect(header).toHaveAttribute('data-targeted', 'true')
    expect(header.querySelector('svg')?.getAttribute('class')).not.toMatch(/opacity-40/)

    act(() => {
      useEditorStore.setState({ untargetedTracks: [videoTrack.id] })
    })
    const untargetedHeader = screen.getByTestId(`track-header-${videoTrack.id}`)
    expect(untargetedHeader).toHaveAttribute('data-targeted', 'false')
    expect(untargetedHeader.querySelector('svg')?.getAttribute('class')).toMatch(/opacity-40/)
  })

  it('the checkbox item drives the store and reflects the state', () => {
    const { doc, videoTrack } = pairDoc()
    useEditorStore.setState({ doc, untargetedTracks: [] })
    render(<TimelinePanel />)

    openTrackMenu(videoTrack.id)
    clickMenuItem('track-menu-target')
    expect(useEditorStore.getState().untargetedTracks).toEqual([videoTrack.id])

    openTrackMenu(videoTrack.id)
    expect(screen.getByTestId('track-menu-target')).toHaveAttribute('aria-checked', 'false')
  })

  it('Select Track Clips takes the lane plus its cross-lane twin', () => {
    const { doc, videoTrack, audioTrack, video, twin } = pairDoc()
    useEditorStore.setState({ doc, untargetedTracks: [] })
    render(<TimelinePanel />)

    openTrackMenu(videoTrack.id)
    clickMenuItem('track-menu-select')
    expect(useEditorStore.getState().selections).toEqual([video.id, twin.id])

    openTrackMenu(audioTrack.id)
    clickMenuItem('track-menu-select')
    expect(useEditorStore.getState().selections).toEqual([twin.id, video.id])
  })

  it('Select Track Clips is disabled on an empty lane', () => {
    const track = createTrack('video', 1)
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [],
    }
    useEditorStore.setState({ doc, untargetedTracks: [] })
    render(<TimelinePanel />)

    openTrackMenu(track.id)
    expect(screen.getByTestId('track-menu-select')).toHaveAttribute('aria-disabled', 'true')
  })
})

/**
 * Lane-drop routing by placement mode (0.7.2): `handleDrop` runs the planner
 * selected by `store.dropMode`, refuses a wrong-kind lane in the two new
 * modes (today's silent relocation survives only in `place`), and keeps the
 * edge strip a create-track target that ignores the mode.
 *
 * Driven through a REAL React drop: a MouseEvent-based `drop` carrying a
 * DataTransfer-shaped stub (jsdom has no DragEvent/DataTransfer ctors, and
 * fireEvent's plain drop drops the coordinates). jsdom reports zero-size
 * rects, so the content origin is (0, 0): `clientX = header + t * pps` lands
 * at second `t`, `clientY = ruler + y` lands `y` px into the rows region (row
 * 0 is a 64px video row; the edge strips are the first/last 12px).
 */
describe('lane-drop routing by placement mode (0.7.2)', () => {
  const RULER_HEIGHT = 28
  const PPS = PPS_DEFAULT

  const atX = (t: number) => TRACK_HEADER_WIDTH + t * PPS
  const atRowY = (y: number) => RULER_HEIGHT + y

  function fireLaneDrop(asset: MediaAsset, x: number, y: number) {
    const content = document.querySelector('[data-timeline-scroll] > div')
    if (!content) throw new Error('timeline content not rendered')
    const dataTransfer = {
      types: ['application/x-media-id', `application/x-media-kind-${asset.kind}`],
      getData: (key: string) => (key === 'application/x-media-id' ? asset.id : '1'),
      dropEffect: 'copy',
      effectAllowed: 'copy',
    }
    const event = new MouseEvent('drop', {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    fireEvent(content, event)
  }

  /** One video lane with `clips` on a 10s asset, plus a 3s drop candidate. */
  function dropDoc(clips: { id: string; start: number; duration: number }[]) {
    const media = createMediaAsset({ kind: 'video', name: 'land.mp4', duration: 10 })
    const incoming = createMediaAsset({ kind: 'video', name: 'drop.mp4', duration: 3 })
    const track = createTrack('video', 1)
    track.clips = clips.map((c) =>
      createClip({ id: c.id, mediaId: media.id, start: c.start, duration: c.duration }),
    )
    const doc: Doc = {
      project: { tracks: [track], id: 'p_test', name: 'test', width: 1920, height: 1080, fps: 30 },
      media: [media, incoming],
    }
    return { doc, media, incoming, track }
  }

  beforeEach(() => {
    vi.mocked(toast).mockClear()
  })

  it('insert mode drives the planner: downstream clips shift, then the drop places', () => {
    const { doc, incoming, track } = dropDoc([{ id: 'c1', start: 6, duration: 3 }])
    useEditorStore.setState({ doc, dropMode: 'insert' })
    render(<TimelinePanel />)

    fireLaneDrop(incoming, atX(2), atRowY(32)) // 64px row: 32 is its middle

    const clips = useEditorStore.getState().doc.project.tracks[0].clips
    expect(clips.find((c) => c.id === 'c1')!.start).toBe(9) // 6 + span 3
    const placed = clips.find((c) => c.mediaId === incoming.id)!
    expect(placed).toMatchObject({ start: 2, duration: 3 })
    expect(useEditorStore.getState().past).toHaveLength(1) // one undo step
    expect(track.clips.find((c) => c.id === 'c1')!.start).toBe(6) // input untouched
  })

  it('overwrite mode drives the planner: the covered span is replaced', () => {
    const { doc, incoming } = dropDoc([{ id: 'c1', start: 0, duration: 4 }])
    useEditorStore.setState({ doc, dropMode: 'overwrite' })
    render(<TimelinePanel />)

    fireLaneDrop(incoming, atX(1), atRowY(32)) // window [1, 4]

    const clips = useEditorStore.getState().doc.project.tracks[0].clips
    const c1 = clips.find((c) => c.id === 'c1')!
    expect(c1.start + c1.duration).toBeCloseTo(1, 6) // tail trimmed to the edit point
    const placed = clips.find((c) => c.mediaId === incoming.id)!
    expect(placed).toMatchObject({ start: 1, duration: 3 })
    expect(useEditorStore.getState().past).toHaveLength(1)
  })

  it('place mode keeps the plain drop: no displacement at all', () => {
    const { doc, incoming } = dropDoc([{ id: 'c1', start: 6, duration: 3 }])
    useEditorStore.setState({ doc, dropMode: 'place' })
    render(<TimelinePanel />)

    fireLaneDrop(incoming, atX(2), atRowY(32))

    const clips = useEditorStore.getState().doc.project.tracks[0].clips
    expect(clips.find((c) => c.id === 'c1')!.start).toBe(6) // NOT shifted
    const placed = clips.find((c) => c.mediaId === incoming.id)!
    expect(placed).toMatchObject({ start: 2, duration: 3 })
    expect(useEditorStore.getState().past).toHaveLength(1)
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
  })

  it('a wrong-kind lane drop toasts and writes NOTHING in insert mode', () => {
    const { doc } = dropDoc([])
    const audioAsset = createMediaAsset({ kind: 'audio', name: 'a.wav', duration: 3 })
    doc.media.push(audioAsset)
    useEditorStore.setState({ doc, dropMode: 'insert' })
    render(<TimelinePanel />)

    fireLaneDrop(audioAsset, atX(2), atRowY(32)) // video-only lane

    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast)).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Incompatible track' }),
    )
    expect(useEditorStore.getState().doc.project.tracks).toHaveLength(1)
    expect(useEditorStore.getState().doc.project.tracks[0].clips).toHaveLength(0)
    expect(useEditorStore.getState().past).toHaveLength(0)
  })

  it('a wrong-kind lane drop toasts and writes NOTHING in overwrite mode', () => {
    const { doc } = dropDoc([])
    const audioAsset = createMediaAsset({ kind: 'audio', name: 'a.wav', duration: 3 })
    doc.media.push(audioAsset)
    useEditorStore.setState({ doc, dropMode: 'overwrite' })
    render(<TimelinePanel />)

    fireLaneDrop(audioAsset, atX(2), atRowY(32))

    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1)
    expect(useEditorStore.getState().doc.project.tracks[0].clips).toHaveLength(0)
    expect(useEditorStore.getState().past).toHaveLength(0)
  })

  it('insert mode refuses a wrong-kind lane even when a COMPATIBLE lane exists', () => {
    // The legacy relocation would have somewhere to go here, so this pins the
    // behavior change itself: in the two new modes the pointed lane decides,
    // and a compatible lane sitting right there does NOT rescue the drop.
    const { doc } = dropDoc([])
    doc.project.tracks.push(createTrack('audio', 1))
    const audioAsset = createMediaAsset({ kind: 'audio', name: 'a.wav', duration: 3 })
    doc.media.push(audioAsset)
    useEditorStore.setState({ doc, dropMode: 'insert' })
    render(<TimelinePanel />)

    fireLaneDrop(audioAsset, atX(2), atRowY(32)) // row 0 is the video lane

    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Incompatible track',
        description: 'audio material cannot go on a video track',
      }),
    )
    const tracks = useEditorStore.getState().doc.project.tracks
    expect(tracks[0].clips).toHaveLength(0)
    expect(tracks[1].clips).toHaveLength(0) // NOT relocated onto the audio lane
    expect(useEditorStore.getState().past).toHaveLength(0)
  })

  it('insert mode refuses a sub-floor placement span before anything is written', () => {
    // A 0.05s import is readable but not placeable: the span pre-check runs
    // before the planner, so no shift, no placement and no history entry.
    const { doc } = dropDoc([{ id: 'c1', start: 6, duration: 3 }])
    const tiny = createMediaAsset({ kind: 'video', name: 'tiny.mp4', duration: 0.05 })
    doc.media.push(tiny)
    useEditorStore.setState({ doc, dropMode: 'insert' })
    render(<TimelinePanel />)

    fireLaneDrop(tiny, atX(2), atRowY(32))

    expect(vi.mocked(toast)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Placement refused',
        description: 'Placement span is shorter than the minimum',
      }),
    )
    const clips = useEditorStore.getState().doc.project.tracks[0].clips
    expect(clips.find((c) => c.id === 'c1')!.start).toBe(6) // downstream clip NOT shifted
    expect(clips).toHaveLength(1) // nothing placed
    expect(useEditorStore.getState().past).toHaveLength(0)
  })

  it('the SAME wrong-kind drop in place mode keeps the relocation fallback', () => {
    const { doc } = dropDoc([])
    const audioAsset = createMediaAsset({ kind: 'audio', name: 'a.wav', duration: 3 })
    doc.media.push(audioAsset)
    useEditorStore.setState({ doc, dropMode: 'place' })
    render(<TimelinePanel />)

    fireLaneDrop(audioAsset, atX(2), atRowY(32)) // pointed video lane does not fit

    // No audio lane exists, so the fallback creates one and places there.
    const tracks = useEditorStore.getState().doc.project.tracks
    expect(tracks).toHaveLength(2)
    expect(tracks[1].kind).toBe('audio')
    expect(tracks[1].clips).toHaveLength(1)
    expect(tracks[0].clips).toHaveLength(0) // the video lane stayed empty
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
    expect(useEditorStore.getState().past).toHaveLength(1)
  })

  it('the edge strip still creates a track and ignores the placement mode', () => {
    const { doc, incoming } = dropDoc([{ id: 'c1', start: 6, duration: 3 }])
    useEditorStore.setState({ doc, dropMode: 'insert' })
    render(<TimelinePanel />)

    fireLaneDrop(incoming, atX(2), atRowY(2)) // top edge strip of row 0

    const tracks = useEditorStore.getState().doc.project.tracks
    expect(tracks).toHaveLength(2)
    expect(tracks[0]).toMatchObject({ kind: 'video' }) // created ABOVE row 0
    expect(tracks[0].clips).toHaveLength(1)
    expect(tracks[1].clips.find((c) => c.id === 'c1')!.start).toBe(6) // no shift
    expect(useEditorStore.getState().past).toHaveLength(1)
  })
})

describe('track solo and lock controls (0.14.0)', () => {
  function controlsDoc(lockedVideo = false) {
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'demo.mp4' })
    const video = createTrack('video', 1, { id: 'ui_v', locked: lockedVideo })
    video.clips = [
      createClip({ id: 'ui_vc', mediaId: asset.id, start: 1, duration: 5, inPoint: 0 }),
    ]
    const audio = createTrack('audio', 1, { id: 'ui_a' })
    const text = createTrack('text', 1, { id: 'ui_t' })
    const doc: Doc = {
      project: {
        tracks: [text, video, audio],
        id: 'p_controls',
        name: 'controls',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [asset],
    }
    return { doc, asset, video, audio, text }
  }

  const RULER_HEIGHT = 28

  function clickMenuItem(testId: string) {
    const item = screen.getByTestId(testId)
    fireEvent.pointerDown(item, { button: 0 })
    fireEvent.pointerUp(item, { button: 0 })
    fireEvent.click(item, { button: 0 })
  }

  it('shows M/S on audio only and a lock control on every kind', () => {
    const { doc } = controlsDoc()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    expect(screen.getByTestId('track-solo-ui_a')).toBeInTheDocument()
    expect(screen.getByTestId('track-mute-ui_a')).toHaveTextContent('M')
    expect(screen.queryByTestId('track-solo-ui_v')).not.toBeInTheDocument()
    expect(screen.queryByTestId('track-solo-ui_t')).not.toBeInTheDocument()
    for (const id of ['ui_v', 'ui_a', 'ui_t']) {
      expect(screen.getByTestId(`track-lock-${id}`)).toBeInTheDocument()
    }
    // The 168px header keeps 24px hit targets for every control.
    expect(TRACK_HEADER_WIDTH).toBe(168)
    for (const id of ['track-mute-ui_a', 'track-solo-ui_a', 'track-lock-ui_a']) {
      expect(screen.getByTestId(id).className).toContain('size-6')
    }
  })

  it('S writes solo, reflects aria-pressed, and undo restores it', () => {
    const { doc } = controlsDoc()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)
    const solo = screen.getByTestId('track-solo-ui_a')
    expect(solo).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(solo)
    const track = () => useEditorStore.getState().doc.project.tracks.find((t) => t.id === 'ui_a')!
    expect(track().solo).toBe(true)
    expect(screen.getByTestId('track-solo-ui_a')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('track-solo-ui_a')).toHaveAccessibleName('Unsolo A1')
    act(() => useEditorStore.getState().undo())
    // Undo restores the exact pre-command track: absent means false.
    expect(track().solo).toBeUndefined()
    expect(screen.getByTestId('track-solo-ui_a')).toHaveAttribute('aria-pressed', 'false')
  })

  it('the lock control is visible without hovering and toggles both ways', () => {
    const { doc } = controlsDoc()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)
    const lock = screen.getByTestId('track-lock-ui_v')
    expect(lock).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(lock)
    expect(useEditorStore.getState().doc.project.tracks.find((t) => t.id === 'ui_v')?.locked).toBe(
      true,
    )
    expect(screen.getByTestId('track-lock-ui_v')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('track-lock-ui_v').className).toContain('text-amber-400')
    expect(screen.getByTestId('track-header-ui_v')).toHaveAttribute('data-locked', 'true')
    expect(document.querySelector('[data-lane-id="ui_v"]')).toHaveAttribute('data-locked', 'true')
    fireEvent.click(screen.getByTestId('track-lock-ui_v'))
    expect(useEditorStore.getState().doc.project.tracks.find((t) => t.id === 'ui_v')?.locked).toBe(
      false,
    )
  })

  it('context menu offers Solo Track on audio, Lock Track on every lane, and keeps Target', () => {
    const { doc } = controlsDoc()
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    fireEvent.contextMenu(screen.getByTestId('track-header-ui_a'))
    expect(screen.getByTestId('track-menu-solo')).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('track-menu-lock')).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('track-menu-target')).toBeInTheDocument()
    clickMenuItem('track-menu-solo')
    expect(useEditorStore.getState().doc.project.tracks.find((t) => t.id === 'ui_a')?.solo).toBe(
      true,
    )

    fireEvent.contextMenu(screen.getByTestId('track-header-ui_v'))
    expect(screen.queryByTestId('track-menu-solo')).not.toBeInTheDocument()
    expect(screen.getByTestId('track-menu-lock')).toBeInTheDocument()
    clickMenuItem('track-menu-lock')
    expect(useEditorStore.getState().doc.project.tracks.find((t) => t.id === 'ui_v')?.locked).toBe(
      true,
    )
  })

  it('keeps the group rename dialog and draft open when the name is refused', async () => {
    const doc = createDoc()
    doc.project.tracks[0].groupId = 'grp_a'
    doc.project.tracks[1].groupId = 'grp_b'
    doc.project.trackGroups = [
      { id: 'grp_a', name: 'Hero' },
      { id: 'grp_b', name: 'Other' },
    ]
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    const chip = screen.getByTestId(`track-group-${doc.project.tracks[0].id}`)
    fireEvent.pointerDown(chip, { button: 0 })
    const rename = await screen.findByTestId('group-rename')
    clickMenuItem('group-rename')
    const input = await screen.findByLabelText('Group name')
    fireEvent.change(input, { target: { value: 'Other' } })
    fireEvent.click(screen.getByTestId('track-group-rename-save'))

    expect(await screen.findByTestId('track-group-rename-error')).toHaveTextContent(
      /already exists/,
    )
    expect(screen.getByLabelText('Group name')).toHaveValue('Other')
    expect(useEditorStore.getState().doc.project.trackGroups![0].name).toBe('Hero')
    expect(rename).toBeDefined()
  })

  it('a locked clip refuses a drag before any transient starts', () => {
    const { doc } = controlsDoc(true)
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)
    const startNow = () => useEditorStore.getState().doc.project.tracks[1].clips[0].start
    const pastBefore = useEditorStore.getState().past.length
    vi.mocked(toast).mockClear()

    fireEvent.pointerDown(screen.getByTestId('clip-ui_vc'), {
      button: 0,
      pointerId: 11,
      clientX: 100,
      clientY: RULER_HEIGHT + 10 + 40,
    })
    fireEvent.pointerMove(window, {
      pointerId: 11,
      clientX: 180,
      clientY: RULER_HEIGHT + 10 + 40,
    })
    expect(startNow()).toBe(1)
    expect(isTransientActive()).toBe(false)
    expect(useEditorStore.getState().past.length).toBe(pastBefore)
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Track locked',
        description: 'Track V1 is locked. Unlock it to edit its clips.',
      }),
    )
    fireEvent.pointerUp(window, { pointerId: 11 })
  })

  it('a locked clip refuses a trim at pointerdown', () => {
    const { doc } = controlsDoc(true)
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)
    const durationNow = () => useEditorStore.getState().doc.project.tracks[1].clips[0].duration
    const pastBefore = useEditorStore.getState().past.length
    vi.mocked(toast).mockClear()

    fireEvent.pointerDown(screen.getByLabelText('Trim clip end'), {
      button: 0,
      pointerId: 12,
      clientX: 700,
      clientY: RULER_HEIGHT + 10 + 40,
    })
    fireEvent.pointerMove(window, {
      pointerId: 12,
      clientX: 780,
      clientY: RULER_HEIGHT + 10 + 40,
    })
    expect(durationNow()).toBe(5)
    expect(isTransientActive()).toBe(false)
    expect(useEditorStore.getState().past.length).toBe(pastBefore)
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Track locked' }))
    fireEvent.pointerUp(window, { pointerId: 12 })
  })

  it('a locked destination refuses the drop and rolls back an earlier time shift', () => {
    const asset = createMediaAsset({ kind: 'video', duration: 30, name: 'demo.mp4' })
    const v1 = createTrack('video', 1, { id: 'dv1' })
    v1.clips = [createClip({ id: 'dc1', mediaId: asset.id, start: 2, duration: 2, inPoint: 0 })]
    const v2 = createTrack('video', 2, { id: 'dv2', locked: true })
    const doc: Doc = {
      project: {
        tracks: [v1, v2],
        id: 'p_dest',
        name: 'dest',
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [asset],
    }
    useEditorStore.setState({ doc })
    render(<TimelinePanel />)

    // jsdom has no layout: give the two lanes real boxes so the drag can cross.
    const stubLane = (id: string, top: number, bottom: number) => {
      const el = document.querySelector(`[data-lane-id="${id}"]`) as HTMLElement
      el.getBoundingClientRect = () =>
        ({
          left: 0,
          right: 800,
          top,
          bottom,
          width: 800,
          height: bottom - top,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect
    }
    stubLane('dv1', 0, 40)
    stubLane('dv2', 40, 80)

    vi.mocked(toast).mockClear()
    const clipStart = () => useEditorStore.getState().doc.project.tracks[0].clips[0].start

    fireEvent.pointerDown(screen.getByTestId('clip-dc1'), {
      button: 0,
      pointerId: 21,
      clientX: 100,
      clientY: 10,
    })
    // A horizontal move on the ORIGINAL lane applies a transient time shift.
    fireEvent.pointerMove(window, { pointerId: 21, clientX: 140, clientY: 10 })
    expect(clipStart()).not.toBe(2)
    // Crossing the locked second video lane refuses the whole drop.
    fireEvent.pointerMove(window, { pointerId: 21, clientX: 140, clientY: 50 })
    fireEvent.pointerUp(window, { pointerId: 21 })

    // The earlier legal half of the gesture is rolled back, not committed.
    expect(clipStart()).toBe(2)
    expect(useEditorStore.getState().doc.project.tracks[0].clips.map((c) => c.id)).toEqual(['dc1'])
    expect(useEditorStore.getState().doc.project.tracks[1].clips).toEqual([])
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Track locked',
        description: 'Track V2 is locked. Unlock it to edit its clips.',
      }),
    )
  })
})

describe('timeline zoom floor', () => {
  it('steps ctrl+wheel in from 1 px/s and stays at 1 when stepping out', () => {
    const { doc } = docWithClips()
    useEditorStore.setState({ doc, pxPerSec: 1 })
    render(<TimelinePanel />)
    const scroll = document.querySelector('[data-timeline-scroll]') as HTMLElement

    fireEvent.wheel(scroll, { ctrlKey: true, deltaY: -1, clientX: 200 })
    expect(useEditorStore.getState().pxPerSec).toBe(2)

    fireEvent.wheel(scroll, { ctrlKey: true, deltaY: 1, clientX: 200 })
    expect(useEditorStore.getState().pxPerSec).toBe(1)
  })
})
