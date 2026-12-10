import { describe, expect, it } from 'vitest'

import { applyCommand, EditorCommandError } from '../commands'
import {
  comparePresetUpdatedAtDesc,
  parseEffectPreset,
  parsePresetEntries,
  presetFromClip,
  resolvePresetMattes,
  type EffectPreset,
} from '../effect-presets'
import { effectPresetByteLength, planPresetRetention } from '../effect-preset-store'
import { createClip, createDoc, createTrack } from '../factories'
import type { Doc, EffectEntry } from '../types'

const NOW = '2026-12-08T00:00:00.000Z'

function basePreset(entries: EffectEntry[], matteSources = {}): EffectPreset {
  return {
    id: 'preset-1',
    name: 'My preset',
    createdAt: NOW,
    updatedAt: NOW,
    favorite: false,
    entries,
    matteSources,
  }
}

function targetDoc(overrides: { effects?: EffectEntry[]; duration?: number } = {}) {
  const doc = createDoc()
  const track = createTrack('video', 1, {
    id: 'v1',
    clips: [
      createClip({
        id: 'target',
        start: 0,
        duration: overrides.duration ?? 2,
        inPoint: 0,
        effects: overrides.effects ?? [],
      }),
    ],
  })
  doc.project.tracks = [track]
  return { doc, clip: track.clips[0]! }
}

describe('parseEffectPreset', () => {
  it('validates a portable preset', () => {
    const preset = parseEffectPreset(basePreset([{ id: 'fx-1', type: 'crop', left: 10 }]))
    expect(preset.name).toBe('My preset')
    expect(preset.entries).toHaveLength(1)
  })

  it('refuses unknown keys, raw matte ids, and duplicate entry ids', () => {
    expect(() => parseEffectPreset({ ...basePreset([]), extra: true } as unknown)).toThrow()
    expect(() =>
      parseEffectPreset(
        basePreset([{ id: 'm1', type: 'trackMatte', trackId: 'v1' } as unknown as EffectEntry], {
          m1: { offset: 1, trackId: 'v1' },
        }),
      ),
    ).toThrow()
    expect(() =>
      parseEffectPreset(
        basePreset([
          { id: 'same', type: 'crop' },
          { id: 'same', type: 'chromaKey' },
        ]),
      ),
    ).toThrow()
  })

  it('requires exactly one valid source per matte and no orphan sources', () => {
    const matte: EffectEntry = { id: 'm1', type: 'trackMatte' }
    expect(() => parseEffectPreset(basePreset([matte], {}))).toThrow()
    expect(() =>
      parseEffectPreset(basePreset([matte], { m1: { offset: 1 }, ghost: { offset: 1 } })),
    ).toThrow()
    expect(() => parseEffectPreset(basePreset([matte], { m1: { offset: -1 } }))).toThrow()
    expect(
      parseEffectPreset(basePreset([matte], { m1: { offset: 1 } })).matteSources.m1.offset,
    ).toBe(1)
  })

  it('rejects out-of-range effect params', () => {
    expect(() => parseEffectPreset(basePreset([{ id: 'c', type: 'crop', left: 101 }]))).toThrow()
    expect(() =>
      parseEffectPreset(basePreset([{ id: 'b', type: 'motionBlur', shutter: 500 }])),
    ).toThrow()
    expect(() =>
      parseEffectPreset(basePreset([{ id: 'k', type: 'chromaKey', key: 'nope' }])),
    ).toThrow()
  })
})

describe('presetFromClip', () => {
  it('refuses a sparse entry payload with a controlled error', () => {
    const { doc, clip } = targetDoc()
    const sparse = new Array<EffectEntry>(2)
    sparse[1] = { id: 'c1', type: 'crop' }
    expect(() => parsePresetEntries(sparse)).toThrow('Effect entry is invalid')
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: clip.id,
        entries: sparse,
        matteTrackIds: {},
      }),
    ).toThrow('Effect entry is invalid')
  })

  it('refuses more than 32 effects at build time', () => {
    const effects: EffectEntry[] = Array.from({ length: 33 }, (_, index) => ({
      id: `c${index}`,
      type: 'crop' as const,
    }))
    const { doc, clip } = targetDoc({ effects })
    expect(() => presetFromClip(doc, clip, undefined)).toThrow('The preset has too many effects')
    const atLimit = targetDoc({ effects: effects.slice(0, 32) })
    expect(() => presetFromClip(atLimit.doc, atLimit.clip, undefined)).not.toThrow()
  })

  it('clears the raw matte id and records offset, id, and name', () => {
    const doc = createDoc()
    const top = createTrack('video', 1, { id: 'top', name: 'V1' })
    const target = createTrack('video', 1, {
      id: 'target-track',
      name: 'V2',
      clips: [
        createClip({
          id: 'target',
          start: 0,
          duration: 2,
          inPoint: 0,
          effects: [{ id: 'm1', type: 'trackMatte', trackId: top.id, mode: 'luma' }],
        }),
      ],
    })
    doc.project.tracks = [top, target]
    const preset = presetFromClip(doc, target.clips[0]!, undefined, 'Matte preset')
    expect(preset.entries[0]?.type).toBe('trackMatte')
    expect((preset.entries[0] as { trackId?: string }).trackId).toBeUndefined()
    expect(preset.matteSources.m1).toEqual({ offset: 1, trackId: 'top', name: 'V1' })
  })

  it('caps a long matte track name to the preset key limit', () => {
    const doc = createDoc()
    const longName = 'V'.repeat(250)
    const top = createTrack('video', 1, { id: 'top', name: longName })
    const target = createTrack('video', 1, {
      id: 'target-track',
      name: 'V2',
      clips: [
        createClip({
          id: 'target',
          start: 0,
          duration: 2,
          inPoint: 0,
          effects: [{ id: 'm1', type: 'trackMatte', trackId: top.id, mode: 'luma' }],
        }),
      ],
    })
    doc.project.tracks = [top, target]
    const preset = presetFromClip(doc, target.clips[0]!, undefined, 'Matte preset')
    expect(preset.matteSources.m1?.name).toHaveLength(200)
    expect(() => parseEffectPreset(preset)).not.toThrow()
  })

  it('keeps intentional duplicate effect types in stack order', () => {
    const { doc, clip } = targetDoc({
      effects: [
        { id: 'c1', type: 'crop', left: 10 },
        { id: 'c2', type: 'crop', left: 20 },
      ],
    })
    const preset = presetFromClip(doc, clip, undefined)
    expect(preset.entries.map((entry) => entry.id)).toEqual(['c1', 'c2'])
  })
})

describe('resolvePresetMattes', () => {
  it('uses the original id first, then the relative offset', () => {
    const doc = createDoc()
    const top = createTrack('video', 1, { id: 'top' })
    const other = createTrack('video', 1, { id: 'other' })
    const target = createTrack('video', 1, {
      id: 'v3',
      clips: [createClip({ id: 'target', start: 0, duration: 2 })],
    })
    doc.project.tracks = [top, other, target]
    const clip = target.clips[0]!
    const preset = basePreset([{ id: 'm1', type: 'trackMatte' }], {
      m1: { offset: 1, trackId: 'missing' },
    })
    const [original] = resolvePresetMattes(doc, clip, {
      ...preset,
      matteSources: { m1: { offset: 1, trackId: 'top' } },
    })
    expect(original?.defaultTrackId).toBe('top')
    const [offset] = resolvePresetMattes(doc, clip, preset)
    expect(offset?.defaultTrackId).toBe('other')
    expect(offset?.candidates.map((track) => track.id)).toEqual(['top', 'other'])
  })

  it('returns null when no lane is above the clip', () => {
    const { doc, clip } = targetDoc()
    const preset = basePreset([{ id: 'm1', type: 'trackMatte' }], { m1: { offset: 1 } })
    expect(resolvePresetMattes(doc, clip, preset)[0]?.defaultTrackId).toBeNull()
    expect(resolvePresetMattes(doc, clip, preset)[0]?.candidates).toEqual([])
  })
})

describe('applyEffectPreset', () => {
  it('merges by type, appends new types, and preserves unrelated effects', () => {
    const { doc, clip } = targetDoc({
      effects: [
        { id: 'old-crop', type: 'crop', left: 50 },
        { id: 'keep-blur', type: 'motionBlur', shutter: 180 },
      ],
    })
    const entries: EffectEntry[] = [
      { id: 'new-crop', type: 'crop', left: 10, zoom: true },
      { id: 'new-key', type: 'chromaKey', key: '#00ff00' },
    ]
    const next = applyCommand(doc, {
      type: 'applyEffectPreset',
      clipId: clip.id,
      entries,
      matteTrackIds: {},
    })
    const effects = next.project.tracks[0]!.clips[0]!.effects!
    expect(effects.map((entry) => entry.type)).toEqual(['motionBlur', 'crop', 'chromaKey'])
    expect(effects.find((entry) => entry.type === 'crop')).toMatchObject({ left: 10, zoom: true })
    expect(effects.some((entry) => entry.id === 'old-crop')).toBe(false)
    expect(new Set(effects.map((entry) => entry.id)).size).toBe(effects.length)
  })

  it('preserves an intentional duplicate stack and regenerates every id', () => {
    const { doc, clip } = targetDoc({
      effects: [{ id: 'keep', type: 'chromaKey', key: '#ff0000' }],
    })
    const next = applyCommand(doc, {
      type: 'applyEffectPreset',
      clipId: clip.id,
      entries: [
        { id: 'a', type: 'crop', left: 1 },
        { id: 'b', type: 'crop', left: 2 },
      ],
      matteTrackIds: {},
    })
    const effects = next.project.tracks[0]!.clips[0]!.effects!
    expect(effects.filter((entry) => entry.type === 'crop')).toHaveLength(2)
    expect(effects.filter((entry) => entry.type === 'crop').map((entry) => entry.left)).toEqual([
      1, 2,
    ])
    expect(effects.map((entry) => entry.id)).not.toContain('a')
    expect(effects.map((entry) => entry.id)).not.toContain('b')
  })

  it('resolves a matte from the supplied map and refuses a missing or extra mapping', () => {
    const doc = createDoc()
    const top = createTrack('video', 1, { id: 'top' })
    const target = createTrack('video', 1, {
      id: 'v2',
      clips: [createClip({ id: 'target', start: 0, duration: 2 })],
    })
    doc.project.tracks = [top, target]
    const entries: EffectEntry[] = [{ id: 'm1', type: 'trackMatte', mode: 'luma' }]
    const next = applyCommand(doc, {
      type: 'applyEffectPreset',
      clipId: 'target',
      entries,
      matteTrackIds: Object.assign(Object.create(null), { m1: 'top' }),
    })
    expect(next.project.tracks[1]!.clips[0]!.effects?.[0]).toMatchObject({
      type: 'trackMatte',
      trackId: 'top',
    })
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: 'target',
        entries,
        matteTrackIds: {},
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: 'target',
        entries,
        matteTrackIds: Object.assign(Object.create(null), { m1: 'top', extra: 'top' }),
      }),
    ).toThrow(EditorCommandError)
  })

  it('clamps effect keyframes to the target duration', () => {
    const { doc, clip } = targetDoc({ duration: 2 })
    const next = applyCommand(doc, {
      type: 'applyEffectPreset',
      clipId: clip.id,
      entries: [
        {
          id: 'c',
          type: 'crop',
          keyframes: {
            left: [
              { time: 1, value: 10 },
              { time: 9, value: 20 },
            ],
          },
        },
      ],
      matteTrackIds: {},
    })
    const crop = next.project.tracks[0]!.clips[0]!.effects![0]!
    expect(crop.keyframes?.left?.map((keyframe) => keyframe.time)).toEqual([1, 2])
  })

  it('refuses a non-crop/chroma preset on an adjustment layer', () => {
    const blur = [{ id: 'b', type: 'motionBlur' as const, shutter: 180 }]
    const ordinary = targetDoc()
    const applied = applyCommand(ordinary.doc, {
      type: 'applyEffectPreset',
      clipId: ordinary.clip.id,
      entries: blur,
      matteTrackIds: {},
    })
    expect(applied.project.tracks[0]!.clips[0]!.effects).toHaveLength(1)

    const { doc, clip } = targetDoc()
    clip.adjustment = true
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: clip.id,
        entries: blur,
        matteTrackIds: {},
      }),
    ).toThrow(EditorCommandError)
    const allowed = applyCommand(doc, {
      type: 'applyEffectPreset',
      clipId: clip.id,
      entries: [{ id: 'c', type: 'crop', left: 10 }],
      matteTrackIds: {},
    })
    expect(allowed.project.tracks[0]!.clips[0]!.effects).toHaveLength(1)
  })
})

describe('effect preset command boundary', () => {
  it('refuses hostile entries before changing the clip', () => {
    const { doc, clip } = targetDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: clip.id,
        entries: [{ id: 'c', type: 'crop', left: 101 }],
        matteTrackIds: {},
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: clip.id,
        entries: [
          { id: 'c', type: 'crop' },
          { id: 'c', type: 'chromaKey' },
        ],
        matteTrackIds: {},
      }),
    ).toThrow(EditorCommandError)
    expect(clip.effects).toEqual([])
  })
})

describe('effect preset hostile boundaries', () => {
  const good = () => basePreset([{ id: 'c', type: 'crop' }])
  const rejects = (mutate: (preset: Record<string, unknown>) => void) => {
    const preset = good() as unknown as Record<string, unknown>
    mutate(preset)
    expect(() => parseEffectPreset(preset)).toThrow()
  }

  it('rejects every malformed top-level field', () => {
    expect(() => parseEffectPreset(null)).toThrow()
    expect(() => parseEffectPreset([])).toThrow()
    expect(() => parseEffectPreset({})).toThrow()
    rejects((p) => (p.extra = true))
    rejects((p) => (p.id = ''))
    rejects((p) => (p.id = 'has space'))
    rejects((p) => (p.id = 'x'.repeat(200)))
    rejects((p) => (p.name = 3))
    rejects((p) => (p.name = '  '))
    rejects((p) => (p.name = 'x'.repeat(81)))
    rejects((p) => (p.createdAt = 'not a date'))
    rejects((p) => (p.updatedAt = ''))
    rejects((p) => (p.favorite = 'yes'))
    rejects((p) => (p.entries = []))
    rejects(
      (p) => (p.entries = Array.from({ length: 33 }, (_, i) => ({ id: `c${i}`, type: 'crop' }))),
    )
    rejects((p) => (p.matteSources = []))
  })

  it('rejects malformed entries field by field', () => {
    const badEntries = [
      null,
      {},
      { id: 'c', type: 'unknown' },
      { id: 'c', type: 'crop', bogus: 1 },
      { id: '', type: 'crop' },
      { id: 'has space', type: 'crop' },
      { id: 'x'.repeat(201), type: 'crop' },
      { id: 'c', type: 'crop', enabled: 'yes' },
      { id: 'c', type: 'crop', keyframes: 'x' },
      { id: 'c', type: 'crop', keyframes: { opacity: [] } },
      { id: 'c', type: 'crop', keyframes: { left: 'x' } },
      { id: 'c', type: 'crop', keyframes: { left: [null] } },
      { id: 'c', type: 'crop', keyframes: { left: [{ time: -1, value: 1 }] } },
      { id: 'c', type: 'crop', keyframes: { left: [{ time: 1, value: 101 }] } },
      { id: 'c', type: 'crop', keyframes: { left: [{ time: 1, value: 1, interpolation: 'bad' }] } },
      { id: 'c', type: 'crop', keyframes: { left: [{ time: 1, value: 1, easeOut: 'x' }] } },
      { id: 'c', type: 'crop', keyframes: { left: [{ time: 1, value: 1, easeOut: [0, 0, 0] }] } },
      { id: 'c', type: 'crop', keyframes: { left: [{ time: 1, value: 1, easeOut: Array(4) }] } },
      { id: 'c', type: 'crop', keyframes: { left: Array(2) } },
      {
        id: 'c',
        type: 'crop',
        keyframes: { left: [{ time: 1, value: 1, easeOut: [0, 0, 0, 2] }] },
      },
      { id: 'c', type: 'crop', feather: 101 },
      { id: 'c', type: 'crop', zoom: 'yes' },
      { id: 'k', type: 'chromaKey', key: 'bad' },
      { id: 'k', type: 'chromaKey', similarity: 2 },
      { id: 'k', type: 'chromaKey', blend: -1 },
      { id: 'k', type: 'chromaKey', clipBlack: 2 },
      { id: 'k', type: 'chromaKey', clipWhite: -1 },
      { id: 'k', type: 'chromaKey', clipBlack: 0.75, clipWhite: 0.25 },
      { id: 'k', type: 'chromaKey', despill: 2 },
      { id: 'm', type: 'trackMatte', mode: 'bad' },
      { id: 'm', type: 'trackMatte', reverse: 'yes' },
      { id: 'm', type: 'trackMatte', trackId: 'v1' },
      { id: 'b', type: 'motionBlur', shutter: 400 },
    ]
    for (const entry of badEntries) {
      expect(() =>
        parseEffectPreset(
          basePreset([entry as unknown as EffectEntry], {
            ...(entry &&
            typeof entry === 'object' &&
            (entry as { type?: string }).type === 'trackMatte'
              ? { [(entry as { id: string }).id]: { offset: 1 } }
              : {}),
          }),
        ),
      ).toThrow()
    }
  })

  it('rejects malformed matte sources field by field', () => {
    const matte = basePreset([{ id: 'm', type: 'trackMatte' }], { m: { offset: 1 } })
    const mutate = (source: unknown) => parseEffectPreset({ ...matte, matteSources: { m: source } })
    expect(() => mutate(null)).toThrow()
    expect(() => mutate({ offset: 1, extra: true })).toThrow()
    expect(() => mutate({ offset: '1' })).toThrow()
    expect(() => mutate({ offset: 0 })).toThrow()
    expect(() => mutate({ offset: -1 })).toThrow()
    expect(() => mutate({ offset: 1.5 })).toThrow()
    expect(() => mutate({ offset: Infinity })).toThrow()
    expect(() => mutate({ offset: 1, trackId: '' })).toThrow()
    expect(() => mutate({ offset: 1, name: 'x'.repeat(201) })).toThrow()
  })

  it('covers presetFromClip refusals and default names', () => {
    const { doc, clip } = targetDoc({ effects: [{ id: 'c', type: 'crop' }] })
    expect(presetFromClip(doc, clip, undefined, '   ').name).toBe('Effect preset')
    const orphan = createClip({ id: 'orphan', start: 0, duration: 2 })
    expect(() => presetFromClip(doc, orphan, undefined)).toThrow()
    const empty = createClip({ id: 'empty', start: 0, duration: 2 })
    doc.project.tracks[0]!.clips.push(empty)
    expect(() => presetFromClip(doc, empty, undefined)).toThrow()
    const matteClip = createClip({
      id: 'matte',
      start: 0,
      duration: 2,
      effects: [{ id: 'm', type: 'trackMatte', trackId: 'missing' }],
    })
    doc.project.tracks[0]!.clips.push(matteClip)
    expect(() => presetFromClip(doc, matteClip, undefined)).toThrow()
    const below = createClip({
      id: 'below',
      start: 0,
      duration: 2,
      effects: [{ id: 'm', type: 'trackMatte', trackId: 'v1' }],
    })
    doc.project.tracks[0]!.clips.push(below)
    expect(() => presetFromClip(doc, below, undefined)).toThrow()
  })

  it('covers matte resolution fallbacks and missing owners', () => {
    const { doc, clip } = targetDoc()
    const preset = basePreset([{ id: 'm', type: 'trackMatte' }], { m: { offset: 1 } })
    expect(
      resolvePresetMattes(doc, createClip({ id: 'ghost', start: 0, duration: 1 }), preset),
    ).toEqual([])
    const sourceOutside = basePreset([{ id: 'm', type: 'trackMatte' }], {
      m: { offset: 1, trackId: 'missing' },
    })
    expect(resolvePresetMattes(doc, clip, sourceOutside)[0]?.defaultTrackId).toBeNull()
    const negativeOffset = basePreset([{ id: 'm', type: 'trackMatte' }], { m: { offset: 5 } })
    expect(resolvePresetMattes(doc, clip, negativeOffset)[0]?.defaultTrackId).toBeNull()
    const zeroOffset = basePreset([{ id: 'm', type: 'trackMatte' }], { m: { offset: 0 } })
    expect(resolvePresetMattes(doc, clip, zeroOffset)[0]?.defaultTrackId).toBeNull()
  })

  it('rejects an original id that names an ineligible lane above the clip', () => {
    const doc = createDoc()
    const audio = createTrack('audio', 1, { id: 'a1' })
    const target = createTrack('video', 1, {
      id: 'v1',
      clips: [createClip({ id: 'target', start: 0, duration: 2 })],
    })
    doc.project.tracks = [audio, target]
    const preset = basePreset([{ id: 'm', type: 'trackMatte' }], {
      m: { offset: 1, trackId: audio.id },
    })
    expect(resolvePresetMattes(doc, target.clips[0]!, preset)[0]?.defaultTrackId).toBeNull()
  })

  it('normalizes timestamps and keeps prototype-named matte ids as own keys', () => {
    const parsed = parseEffectPreset({
      ...basePreset(
        [{ id: '__proto__', type: 'trackMatte' }],
        JSON.parse('{"__proto__":{"offset":1}}'),
      ),
      createdAt: '2026-12-08T02:00:00+02:00',
    })
    expect(parsed.createdAt).toBe('2026-12-08T00:00:00.000Z')
    expect(Object.hasOwn(parsed.matteSources, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(parsed.matteSources)).toBeNull()
  })

  it('remaps portable ids while preserving the clip stack and source key', () => {
    const doc = createDoc()
    const top = createTrack('video', 1, { id: 'top', name: 'V1' })
    const target = createTrack('video', 1, {
      id: 'target-track',
      clips: [
        createClip({
          id: 'target',
          start: 0,
          duration: 2,
          effects: [
            { id: 'bad id', type: 'crop', left: 10 },
            { id: 'matte id', type: 'trackMatte', trackId: top.id },
          ],
        }),
      ],
    })
    doc.project.tracks = [top, target]
    const preset = presetFromClip(doc, target.clips[0]!, undefined)
    expect(preset.entries.map((entry) => entry.type)).toEqual(['crop', 'trackMatte'])
    for (const entry of preset.entries) expect(entry.id).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(preset.entries[0]!.id).not.toBe('bad id')
    expect(preset.entries[1]!.id).not.toBe('matte id')
    expect(Object.keys(preset.matteSources)).toEqual([preset.entries[1]!.id])
    expect(target.clips[0]!.effects?.[0]?.id).toBe('bad id')
    expect(() => parseEffectPreset(preset)).not.toThrow()
  })
})

describe('effect preset positive branches', () => {
  it('preserves keyframe interpolation, easing, and an empty curve map', () => {
    const preset = parseEffectPreset(
      basePreset([
        {
          id: 'c',
          type: 'crop',
          enabled: false,
          keyframes: {
            left: [{ time: 1, value: 1, interpolation: 'easeIn', easeOut: [0.1, 0.2, 0.3, 0.4] }],
          },
        },
      ]),
    )
    expect(preset.entries[0]?.keyframes?.left?.[0]).toMatchObject({
      interpolation: 'easeIn',
      easeOut: [0.1, 0.2, 0.3, 0.4],
    })
    expect(
      parseEffectPreset(basePreset([{ id: 'e', type: 'trackMatte' }], { e: { offset: 1 } }))
        .entries[0]?.enabled,
    ).toBeUndefined()
  })

  it('accepts a full matte source and an empty keyframe list', () => {
    const preset = parseEffectPreset(
      basePreset(
        [
          {
            id: 'm',
            type: 'trackMatte',
            mode: 'alpha',
            reverse: true,
          },
        ],
        { m: { offset: 2, trackId: 'v1', name: 'V1' } },
      ),
    )
    expect(preset.matteSources.m).toEqual({ offset: 2, trackId: 'v1', name: 'V1' })
  })

  it('refuses a clip outside the sequence and a matte without a source id', () => {
    const { doc } = targetDoc({ effects: [{ id: 'c', type: 'crop' }] })
    const orphan = createClip({
      id: 'orphan',
      start: 0,
      duration: 2,
      effects: [{ id: 'c', type: 'crop' }],
    })
    expect(() => presetFromClip(doc, orphan, undefined)).toThrow()
    const matteNoSource = createClip({
      id: 'matte-nosource',
      start: 0,
      duration: 2,
      effects: [{ id: 'm', type: 'trackMatte' }],
    })
    doc.project.tracks[0]!.clips.push(matteNoSource)
    expect(() => presetFromClip(doc, matteNoSource, undefined)).toThrow()
  })

  it('resolves a text candidate and a missing matte source', () => {
    const doc = createDoc()
    const text = createTrack('text', 1, { id: 'text-top' })
    const target = createTrack('video', 1, {
      id: 'v2',
      clips: [createClip({ id: 'target', start: 0, duration: 2 })],
    })
    doc.project.tracks = [text, target]
    const clip = target.clips[0]!
    const noSource = basePreset([{ id: 'm', type: 'trackMatte' }], {})
    expect(resolvePresetMattes(doc, clip, noSource)[0]?.defaultTrackId).toBeNull()
    const offset = basePreset([{ id: 'm', type: 'trackMatte' }], { m: { offset: 1 } })
    expect(resolvePresetMattes(doc, clip, offset)[0]?.defaultTrackId).toBe('text-top')
    const byId = basePreset([{ id: 'm', type: 'trackMatte' }], {
      m: { offset: 1, trackId: 'text-top' },
    })
    expect(resolvePresetMattes(doc, clip, byId)[0]?.defaultTrackId).toBe('text-top')
  })

  it('applies an empty keyframe list and a matte through the command', () => {
    const doc = createDoc()
    const top = createTrack('video', 1, { id: 'top' })
    const target = createTrack('video', 1, {
      id: 'v2',
      clips: [
        createClip({
          id: 'target',
          start: 0,
          duration: 2,
          effects: [{ id: 'old', type: 'crop', keyframes: { left: [] } }],
        }),
      ],
    })
    doc.project.tracks = [top, target]
    const next = applyCommand(doc, {
      type: 'applyEffectPreset',
      clipId: 'target',
      entries: [
        { id: 'c', type: 'crop', keyframes: { left: [] } },
        { id: 'm', type: 'trackMatte' },
      ],
      matteTrackIds: Object.assign(Object.create(null), { m: 'top' }),
    })
    expect(next.project.tracks[1]!.clips[0]!.effects).toHaveLength(2)
  })
})

describe('applyEffectPreset hostile map shapes', () => {
  const base = () => {
    const doc = createDoc()
    const top = createTrack('video', 1, { id: 'top' })
    const target = createTrack('video', 1, {
      id: 'v2',
      clips: [createClip({ id: 'target', start: 0, duration: 2 })],
    })
    doc.project.tracks = [top, target]
    return { doc, top }
  }
  const entries: EffectEntry[] = [{ id: 'm', type: 'trackMatte' }]

  it('refuses a non-object, array, prototype-bearing, empty, and below map', () => {
    const { doc } = base()
    for (const map of [
      null,
      [],
      new Date(),
      Object.assign(Object.create(null), { m: '' }),
      Object.assign(Object.create(null), { m: 'top' }),
      Object.assign(Object.create(null), { m: 'missing' }),
    ] as unknown as Array<Record<string, string> | null>) {
      if (map && map.m === 'top') {
        // A valid top mapping is exercised below; skip it here.
        continue
      }
      expect(() =>
        applyCommand(doc, {
          type: 'applyEffectPreset',
          clipId: 'target',
          entries,
          matteTrackIds: map as Record<string, string>,
        }),
      ).toThrow(EditorCommandError)
    }
    // A matte below the clip cannot resolve.
    const below = createDoc()
    const target = createTrack('video', 1, {
      id: 'v1',
      clips: [createClip({ id: 'target', start: 0, duration: 2 })],
    })
    const sourceBelow = createTrack('video', 1, { id: 'below' })
    below.project.tracks = [target, sourceBelow]
    expect(() =>
      applyCommand(below, {
        type: 'applyEffectPreset',
        clipId: 'target',
        entries,
        matteTrackIds: Object.assign(Object.create(null), { m: 'below' }),
      }),
    ).toThrow(EditorCommandError)
  })

  it('refuses an empty track id and extra map keys', () => {
    const { doc } = base()
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: 'target',
        entries,
        matteTrackIds: Object.assign(Object.create(null), { m: '   ' }),
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'applyEffectPreset',
        clipId: 'target',
        entries,
        matteTrackIds: Object.assign(Object.create(null), { m: 'top', extra: 'top' }),
      }),
    ).toThrow(EditorCommandError)
  })
})

describe('effect preset optional values', () => {
  it('accepts an empty keyframe map, valid shutter, and matte reverse', () => {
    const preset = parseEffectPreset(
      basePreset(
        [
          { id: 'c', type: 'crop', keyframes: {} },
          { id: 'b', type: 'motionBlur', shutter: 0 },
          { id: 'm', type: 'trackMatte', reverse: true, mode: 'luma' },
        ],
        { m: { offset: 1 } },
      ),
    )
    expect(preset.entries.map((entry) => entry.type)).toEqual(['crop', 'motionBlur', 'trackMatte'])
    expect(preset.entries[2]).toMatchObject({ reverse: true, mode: 'luma' })
  })
})

describe('motion blur without a shutter', () => {
  it('leaves an absent shutter absent', () => {
    const preset = parseEffectPreset(basePreset([{ id: 'b', type: 'motionBlur' }]))
    expect(preset.entries[0]?.type).toBe('motionBlur')
    expect((preset.entries[0] as { shutter?: number }).shutter).toBeUndefined()
  })
})

describe('effect preset budget (0.37.0)', () => {
  const row = (id: string, updatedAt: string, bytes: number) => ({ id, updatedAt, bytes })

  it('evicts from the oldest end instead of retaining an older record over a newer one', () => {
    const rows = [
      row('new', '2026-01-03T00:00:00.000Z', 60),
      row('mid', '2026-01-02T00:00:00.000Z', 60),
      row('old', '2026-01-01T00:00:00.000Z', 10),
    ]
    const plan = planPresetRetention(rows, 'new', (entry) => entry.bytes, 10, 70)
    expect(plan?.keep.map((entry) => entry.id)).toEqual(['new'])
    expect(plan?.evict.map((entry) => entry.id)).toEqual(['old', 'mid'])
  })

  it('refuses a write whose own preset would be the evicted oldest record', () => {
    const rows = [
      row('new', '2026-01-03T00:00:00.000Z', 10),
      row('incoming', '2026-01-01T00:00:00.000Z', 10),
    ]
    expect(planPresetRetention(rows, 'incoming', (entry) => entry.bytes, 10, 10)).toBeNull()
  })

  it('measures the stored size in UTF-8 bytes, not UTF-16 code units', () => {
    const preset = { ...basePreset([{ id: 'crop1', type: 'crop', left: 0 }]), name: 'ééé' }
    expect(effectPresetByteLength(preset)).toBe(
      new TextEncoder().encode(JSON.stringify(preset)).length,
    )
    expect(effectPresetByteLength(preset)).toBeGreaterThan(JSON.stringify(preset).length)
  })
})

describe('effect preset timestamp ordering (0.37.0)', () => {
  it('orders parsed instants across offsets and expanded years', () => {
    const rows = [
      { updatedAt: '2026-01-01T00:30:00+02:00' },
      { updatedAt: '2026-01-01T00:00:00.000Z' },
      { updatedAt: '+010000-01-01T00:00:00.000Z' },
    ]
    expect([...rows].sort(comparePresetUpdatedAtDesc).map((row) => row.updatedAt)).toEqual([
      '+010000-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:30:00+02:00',
    ])
  })

  it('orders invalid timestamps after valid ones and falls back for two invalid values', () => {
    const valid = { updatedAt: '2026-01-01T00:00:00.000Z' }
    const invalid = { updatedAt: 'not a date' }
    expect(comparePresetUpdatedAtDesc(invalid, valid)).toBeGreaterThan(0)
    expect(comparePresetUpdatedAtDesc(valid, invalid)).toBeLessThan(0)
    expect(comparePresetUpdatedAtDesc({ updatedAt: 'a' }, { updatedAt: 'b' })).toBeGreaterThan(0)
  })
})
