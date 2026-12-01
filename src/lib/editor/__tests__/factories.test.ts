import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  clipFitsTrack,
  createClip,
  createDoc,
  createMediaAsset,
  createTrack,
  laneKindFits,
  maxAnySequenceDepth,
  maxSequenceDepth,
  nextClipOnTrack,
  rootReachableSequences,
  sequenceReachable,
  uid,
} from '../factories'
import type { Track } from '../types'

afterEach(() => {
  vi.unstubAllGlobals()
})

const HEX_0_TO_15 = '000102030405060708090a0b0c0d0e0f'

function bytes(): Uint8Array {
  return Uint8Array.from({ length: 16 }, (_, i) => i)
}

describe('uid randomness fallbacks', () => {
  it('prefers randomUUID when the platform provides it', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'fixed-uuid' })
    expect(uid('clip')).toBe('clip_fixed-uuid')
  })

  it('uses 16 random bytes as hex when randomUUID is missing', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (target: Uint8Array) => {
        target.set(bytes())
        return target
      },
    })
    expect(uid('clip')).toBe(`clip_${HEX_0_TO_15}`)
  })

  it('falls back to the weak id when neither API is present', () => {
    vi.stubGlobal('crypto', {})
    expect(uid('link')).toMatch(/^link_[0-9a-z]+-[0-9a-z]+$/)
  })

  it('falls back to the weak id when there is no crypto global', () => {
    vi.stubGlobal('crypto', undefined)
    expect(uid('track')).toMatch(/^track_[0-9a-z]+-[0-9a-z]+$/)
  })

  it('falls through a throwing randomUUID to getRandomValues', () => {
    const getRandomValues = vi.fn((target: Uint8Array) => {
      target.set(bytes())
      return target
    })
    vi.stubGlobal('crypto', {
      randomUUID: () => {
        throw new Error('randomUUID unavailable')
      },
      getRandomValues,
    })
    expect(uid('clip')).toBe(`clip_${HEX_0_TO_15}`)
    expect(getRandomValues).toHaveBeenCalledTimes(1)
  })

  it('falls back to the weak id when getRandomValues throws (preservation)', () => {
    // Preservation, not a red proof: HEAD's uid never called getRandomValues,
    // so this case already passed before the fallback chain existed. It locks
    // the new catch path against a regression.
    vi.stubGlobal('crypto', {
      getRandomValues: () => {
        throw new Error('getRandomValues unavailable')
      },
    })
    expect(uid('clip')).toMatch(/^clip_[0-9a-z]+-[0-9a-z]+$/)
  })
})

describe('sequence graph helpers and lane compatibility', () => {
  function docWithGraph() {
    const doc = createDoc()
    const media = createMediaAsset({
      id: 'm1',
      kind: 'video',
      name: 'clip.mp4',
      duration: 4,
      width: 640,
      height: 360,
      url: 'blob:m1',
    })
    doc.media = [media]
    doc.project.tracks = [
      createTrack('video', 1, {
        id: 'v1',
        clips: [
          createClip({ sequenceId: 'a', id: 'to-a', start: 0, duration: 1 }),
          createClip({ sequenceId: 'a', id: 'to-a-2', start: 2, duration: 1 }),
          createClip({ sequenceId: 'missing', id: 'to-missing', start: 4, duration: 1 }),
        ],
      }),
    ]
    doc.project.sequences = [
      {
        id: 'a',
        name: 'A',
        tracks: [
          createTrack('video', 1, {
            id: 'ta',
            clips: [createClip({ id: 'ca', sequenceId: 'b', start: 0, duration: 1 })],
          }),
        ],
      },
      {
        id: 'b',
        name: 'B',
        tracks: [
          createTrack('video', 1, {
            id: 'tb',
            clips: [createClip({ id: 'cb', sequenceId: 'a', start: 0, duration: 1 })],
          }),
        ],
      },
      { id: 'orphan', name: 'O', tracks: [] },
    ]
    return { doc, media }
  }

  it('walks root-reachable sequences once and skips missing references', () => {
    const { doc } = docWithGraph()
    expect(rootReachableSequences(doc).map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('detects reachability through a cycle and a missing target', () => {
    const { doc } = docWithGraph()
    expect(sequenceReachable(doc, 'a', 'b')).toBe(true)
    expect(sequenceReachable(doc, 'a', 'missing')).toBe(false)
  })

  it('returns infinity for a cycle and zero for a missing sequence', () => {
    const { doc } = docWithGraph()
    expect(maxSequenceDepth(doc)).toBe(Number.POSITIVE_INFINITY)
    const missing = { ...doc, project: { ...doc.project, sequences: [] } }
    missing.project.tracks = [
      createTrack('video', 1, {
        clips: [createClip({ id: 'x', sequenceId: 'gone', start: 0, duration: 1 })],
      }),
    ]
    expect(maxSequenceDepth(missing)).toBe(0)
  })

  it('walks every stored sequence for depth, including unreferenced chains', () => {
    const doc = createDoc()
    doc.project.tracks = [createTrack('video', 1, { id: 'root_v' })]
    doc.project.sequences = Array.from({ length: 9 }, (_, index) => {
      const next = index + 1 < 9 ? `seq_chain_${index + 1}` : undefined
      return {
        id: `seq_chain_${index}`,
        name: `Chain ${index}`,
        tracks: [
          createTrack('video', 1, {
            id: `track_chain_${index}`,
            clips: next
              ? [createClip({ id: `clip_chain_${index}`, sequenceId: next, start: 0, duration: 1 })]
              : [],
          }),
        ],
      }
    })
    // The chain is unreferenced, so the root-scoped walk stays at 0 while the
    // whole-graph walk reports the real depth.
    expect(maxSequenceDepth(doc)).toBe(0)
    expect(maxAnySequenceDepth(doc)).toBe(9)

    // Close the chain into a cycle: the whole-graph walk reports infinity.
    doc.project.sequences[8]!.tracks[0]!.clips.push(
      createClip({ id: 'clip_chain_close', sequenceId: 'seq_chain_0', start: 0, duration: 1 }),
    )
    expect(maxSequenceDepth(doc)).toBe(0)
    expect(maxAnySequenceDepth(doc)).toBe(Number.POSITIVE_INFINITY)
  })

  it('reads a project with no stored sequences as zero depth', () => {
    expect(maxAnySequenceDepth(createDoc())).toBe(0)
  })

  it('rejects unknown media and a non-text clip on a text lane', () => {
    const { doc, media } = docWithGraph()
    const video = doc.project.tracks[0]!
    expect(clipFitsTrack(doc, createClip({ mediaId: 'gone', start: 0, duration: 1 }), video)).toBe(
      false,
    )
    const text = createTrack('text', 1)
    expect(laneKindFits(doc, createClip({ mediaId: media.id }), text)).toBe(false)
  })

  it('orders the next clip by the nearest later start', () => {
    const track = createTrack('video', 1)
    const clip = createClip({ id: 'c', start: 0, duration: 1 })
    track.clips = [
      clip,
      createClip({ id: 'late', start: 5, duration: 1 }),
      createClip({ id: 'early', start: 3, duration: 1 }),
    ]
    expect(nextClipOnTrack(track, clip)?.id).toBe('early')
  })
})

describe('sequence reachability from an unknown id (0.31.x)', () => {
  it('returns false when the walk starts at a sequence that does not exist', () => {
    const doc = createDoc()
    doc.project.sequences = [{ id: 'a', name: 'A', tracks: [] }]
    // Nothing is reachable from a ghost id, and the walk must not push a
    // nonexistent sequence's references.
    expect(sequenceReachable(doc, 'ghost', 'a')).toBe(false)
    expect(sequenceReachable(doc, 'ghost', 'ghost')).toBe(true)
  })
})

describe('clipFitsTrack lane exhaustiveness', () => {
  it('returns false for a track kind outside the media lanes', () => {
    // The track kind union forbids this value. This locks the defensive
    // fallback for a hostile or future kind that bypasses the type boundary.
    const doc = createDoc()
    const asset = createMediaAsset({ kind: 'video', name: 'v.mp4', duration: 4 })
    doc.media = [asset]
    const clip = createClip({ mediaId: asset.id, start: 0, duration: 2 })
    const track = {
      ...createTrack('video', 1, { id: 'track_bogus' }),
      kind: 'bogus' as Track['kind'],
    }
    expect(clipFitsTrack(doc, clip, track)).toBe(false)
  })
})
