import { describe, expect, it } from 'vitest'

import {
  applyCommand,
  canReplaceClipSelection,
  EditorCommandError,
  planReplaceClip,
  replaceClipGroupFor,
  replaceClipTargets,
  TrackLockedError,
} from '../commands'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'
import type { Clip, Doc, MediaAsset } from '../types'

function asset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return createMediaAsset({
    kind: 'video',
    name: 'source.mp4',
    duration: 10,
    url: 'blob:source',
    hasAudio: true,
    ...overrides,
  })
}

function baseDoc(clip: Partial<Clip> = {}, overrides: Partial<MediaAsset> = {}) {
  const doc = createDoc()
  const media = asset(overrides)
  const track = createTrack('video', 1, {
    clips: [
      createClip({
        id: 'c1',
        mediaId: media.id,
        start: 2,
        duration: 4,
        inPoint: 1,
        ...clip,
      }),
    ],
  })
  doc.media = [media]
  doc.project.tracks = [track]
  return { doc, media, track }
}

function applyReplace(doc: Doc, clipIds: string[], mediaId: string): Doc {
  return applyCommand(doc, { type: 'replaceClipSource', clipIds, mediaId })
}

describe('replaceClipTargets', () => {
  it('accepts one media clip and refuses a partial or unknown group', () => {
    const { doc } = baseDoc()
    expect(replaceClipTargets(doc, ['c1'])).toHaveLength(1)
    expect(replaceClipTargets(doc, [])).toBeNull()
    expect(replaceClipTargets(doc, ['c1', 'c1'])).toBeNull()
    expect(replaceClipTargets(doc, ['missing'])).toBeNull()
  })

  it('refuses two unrelated unlinked clips as one multi-clip target', () => {
    const doc = createDoc()
    const media = asset()
    const first = createClip({
      id: 'c1',
      mediaId: media.id,
      start: 0,
      duration: 2,
      inPoint: 0,
    })
    const second = createClip({
      id: 'c2',
      mediaId: media.id,
      start: 3,
      duration: 2,
      inPoint: 0,
    })
    doc.media = [media]
    doc.project.tracks = [createTrack('video', 1, { clips: [first, second] })]
    expect(replaceClipTargets(doc, ['c1', 'c2'])).toBeNull()
    expect(() => applyReplace(doc, ['c1', 'c2'], media.id)).toThrow(EditorCommandError)
    expect(doc.project.tracks[0]!.clips.map((clip) => clip.mediaId)).toEqual([media.id, media.id])
  })

  it('resolves a whole linked group from one member', () => {
    const doc = createDoc()
    const media = asset()
    const video = createClip({
      id: 'v1',
      mediaId: media.id,
      linkId: 'l1',
      start: 0,
      duration: 4,
      inPoint: 0,
    })
    const audio = createClip({
      id: 'a1',
      mediaId: media.id,
      linkId: 'l1',
      audioOnly: true,
      start: 0,
      duration: 4,
      inPoint: 0,
    })
    doc.media = [media]
    doc.project.tracks = [
      createTrack('video', 1, { clips: [video] }),
      createTrack('audio', 1, { clips: [audio] }),
    ]
    expect(replaceClipTargets(doc, ['v1'])).toBeNull()
    expect(replaceClipGroupFor(doc, 'v1')?.map((clip) => clip.id)).toEqual(['v1', 'a1'])
    expect(canReplaceClipSelection(doc, ['v1'])).toBe(true)

    // The partial group is refused at the command boundary without touching
    // either half; only the complete pair may replace the source.
    const replacement = asset({ id: 'fresh', name: 'fresh.mp4', duration: 10 })
    doc.media.push(replacement)
    expect(() => applyReplace(doc, ['v1'], replacement.id)).toThrow(EditorCommandError)
    expect(doc.project.tracks[0]!.clips[0]?.mediaId).toBe(media.id)
    expect(doc.project.tracks[1]!.clips[0]?.mediaId).toBe(media.id)
  })

  it('refuses a sparse id list instead of dereferencing its hole', () => {
    const doc = createDoc()
    const media = asset()
    doc.media = [media]
    doc.project.tracks = [
      createTrack('video', 1, {
        clips: [createClip({ id: 'v1', mediaId: media.id, linkId: 'l1' })],
      }),
      createTrack('audio', 1, {
        clips: [createClip({ id: 'a1', mediaId: media.id, linkId: 'l1', audioOnly: true })],
      }),
    ]
    const sparse: string[] = []
    sparse[0] = 'v1'
    sparse[2] = 'a1'
    expect(replaceClipTargets(doc, sparse)).toBeNull()
    expect(() => applyReplace(doc, sparse, media.id)).toThrow(EditorCommandError)
  })
})

describe('planReplaceClip / replaceClipSource', () => {
  it('swaps the source while preserving every other clip field', () => {
    const { doc, media } = baseDoc({
      effects: [{ id: 'fx1', type: 'crop', left: 10 }],
      opacity: 0.5,
      blendMode: 'screen',
      markers: [{ id: 'm1', time: 0.5 }],
      transitionOut: { type: 'crossfade', duration: 1 },
      lutId: undefined,
    })
    const replacement = asset({ id: 'fresh', name: 'fresh.mp4', duration: 20 })
    doc.media.push(replacement)
    const next = applyReplace(doc, ['c1'], replacement.id)
    const clip = next.project.tracks[0]!.clips[0]!
    expect(clip.mediaId).toBe(replacement.id)
    expect(clip.opacity).toBe(0.5)
    expect(clip.blendMode).toBe('screen')
    expect(clip.effects).toEqual([{ id: 'fx1', type: 'crop', left: 10 }])
    expect(clip.markers).toEqual([{ id: 'm1', time: 0.5 }])
    expect(clip.transitionOut).toEqual({ type: 'crossfade', duration: 1 })
    // The old source's inPoint and duration still fit the longer source.
    expect(clip.inPoint).toBe(1)
    expect(clip.duration).toBe(4)
    expect(media.id).not.toBe(replacement.id)
  })

  it('clamps an unlinked clip when the source is shorter', () => {
    const { doc } = baseDoc({}, { duration: 3 })
    const replacement = asset({ id: 'short', name: 'short.mp4', duration: 2 })
    doc.media.push(replacement)
    const next = applyReplace(doc, ['c1'], replacement.id)
    const clip = next.project.tracks[0]!.clips[0]!
    expect(clip.duration).toBeCloseTo(1, 5)
    expect(clip.start).toBe(2)
  })

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('refuses a video replacement with a %s duration', (_label, duration) => {
    const { doc } = baseDoc()
    const hostile = asset({ id: 'hostile', name: 'hostile.mp4', duration })
    doc.media.push(hostile)
    const before = JSON.stringify(doc)
    const plan = planReplaceClip(doc, ['c1'], hostile.id)
    expect(plan).toMatchObject({ ok: false })
    if (!plan.ok) expect(plan.reason).toMatch(/no usable duration/i)
    expect(() => applyReplace(doc, ['c1'], hostile.id)).toThrow(EditorCommandError)
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('clamps an out-of-range in-point toward zero before the minimum check', () => {
    const { doc } = baseDoc({ duration: 1, inPoint: 8 }, { duration: 5 })
    const replacement = asset({ id: 'fresh', name: 'fresh.mp4', duration: 5 })
    doc.media.push(replacement)
    const next = applyReplace(doc, ['c1'], replacement.id)
    const clip = next.project.tracks[0]!.clips[0]!
    expect(clip.inPoint).toBeCloseTo(4.9, 5)
    expect(clip.duration).toBeCloseTo(0.1, 5)
  })

  it('keeps the duration and resets the in-point for an image', () => {
    const { doc } = baseDoc({ inPoint: 3 })
    const image = createMediaAsset({ kind: 'image', name: 'still.png', duration: 0, url: 'blob:i' })
    doc.media.push(image)
    const next = applyReplace(doc, ['c1'], image.id)
    const clip = next.project.tracks[0]!.clips[0]!
    expect(clip).toMatchObject({ mediaId: image.id, inPoint: 0, duration: 4 })
  })

  it('replaces a linked A/V pair atomically and refuses a shorter source', () => {
    const doc = createDoc()
    const source = asset()
    const replacement = asset({ id: 'fresh', name: 'fresh.mp4', duration: 10 })
    doc.media = [source, replacement]
    doc.project.tracks = [
      createTrack('video', 1, {
        clips: [
          createClip({
            id: 'v1',
            mediaId: source.id,
            linkId: 'l1',
            start: 0,
            duration: 4,
            inPoint: 1,
          }),
        ],
      }),
      createTrack('audio', 1, {
        clips: [
          createClip({
            id: 'a1',
            mediaId: source.id,
            linkId: 'l1',
            audioOnly: true,
            start: 0,
            duration: 4,
            inPoint: 1,
          }),
        ],
      }),
    ]
    const next = applyReplace(doc, ['v1', 'a1'], replacement.id)
    for (const track of next.project.tracks) {
      expect(track.clips[0]?.mediaId).toBe(replacement.id)
      expect(track.clips[0]?.inPoint).toBe(1)
      expect(track.clips[0]?.duration).toBe(4)
    }

    const short = asset({ id: 'short', name: 'short.mp4', duration: 2 })
    doc.media.push(short)
    const plan = planReplaceClip(doc, ['v1', 'a1'], short.id)
    expect(plan.ok).toBe(false)
    expect(() => applyReplace(doc, ['v1', 'a1'], short.id)).toThrow(EditorCommandError)
  })

  it('refuses an image replacement that would shift a linked member offset', () => {
    const doc = createDoc()
    const source = asset()
    const image = createMediaAsset({ kind: 'image', name: 'still.png', duration: 0, url: 'blob:i' })
    doc.media = [source, image]
    const linked = (id: string, inPoint: number) =>
      createClip({ id, mediaId: source.id, linkId: 'l1', start: 0, duration: 4, inPoint })
    doc.project.tracks = [createTrack('video', 1, { clips: [linked('v1', 2), linked('v2', 2)] })]
    expect(planReplaceClip(doc, ['v1', 'v2'], image.id)).toMatchObject({ ok: false })
    expect(() => applyReplace(doc, ['v1', 'v2'], image.id)).toThrow(EditorCommandError)

    for (const clip of doc.project.tracks[0]!.clips) clip.inPoint = 0
    const next = applyReplace(doc, ['v1', 'v2'], image.id)
    for (const clip of next.project.tracks[0]!.clips) {
      expect(clip).toMatchObject({ mediaId: image.id, inPoint: 0, duration: 4 })
    }
  })

  it('refuses an audio-only role when the source has no audio', () => {
    const doc = createDoc()
    const silent = asset({ id: 'silent', name: 'silent.mp4', duration: 10, hasAudio: false })
    doc.media = [silent]
    doc.project.tracks = [
      createTrack('audio', 1, {
        clips: [
          createClip({
            id: 'a1',
            mediaId: silent.id,
            audioOnly: true,
            start: 0,
            duration: 4,
            inPoint: 0,
          }),
        ],
      }),
    ]
    const plan = planReplaceClip(doc, ['a1'], silent.id)
    expect(plan).toMatchObject({ ok: false })
    if (!plan.ok) expect(plan.reason).toMatch(/no audio/i)
  })

  it('refuses a pure-audio source for an audio-only carrier on a video lane', () => {
    const doc = createDoc()
    const source = asset()
    const audio = createMediaAsset({
      kind: 'audio',
      name: 'music.wav',
      duration: 10,
      url: 'blob:a',
    })
    doc.media = [source, audio]
    doc.project.tracks = [
      createTrack('video', 1, {
        clips: [
          createClip({
            id: 'v1',
            mediaId: source.id,
            audioOnly: true,
            start: 0,
            duration: 4,
            inPoint: 0,
          }),
        ],
      }),
    ]
    expect(planReplaceClip(doc, ['v1'], audio.id)).toMatchObject({ ok: false })
    expect(() => applyReplace(doc, ['v1'], audio.id)).toThrow(EditorCommandError)
    expect(doc.project.tracks[0]!.clips[0]!.mediaId).toBe(source.id)
  })

  it('refuses text, shape, compound, and adjustment targets', () => {
    const doc = createDoc()
    const media = asset()
    doc.media = [media]
    doc.project.tracks = [
      createTrack('text', 1, { clips: [createClip({ id: 't1', mediaId: media.id, text: 'x' })] }),
      createTrack('video', 1, {
        clips: [
          createClip({ id: 's1', mediaId: media.id, shape: { kind: 'rectangle', fill: '#fff' } }),
          createClip({ id: 'cmp', sequenceId: 'seq1' }),
          createClip({ id: 'adj', mediaId: media.id, adjustment: true }),
        ],
      }),
    ]
    for (const id of ['t1', 's1', 'cmp', 'adj']) {
      expect(replaceClipTargets(doc, [id])).toBeNull()
    }
  })

  it('refuses a transition that the new duration cannot host', () => {
    const { doc } = baseDoc({
      duration: 4,
      transitionOut: { type: 'crossfade', duration: 3.5 },
    })
    const replacement = asset({ id: 'fresh', name: 'fresh.mp4', duration: 3 })
    doc.media.push(replacement)
    const plan = planReplaceClip(doc, ['c1'], replacement.id)
    expect(plan).toMatchObject({ ok: false })
    if (!plan.ok) expect(plan.reason).toMatch(/transition/i)
  })

  it('refuses a missing or offline source', () => {
    const { doc } = baseDoc()
    const offline = asset({ id: 'off', url: '', missing: true })
    doc.media.push(offline)
    expect(planReplaceClip(doc, ['c1'], offline.id)).toMatchObject({ ok: false })
    expect(planReplaceClip(doc, ['c1'], 'unknown')).toMatchObject({ ok: false })
  })

  it('refuses a locked target track through the command lock gate', () => {
    const { doc, track } = baseDoc()
    track.locked = true
    const replacement = asset({ id: 'fresh', name: 'fresh.mp4', duration: 10 })
    doc.media.push(replacement)
    expect(() => applyReplace(doc, ['c1'], replacement.id)).toThrow(TrackLockedError)
  })
})

describe('replaceClipSource lane and overlap contracts', () => {
  it('marks a video source as audio-only on an audio lane', () => {
    const doc = createDoc()
    const old = asset({ id: 'old-audio', kind: 'audio', name: 'old.mp3', duration: 10 })
    const replacement = asset({ id: 'fresh-video', name: 'fresh.mp4', duration: 10 })
    doc.media = [old, replacement]
    doc.project.tracks = [
      createTrack('audio', 1, {
        clips: [
          createClip({
            id: 'a1',
            mediaId: old.id,
            start: 0,
            duration: 4,
            inPoint: 0,
          }),
        ],
      }),
    ]
    const next = applyReplace(doc, ['a1'], replacement.id)
    const clip = next.project.tracks[0]!.clips[0]!
    expect(clip.mediaId).toBe(replacement.id)
    expect(clip.audioOnly).toBe(true)
    // The lane predicate still accepts the installed result, rather than
    // repeating the media-id assertion that the line above already proves.
    expect(planReplaceClip(next, ['a1'], replacement.id)).toMatchObject({ ok: true })
  })

  it('refuses a shorter replacement that would remove a transition overlap', () => {
    const { doc, track } = baseDoc({
      start: 0,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    track.clips.push(createClip({ id: 'next', start: 8, duration: 4 }))
    const replacement = asset({ id: 'fresh', name: 'fresh.mp4', duration: 5 })
    doc.media.push(replacement)
    const plan = planReplaceClip(doc, ['c1'], replacement.id)
    expect(plan).toMatchObject({ ok: false })
    if (!plan.ok) expect(plan.reason).toMatch(/transition/i)
  })
})

describe('replaceClipSource incoming transition', () => {
  it('refuses a replacement shorter than the previous transition', () => {
    const doc = createDoc()
    const source = asset({ id: 'old', name: 'old.mp4', duration: 10 })
    const replacement = asset({ id: 'short', name: 'short.mp4', duration: 1.5 })
    doc.media = [source, replacement]
    doc.project.tracks = [
      createTrack('video', 1, {
        clips: [
          createClip({
            id: 'prev',
            mediaId: source.id,
            start: 0,
            duration: 4,
            inPoint: 0,
            transitionOut: { type: 'crossfade', duration: 2 },
          }),
          createClip({
            id: 'c1',
            mediaId: source.id,
            start: 4,
            duration: 4,
            inPoint: 4,
          }),
        ],
      }),
    ]
    const plan = planReplaceClip(doc, ['c1'], replacement.id)
    expect(plan).toMatchObject({ ok: false })
    if (!plan.ok) expect(plan.reason).toMatch(/incoming transition/i)
  })

  it('finds the incoming transition by timeline order, not array order', () => {
    const doc = createDoc()
    const source = asset({ id: 'old', name: 'old.mp4', duration: 10 })
    const replacement = asset({ id: 'short', name: 'short.mp4', duration: 1.5 })
    doc.media = [source, replacement]
    doc.project.tracks = [
      createTrack('video', 1, {
        clips: [
          // A later clip sits first in the array, so index - 1 is not the
          // timeline predecessor of c1.
          createClip({ id: 'later', mediaId: source.id, start: 8, duration: 2, inPoint: 8 }),
          createClip({ id: 'c1', mediaId: source.id, start: 4, duration: 4, inPoint: 4 }),
          createClip({
            id: 'prev',
            mediaId: source.id,
            start: 0,
            duration: 4,
            inPoint: 0,
            transitionOut: { type: 'crossfade', duration: 2 },
          }),
        ],
      }),
    ]
    const plan = planReplaceClip(doc, ['c1'], replacement.id)
    expect(plan).toMatchObject({ ok: false })
    if (!plan.ok) expect(plan.reason).toMatch(/incoming transition/i)
  })

  it('allows a replacement that keeps the incoming transition duration', () => {
    const doc = createDoc()
    const source = asset({ id: 'old', name: 'old.mp4', duration: 10 })
    const replacement = asset({ id: 'long', name: 'long.mp4', duration: 10 })
    doc.media = [source, replacement]
    doc.project.tracks = [
      createTrack('video', 1, {
        clips: [
          createClip({
            id: 'prev',
            mediaId: source.id,
            start: 0,
            duration: 4,
            inPoint: 0,
            transitionOut: { type: 'crossfade', duration: 2 },
          }),
          createClip({ id: 'c1', mediaId: source.id, start: 4, duration: 4, inPoint: 4 }),
        ],
      }),
    ]
    expect(planReplaceClip(doc, ['c1'], replacement.id)).toMatchObject({ ok: true })
  })
})
