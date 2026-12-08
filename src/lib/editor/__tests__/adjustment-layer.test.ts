import { describe, expect, it, vi } from 'vitest'
import { applyCommand, applyCommands, EditorCommandError } from '../commands'
import {
  createClip,
  createDoc,
  createMediaAsset,
  createShapeClip,
  createTextClip,
  createTrack,
  findMedia,
  hasVisualContent,
  rendersPicture,
} from '../factories'
import {
  adjustmentClipViolations,
  adjustmentIsNeutral,
  adjustmentStackEntries,
} from '../clip-invariants'
import {
  BLEND_MODES,
  adjustmentPixel,
  blendStraightColor,
  premultipliedToRgba8,
  rgba8ToPremultiplied,
} from '../effects'
import {
  SERIALIZATION_VERSION,
  clipHasMalformedMaterialKey,
  clipHasSurvivingContent,
  deserializeDoc,
  serializeDoc,
} from '../serialization'
import { commandsToAddAdjustmentLayer, commandsToDuplicateClips } from '../actions'
import { clearClipboard, commandsToPasteClips, copyClips } from '../clipboard'
import { commandsToAddMarker } from '../actions'
import {
  isMutualTransitionNeighbor,
  maxTransitionDuration,
  transitionPairAt,
  transitionSuppressedIds,
} from '../transition'
import { planFreezeFrame } from '../freeze-plan'
import { planRippleShift } from '../ripple-trim'
import { MAX_TIMELINE_SECONDS, MIN_CLIP_DURATION, TRANSITION_MIN } from '../constants'
import { clipCrossfadeSchedule, scheduleValueAt } from '../export/offline'
import type { Clip, Doc, ProjectLut, Track } from '../types'

function setup() {
  const doc = createDoc()
  const asset = createMediaAsset({
    kind: 'video',
    name: 'a.mp4',
    duration: 10,
    width: 640,
    height: 360,
    url: 'blob:a',
  })
  doc.media = [asset]
  const video = doc.project.tracks.find((track) => track.kind === 'video')!
  const audio = doc.project.tracks.find((track) => track.kind === 'audio')!
  return { doc, asset, video, audio }
}

function adjustment(partial: Partial<Clip> = {}): Clip {
  return createClip({ id: 'adj', start: 0, duration: 4, inPoint: 0, adjustment: true, ...partial })
}

function addClip(doc: Doc, track: Track, clip: Clip): Doc {
  return applyCommand(doc, { type: 'addClip', trackId: track.id, clip })
}

function rawDoc(clips: Record<string, unknown>[], kind = 'video'): Record<string, unknown> {
  return {
    version: SERIALIZATION_VERSION,
    project: { tracks: [{ kind, clips }] },
  }
}

function lut(id = 'lut_1'): ProjectLut {
  return { id, name: 'LUT', kind: '1d', size: 2, data: 'AAAAAAAA' }
}

describe('adjustment model', () => {
  it('accepts the true discriminator and forces inPoint to zero', () => {
    const { doc, video } = setup()
    const next = addClip(doc, video, adjustment({ inPoint: 9 }))
    const clip = next.project.tracks[0].clips[0]
    expect(clip.adjustment).toBe(true)
    expect(clip.inPoint).toBe(0)
  })

  it('canonicalizes explicit defaults on the addClip path', () => {
    const { doc, video } = setup()
    const next = addClip(
      doc,
      video,
      adjustment({
        opacity: 1,
        blendMode: 'normal',
        temperature: 0,
        tint: 0,
        keyframes: { opacity: [] },
        effects: [
          {
            id: 'crop_default',
            type: 'crop',
            enabled: true,
            zoom: false,
            keyframes: { left: [] },
          },
        ],
      }),
    )
    const clip = next.project.tracks[0].clips[0]
    expect(clip.opacity).toBeUndefined()
    expect(clip.blendMode).toBeUndefined()
    expect(clip.temperature).toBeUndefined()
    expect(clip.tint).toBeUndefined()
    expect(clip.keyframes).toBeUndefined()
    expect(clip.effects).toEqual([{ id: 'crop_default', type: 'crop' }])
  })

  it.each([false, 1, 'yes'])('refuses a non-true discriminator: %s', (value) => {
    const { doc, video } = setup()
    expect(() => addClip(doc, video, adjustment({ adjustment: value as true }))).toThrow(
      EditorCommandError,
    )
  })

  it('accepts only a video lane and refuses text and audio lanes', () => {
    const { doc, video, audio } = setup()
    expect(addClip(doc, video, adjustment()).project.tracks[0].clips).toHaveLength(1)
    expect(() => addClip(doc, audio, adjustment())).toThrow(/audio track/)
    const text = createTrack('text', 1)
    const withText = { ...doc, project: { ...doc.project, tracks: [...doc.project.tracks, text] } }
    expect(() => addClip(withText, text, adjustment())).toThrow(/text track/)
  })

  it('refuses every forbidden field', () => {
    const fields: Array<[string, unknown]> = [
      ['mediaId', 'a'],
      ['linkId', 'l'],
      ['audioOnly', true],
      ['text', 't'],
      ['style', {}],
      ['isCaption', true],
      ['shape', {}],
      ['sequenceId', 's'],
      ['speed', 2],
      ['reverse', true],
      ['gain', 0.5],
      ['pan', 0.5],
      ['eq', { low: 1, mid: 0, high: 0 }],
      ['compressor', true],
      ['denoise', true],
      ['muted', true],
      ['rotation', 10],
      ['flipX', true],
      ['flipY', true],
      ['stretchX', 2],
      ['stretchY', 2],
      ['animStatics', { scale: 2 }],
      ['markers', [{ id: 'm', time: 0 }]],
      ['transitionOut', { type: 'crossfade', duration: 1 }],
    ]
    for (const [field, value] of fields) {
      const clip = adjustment({ [field]: value } as Partial<Clip>)
      expect(adjustmentClipViolations(clip), field).not.toBeNull()
    }
  })

  it('refuses malformed containers and invalid values', () => {
    const cases: Array<Partial<Clip>> = [
      { lutId: 5 as unknown as string },
      { opacity: -1 },
      { opacity: 2 },
      { temperature: 101 },
      { tint: -101 },
      { blendMode: 'nope' as never },
      { keyframes: [] as never },
      { keyframes: { timeScale: [] } },
      { keyframes: { opacity: [{ time: -1, value: 0.5 }] } },
      { keyframes: { opacity: [{ time: 0, value: 2 }] } },
      {
        keyframes: {
          opacity: [
            { time: 2, value: 1 },
            { time: 0, value: 0 },
          ],
        },
      },
      {
        effects: [
          {
            type: 'crop',
            id: 'x',
            keyframes: {
              left: [
                { time: 2, value: 10 },
                { time: 0, value: 0 },
              ],
            },
          } as never,
        ],
      },
      { effects: {} as never },
      { effects: [{ type: 'crop', id: '' }] },
      {
        effects: [
          { type: 'crop', id: 'x' },
          { type: 'crop', id: 'x' },
        ],
      },
      { effects: [{ type: 'crop', id: 'x', enabled: 'yes' } as never] },
      { effects: [{ type: 'crop', id: 'x', zoom: 1 } as never] },
      { effects: [{ type: 'crop', id: 'x', left: -1 }] },
      { effects: [{ type: 'crop', id: 'x', feather: 101 }] },
      { effects: [{ type: 'crop', id: 'x', keyframes: [] } as never] },
      {
        effects: [
          {
            type: 'crop',
            id: 'x',
            keyframes: { left: [{ time: -1, value: 0 }] },
          } as never,
        ],
      },
      {
        effects: [
          {
            type: 'crop',
            id: 'x',
            keyframes: { shutter: [{ time: 0, value: 0 }] },
          } as never,
        ],
      },
      { effects: [{ type: 'chromaKey', id: 'x', key: 'not-a-color' }] },
      { effects: [{ type: 'chromaKey', id: 'x', key: '#00ff00', similarity: 2 }] },
      { effects: [{ type: 'chromaKey', id: 'x', key: '#00ff00', clipBlack: 1, clipWhite: 0 }] },
      {
        effects: [{ type: 'chromaKey', id: 'x', key: '#00ff00', keyframes: { left: [] } } as never],
      },
      { effects: [{ type: 'motionBlur', id: 'x' }] },
      { effects: [{ type: 'nope', id: 'x' } as never] },
    ]
    for (const partial of cases) {
      expect(adjustmentClipViolations(adjustment(partial)), JSON.stringify(partial)).not.toBeNull()
    }
  })

  it('accepts the allowed fields and effects', () => {
    const clip = adjustment({
      opacity: 0.5,
      blendMode: 'multiply',
      temperature: 10,
      tint: -5,
      lutId: 'lut_1',
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 1, value: 1 },
        ],
      },
      effects: [
        { id: 'c', type: 'crop', left: 1, right: 2, top: 3, bottom: 4, feather: 5, zoom: true },
        {
          id: 'k',
          type: 'chromaKey',
          key: ' #00ff00 ',
          similarity: 0.4,
          clipBlack: 0.1,
          clipWhite: 0.9,
        },
      ],
    })
    expect(adjustmentClipViolations(clip)).toBeNull()
    expect(adjustmentStackEntries(clip).map((entry) => entry.type)).toEqual(['crop', 'chromaKey'])
    const reversed = adjustment({
      effects: [
        { id: 'k', type: 'chromaKey', key: '#00ff00' },
        { id: 'c', type: 'crop' },
      ],
    })
    expect(adjustmentStackEntries(reversed).map((entry) => entry.type)).toEqual([
      'chromaKey',
      'crop',
    ])
    const disabled = adjustment({ effects: [{ id: 'c', type: 'crop', enabled: false }] })
    expect(adjustmentStackEntries(disabled)).toHaveLength(0)
  })

  it('refuses a dangling LUT but accepts a resolved one', () => {
    const { doc, video } = setup()
    expect(() => addClip(doc, video, adjustment({ lutId: 'missing' }))).toThrow(/Unknown LUT/)
    doc.project.luts = [lut()]
    const next = addClip(doc, video, adjustment({ lutId: 'lut_1' }))
    expect(next.project.tracks[0].clips[0].lutId).toBe('lut_1')
  })

  it('refuses a bare or whitespace media id through clipFitsTrack', () => {
    const { doc, video } = setup()
    expect(() => addClip(doc, video, createClip({ mediaId: '   ' }))).toThrow(EditorCommandError)
  })

  it('detects neutral and non-neutral adjustments', () => {
    expect(adjustmentIsNeutral(adjustment(), 0)).toBe(true)
    expect(adjustmentIsNeutral(adjustment({ opacity: 0 }), 0)).toBe(true)
    expect(adjustmentIsNeutral(adjustment({ opacity: 0.5 }), 0)).toBe(false)
    expect(adjustmentIsNeutral(adjustment({ temperature: 1 }), 0)).toBe(false)
    expect(adjustmentIsNeutral(adjustment({ lutId: 'dangling' }), 0)).toBe(false)
    expect(adjustmentIsNeutral(adjustment({ blendMode: 'multiply' }), 0)).toBe(false)
    expect(adjustmentIsNeutral(adjustment({ effects: [{ id: 'c', type: 'crop' }] }), 0)).toBe(false)
    expect(
      adjustmentIsNeutral(
        adjustment({
          keyframes: { opacity: [{ time: 0, value: 0.5 }] },
        }),
        0,
      ),
    ).toBe(false)
    expect(
      adjustmentIsNeutral(adjustment({ effects: [{ id: 'c', type: 'crop', enabled: false }] }), 0),
    ).toBe(true)
    expect(adjustmentIsNeutral(createClip(), 0)).toBe(false)
  })
})

describe('addSequence adjustment trust boundary', () => {
  function sequence(clip: Clip) {
    return {
      id: 'seq_a',
      name: 'A',
      tracks: [createTrack('video', 1, { id: 'seq_v', clips: [clip] })],
    }
  }

  it('canonicalizes a supplied adjustment', () => {
    const { doc } = setup()
    doc.project.luts = [lut()]
    const supplied = adjustment({
      opacity: 1,
      blendMode: 'normal',
      temperature: 0,
      tint: 0,
      inPoint: 3,
      lutId: 'lut_1',
      effects: [
        {
          id: 'c',
          type: 'crop',
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          feather: 0,
          zoom: false,
        },
        { id: 'k', type: 'chromaKey', key: ' #00ff00 ', enabled: true },
      ],
      keyframes: { opacity: [] },
    })
    const next = applyCommand(doc, { type: 'addSequence', sequence: sequence(supplied) })
    const clip = next.project.sequences![0].tracks[0].clips[0]
    expect(clip.inPoint).toBe(0)
    expect(clip.opacity).toBeUndefined()
    expect(clip.blendMode).toBeUndefined()
    expect(clip.temperature).toBeUndefined()
    expect(clip.tint).toBeUndefined()
    expect(clip.keyframes).toBeUndefined()
    expect(clip.effects).toHaveLength(2)
    expect(clip.effects![0].enabled).toBeUndefined()
    expect(clip.effects![0].type === 'crop' && clip.effects![0].zoom).toBeUndefined()
    expect(clip.effects![1].type === 'chromaKey' && clip.effects![1].key).toBe('#00ff00')
  })

  it('refuses a hostile supplied adjustment', () => {
    const { doc } = setup()
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(adjustment({ mediaId: 'a' })),
      }),
    ).toThrow(/incompatible fields/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(adjustment({ lutId: 'missing' })),
      }),
    ).toThrow(/Unknown LUT/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(createClip({ id: 'empty', start: 0, duration: 2 })),
      }),
    ).toThrow(/no source/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(createClip({ id: 'bad', mediaId: '  ', start: 0, duration: 2 })),
      }),
    ).toThrow(/malformed material/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(
          createClip({
            id: 'data',
            start: 0,
            duration: 2,
            markers: [{ id: 'm', time: 0 }],
          }),
        ),
      }),
    ).not.toThrow()
  })

  it('accepts a default adjustment with only the discriminator', () => {
    const { doc } = setup()
    const next = applyCommand(doc, {
      type: 'addSequence',
      sequence: sequence(adjustment()),
    })
    expect(next.project.sequences![0].tracks[0].clips[0].adjustment).toBe(true)
  })
})

describe('surviving content predicate', () => {
  it('rejects a truly empty clip and explicit defaults', () => {
    const { doc } = setup()
    expect(clipHasSurvivingContent(doc, createClip())).toBe(false)
    expect(
      clipHasSurvivingContent(
        doc,
        createClip({
          opacity: 1,
          rotation: 0,
          speed: 1,
          gain: 1,
          pan: 0,
          eq: { low: 0, mid: 0, high: 0 },
          temperature: 0,
          tint: 0,
          flipX: false,
          flipY: false,
          stretchX: 1,
          stretchY: 1,
          muted: false,
          compressor: false,
          denoise: false,
          reverse: false,
          audioOnly: false,
          isCaption: false,
          markers: [],
          effects: [],
          keyframes: {},
          linkId: ' ',
        }),
      ),
    ).toBe(false)
  })

  it('counts material, attached data, and clampable values', () => {
    const { doc, asset } = setup()
    const cases: Clip[] = [
      adjustment(),
      createTextClip({ text: '' }),
      createShapeClip(),
      createClip({ mediaId: asset.id }),
      createClip({ mediaId: 'dangling' }),
      createClip({ markers: [{ id: 'm', time: 0 }] }),
      createClip({ effects: [{ id: 'c', type: 'crop' }] }),
      createClip({ transitionOut: { type: 'crossfade', duration: 1 } }),
      createClip({ keyframes: { opacity: [{ time: 0, value: 0.5 }] } }),
      createClip({ speed: 2 }),
      createClip({ reverse: true }),
      createClip({ animStatics: { scale: 2 } }),
      createClip({ linkId: 'l' }),
      createClip({ opacity: 0.5 }),
      createClip({ temperature: 999 }),
      createClip({ markers: [{ id: 'm', time: 0 }], speed: 2 }),
    ]
    for (const clip of cases) {
      expect(clipHasSurvivingContent(doc, clip), JSON.stringify(clip)).toBe(true)
    }
    doc.project.luts = [lut()]
    expect(clipHasSurvivingContent(doc, createClip({ lutId: 'lut_1' }))).toBe(true)
    doc.project.sequences = [{ id: 'seq', name: 'S', tracks: [] }]
    expect(clipHasSurvivingContent(doc, createClip({ sequenceId: 'seq' }))).toBe(true)
  })

  it('rejects dangling or malformed fields even when another field is valid', () => {
    const { doc, asset } = setup()
    const cases: Clip[] = [
      createClip({ lutId: 'missing', markers: [{ id: 'm', time: 0 }] }),
      createClip({ sequenceId: 'missing', markers: [{ id: 'm', time: 0 }] }),
      createClip({ mediaId: ' ', markers: [{ id: 'm', time: 0 }] }),
      createClip({ text: 5 as never, markers: [{ id: 'm', time: 0 }] }),
      createClip({ style: {} as never, markers: [{ id: 'm', time: 0 }] }),
      createClip({ effects: {} as never, markers: [{ id: 'm', time: 0 }] }),
      createClip({ keyframes: [] as never, markers: [{ id: 'm', time: 0 }] }),
      createClip({ keyframes: { opacity: 5 } as never, markers: [{ id: 'm', time: 0 }] }),
      createClip({ effects: [null as never], markers: [{ id: 'm', time: 0 }] }),
      createClip({ transitionOut: { type: 'crossfade', duration: 0 } }),
      createClip({ markers: [{ id: 'm', time: -1 }] }),
      createClip({
        markers: [
          { id: 'same', time: 0 },
          { id: 'same', time: 1 },
        ],
      }),
      createClip({ keyframes: { opacity: [] } }),
      createClip({ opacity: 2 }),
    ]
    for (const clip of cases) {
      expect(clipHasSurvivingContent(doc, clip), JSON.stringify(clip)).toBe(false)
    }
    expect(clipHasSurvivingContent(doc, createClip({ mediaId: asset.id }))).toBe(true)
  })

  it('is side-effect free', () => {
    const { doc } = setup()
    doc.project.luts = [lut()]
    // Build both fixtures BEFORE the spies: their own ids are not the
    // predicate's side effects.
    const shapeClip = createShapeClip()
    const lutClip = createClip({ lutId: 'lut_1' })
    const uuid = vi.spyOn(crypto, 'randomUUID')
    const random = vi.spyOn(Math, 'random')
    try {
      expect(clipHasSurvivingContent(doc, shapeClip)).toBe(true)
      expect(clipHasSurvivingContent(doc, lutClip)).toBe(true)
      expect(uuid).not.toHaveBeenCalled()
      expect(random).not.toHaveBeenCalled()
    } finally {
      uuid.mockRestore()
      random.mockRestore()
    }
  })

  it('identifies malformed material keys', () => {
    expect(clipHasMalformedMaterialKey({ mediaId: ' ' })).toBe(true)
    expect(clipHasMalformedMaterialKey({ mediaId: '' })).toBe(true)
    expect(clipHasMalformedMaterialKey({ mediaId: 5 })).toBe(true)
    expect(clipHasMalformedMaterialKey({ mediaId: null })).toBe(true)
    // An in-memory recovered clip can carry own undefined fields; JSON
    // serialization drops them, so they are absent, not malformed.
    expect(clipHasMalformedMaterialKey({ mediaId: undefined })).toBe(false)
    expect(clipHasMalformedMaterialKey({ text: undefined })).toBe(false)
    expect(clipHasMalformedMaterialKey({ style: undefined })).toBe(false)
    expect(clipHasMalformedMaterialKey({ sequenceId: undefined })).toBe(false)
    expect(clipHasMalformedMaterialKey({ text: undefined, style: {} })).toBe(true)
    expect(clipHasMalformedMaterialKey({ text: 5 })).toBe(true)
    expect(clipHasMalformedMaterialKey({ style: {} })).toBe(true)
    expect(clipHasMalformedMaterialKey({ sequenceId: '' })).toBe(true)
    expect(clipHasMalformedMaterialKey({ sequenceId: 5 })).toBe(true)
    expect(clipHasMalformedMaterialKey({ sequenceId: ' ' })).toBe(false)
    expect(clipHasMalformedMaterialKey({ mediaId: 'm', text: 't' })).toBe(false)
    expect(clipHasMalformedMaterialKey(null)).toBe(false)
  })
})

describe('hydration v13', () => {
  it('round-trips an adjustment and reports v13', () => {
    const { doc, video } = setup()
    doc.project.luts = [lut()]
    const next = addClip(doc, video, adjustment({ opacity: 0.5, lutId: 'lut_1' }))
    const wire = serializeDoc(next)
    expect(wire.version).toBe(13)
    const back = deserializeDoc(JSON.parse(JSON.stringify(wire))).doc
    const clip = back.project.tracks[0].clips[0]
    expect(clip.adjustment).toBe(true)
    expect(clip.inPoint).toBe(0)
    expect(clip.opacity).toBe(0.5)
    expect(clip.lutId).toBe('lut_1')
  })

  it('clears a dangling adjustment media id instead of dropping the clip', () => {
    const raw = rawDoc([
      {
        id: 'adj',
        start: 0,
        duration: 2,
        inPoint: 0,
        adjustment: true,
        mediaId: 'missing',
      },
    ])
    const { doc } = deserializeDoc(raw)
    const clip = doc.project.tracks[0].clips[0]
    expect(clip.adjustment).toBe(true)
    expect(clip.mediaId).toBeUndefined()
  })

  it('rejects a surviving forbidden adjustment field without a warning', () => {
    const raw = rawDoc([
      { id: 'adj', start: 0, duration: 2, inPoint: 0, adjustment: true, speed: 2 },
    ])
    expect(() => deserializeDoc(raw)).toThrow(/incompatible fields/)
  })

  it('filters forbidden adjustment effects and warns', () => {
    const raw = rawDoc([
      {
        id: 'adj',
        start: 0,
        duration: 2,
        inPoint: 0,
        adjustment: true,
        effects: [
          { id: 'c', type: 'crop' },
          { id: 'm', type: 'motionBlur' },
          { id: 't', type: 'trackMatte', trackId: 'missing' },
        ],
      },
    ])
    const result = deserializeDoc(raw)
    const clip = result.doc.project.tracks[0].clips[0]
    expect(clip.effects).toHaveLength(1)
    expect(clip.effects![0].type).toBe('crop')
    expect(result.warnings.join(' ')).toMatch(/effect/)
  })

  it.each([12, SERIALIZATION_VERSION])(
    'preserves a truly empty legacy clip and a data-bearing bare clip (v%s)',
    (version) => {
      const raw = {
        ...rawDoc([
          { id: 'legacy', start: 0, duration: 2 },
          { id: 'data', start: 0, duration: 2, markers: [{ id: 'm', time: 0 }] },
          { id: 'speed', start: 0, duration: 2, speed: 2 },
        ]),
        version,
      }
      const { doc } = deserializeDoc(raw)
      expect(doc.project.tracks[0].clips.map((clip) => clip.id)).toEqual([
        'legacy',
        'data',
        'speed',
      ])
    },
  )

  it('drops malformed material ghosts and keeps the whitespace sequence as compound', () => {
    const raw = rawDoc([
      { id: 'text', start: 0, duration: 2, text: 5 },
      { id: 'style', start: 0, duration: 2, style: {} },
      { id: 'seq_empty', start: 0, duration: 2, sequenceId: '' },
      { id: 'media_empty', start: 0, duration: 2, mediaId: '' },
      { id: 'media_space', start: 0, duration: 2, mediaId: ' ' },
    ])
    const { doc, warnings } = deserializeDoc(raw)
    expect(doc.project.tracks[0].clips).toHaveLength(0)
    expect(warnings.join(' ')).toMatch(/no valid source/)
    const whitespace = rawDoc([{ id: 'seq_space', start: 0, duration: 2, sequenceId: ' ' }])
    const result = deserializeDoc(whitespace)
    expect(result.doc.project.tracks[0].clips).toHaveLength(0)
    expect(result.warnings.join(' ')).not.toMatch(/no valid source/)
  })

  it('keeps a dangling media clip as recovery content', () => {
    const raw = rawDoc([{ id: 'dangling', start: 0, duration: 2, mediaId: 'missing' }])
    const { doc } = deserializeDoc(raw)
    const clip = doc.project.tracks[0].clips[0]
    expect(clip.id).toBe('dangling')
    expect(clip.mediaId).toBeUndefined()
  })

  it('recovers a dangling media clip nested in a compound sequence', () => {
    const raw = rawDoc([{ id: 'compound', start: 0, duration: 2, sequenceId: 'seq1' }])
    ;(raw.project as Record<string, unknown>).sequences = [
      {
        id: 'seq1',
        name: 'S1',
        tracks: [
          {
            id: 'sv',
            kind: 'video',
            name: 'V1',
            clips: [{ id: 'nested', start: 0, duration: 2, mediaId: 'missing' }],
          },
        ],
      },
    ]
    const { doc } = deserializeDoc(raw)
    const nested = doc.project.sequences![0].tracks[0].clips[0]
    expect(nested.id).toBe('nested')
    expect(nested.mediaId).toBeUndefined()
  })

  it('warns once for a non-true flag and never counts effects for it', () => {
    const raw = rawDoc([
      {
        id: 'flag',
        start: 0,
        duration: 2,
        adjustment: false,
        markers: [{ id: 'm', time: 0 }],
        effects: [{ id: 'b', type: 'motionBlur' }],
      },
    ])
    const result = deserializeDoc(raw)
    expect(result.doc.project.tracks[0].clips[0].adjustment).toBeUndefined()
    expect(
      result.warnings.filter((warning) => /invalid adjustment flag/.test(warning)),
    ).toHaveLength(1)
    expect(result.warnings.join(' ')).not.toMatch(/effect/)
  })

  it('preserves an empty legacy clip with a non-true flag', () => {
    const raw = rawDoc([{ id: 'flag', start: 0, duration: 2, adjustment: false }])
    const result = deserializeDoc(raw)
    expect(result.doc.project.tracks[0].clips[0].id).toBe('flag')
    expect(result.warnings.join(' ')).toMatch(/invalid adjustment flag/)
  })

  it('drops a text-lane empty clip with a non-true flag as lane only', () => {
    const raw = rawDoc([{ id: 'flag', start: 0, duration: 2, adjustment: false }], 'text')
    const result = deserializeDoc(raw)
    expect(result.doc.project.tracks[0].clips).toHaveLength(0)
    expect(result.warnings.join(' ')).toMatch(/track kind/)
    expect(result.warnings.join(' ')).not.toMatch(/invalid adjustment flag/)
  })

  it('reports newer-version advice only for a newer version', () => {
    expect(() => deserializeDoc({ version: 99, project: { tracks: [] } })).toThrow(
      /newer version of videoh/,
    )
    expect(() => deserializeDoc({ version: 0, project: { tracks: [] } })).toThrow(
      /Unsupported project version: 0/,
    )
    expect(() => deserializeDoc({ version: 0, project: { tracks: [] } })).not.toThrow(
      /newer version of videoh/,
    )
    expect(() => deserializeDoc({ project: { tracks: [] } })).toThrow(/Unsupported project version/)
  })

  it('DROPS an adjustment on a non-video lane as lane only', () => {
    const raw = rawDoc([{ id: 'adj', start: 0, duration: 2, inPoint: 0, adjustment: true }], 'text')
    const result = deserializeDoc(raw)
    expect(result.doc.project.tracks[0].clips).toHaveLength(0)
    expect(result.warnings.join(' ')).toMatch(/track kind/)
  })
})

describe('placement action', () => {
  it('emits one batch with a top video track and a four-second clip', () => {
    const { doc } = setup()
    doc.project.tracks.unshift(createTrack('video', 2, { id: 'v2' }))
    const commands = commandsToAddAdjustmentLayer(doc, 2)
    expect(commands).toHaveLength(2)
    expect(commands[0]).toMatchObject({ type: 'addTrack', kind: 'video', atIndex: 0 })
    expect(commands[1]).toMatchObject({ type: 'addClip' })
    const clip = (commands[1] as Extract<(typeof commands)[1], { type: 'addClip' }>).clip
    expect(clip).toMatchObject({ adjustment: true, start: 2, duration: 4, inPoint: 0 })
    expect(Object.keys(clip).sort()).toEqual(
      ['adjustment', 'duration', 'id', 'inPoint', 'start'].sort(),
    )
    const next = applyCommand(doc, commands[0] as never)
    const applied = applyCommand(next, commands[1] as never)
    expect(applied.project.tracks[0].kind).toBe('video')
    expect(applied.project.tracks[0].clips[0].adjustment).toBe(true)
  })

  it('returns no commands for non-finite or over-cap starts', () => {
    const { doc } = setup()
    expect(commandsToAddAdjustmentLayer(doc, Number.NaN)).toEqual([])
    expect(commandsToAddAdjustmentLayer(doc, MAX_TIMELINE_SECONDS)).toEqual([])
    expect(commandsToAddAdjustmentLayer(doc, MAX_TIMELINE_SECONDS + 1)).toEqual([])
  })

  it('keeps the exact-fit cap position and refuses starts that leave too little room', () => {
    const { doc } = setup()
    const start = MAX_TIMELINE_SECONDS - MIN_CLIP_DURATION
    const commands = commandsToAddAdjustmentLayer(doc, start)
    expect(commands).toHaveLength(2)
    const clip = (commands[1] as Extract<(typeof commands)[1], { type: 'addClip' }>).clip
    expect(clip.duration).toBeGreaterThanOrEqual(MIN_CLIP_DURATION)
    expect(clip.start + clip.duration).toBeLessThanOrEqual(MAX_TIMELINE_SECONDS)
    // The exact-fit position must survive save and reload; an epsilon over the
    // cap would be clamped below MIN_CLIP_DURATION and dropped.
    const applied = applyCommands(doc, commands)
    const back = deserializeDoc(JSON.parse(JSON.stringify(serializeDoc(applied)))).doc
    const saved = back.project.tracks[0].clips.find((candidate) => candidate.id === clip.id)
    expect(saved?.adjustment).toBe(true)
    expect(saved?.start).toBeCloseTo(start, 9)
    expect(saved?.duration).toBeGreaterThanOrEqual(MIN_CLIP_DURATION)
    expect(commandsToAddAdjustmentLayer(doc, start + 1e-6)).toEqual([])
  })

  it('targets the supplied nested sequence', () => {
    const { doc } = setup()
    doc.project.sequences = [
      { id: 'seq', name: 'S', tracks: [createTrack('video', 1, { id: 'sv' })] },
    ]
    const commands = commandsToAddAdjustmentLayer(doc, 0, 'seq')
    expect(commands[0]).toMatchObject({ sequenceId: 'seq' })
  })

  it('treats an adjustment as no clip selection for markers', () => {
    const { doc, video } = setup()
    const withAdjustment = addClip(doc, video, adjustment())
    const root = commandsToAddMarker(withAdjustment, 1, ['adj'], [])
    expect(root?.[0].type).toBe('addSequenceMarker')
    const child = commandsToAddMarker(withAdjustment, 1, ['adj'], ['seq'])
    expect(child).toBeNull()
  })
})

describe('blend math', () => {
  const b: [number, number, number] = [0.2, 0.4, 0.6]
  const s: [number, number, number] = [0.8, 0.2, 0.5]

  it('implements all 17 modes with backdrop first', () => {
    expect(blendStraightColor(b, s, 'normal')).toEqual(s)
    expect(blendStraightColor(b, s, 'multiply')[0]).toBeCloseTo(0.16)
    expect(blendStraightColor(b, s, 'screen')[0]).toBeCloseTo(0.84)
    expect(blendStraightColor(b, s, 'overlay')).not.toEqual(blendStraightColor(s, b, 'overlay'))
    expect(blendStraightColor(b, s, 'darken')).toEqual([0.2, 0.2, 0.5])
    expect(blendStraightColor(b, s, 'lighten')).toEqual([0.8, 0.4, 0.6])
    expect(blendStraightColor([0, 0.5, 1], [1, 0, 0.5], 'colorDodge')).toEqual([0, 0.5, 1])
    expect(blendStraightColor([0, 0.5, 1], [1, 0, 0.5], 'colorBurn')).toEqual([0, 0, 1])
    expect(blendStraightColor(b, s, 'hardLight')).not.toEqual(blendStraightColor(s, b, 'hardLight'))
    expect(blendStraightColor([0.1, 0.9, 0.5], [0.2, 0.1, 0.8], 'softLight')).toHaveLength(3)
    const difference = blendStraightColor(b, s, 'difference')
    expect(difference[0]).toBeCloseTo(0.6)
    expect(difference[1]).toBeCloseTo(0.2)
    expect(difference[2]).toBeCloseTo(0.1)
    expect(blendStraightColor(b, s, 'exclusion')[0]).toBeCloseTo(0.68)
    const dodge = blendStraightColor(b, s, 'linearDodge')
    expect(dodge[0]).toBeCloseTo(1)
    expect(dodge[1]).toBeCloseTo(0.6)
    expect(dodge[2]).toBeCloseTo(1)
    for (const mode of BLEND_MODES) {
      const out = blendStraightColor(b, s, mode)
      expect(out).toHaveLength(3)
      for (const channel of out) {
        expect(channel).toBeGreaterThanOrEqual(0)
        expect(channel).toBeLessThanOrEqual(1)
      }
    }
  })

  it('keeps non-separable modes within gamut', () => {
    const backdrop: [number, number, number] = [0.1, 0.7, 0.3]
    const source: [number, number, number] = [0.9, 0.05, 0.5]
    for (const mode of ['hue', 'saturation', 'color', 'luminosity'] as const) {
      const out = blendStraightColor(backdrop, source, mode)
      for (const channel of out) {
        expect(channel).toBeGreaterThanOrEqual(0)
        expect(channel).toBeLessThanOrEqual(1)
      }
    }
  })

  it('adjustmentPixel covers the canonical cases', () => {
    const O: [number, number, number, number] = [0.5, 0.4, 0.3, 1]
    const P: [number, number, number, number] = [0.1, 0.8, 0.2, 1]
    expect(adjustmentPixel(O, P, 1, 'normal')).toEqual(P)
    const half = adjustmentPixel(O, P, 0.5, 'normal')
    expect(half[0]).toBeCloseTo(0.3)
    expect(half[1]).toBeCloseTo(0.6)
    expect(half[2]).toBeCloseTo(0.25)
    expect(half[3]).toBe(1)
    expect(adjustmentPixel(O, P, 1, 'multiply')).toEqual([0.1 * 0.5, 0.8 * 0.4, 0.2 * 0.3, 1])
    expect(adjustmentPixel([0, 0, 0, 0], P, 1, 'multiply')).toEqual(P)
    expect(adjustmentPixel(O, [0, 0, 0, 0], 1, 'multiply')).toEqual([0, 0, 0, 0])
    expect(adjustmentPixel(O, [0, 0, 0, 0], 0.5, 'multiply')).toEqual([0.25, 0.2, 0.15, 0.5])
    expect(adjustmentPixel([0, 0, 0, 0], [0, 0, 0, 0], 1, 'normal')).toEqual([0, 0, 0, 0])
    expect(adjustmentPixel([0, 0, 0, 1], [0, 0, 0, 0], 1, 'normal')).toEqual([0, 0, 0, 0])
    const partial = adjustmentPixel(O, [0.2, 0.4, 0.6, 0.5], 0.5, 'normal')
    expect(partial[0]).toBeCloseTo(0.35)
    expect(partial[1]).toBeCloseTo(0.4)
    expect(partial[2]).toBeCloseTo(0.45)
    expect(partial[3]).toBeCloseTo(0.75)
    const dodge = adjustmentPixel(O, [0.2, 0.4, 0.6, 1], 0.5, 'linearDodge')
    expect(dodge[0]).toBeCloseTo(0.6)
    expect(dodge[1]).toBeCloseTo(0.6)
    expect(dodge[2]).toBeCloseTo(0.6)
    expect(dodge[3]).toBe(1)
    // A stacked adjustment can hand the next layer a partially transparent
    // backdrop, so O's alpha is not always 1.
    const stacked = adjustmentPixel([0.1, 0.2, 0.3, 0.5], [0.4, 0.1, 0.2, 0.5], 0.5, 'normal')
    expect(stacked[0]).toBeCloseTo(0.25)
    expect(stacked[1]).toBeCloseTo(0.15)
    expect(stacked[2]).toBeCloseTo(0.25)
    expect(stacked[3]).toBeCloseTo(0.5)
  })

  it('round-trips the 8-bit/premultiplied bridge at low alpha', () => {
    const premultiplied = rgba8ToPremultiplied(255, 64, 0, 1)
    expect(premultiplied[3]).toBeCloseTo(1 / 255)
    const [r, g, b, a] = premultipliedToRgba8(premultiplied)
    expect(r).toBe(255)
    expect(g).toBe(64)
    expect(b).toBe(0)
    expect(a).toBe(1)
    expect(premultipliedToRgba8([0, 0, 0, 0])).toEqual([0, 0, 0, 0])
  })
})

describe('adjustment transitions', () => {
  function transitionTrack(): Track {
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 10.5,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const b = createClip({ id: 'b', start: 8, duration: 4 })
    return createTrack('video', 1, { clips: [a, b] })
  }

  it('requires a mutual static neighbor, symmetric in its arguments', () => {
    const track = transitionTrack()
    const [a, b] = track.clips
    expect(isMutualTransitionNeighbor(track, a, b)).toBe(true)
    expect(isMutualTransitionNeighbor(track, b, a)).toBe(true)
    expect(isMutualTransitionNeighbor(track, a, createClip({ start: 9 }))).toBe(false)
  })

  it('selects a live pair, the completed fallback, and no pair', () => {
    const track = transitionTrack()
    const eligible = () => true
    expect(transitionPairAt(track, 9, eligible, true)?.a.id).toBe('a')
    expect(transitionPairAt(track, 9, eligible, false)?.b.id).toBe('b')
    expect(transitionPairAt(track, 9.999, eligible, false)?.a.id).toBe('a')
    expect(transitionPairAt(track, 10, eligible, false)).toBeNull()
    expect(transitionPairAt(track, 10, eligible, true)?.a.id).toBe('a')
    expect(transitionPairAt(track, 20, eligible, true)).toBeNull()
    expect(transitionPairAt(track, 9, () => false, true)).toBeNull()
  })

  it('ranks completed fallbacks by greatest span.end', () => {
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 5 },
    })
    const b = createClip({
      id: 'b',
      start: 1,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const c = createClip({ id: 'c', start: 2, duration: 10 })
    const track = createTrack('video', 1, { clips: [a, b, c] })
    const pair = transitionPairAt(track, 6.5, () => true, true)
    expect(pair?.span.end).toBe(6)
    expect(pair?.a.id).toBe('a')
  })

  it('suppresses an older outgoing clip while a newer pair is live', () => {
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const b = createClip({
      id: 'b',
      start: 1,
      duration: 11,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const c = createClip({ id: 'c', start: 2, duration: 9 })
    const track = createTrack('video', 1, { clips: [a, b, c] })
    expect(transitionSuppressedIds(track, 3.5, () => true).has('a')).toBe(true)
    expect(transitionSuppressedIds(track, 3.5, () => true).has('b')).toBe(false)
  })

  it('caps addTransition so a minimum gap remains and refuses a short clip', () => {
    const { doc } = setup()
    const track = doc.project.tracks[0]
    const a = createClip({ id: 'a', start: 0, duration: 0.25, mediaId: doc.media[0].id })
    const b = createClip({ id: 'b', start: 0.25, duration: 2, mediaId: doc.media[0].id })
    track.clips = [a, b]
    const next = applyCommand(doc, {
      type: 'addTransition',
      clipId: 'a',
      duration: 1,
    })
    const applied = next.project.tracks[0].clips
    expect(applied[0].transitionOut?.duration).toBeCloseTo(0.15)
    expect(applied[1].start).toBeCloseTo(0.1)
    const short = structuredClone(doc)
    short.project.tracks[0].clips[0].duration = 0.15
    expect(() => applyCommand(short, { type: 'addTransition', clipId: 'a', duration: 1 })).toThrow(
      /Not enough room/,
    )
  })

  it('refuses transitions involving an adjustment or a picture-less pair', () => {
    const { doc, video } = setup()
    const a = adjustment({ id: 'a', start: 0, duration: 2 })
    const b = createClip({ id: 'b', start: 1, duration: 2, mediaId: doc.media[0].id })
    video.clips = [a, b]
    expect(() => applyCommand(doc, { type: 'addTransition', clipId: 'a', duration: 0.5 })).toThrow(
      /Adjustment/,
    )
    const emptyText = createTextClip({ id: 't', text: '', start: 1, duration: 2 })
    const textTrack = createTrack('text', 1, { clips: [createTextClip({ id: 't0' })] })
    const withText = {
      ...doc,
      project: { ...doc.project, tracks: [...doc.project.tracks, textTrack] },
    }
    textTrack.clips = [createTextClip({ id: 't0', start: 0, duration: 2 }), emptyText]
    expect(() =>
      applyCommand(withText, { type: 'addTransition', clipId: 't0', duration: 0.5 }),
    ).toThrow(/picture content/)
  })

  it('caps a legacy over-cap transition even on a type-only change', () => {
    const { doc } = setup()
    const track = doc.project.tracks[0]
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 1,
      mediaId: doc.media[0].id,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const b = createClip({ id: 'b', start: 0.5, duration: 2, mediaId: doc.media[0].id })
    track.clips = [a, b]
    const next = applyCommand(doc, {
      type: 'addTransition',
      clipId: 'a',
      duration: 2,
      transitionType: 'dipToBlack',
    })
    const applied = next.project.tracks[0].clips
    expect(applied[0].transitionOut?.type).toBe('dipToBlack')
    expect(applied[0].transitionOut?.duration).toBeCloseTo(0.9)
    expect(applied[1].start).toBeCloseTo(0.1)
  })

  it('maxTransitionDuration subtracts the mandatory gap', () => {
    expect(
      maxTransitionDuration(createClip({ duration: 1 }), createClip({ duration: 2 })),
    ).toBeCloseTo(0.9)
    expect(maxTransitionDuration(createClip({ duration: 0.1 }), createClip({ duration: 2 }))).toBe(
      0,
    )
  })
})

describe('adjustment edit paths', () => {
  it('splits opacity and crop curves and keeps inPoint zero', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      start: 0,
      duration: 4,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 4, value: 1 },
        ],
      },
      effects: [
        {
          id: 'c',
          type: 'crop',
          keyframes: {
            left: [
              { time: 0, value: 0 },
              { time: 4, value: 40 },
            ],
          },
        },
      ],
    })
    const withClip = addClip(doc, video, clip)
    const next = applyCommand(withClip, { type: 'splitClip', clipId: 'adj', atTime: 2 })
    const [left, right] = next.project.tracks[0].clips
    expect(left.inPoint).toBe(0)
    expect(right.inPoint).toBe(0)
    expect(left.keyframes?.opacity?.at(-1)?.value).toBeCloseTo(0.5)
    expect(right.keyframes?.opacity?.[0].value).toBeCloseTo(0.5)
    expect(right.keyframes?.opacity?.at(-1)?.value).toBeCloseTo(1)
    const leftCrop = left.effects?.[0] as Extract<
      NonNullable<Clip['effects']>[number],
      { type: 'crop' }
    >
    const rightCrop = right.effects?.[0] as Extract<
      NonNullable<Clip['effects']>[number],
      { type: 'crop' }
    >
    expect(leftCrop.keyframes?.left?.at(-1)?.value).toBeCloseTo(20)
    expect(rightCrop.keyframes?.left?.[0].value).toBeCloseTo(20)
  })

  it('re-windows curves on a normal head trim', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      start: 0,
      duration: 4,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 4, value: 1 },
        ],
      },
    })
    const withClip = addClip(doc, video, clip)
    const next = applyCommand(withClip, {
      type: 'trimClip',
      clipId: 'adj',
      start: 2,
      inPoint: 0,
      duration: 2,
      edge: 'head',
    })
    const trimmed = next.project.tracks[0].clips[0]
    expect(trimmed.inPoint).toBe(0)
    expect(trimmed.keyframes?.opacity?.[0]).toMatchObject({ time: 0, value: 0.5 })
  })

  it('re-windows curves on a ripple head and a tail trim', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      start: 0,
      duration: 4,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 4, value: 1 },
        ],
      },
    })
    const withClip = addClip(doc, video, clip)
    const ripple = applyCommand(withClip, {
      type: 'trimClip',
      clipId: 'adj',
      start: 0,
      inPoint: 0,
      duration: 2,
      edge: 'head',
    })
    expect(ripple.project.tracks[0].clips[0].keyframes?.opacity?.[0].value).toBeCloseTo(0.5)
    const tail = applyCommand(withClip, {
      type: 'trimClip',
      clipId: 'adj',
      start: 0,
      inPoint: 0,
      duration: 2,
      edge: 'tail',
    })
    expect(tail.project.tracks[0].clips[0].keyframes?.opacity?.at(-1)?.value).toBeCloseTo(0.5)
    const extend = applyCommand(withClip, {
      type: 'trimClip',
      clipId: 'adj',
      start: 0,
      inPoint: 0,
      duration: 5,
      edge: 'tail',
    })
    expect(extend.project.tracks[0].clips[0].keyframes?.opacity).toHaveLength(2)
  })

  it('refuses span trims, retime, slip, reverse, audio, transform, markers, link and join', () => {
    const { doc, video } = setup()
    const withClip = addClip(doc, video, adjustment())
    expect(() =>
      applyCommand(withClip, {
        type: 'trimClip',
        clipId: 'adj',
        start: 0,
        inPoint: 0,
        duration: 5,
        edge: 'span',
      }),
    ).toThrow(/rate-stretched/)
    for (const command of [
      { type: 'setClipSpeed', clipId: 'adj', speed: 2 },
      { type: 'setClipInPoint', clipId: 'adj', inPoint: 1 },
      { type: 'setClipReverse', clipId: 'adj', reverse: true },
      { type: 'setClipGain', clipId: 'adj', gain: 1 },
      { type: 'setClipMuted', clipId: 'adj', muted: true },
      { type: 'setClipPan', clipId: 'adj', pan: 0 },
      { type: 'setClipEq', clipId: 'adj', eq: { low: 0, mid: 0, high: 0 } },
      { type: 'setClipCompressor', clipId: 'adj', enabled: true },
      { type: 'setClipDenoise', clipId: 'adj', enabled: true },
      { type: 'setClipRotation', clipId: 'adj', rotation: 10 },
      { type: 'setClipFlip', clipId: 'adj', flipX: true, flipY: false },
      { type: 'setClipStretch', clipId: 'adj', stretchX: 2, stretchY: 1 },
      { type: 'setClipAnimStatic', clipId: 'adj', property: 'scale', value: 2 },
      { type: 'addClipMarker', clipId: 'adj', marker: { id: 'm', time: 0 } },
      { type: 'linkClips', clipIds: ['adj', 'other'] },
      {
        type: 'setClipKeyframes',
        clipId: 'adj',
        property: 'rotation',
        keyframes: [{ time: 0, value: 10 }],
      },
    ] as const) {
      expect(() => applyCommand(withClip, command as never), command.type).toThrow(
        EditorCommandError,
      )
    }
    expect(() =>
      applyCommand(withClip, {
        type: 'addEffect',
        clipId: 'adj',
        effectType: 'motionBlur',
      }),
    ).toThrow(/crop and chroma/)
    expect(() =>
      applyCommand(withClip, {
        type: 'addEffect',
        clipId: 'adj',
        effectType: 'trackMatte',
        trackId: 'v1',
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(withClip, { type: 'joinClips', clipId: 'adj', nextId: 'other' }),
    ).toThrow(EditorCommandError)
  })

  it('allows opacity, blend, grade, LUT and effect edits', () => {
    const { doc, video } = setup()
    doc.project.luts = [lut()]
    const withClip = addClip(doc, video, adjustment())
    const withOpacity = applyCommand(withClip, {
      type: 'setClipOpacity',
      clipId: 'adj',
      opacity: 0.4,
    })
    expect(withOpacity.project.tracks[0].clips[0].opacity).toBe(0.4)
    const withBlend = applyCommand(withOpacity, {
      type: 'setClipBlendMode',
      clipId: 'adj',
      blendMode: 'multiply',
    })
    expect(withBlend.project.tracks[0].clips[0].blendMode).toBe('multiply')
    const withGrade = applyCommand(withBlend, {
      type: 'setClipColorParams',
      clipId: 'adj',
      temperature: 10,
      tint: 5,
    })
    expect(withGrade.project.tracks[0].clips[0].temperature).toBe(10)
    const withLut = applyCommand(withGrade, { type: 'setClipLut', clipId: 'adj', lutId: 'lut_1' })
    expect(withLut.project.tracks[0].clips[0].lutId).toBe('lut_1')
    const withCrop = applyCommand(withLut, {
      type: 'addEffect',
      clipId: 'adj',
      effectType: 'crop',
    })
    expect(withCrop.project.tracks[0].clips[0].effects).toHaveLength(1)
    const withKey = applyCommand(withCrop, {
      type: 'addEffect',
      clipId: 'adj',
      effectType: 'chromaKey',
    })
    expect(withKey.project.tracks[0].clips[0].effects).toHaveLength(2)
  })

  it('refuses an empty or whitespace effect id on an adjustment', () => {
    const { doc, video } = setup()
    const withClip = addClip(doc, video, adjustment())
    for (const effectId of ['', '   ']) {
      expect(() =>
        applyCommand(withClip, {
          type: 'addEffect',
          clipId: 'adj',
          effectType: 'crop',
          effectId,
        }),
      ).toThrow(/Effect id cannot be empty/)
    }
  })

  it('moves across lanes only to video', () => {
    const { doc, video, audio } = setup()
    const withClip = addClip(doc, video, adjustment())
    expect(() =>
      applyCommand(withClip, { type: 'moveClip', clipId: 'adj', trackId: audio.id, start: 0 }),
    ).toThrow(/Adjustment cannot be placed on a audio track/)
    const moved = applyCommand(withClip, {
      type: 'moveClip',
      clipId: 'adj',
      trackId: video.id,
      start: 1,
    })
    expect(moved.project.tracks[0].clips[0].start).toBe(1)

    const second = createTrack('video', 2, { id: 'v2' })
    const withSecond = {
      ...withClip,
      project: { ...withClip.project, tracks: [...withClip.project.tracks, second] },
    }
    const destination = applyCommand(withSecond, {
      type: 'moveClip',
      clipId: 'adj',
      trackId: second.id,
      start: 2,
    })
    expect(destination.project.tracks[0].clips).toHaveLength(0)
    const movedClip = destination.project.tracks.find((track) => track.id === second.id)?.clips[0]
    expect(movedClip).toMatchObject({ id: 'adj', start: 2, adjustment: true })
  })

  it('duplicates, copies, pastes and compounds the kind', () => {
    const { doc, asset, video } = setup()
    const withClip = addClip(
      doc,
      video,
      adjustment({
        opacity: 0.4,
        effects: [{ id: 'authored_crop', type: 'crop', left: 10 }],
      }),
    )
    const duplicateCommands = commandsToDuplicateClips(withClip, ['adj'])
    expect(duplicateCommands).not.toBeNull()
    const duplicated = applyCommands(withClip, duplicateCommands!)
    expect(duplicated.project.tracks[0].clips).toHaveLength(2)
    expect(duplicated.project.tracks[0].clips[1]).toMatchObject({
      adjustment: true,
      opacity: 0.4,
      effects: [{ id: 'authored_crop', type: 'crop', left: 10 }],
    })

    expect(copyClips(withClip, ['adj'])).toBe(1)
    const paste = commandsToPasteClips(withClip, 6)
    expect(paste).not.toBeNull()
    const pasted = applyCommands(withClip, paste!)
    const pastedClip = pasted.project.tracks[0].clips.find((entry) => entry.start === 6)!
    expect(pastedClip).toMatchObject({
      adjustment: true,
      opacity: 0.4,
      effects: [{ id: 'authored_crop', type: 'crop', left: 10 }],
    })
    clearClipboard()

    // A lone adjustment has no lower picture to grade inside the container,
    // so compounding it is refused instead of silently stripping the grade.
    expect(() =>
      applyCommand(withClip, {
        type: 'createCompoundClip',
        clipIds: ['adj'],
        trackId: video.id,
      }),
    ).toThrow(/picture content/)
    const lower = createTrack('video', 2, { id: 'v_lower' })
    lower.clips = [
      createClip({ id: 'picture', mediaId: asset.id, start: 0, duration: 4, inPoint: 0 }),
    ]
    const currentVideo = withClip.project.tracks.find((track) => track.id === video.id)!
    const withLower: Doc = {
      ...withClip,
      project: { ...withClip.project, tracks: [currentVideo, lower] },
    }
    const compound = applyCommand(withLower, {
      type: 'createCompoundClip',
      clipIds: ['adj', 'picture'],
      trackId: currentVideo.id,
    })
    const inner = compound.project
      .sequences![0].tracks.flatMap((track) => track.clips)
      .find((entry) => entry.adjustment === true)!
    expect(inner.adjustment).toBe(true)
    expect(inner.inPoint).toBe(0)
  })

  it('does not let an audio-lane clip satisfy the compound picture requirement', () => {
    const { doc, asset, video } = setup()
    const audioAsset = createMediaAsset({ kind: 'audio', duration: 4 })
    doc.media = [asset, audioAsset]
    const lowerVideo = createTrack('video', 2, { id: 'compound_lower_video' })
    lowerVideo.clips = [
      createClip({ id: 'actual_video', mediaId: asset.id, start: 0, duration: 4, inPoint: 0 }),
    ]
    const lowerAudio = createTrack('audio', 3, { id: 'compound_lower_audio' })
    lowerAudio.clips = [
      createClip({ id: 'audio_clip', mediaId: audioAsset.id, start: 0, duration: 4 }),
    ]
    video.clips = [adjustment({ id: 'adj_audio' })]
    doc.project.tracks = [video, lowerVideo, lowerAudio]
    expect(() =>
      applyCommand(doc, {
        type: 'createCompoundClip',
        clipIds: ['adj_audio', 'audio_clip'],
        trackId: video.id,
      }),
    ).toThrow(/selected picture content below/)
    expect(() =>
      applyCommand(doc, {
        type: 'createCompoundClip',
        clipIds: ['adj_audio', 'actual_video'],
        trackId: video.id,
      }),
    ).not.toThrow()
  })

  it('requires a selected overlapping picture on a lower lane to compound an adjustment', () => {
    const build = (pictureStart: number) => {
      const { doc, asset, video } = setup()
      const lower = createTrack('video', 2, { id: 'lower_picture' })
      lower.clips = [
        createClip({
          id: 'picture',
          mediaId: asset.id,
          start: pictureStart,
          duration: 2,
          inPoint: 0,
        }),
      ]
      video.clips = [adjustment({ id: 'adj' })]
      doc.project.tracks = [video, lower]
      return { doc, video }
    }

    // The lower picture the adjustment currently grades is NOT selected, so it
    // cannot satisfy the compound.
    const unselected = build(0)
    expect(() =>
      applyCommand(unselected.doc, {
        type: 'createCompoundClip',
        clipIds: ['adj'],
        trackId: unselected.video.id,
      }),
    ).toThrow(/selected picture content below/)
    // A selected lower picture with no time overlap is unrelated.
    const noOverlap = build(5)
    expect(() =>
      applyCommand(noOverlap.doc, {
        type: 'createCompoundClip',
        clipIds: ['adj', 'picture'],
        trackId: noOverlap.video.id,
      }),
    ).toThrow(/selected picture content below/)
    // Same-lane picture does not sit below the adjustment.
    const sameLane = build(0)
    sameLane.video.clips.push(
      createClip({ id: 'same_picture', mediaId: sameLane.doc.media[0].id, start: 0, duration: 2 }),
    )
    expect(() =>
      applyCommand(sameLane.doc, {
        type: 'createCompoundClip',
        clipIds: ['adj', 'same_picture'],
        trackId: sameLane.video.id,
      }),
    ).toThrow(/selected picture content below/)
    // The overlapping lower picture is the valid case.
    const overlapping = build(0)
    expect(() =>
      applyCommand(overlapping.doc, {
        type: 'createCompoundClip',
        clipIds: ['adj', 'picture'],
        trackId: overlapping.video.id,
      }),
    ).not.toThrow()
  })
})

describe('freeze and monitor eligibility', () => {
  it('skips neutral and grade-only adjustments over empty, and stays offline for media', () => {
    const { doc, video } = setup()
    video.clips = [adjustment()]
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: false, reason: 'empty' })
    // A color-matrix grade is multiplicative, so black stays black. It cannot
    // create a visible frame from nothing, matching the crop-only verdict.
    video.clips = [adjustment({ temperature: 10 })]
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: false, reason: 'empty' })
    // A LUT can map black to another color, so it counts.
    doc.project.luts = [lut()]
    video.clips = [adjustment({ lutId: 'lut_1' })]
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: true })
    // A grade over real footage still counts.
    const lower = createTrack('video', 2, { id: 'freeze_lower' })
    lower.clips = [createShapeClip({ id: 'freeze_picture', start: 0, duration: 4 })]
    doc.project.tracks = [video, lower]
    video.clips = [adjustment({ temperature: 10 })]
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: true })
    const offline = createMediaAsset({ kind: 'video', duration: 4, url: '' })
    doc.media = [offline]
    doc.project.tracks = [video]
    video.clips = [
      createClip({ id: 'off', mediaId: offline.id, start: 0, duration: 4, inPoint: 0 }),
    ]
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: false, reason: 'offline' })
  })

  it('does not count a crop-only adjustment over an empty frame', () => {
    const { doc, asset } = setup()
    const upper = createTrack('video', 1, {
      id: 'crop_only_upper',
      clips: [
        adjustment({
          id: 'crop_only',
          effects: [{ id: 'crop_only_effect', type: 'crop', left: 10 }],
        }),
      ],
    })
    const lower = createTrack('video', 2, { id: 'crop_only_lower' })
    doc.project.tracks = [upper, lower]
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: false, reason: 'empty' })
    lower.clips = [createShapeClip({ id: 'under', start: 0, duration: 4 })]
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: true })
  })

  it('distinguishes visual content from a resolved picture', () => {
    const { doc, asset } = setup()
    expect(hasVisualContent(doc, createTextClip())).toBe(true)
    expect(hasVisualContent(doc, createTextClip({ text: '   ' }))).toBe(false)
    expect(rendersPicture(doc, createClip({ mediaId: asset.id }))).toBe(true)
    const offline = createMediaAsset({ kind: 'video', url: '' })
    doc.media = [offline]
    expect(hasVisualContent(doc, createClip({ mediaId: offline.id }))).toBe(true)
    expect(rendersPicture(doc, createClip({ mediaId: offline.id }))).toBe(false)
    expect(findMedia(doc, offline.id)?.url).toBe('')
    const audio = createMediaAsset({ kind: 'audio', url: 'blob:audio' })
    doc.media = [audio]
    expect(hasVisualContent(doc, createClip({ mediaId: audio.id }))).toBe(true)
    expect(rendersPicture(doc, createClip({ mediaId: audio.id }))).toBe(false)
  })
})

describe('branch coverage for the adjustment boundary', () => {
  it('flags a non-true runtime discriminator and malformed keyframe containers', () => {
    expect(adjustmentClipViolations(adjustment({ adjustment: false as never }))).toEqual([
      'adjustment',
    ])
    expect(
      adjustmentClipViolations(adjustment({ keyframes: { opacity: 5 } as never })),
    ).not.toBeNull()
    expect(adjustmentClipViolations(adjustment({ effects: [null as never] }))).not.toBeNull()
    expect(
      adjustmentClipViolations(
        adjustment({
          effects: [
            {
              type: 'crop',
              id: 'x',
              keyframes: { left: 5 },
            } as never,
          ],
        }),
      ),
    ).not.toBeNull()
  })

  it('covers the remaining blend branches', () => {
    expect(blendStraightColor([0.3, 0.3, 0.3], [1, 1, 1], 'colorDodge')).toEqual([1, 1, 1])
    expect(blendStraightColor([1, 1, 1], [0, 0, 0], 'colorBurn')).toEqual([1, 1, 1])
    expect(blendStraightColor([0.2, 0.2, 0.2], [0.8, 0.8, 0.8], 'hue')).toHaveLength(3)
    const saturation = blendStraightColor([0.5, 0.5, 0.5], [0.8, 0.8, 0.8], 'saturation')
    for (const channel of saturation) expect(channel).toBeCloseTo(0.5)
    expect(blendStraightColor([0.2, 0.4, 0.6], [0.3, 0.5, 0.7], 'unknown' as never)).toEqual([
      0.3, 0.5, 0.7,
    ])
    expect(adjustmentPixel([0.5, 0.5, 0.5, 1], [0.5, 0.5, 0.5, 1], Number.NaN, 'normal')).toEqual([
      0.5, 0.5, 0.5, 1,
    ])
  })

  it('covers the visual-content discriminators', () => {
    const { doc, asset } = setup()
    expect(hasVisualContent(doc, adjustment({ temperature: 1 }))).toBe(false)
    expect(hasVisualContent(doc, createClip({ mediaId: asset.id, audioOnly: true }))).toBe(false)
    expect(hasVisualContent(doc, createClip({ mediaId: asset.id }))).toBe(true)
    const dangling = createClip({ sequenceId: 'missing' })
    expect(hasVisualContent(doc, dangling)).toBe(false)
    expect(rendersPicture(doc, createClip())).toBe(false)
    expect(rendersPicture(doc, createTextClip())).toBe(true)
    expect(rendersPicture(doc, createShapeClip())).toBe(true)
    doc.project.sequences = [{ id: 'seq', name: 'S', tracks: [] }]
    expect(rendersPicture(doc, createClip({ sequenceId: 'seq' }))).toBe(true)
    doc.media = [{ ...asset, missing: true }]
    expect(rendersPicture(doc, createClip({ mediaId: asset.id }))).toBe(false)
  })

  it('covers missing span and selector tie branches', () => {
    expect(transitionPairAt(createTrack('video', 1), 0, () => true, false)).toBeNull()
    const zero = createClip({
      id: 'zero',
      start: 0,
      duration: 2,
      transitionOut: { type: 'crossfade', duration: 0 },
    })
    const next = createClip({ id: 'next', start: 1, duration: 2 })
    expect(
      transitionPairAt(createTrack('video', 1, { clips: [zero, next] }), 1, () => true, false),
    ).toBeNull()
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 4,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const b = createClip({
      id: 'b',
      start: 1,
      duration: 4,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const c = createClip({ id: 'c', start: 2, duration: 4 })
    const track = createTrack('video', 1, { clips: [a, b, c] })
    expect(transitionPairAt(track, 2.5, () => true, false)?.a.id).toBe('a')
    expect(transitionSuppressedIds(track, 2.5, () => false).size).toBe(0)
  })

  it('covers the addSequence and compound refusals', () => {
    const { doc, asset, video } = setup()
    const sequence = (clip: Clip) => ({
      id: 'seq_x',
      name: 'X',
      tracks: [createTrack('video', 1, { id: 'seq_xv', clips: [clip] })],
    })
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(adjustment({ adjustment: false as never })),
      }),
    ).toThrow(/exactly true/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence({ ...createShapeClip({ id: 's' }), shape: {} as never }),
      }),
    ).toThrow(/Invalid shape/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(
          adjustment({
            effects: [
              { id: 'c', type: 'crop', zoom: false, keyframes: { left: [] } },
              { id: 'k', type: 'chromaKey', key: '#00ff00', keyframes: {} as never },
            ],
          }),
        ),
      }),
    ).not.toThrow()

    const withLink = addClip(doc, video, adjustment({ linkId: ' ' }))
    expect(withLink.project.tracks[0].clips[0].linkId).toBeUndefined()

    const emptyDoc = structuredClone(doc)
    emptyDoc.project.tracks[0].clips = [createClip({ id: 'legacy', start: 0, duration: 2 })]
    expect(() =>
      applyCommand(emptyDoc, {
        type: 'createCompoundClip',
        clipIds: ['legacy'],
        trackId: emptyDoc.project.tracks[0].id,
      }),
    ).toThrow(/no source/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(createClip({ id: 'bad', mediaId: 5 as never, start: 0, duration: 2 })),
      }),
    ).toThrow(/malformed material/)
    doc.project.luts = [lut()]
    const withLut = addClip(doc, video, adjustment({ lutId: 'lut_1', id: 'adj_lut' }))
    expect(() =>
      applyCommand(withLut, {
        type: 'createCompoundClip',
        clipIds: ['adj_lut'],
        trackId: video.id,
      }),
    ).toThrow(/picture content/)
    expect(findMedia(withLut, asset.id)?.id).toBe(asset.id)
  })

  it('lets a recovered clip with own undefined material keys into a compound', () => {
    const { doc, video } = setup()
    const recovered = createClip({
      id: 'recovered',
      start: 0,
      duration: 2,
      markers: [{ id: 'm_recovered', time: 0 }],
    })
    // A recovered in-memory clip can carry the keys explicitly undefined. That
    // serializes away, so the compound boundary must treat them as absent while
    // still rejecting null, blank, and non-string values.
    recovered.mediaId = undefined
    recovered.text = undefined
    recovered.style = undefined
    recovered.sequenceId = undefined
    video.clips = [recovered]
    expect(() =>
      applyCommand(doc, {
        type: 'createCompoundClip',
        clipIds: ['recovered'],
        trackId: video.id,
      }),
    ).not.toThrow()
  })

  it('validates addSequence matte targets against the incoming sequence', () => {
    const { doc, asset } = setup()
    const matteClip = (trackId: string) =>
      createClip({
        id: 'matte_only',
        start: 0,
        duration: 2,
        effects: [{ id: 'matte', type: 'trackMatte', trackId }],
      })
    const payload = (trackId: string) => ({
      id: 'seq_matte',
      name: 'Matte',
      tracks: [
        createTrack('video', 1, { id: 'matte_source' }),
        createTrack('video', 2, {
          id: 'matte_target',
          clips: [matteClip(trackId)],
        }),
      ],
    })
    // A matte pointing outside the incoming sequence is dropped by hydration,
    // so it cannot be the clip's only surviving content.
    expect(() =>
      applyCommand(doc, { type: 'addSequence', sequence: payload('missing_track') }),
    ).toThrow(/no source/)
    // A matte pointing at a picture track ABOVE the clip in the same incoming
    // sequence is real content and must still count.
    const accepted = applyCommand(doc, {
      type: 'addSequence',
      sequence: payload('matte_source'),
    })
    expect(accepted.project.sequences?.[0].tracks[1].clips[0].effects).toHaveLength(1)

    // A clip with other content survives, but the install must drop the
    // unresolvable matte like hydration does instead of keeping it live.
    const mixed = {
      id: 'seq_mixed_matte',
      name: 'Mixed matte',
      tracks: [
        createTrack('video', 1, { id: 'mixed_source' }),
        createTrack('video', 2, {
          id: 'mixed_target',
          clips: [
            createClip({
              id: 'mixed',
              mediaId: asset.id,
              start: 0,
              duration: 2,
              effects: [
                { id: 'crop', type: 'crop' },
                { id: 'matte', type: 'trackMatte', trackId: 'missing_track' },
              ],
            }),
          ],
        }),
      ],
    }
    const installed = applyCommand(doc, { type: 'addSequence', sequence: mixed })
    const installedClip = installed.project.sequences?.find(
      (entry) => entry.id === 'seq_mixed_matte',
    )?.tracks[1].clips[0]
    expect(installedClip?.effects?.some((entry) => entry.type === 'trackMatte')).toBe(false)
    const reloaded = deserializeDoc(JSON.parse(JSON.stringify(serializeDoc(installed)))).doc
    const savedClip = reloaded.project.sequences?.find((entry) => entry.id === 'seq_mixed_matte')
      ?.tracks[1].clips[0]
    expect(savedClip?.effects?.some((entry) => entry.type === 'trackMatte')).toBe(false)
  })

  it('refuses malformed addSequence effect containers with a command error', () => {
    const { doc } = setup()
    const payload = (effects: unknown) => ({
      id: 'seq_bad_effects',
      name: 'Bad effects',
      tracks: [
        createTrack('video', 1, {
          id: 'bad_effects_track',
          clips: [
            createClip({
              id: 'bad_effects',
              start: 0,
              duration: 2,
              effects: effects as never,
            }),
          ],
        }),
      ],
    })
    expect(() => applyCommand(doc, { type: 'addSequence', sequence: payload({}) })).toThrow(
      EditorCommandError,
    )
    expect(() => applyCommand(doc, { type: 'addSequence', sequence: payload([null]) })).toThrow(
      EditorCommandError,
    )
  })

  it('keeps curve points past the new end on an inferred tail extension', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      duration: 2,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 5, value: 1 },
        ],
      },
    })
    video.clips = [clip]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'adj',
      start: 0,
      inPoint: 0,
      duration: 4,
      edge: undefined,
    } as never)
    const curve = next.project.tracks[0].clips[0].keyframes?.opacity
    expect(curve?.some((key) => key.time === 5)).toBe(true)
  })

  it('validates easeOut metadata and keeps a valid quad through trim and reload', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      duration: 4,
      keyframes: {
        opacity: [
          { time: 0, value: 0, interpolation: 'easeInOut' },
          { time: 2, value: 0.5, interpolation: 'easeOut', easeOut: [0.1, 0.2, 0.3, 0.4] },
          { time: 4, value: 1 },
        ],
      },
    })
    const withClip = addClip(doc, video, clip)
    const trimmed = applyCommand(withClip, {
      type: 'trimClip',
      clipId: 'adj',
      start: 0,
      inPoint: 0,
      duration: 3,
      edge: 'tail',
    })
    const trimmedCurve = trimmed.project.tracks[0].clips[0].keyframes?.opacity
    const eased = trimmedCurve?.find((key) => key.time === 2)
    expect(eased?.easeOut).toHaveLength(4)
    const reloaded = deserializeDoc(JSON.parse(JSON.stringify(serializeDoc(trimmed)))).doc
    const saved = reloaded.project.tracks[0].clips[0].keyframes?.opacity?.find(
      (key) => key.time === 2,
    )
    expect(saved?.easeOut).toEqual(eased?.easeOut)

    for (const easeOut of [
      [0, 0, 1] as never,
      [0, 0, 1, 2] as never,
      [0, 0, Number.NaN, 1] as never,
    ]) {
      expect(() =>
        addClip(
          doc,
          video,
          adjustment({
            keyframes: { opacity: [{ time: 0, value: 0, easeOut }] },
          }),
        ),
      ).toThrow(/incompatible/)
    }
    const sparse = [0, 0, 1, 1]
    delete (sparse as Array<number | undefined>)[1]
    expect(() =>
      addClip(
        doc,
        video,
        adjustment({
          keyframes: { opacity: [{ time: 0, value: 0, easeOut: sparse as never }] },
        }),
      ),
    ).toThrow(/incompatible/)
    expect(() =>
      addClip(
        doc,
        video,
        adjustment({
          keyframes: { opacity: [{ time: 0, value: 0, interpolation: 'wobble' as never }] },
        }),
      ),
    ).toThrow(/incompatible/)
  })

  it('refuses invalid adjustment values through addSequence and hydrates v13 safely', () => {
    const { doc } = setup()
    const sequence = (clip: Clip) => ({
      id: 'seq_boundary',
      name: 'Boundary',
      tracks: [createTrack('video', 1, { id: 'seq_boundary_track', clips: [clip] })],
    })
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(adjustment({ opacity: 2 })),
      }),
    ).toThrow(/incompatible/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence(
          adjustment({
            effects: [
              { id: 'dup', type: 'crop' },
              { id: 'dup', type: 'crop' },
            ],
          }),
        ),
      }),
    ).toThrow(/incompatible/)

    const raw = (clip: Record<string, unknown>) => ({
      version: SERIALIZATION_VERSION,
      project: { tracks: [{ kind: 'video', clips: [clip] }] },
    })
    const clamped = deserializeDoc(
      raw({ id: 'adj', start: 0, duration: 2, inPoint: 0, adjustment: true, opacity: 2 }),
    ).doc
    expect(clamped.project.tracks[0].clips[0].opacity).toBeUndefined()
    const duplicated = deserializeDoc(
      raw({
        id: 'adj',
        start: 0,
        duration: 2,
        inPoint: 0,
        adjustment: true,
        effects: [
          { id: 'dup', type: 'crop' },
          { id: 'dup', type: 'crop' },
        ],
      }),
    ).doc
    const effects = duplicated.project.tracks[0].clips[0].effects!
    expect(effects).toHaveLength(2)
    expect(new Set(effects.map((entry) => entry.id)).size).toBe(2)
  })

  it('rejects duplicate marker ids in one clip but allows them across clips', () => {
    const { doc } = setup()
    const marker = { id: 'shared', time: 0 }
    const payload = (clips: Clip[]) => ({
      id: 'seq_markers',
      name: 'Markers',
      tracks: [createTrack('video', 1, { id: 'seq_marker_track', clips })],
    })
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: payload([
          createClip({ id: 'dup_marker', start: 0, duration: 2, markers: [marker, marker] }),
        ]),
      }),
    ).toThrow(/malformed attached/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: payload([
          createClip({ id: 'dup_marker', start: 0, duration: 2, markers: [marker, marker] }),
        ]),
        allowEmptyClips: true,
      }),
    ).toThrow(/malformed attached/)
    const accepted = applyCommand(doc, {
      type: 'addSequence',
      sequence: payload([
        createClip({ id: 'marker_a', start: 0, duration: 2, markers: [marker] }),
        createClip({ id: 'marker_b', start: 2, duration: 2, markers: [marker] }),
      ]),
    })
    expect(
      accepted.project.sequences
        ?.find((entry) => entry.id === 'seq_markers')
        ?.tracks[0].clips.map((clip) => clip.markers?.[0].id),
    ).toEqual(['shared', 'shared'])
  })

  it('rejects nested fields hydration would generate or drop', () => {
    const { doc, asset } = setup()
    const payload = (clip: Clip, kind: 'video' | 'text' = 'video') => ({
      id: 'seq_nested_validation',
      name: 'Nested validation',
      tracks: [createTrack(kind, 1, { id: 'seq_nested_track', clips: [clip] })],
    })
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: payload(
          createClip({
            id: 'style_scalar',
            text: 'Hello',
            style: 5 as never,
            start: 0,
            duration: 2,
          }),
          'text',
        ),
      }),
    ).toThrow(/malformed/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: payload(
          createClip({
            id: 'marker_no_id',
            start: 0,
            duration: 2,
            markers: [{ time: 0 } as never],
          }),
        ),
      }),
    ).toThrow(/malformed attached/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: payload(
          createClip({
            id: 'effect_no_id',
            mediaId: asset.id,
            start: 0,
            duration: 2,
            effects: [{ type: 'crop' } as never],
          }),
        ),
      }),
    ).toThrow(/malformed attached/)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: payload(
          createClip({
            id: 'bad_crop_curve',
            mediaId: asset.id,
            start: 0,
            duration: 2,
            effects: [
              {
                id: 'fx',
                type: 'crop',
                keyframes: {
                  left: [
                    { time: 0, value: 0 },
                    { time: 1, value: Number.NaN },
                  ],
                },
              },
            ] as never,
          }),
        ),
      }),
    ).toThrow(/malformed attached/)
  })

  it('validates effect and clip keyframe curves before addSequence installs them', () => {
    const { doc, asset } = setup()
    const sequence = (clip: Clip) => ({
      id: 'seq_curve_validation',
      name: 'Curve validation',
      tracks: [createTrack('video', 1, { id: 'seq_curve_track', clips: [clip] })],
    })
    const mediaClip = (id: string, extra: Partial<Clip>) =>
      createClip({ id, mediaId: asset.id, start: 0, duration: 2, ...extra })
    const invalid: Array<Partial<Clip>> = [
      {
        keyframes: {
          opacity: [{ time: 0, value: 0, interpolation: 'wobble' as never }],
        },
      },
      {
        keyframes: {
          opacity: [{ time: 0, value: 0, easeOut: [0, 0, 1] as never }],
        },
      },
      {
        effects: [{ id: 'fx', type: 'crop', keyframes: { left: 5 } as never }],
      },
      {
        effects: [{ id: 'fx', type: 'crop', keyframes: { nope: [] } as never }],
      },
      {
        effects: [{ id: 'fx', type: 'crop', keyframes: { left: [5] as never } }],
      },
      {
        effects: [
          {
            id: 'fx',
            type: 'crop',
            keyframes: { left: [{ time: Number.NaN, value: 0 }] },
          },
        ],
      },
      {
        effects: [
          {
            id: 'fx',
            type: 'crop',
            keyframes: { left: [{ time: 0, value: Number.NaN }] },
          },
        ],
      },
      {
        effects: [
          {
            id: 'fx',
            type: 'crop',
            keyframes: { left: [{ time: 0, value: 0, interpolation: 'wobble' as never }] },
          },
        ],
      },
      {
        effects: [
          {
            id: 'fx',
            type: 'crop',
            keyframes: { left: [{ time: 0, value: 0, easeOut: [0, 0, 1] as never }] },
          },
        ],
      },
    ]
    for (const [index, extra] of invalid.entries()) {
      expect(() =>
        applyCommand(doc, {
          type: 'addSequence',
          sequence: sequence(mediaClip(`bad_curve_${index}`, extra)),
        }),
      ).toThrow(/malformed attached/)
    }
    const valid = applyCommand(doc, {
      type: 'addSequence',
      sequence: sequence(
        mediaClip('valid_curve', {
          keyframes: {
            opacity: [{ time: 0, value: 0, easeOut: [0, 0, 1, 1] as never }],
          },
          effects: [
            {
              id: 'fx',
              type: 'crop',
              keyframes: { left: [{ time: 0, value: 0, easeOut: [0, 0, 1, 1] as never }] },
            },
          ],
        }),
      ),
    })
    expect(
      valid.project.sequences?.find((entry) => entry.id === 'seq_curve_validation')?.tracks[0]
        .clips[0].keyframes?.opacity,
    ).toHaveLength(1)
  })

  it('rejects duplicate effect ids in one addSequence clip but reuses them across clips', () => {
    const { doc, asset } = setup()
    const payload = (clips: Clip[]) => ({
      id: 'seq_effect_ids',
      name: 'Effect ids',
      tracks: [createTrack('video', 1, { id: 'seq_effect_track', clips })],
    })
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: payload([
          createClip({
            id: 'dup_effects',
            mediaId: asset.id,
            start: 0,
            duration: 2,
            effects: [
              { id: 'fx', type: 'crop' },
              { id: 'fx', type: 'crop' },
            ],
          }),
        ]),
      }),
    ).toThrow(/malformed attached/)
    const accepted = applyCommand(doc, {
      type: 'addSequence',
      sequence: payload([
        createClip({
          id: 'effect_a',
          mediaId: asset.id,
          start: 0,
          duration: 2,
          effects: [{ id: 'fx', type: 'crop' }],
        }),
        createClip({
          id: 'effect_b',
          mediaId: asset.id,
          start: 2,
          duration: 2,
          effects: [{ id: 'fx', type: 'crop' }],
        }),
      ]),
    })
    expect(
      accepted.project.sequences
        ?.find((entry) => entry.id === 'seq_effect_ids')
        ?.tracks[0].clips.map((clip) => clip.effects?.[0].id),
    ).toEqual(['fx', 'fx'])
  })

  it('covers trim extension and tail-only crop branches', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      start: 2,
      duration: 2,
      keyframes: { opacity: [{ time: 1, value: 0.5 }] },
      effects: [
        {
          id: 'c',
          type: 'crop',
          keyframes: { left: [{ time: 1, value: 10 }] },
        },
      ],
    })
    const withClip = addClip(doc, video, clip)
    const extended = applyCommand(withClip, {
      type: 'trimClip',
      clipId: 'adj',
      start: 1,
      inPoint: 0,
      duration: 3,
      edge: 'head',
    })
    const extendedClip = extended.project.tracks[0].clips[0]
    expect(extendedClip.inPoint).toBe(0)
    expect(extendedClip.keyframes?.opacity?.[0].time).toBe(2)
    const extendedCrop = extendedClip.effects?.find((entry) => entry.id === 'c')
    expect(extendedCrop?.type === 'crop' ? extendedCrop.keyframes?.left?.[0].time : undefined).toBe(
      2,
    )
    const crossing = adjustment({
      id: 'adj_crossing',
      start: 0,
      duration: 2,
      effects: [
        {
          id: 'c_crossing',
          type: 'crop',
          keyframes: {
            left: [
              { time: 0, value: 0 },
              { time: 2, value: 20 },
            ],
          },
        },
      ],
    })
    video.clips = [crossing]
    const tail = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'adj_crossing',
      start: 0,
      inPoint: 0,
      duration: 1,
      edge: 'tail',
    })
    const tailCrop = tail.project.tracks[0].clips[0].effects?.find(
      (entry) => entry.id === 'c_crossing',
    )
    const tailCurve = tailCrop?.type === 'crop' ? tailCrop.keyframes?.left : undefined
    expect(tailCurve?.map((key) => [key.time, key.value])).toEqual([
      [0, 0],
      [1, 10],
    ])
    expect(tailCurve).toHaveLength(2)
    const noEdge = applyCommand(withClip, {
      type: 'trimClip',
      clipId: 'adj',
      start: 2,
      inPoint: 0,
      duration: 1,
      edge: undefined,
    } as never)
    expect(noEdge.project.tracks[0].clips[0].duration).toBe(1)
  })

  it('covers link and non-mutual transition refusals', () => {
    const { doc, video } = setup()
    const withAdjustments = applyCommands(addClip(doc, video, adjustment({ id: 'adj1' })), [
      {
        type: 'addClip',
        trackId: video.id,
        clip: adjustment({ id: 'adj2', start: 5 }),
      },
    ])
    expect(() =>
      applyCommand(withAdjustments, { type: 'linkClips', clipIds: ['adj1', 'adj2'] }),
    ).toThrow(/linked/)
    const a = createClip({ id: 'a', start: 0, duration: 4, mediaId: doc.media[0].id })
    const middle = createClip({ id: 'm', start: 0, duration: 4, mediaId: doc.media[0].id })
    const b = createClip({ id: 'b', start: 1, duration: 4, mediaId: doc.media[0].id })
    const track = createTrack('video', 1, { id: 'v9', clips: [a, middle, b] })
    const nextDoc = { ...doc, project: { ...doc.project, tracks: [track] } }
    expect(() =>
      applyCommand(nextDoc, { type: 'addTransition', clipId: 'a', duration: 0.5 }),
    ).toThrow(/not adjacent/)
  })

  it('covers ripple display names for adjustment, shape and compound', () => {
    const { doc } = setup()
    doc.project.sequences = [{ id: 'seq', name: 'S', tracks: [] }]
    const cases: Array<[string, Clip, RegExp]> = [
      ['adj', adjustment({ id: 'after_adj', start: 3, duration: 4 }), /Adjustment/],
      ['shape', createShapeClip({ id: 'after_shape', start: 3, duration: 4 }), /Shape/],
      [
        'compound',
        createClip({ id: 'after_compound', sequenceId: 'seq', start: 3, duration: 4 }),
        /Compound/,
      ],
    ]
    for (const [key, partner, message] of cases) {
      const first = createClip({
        id: `before_${key}`,
        start: 0,
        duration: 4,
        mediaId: doc.media[0].id,
      })
      const track = createTrack('video', 1, { id: `v_${key}`, clips: [first, partner] })
      const nextDoc = { ...doc, project: { ...doc.project, tracks: [track] } }
      const plan = planRippleShift({ doc: nextDoc, clipId: first.id, endDelta: 1 })
      expect(plan.status).toBe('refused')
      if (plan.status === 'refused') expect(plan.message).toMatch(message)
    }
  })
})

describe('surviving-content branch matrix', () => {
  it('covers malformed marker, effect and keyframe containers', () => {
    const { doc } = setup()
    const cases: Clip[] = [
      createClip({ markers: {} as never }),
      createClip({ markers: [null as never] }),
      createClip({ markers: [{ id: 'm', time: Number.NaN }] }),
      createClip({ markers: [{ id: 'm', time: -1 }] }),
      createClip({ markers: [{ id: 'm', time: MAX_TIMELINE_SECONDS + 1 }] }),
      createClip({ effects: [5 as never] }),
      createClip({ effects: [{ type: 'nope', id: 'x' } as never] }),
      createClip({ effects: [{ type: 'crop', id: 'x', enabled: 'yes' } as never] }),
      createClip({ effects: [{ type: 'crop', id: 'x', keyframes: 'no' } as never] }),
      createClip({ effects: [{ type: 'chromaKey', id: 'x', key: 'bad' } as never] }),
      createClip({
        effects: [{ type: 'chromaKey', id: 'x', key: '#00ff00', clipBlack: 1, clipWhite: 0 }],
      }),
      createClip({
        effects: [
          {
            type: 'chromaKey',
            id: 'x',
            key: '#00ff00',
            keyframes: { left: [{ time: 0, value: 0 }] },
          } as never,
        ],
      }),
      createClip({ effects: [{ type: 'trackMatte', id: 'x' } as never] }),
      createClip({ keyframes: { opacity: 5 } as never }),
      createClip({ keyframes: { opacity: [null] } as never }),
      createClip({ keyframes: { opacity: [{ time: Number.NaN, value: 0 }] } as never }),
      createClip({ keyframes: { opacity: [{ time: 0, value: Number.NaN }] } as never }),
    ]
    for (const clip of cases) {
      expect(clipHasSurvivingContent(doc, clip), JSON.stringify(clip)).toBe(false)
    }
  })

  it('covers the remaining malformed scalar fields', () => {
    const { doc } = setup()
    const cases: Clip[] = [
      createClip({ adjustment: false as never }),
      createClip({ shape: {} as never }),
      createClip({ sequenceId: 5 as never }),
      createClip({ sequenceId: '' }),
      createClip({ text: 5 as never }),
      createClip({ style: {} as never }),
      createClip({ linkId: 5 as never }),
      createClip({ lutId: 5 as never }),
      createClip({ lutId: '' }),
      createClip({ transitionOut: 5 as never }),
      createClip({ transitionOut: { type: 'crossfade', duration: 0 } }),
      createClip({ keyframes: 5 as never }),
      createClip({ animStatics: 5 as never }),
      createClip({ animStatics: { nope: 1 } as never }),
      createClip({ animStatics: { scale: Number.NaN } }),
      createClip({ opacity: Number.NaN }),
      createClip({ blendMode: 'nope' as never }),
      createClip({ temperature: Number.NaN }),
      createClip({ rotation: Number.NaN }),
      createClip({ stretchX: Number.NaN }),
      createClip({ speed: Number.NaN }),
      createClip({ gain: Number.NaN }),
      createClip({ pan: Number.NaN }),
      createClip({ eq: 5 as never }),
      createClip({ eq: { low: Number.NaN, mid: 0, high: 0 } }),
    ]
    for (const clip of cases) {
      expect(clipHasSurvivingContent(doc, clip), JSON.stringify(clip)).toBe(false)
    }
  })

  it('covers valid non-material attached fields', () => {
    const { doc } = setup()
    const cases: Clip[] = [
      createClip({ animStatics: { scale: 2 } }),
      createClip({ blendMode: 'multiply' }),
      createClip({ rotation: 45 }),
      createClip({ stretchX: 2 }),
      createClip({ gain: 0.5 }),
      createClip({ pan: 0.5 }),
      createClip({ eq: { low: 1, mid: 0, high: 0 } }),
      createClip({ flipX: true }),
      createClip({ flipY: true }),
      createClip({ isCaption: true }),
      createClip({ muted: true }),
      createClip({ compressor: true }),
      createClip({ denoise: true }),
      createClip({ effects: [{ type: 'trackMatte', id: 'x', trackId: 't' } as never] }),
    ]
    for (const clip of cases) {
      expect(clipHasSurvivingContent(doc, clip), JSON.stringify(clip)).toBe(true)
    }
  })

  it('clears an adjustment whose only effect was filtered', () => {
    const raw = rawDoc([
      {
        id: 'adj',
        start: 0,
        duration: 2,
        inPoint: 0,
        adjustment: true,
        effects: [{ id: 'm', type: 'motionBlur' }],
      },
    ])
    const { doc } = deserializeDoc(raw)
    expect(doc.project.tracks[0].clips[0].effects).toBeUndefined()
  })
})

describe('transition span branches', () => {
  it('returns null for no overlap and ties completed spans', () => {
    const noOverlap = createClip({
      id: 'a',
      start: 0,
      duration: 2,
      transitionOut: { type: 'crossfade', duration: 1 },
    })
    const apart = createClip({ id: 'b', start: 5, duration: 2 })
    expect(
      transitionPairAt(
        createTrack('video', 1, { clips: [noOverlap, apart] }),
        1,
        () => true,
        false,
      ),
    ).toBeNull()

    const a = createClip({
      id: 'a',
      start: 0,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 5 },
    })
    const b = createClip({
      id: 'b',
      start: 1,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const c = createClip({ id: 'c', start: 2, duration: 10 })
    const track = createTrack('video', 1, { clips: [a, b, c] })
    expect(transitionPairAt(track, 6, () => true, true)?.a.id).toBe('a')
  })
})

describe('remaining branch arms', () => {
  it('trims a normal clip through the shared curve-window path', () => {
    const { doc, video } = setup()
    const clip = createClip({ id: 'normal', start: 0, duration: 4, mediaId: doc.media[0].id })
    video.clips = [clip]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'normal',
      start: 0,
      inPoint: 0,
      duration: 2,
      edge: 'tail',
    })
    expect(next.project.tracks[0].clips[0].duration).toBe(2)
  })

  it('extends an adjustment with crop-only curves and with no curves', () => {
    const { doc, video } = setup()
    const cropOnly = adjustment({
      id: 'crop_only',
      start: 2,
      duration: 2,
      effects: [
        {
          id: 'c',
          type: 'crop',
          keyframes: { left: [{ time: 1, value: 10 }] },
        },
      ],
    })
    const noCurves = adjustment({ id: 'no_curves', start: 2, duration: 2 })
    video.clips = [cropOnly, noCurves]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'crop_only',
      start: 1,
      inPoint: 0,
      duration: 3,
      edge: 'head',
    })
    expect(next.project.tracks[0].clips.find((c) => c.id === 'crop_only')?.inPoint).toBe(0)
    const next2 = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'no_curves',
      start: 1,
      inPoint: 0,
      duration: 3,
      edge: 'head',
    })
    expect(next2.project.tracks[0].clips.find((c) => c.id === 'no_curves')?.duration).toBe(3)
  })

  it('canonicalizes zoom true, non-empty curves, empty effects and empty maps', () => {
    const { doc } = setup()
    const sequence = (clip: Clip, id: string) => ({
      id,
      name: id,
      tracks: [createTrack('video', 1, { id: `${id}_t`, clips: [clip] })],
    })
    const rich = adjustment({
      id: 'rich',
      effects: [
        {
          id: 'c',
          type: 'crop',
          zoom: true,
          keyframes: { left: [{ time: 0, value: 0 }] },
        },
        { id: 'k', type: 'chromaKey', key: '#00ff00', keyframes: {} as never },
      ],
      keyframes: { opacity: [] },
    })
    const next = applyCommand(doc, { type: 'addSequence', sequence: sequence(rich, 'seq_rich') })
    const saved = next.project.sequences![0].tracks[0].clips[0]
    expect(saved.effects?.[0].type === 'crop' && saved.effects[0].zoom).toBe(true)
    expect(saved.effects?.[0].type === 'crop' && saved.effects[0].keyframes?.left).toHaveLength(1)
    expect(saved.keyframes).toBeUndefined()

    const empty = adjustment({ id: 'empty', effects: [], keyframes: {} })
    const next2 = applyCommand(doc, { type: 'addSequence', sequence: sequence(empty, 'seq_empty') })
    const saved2 = next2.project.sequences![0].tracks[0].clips[0]
    expect(saved2.effects).toBeUndefined()
    expect(saved2.keyframes).toBeUndefined()
  })

  it('refuses malformed linked members and a dangling-LUT adjustment in a compound', () => {
    const { doc, video, asset } = setup()
    const good = createClip({ id: 'good', linkId: 'g', start: 0, duration: 2, mediaId: asset.id })
    const malformed = createClip({
      id: 'bad',
      linkId: 'g',
      start: 0,
      duration: 2,
      text: 5 as never,
    })
    video.clips = [good, malformed]
    expect(() =>
      applyCommand(doc, { type: 'createCompoundClip', clipIds: ['good'], trackId: video.id }),
    ).toThrow(/malformed material/)

    const danglingDoc = setup().doc
    const danglingVideo = danglingDoc.project.tracks[0]
    danglingVideo.clips = [adjustment({ id: 'good', lutId: 'missing' })]
    expect(() =>
      applyCommand(danglingDoc, {
        type: 'createCompoundClip',
        clipIds: ['good'],
        trackId: danglingVideo.id,
      }),
    ).toThrow(/Unknown LUT/)
  })

  it('covers plural hydration warnings and empty/default attached values', () => {
    const raw = rawDoc([
      { id: 'ghost1', start: 0, duration: 2, text: 5 },
      { id: 'ghost2', start: 0, duration: 2, text: 6 },
      { id: 'flag1', start: 0, duration: 2, adjustment: false, speed: 2 },
      { id: 'flag2', start: 0, duration: 2, adjustment: 1, speed: 2 },
    ])
    const result = deserializeDoc(raw)
    expect(result.doc.project.tracks[0].clips.map((c) => c.id)).toEqual(['flag1', 'flag2'])
    expect(result.warnings.join(' ')).toMatch(/clips with no valid source/)
    expect(result.warnings.join(' ')).toMatch(/invalid adjustment flags/)

    const { doc } = setup()
    expect(clipHasSurvivingContent(doc, createClip({ animStatics: {} as never }))).toBe(false)
    expect(clipHasSurvivingContent(doc, createClip({ blendMode: 'normal' }))).toBe(false)
    expect(clipHasSurvivingContent(doc, createClip({ eq: {} as never }))).toBe(false)
  })

  it('switches a middle clip from incoming to outgoing without losing the ramp', () => {
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const b = createClip({
      id: 'b',
      start: 6,
      duration: 8,
      transitionOut: { type: 'crossfade', duration: 2 },
    })
    const c = createClip({ id: 'c', start: 8, duration: 8 })
    const track = createTrack('video', 1, { clips: [a, b, c] })
    const events = clipCrossfadeSchedule(b, track)
    expect(scheduleValueAt(events, 7.999)).toBeGreaterThan(0.99)
    expect(scheduleValueAt(events, 8)).toBe(1)
    expect(scheduleValueAt(events, 9)).toBeCloseTo(0.5)
    expect(scheduleValueAt(events, 10)).toBe(1)
  })

  it('keeps the ramp for a transition span shorter than epsilon', () => {
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 2,
      transitionOut: { type: 'crossfade', duration: 1e-7 },
    })
    const b = createClip({ id: 'b', start: 1, duration: 2 })
    const track = createTrack('video', 1, { clips: [a, b] })
    const events = clipCrossfadeSchedule(a, track)
    const ramp = events.find((event) => event.kind === 'ramp')
    expect(ramp).toBeDefined()
    expect(ramp!.value).toBe(0)
    expect(ramp!.time).toBeCloseTo(1 + 1e-7, 9)
    // Halfway through the sub-epsilon span the ramp still interpolates.
    expect(scheduleValueAt(events, 1 + 5e-8)).toBeCloseTo(0.5, 5)
  })

  it('applies the last event at an exact duplicate timestamp', () => {
    const events = [
      { time: 0, value: 1, kind: 'set' as const },
      { time: 2, value: 0, kind: 'ramp' as const },
      { time: 2, value: 1, kind: 'set' as const },
    ]
    expect(scheduleValueAt(events, 2)).toBe(1)
    expect(scheduleValueAt(events, 1.999)).toBeCloseTo(0.0005)
    expect(scheduleValueAt(events, 0)).toBe(1)
    expect(
      scheduleValueAt(
        [
          { time: 2, value: 1, kind: 'set' },
          { time: 2, value: 0.25, kind: 'set' },
        ],
        2,
      ),
    ).toBe(0.25)
  })

  it('refuses pulling the incoming clip past a later clip', () => {
    const { doc } = setup()
    const track = doc.project.tracks[0]
    track.clips = [
      createClip({ id: 'a', start: 0, duration: 10, mediaId: doc.media[0].id }),
      createClip({ id: 'b', start: 1, duration: 11, mediaId: doc.media[0].id }),
      createClip({ id: 'c', start: 2, duration: 12, mediaId: doc.media[0].id }),
    ]
    expect(() => applyCommand(doc, { type: 'addTransition', clipId: 'a', duration: 1 })).toThrow(
      /Not enough room/,
    )
  })

  it('refuses a whitespace-only effect id on an adjustment', () => {
    const { doc, video } = setup()
    const withClip = addClip(doc, video, adjustment())
    expect(() =>
      applyCommand(withClip, {
        type: 'addEffect',
        clipId: 'adj',
        effectType: 'crop',
        effectId: '   ',
      }),
    ).toThrow(/Effect id cannot be empty/)
    const installed = applyCommand(withClip, {
      type: 'addEffect',
      clipId: 'adj',
      effectType: 'crop',
    }).project.tracks[0].clips[0]
    expect(installed.effects?.[0].id).toBeTruthy()
  })

  it('covers a completed-span tie by outgoing start', () => {
    const a = createClip({
      id: 'a',
      start: 0,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 7 },
    })
    const b = createClip({
      id: 'b',
      start: 1,
      duration: 10,
      transitionOut: { type: 'crossfade', duration: 6 },
    })
    const c = createClip({ id: 'c', start: 2, duration: 10 })
    const track = createTrack('video', 1, { clips: [a, b, c] })
    const pair = transitionPairAt(track, 9, () => true, true)
    expect(pair?.span.end).toBe(8)
    expect(pair?.a.id).toBe('a')
  })

  it('reports an unknown clip through the ripple planner', () => {
    const { doc } = setup()
    const plan = planRippleShift({ doc, clipId: 'missing', endDelta: 1 })
    expect(plan.status).toBe('refused')
    if (plan.status === 'refused') expect(plan.message).toMatch(/Unknown clip/)
  })
})

describe('hydration folder branches', () => {
  it('drops malformed folder entries and keeps a trimmed valid one', () => {
    const raw = {
      version: SERIALIZATION_VERSION,
      project: {
        tracks: [],
        mediaFolders: [null, [], { id: 'f1' }, { id: 'f2', name: '  Footage  ' }],
      },
      media: [],
    }
    const { doc } = deserializeDoc(raw)
    expect(doc.project.mediaFolders).toEqual([{ id: 'f2', name: 'Footage' }])
    const empty = deserializeDoc({
      version: SERIALIZATION_VERSION,
      project: { tracks: [], mediaFolders: [] },
      media: [],
    })
    expect(empty.doc.project.mediaFolders).toBeUndefined()
  })
})

describe('adjustment trim branch arms', () => {
  it('handles a no-op head cut, empty curves, and a crop without curves', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      id: 'branches',
      start: 1,
      duration: 4,
      keyframes: { opacity: [] },
      effects: [{ id: 'c', type: 'crop' }],
    })
    video.clips = [clip]
    const noop = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'branches',
      start: 1,
      inPoint: 0,
      duration: 4,
      edge: 'head',
    })
    expect(noop.project.tracks[0].clips[0].duration).toBe(4)
    const shrink = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'branches',
      start: 2,
      inPoint: 0,
      duration: 3,
      edge: 'head',
    })
    const saved = shrink.project.tracks[0].clips[0]
    expect(saved.keyframes).toBeUndefined()
    expect(saved.effects?.[0].type).toBe('crop')
    expect(saved.effects?.[0].keyframes).toBeUndefined()
  })

  it('keeps a non-empty opacity curve through a head cut', () => {
    const { doc, video } = setup()
    const clip = adjustment({
      id: 'curve',
      start: 0,
      duration: 4,
      keyframes: {
        opacity: [
          { time: 0, value: 0 },
          { time: 4, value: 1 },
        ],
      },
    })
    video.clips = [clip]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'curve',
      start: 1,
      inPoint: 0,
      duration: 3,
      edge: 'head',
    })
    expect(next.project.tracks[0].clips[0].keyframes?.opacity?.length).toBeGreaterThan(0)
  })
})
