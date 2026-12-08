/**
 * Anti-regression tests for the command layer (commands.ts).
 * Every command is validated: happy path + rejection + immutability of the input doc.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyCommand,
  applyCommands,
  AUDIO_VISIBILITY_REFUSAL,
  EditorCommand,
  EditorCommandError,
  firstFreeCaptionsName,
  previewInsertTrackName,
} from '../commands'
import {
  clipFitsTrack,
  createCaptionStyle,
  createClip,
  createDefaultTextStyle,
  createDoc,
  createMediaAsset,
  createShapeClip,
  createTextClip,
  createTrack,
  docDuration,
  sourceTimeAt,
} from '../factories'
import { createShapeStyle } from '../shapes'
import { fontFaceFamily, fontFamilyForId } from '../fonts'
import { decideTrimStart, trimRooms } from '../clip-gesture'
import { resolveMatteTrack } from '../effects'
import { evaluateKeyframes, integrateKeyframes } from '../keyframes'
import { LUT_LIBRARY_MAX_CHARS, lutLibraryChars, parseCubeLut } from '../lut'
import { relinkPatchFrom } from '../media/relink'
import { COMMAND_BOUNDARY_CASES } from './command-boundary-cases'
import { deserializeDoc, serializeDoc } from '../serialization'
import { createBuiltinTemplates } from '../templates'
import type {
  Clip,
  Doc,
  EffectEntry,
  Keyframe,
  MediaAsset,
  Project,
  ProjectFont,
  ProjectLut,
  Sequence,
  ShapeStyle,
  Track,
} from '../types'
import {
  BRAND_FONT_FAMILIES_MAX,
  MIN_CLIP_DURATION,
  MAX_SEQUENCE_DEPTH,
  MAX_TIMELINE_SECONDS,
  TRACK_GROUPS_MAX,
  TRANSITION_MAX,
  TRANSITION_MIN,
  WAVEFORM_BUCKETS,
} from '../constants'

/** A 2-cube in `.cube` row order (red fastest): enough to exercise the model. */
const CUBE_3D = [
  'LUT_3D_SIZE 2',
  '0 0 0',
  '1 0 0',
  '0 1 0',
  '1 1 0',
  '0 0 1',
  '1 0 1',
  '0 1 1',
  '1 1 1',
].join('\n')

/** Deterministic test doc: V1 (video track) + A1 (audio track), one video + one audio asset. */
function makeDoc(): {
  doc: Doc
  videoAsset: MediaAsset
  audioAsset: MediaAsset
} {
  const doc = createDoc()
  const videoAsset = createMediaAsset({
    kind: 'video',
    name: 'clipA.mp4',
    duration: 10,
    width: 640,
    height: 360,
    url: 'blob:video',
  })
  const audioAsset = createMediaAsset({
    kind: 'audio',
    name: 'song.mp3',
    duration: 30,
    url: 'blob:audio',
  })
  doc.media = [videoAsset, audioAsset]
  return { doc, videoAsset, audioAsset }
}

function videoTrack(doc: Doc): Track {
  return doc.project.tracks.filter((t) => t.kind === 'video')[0]
}
function audioTrack(doc: Doc): Track {
  return doc.project.tracks.filter((t) => t.kind === 'audio')[0]
}

describe('addMediaAsset / removeMediaAsset / relinkMedia', () => {
  it('adds an asset and rejects duplicates', () => {
    const { doc, videoAsset } = makeDoc()
    const fresh = {
      ...structuredClone(videoAsset),
      id: 'media_extra',
      name: 'extra.mp4',
    }
    const next = applyCommand(doc, { type: 'addMediaAsset', asset: fresh })
    expect(next.media).toHaveLength(3)
    expect(() => applyCommand(next, { type: 'addMediaAsset', asset: fresh })).toThrow(
      EditorCommandError,
    )
  })

  it('removes an asset; clips keep their dangling mediaId', () => {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, duration: 5 }),
    })
    const next = applyCommand(withClip, {
      type: 'removeMediaAsset',
      mediaId: videoAsset.id,
    })
    expect(next.media).toHaveLength(1)
    expect(videoTrack(next).clips[0].mediaId).toBe(videoAsset.id)
  })

  it('relink restores url + clears missing flag', () => {
    const { doc, videoAsset } = makeDoc()
    const missingDoc: Doc = {
      ...doc,
      media: [{ ...structuredClone(videoAsset), url: '', missing: true }],
    }
    const next = applyCommand(missingDoc, {
      type: 'relinkMedia',
      mediaId: videoAsset.id,
      patch: { url: 'blob:new', duration: 12 },
    })
    expect(next.media[0].url).toBe('blob:new')
    expect(next.media[0].missing).toBe(false)
    expect(next.media[0].duration).toBe(12)
  })
})

describe('relinkMedia patch boundary', () => {
  type RelinkOptions = { validateRelinkFile?: (value: unknown) => boolean }
  const applyWithOptions = applyCommand as unknown as (
    doc: Doc,
    command: EditorCommand,
    options?: RelinkOptions,
  ) => Doc
  const applyBatchWithOptions = applyCommands as unknown as (
    doc: Doc,
    commands: EditorCommand[],
    options?: RelinkOptions,
  ) => Doc
  const relinkCommand = (mediaId: string, patch: unknown): EditorCommand => ({
    type: 'relinkMedia',
    mediaId,
    patch: patch as Partial<MediaAsset>,
  })
  const densePeaks = () => Array.from({ length: WAVEFORM_BUCKETS }, (_, i) => i / WAVEFORM_BUCKETS)

  it('refuses identity fields, so a relink writes media details only', () => {
    const { doc, videoAsset } = makeDoc()
    for (const patch of [{ id: 'hacked' }, { kind: 'audio' }, { name: 'renamed' }]) {
      expect(() => applyCommand(doc, relinkCommand(videoAsset.id, patch))).toThrow(
        EditorCommandError,
      )
    }
  })

  it('refuses a null, array, string, or undefined patch', () => {
    const { doc, videoAsset } = makeDoc()
    for (const patch of [null, ['x'], 'x', undefined]) {
      expect(() => applyCommand(doc, relinkCommand(videoAsset.id, patch))).toThrow(
        'Invalid relink patch',
      )
    }
  })

  it('refuses symbol keys and accessor properties', () => {
    const { doc, videoAsset } = makeDoc()
    expect(() =>
      applyCommand(
        doc,
        relinkCommand(videoAsset.id, { url: 'blob:new', [Symbol('id')]: 'hacked' }),
      ),
    ).toThrow(EditorCommandError)

    const accessor: Record<string, unknown> = {}
    Object.defineProperty(accessor, 'url', { get: () => 'blob:new', enumerable: true })
    expect(() => applyCommand(doc, relinkCommand(videoAsset.id, accessor))).toThrow(
      EditorCommandError,
    )
  })

  it('refuses hostile scalar values', () => {
    const { doc, videoAsset } = makeDoc()
    const patches = [
      { duration: Number.NaN },
      { duration: undefined },
      { duration: Infinity },
      { width: -1 },
      { height: -0.5 },
      { url: 42 },
      { thumbnail: 7 },
      { hasAudio: 'yes' },
    ]
    for (const patch of patches) {
      expect(() => applyCommand(doc, relinkCommand(videoAsset.id, patch))).toThrow(
        EditorCommandError,
      )
    }
  })

  it('clears a retained hash when a new source omits it', () => {
    const { doc } = makeDoc()
    const hash = 'd'.repeat(64)
    const file = new File(['bytes'], 'clip.mp4', { type: 'video/mp4' })
    const storedDoc = applyWithOptions(
      doc,
      {
        type: 'relinkMedia',
        mediaId: doc.media[0].id,
        patch: {
          url: 'blob:stored',
          duration: 10,
          width: 640,
          height: 360,
          contentHash: hash,
          file,
        },
      },
      { validateRelinkFile: (value) => value === file },
    )
    expect(storedDoc.media[0].contentHash).toBe(hash)
    // A producer that replaces the source but omits the key must not keep the
    // old revision through `Object.assign`: the boundary clears it.
    const cleared = applyCommand(storedDoc, {
      type: 'relinkMedia',
      mediaId: doc.media[0].id,
      patch: { url: 'blob:replacement', duration: 10, width: 640, height: 360 },
    })
    expect(cleared.media[0].url).toBe('blob:replacement')
    expect(cleared.media[0].contentHash).toBeUndefined()
  })

  it('accepts only a JPEG data thumbnail under the size cap', () => {
    const { doc, videoAsset } = makeDoc()
    const valid = 'data:image/jpeg;base64,AAAA'
    const next = applyCommand(doc, relinkCommand(videoAsset.id, { thumbnail: valid }))
    expect(next.media[0].thumbnail).toBe(valid)

    for (const thumbnail of [
      'https://attacker.example/x.png',
      '//attacker.example/x.png',
      'blob:https://videoh.vercel.app/123',
      'data:image/svg+xml;base64,PHN2Zz4=',
      `data:image/jpeg;base64,${'A'.repeat(600 * 1024)}`,
    ]) {
      expect(() => applyCommand(doc, relinkCommand(videoAsset.id, { thumbnail }))).toThrow(
        EditorCommandError,
      )
    }
  })

  it('validates waveform peaks as a dense WAVEFORM_BUCKETS array in 0..1', () => {
    const { doc, videoAsset } = makeDoc()
    const good = densePeaks()
    const withPeak = (i: number, value: number) => good.map((v, j) => (j === i ? value : v))
    const sparse = new Array<number>(WAVEFORM_BUCKETS)
    for (let i = 0; i < 10; i++) sparse[i] = 0.5
    const sparseWithBad = new Array<number>(WAVEFORM_BUCKETS)
    for (let i = 0; i < WAVEFORM_BUCKETS; i++) sparseWithBad[i] = i === 3 ? Number.NaN : 0.5

    for (const peaks of [
      good.slice(0, WAVEFORM_BUCKETS - 1),
      [...good, 0.5],
      withPeak(3, 1.1),
      withPeak(3, -0.1),
      withPeak(3, Number.NaN),
      withPeak(3, Infinity),
      withPeak(3, -Infinity),
      sparse,
      sparseWithBad,
    ]) {
      expect(() =>
        applyCommand(doc, relinkCommand(videoAsset.id, { url: 'blob:new', waveformPeaks: peaks })),
      ).toThrow(EditorCommandError)
    }
  })

  it('copies a valid peaks array instead of aliasing the command payload', () => {
    const { doc, videoAsset } = makeDoc()
    const peaks = densePeaks()
    const next = applyCommand(
      doc,
      relinkCommand(videoAsset.id, { url: 'blob:new', waveformPeaks: peaks }),
    )
    const stored = next.media[0].waveformPeaks as number[]
    expect(stored).toEqual(peaks)
    expect(stored).not.toBe(peaks)
    peaks[0] = 0.99
    expect(next.media[0].waveformPeaks?.[0]).toBe(0)
  })

  it('requires a non-empty resulting URL before clearing missing', () => {
    const { doc, videoAsset } = makeDoc()
    const offline: Doc = {
      ...doc,
      media: [{ ...structuredClone(videoAsset), url: '', missing: true }],
    }
    // Omitting url cannot rescue an offline asset: the old URL is empty.
    expect(() => applyCommand(offline, relinkCommand(videoAsset.id, { duration: 12 }))).toThrow(
      EditorCommandError,
    )
    expect(() => applyCommand(offline, relinkCommand(videoAsset.id, { url: '' }))).toThrow(
      EditorCommandError,
    )
    // Whitespace is not a usable URL, but `length > 0` alone would accept it,
    // clear `missing`, and leave an unplayable asset with no offline prompt.
    expect(() => applyCommand(offline, relinkCommand(videoAsset.id, { url: '   ' }))).toThrow(
      EditorCommandError,
    )

    const next = applyCommand(offline, relinkCommand(videoAsset.id, { url: 'blob:new' }))
    expect(next.media[0].url).toBe('blob:new')
    expect(next.media[0].missing).toBe(false)

    // An online asset keeps its URL when the patch omits it.
    const online = applyCommand(doc, relinkCommand(videoAsset.id, { duration: 12 }))
    expect(online.media[0].url).toBe('blob:video')
    expect(online.media[0].duration).toBe(12)
  })

  it('accepts a real File only through the injected validator', () => {
    const { doc, videoAsset } = makeDoc()
    const file = new File(['bytes'], 'clip.mp4', { type: 'video/mp4' })
    const command = relinkCommand(videoAsset.id, { file })

    // The default is fail-closed: a direct two-argument dispatch cannot put an
    // unvalidated handle into the document.
    expect(() => applyCommand(doc, command)).toThrow('Invalid relink file')
    expect(() => applyWithOptions(doc, command, { validateRelinkFile: () => false })).toThrow(
      'Invalid relink file',
    )
    expect(() =>
      applyWithOptions(doc, command, {
        validateRelinkFile: () => {
          throw new Error('validator exploded')
        },
      }),
    ).toThrow(EditorCommandError)

    const next = applyWithOptions(doc, command, {
      validateRelinkFile: (value) => value === file,
    })
    // Node's structuredClone(File) returns a Blob, so assert the handle on the
    // doc the relink itself returned, never after a second command clone.
    expect(next.media[0].file).toBe(file)
  })

  it('treats undefined as a clear and null as invalid', () => {
    const { doc, videoAsset } = makeDoc()
    const file = new File(['bytes'], 'clip.mp4')
    const withHandle: Doc = {
      ...doc,
      media: [{ ...structuredClone(videoAsset), file }],
    }

    expect(() => applyCommand(withHandle, relinkCommand(videoAsset.id, { file: null }))).toThrow(
      'Invalid relink file',
    )
    const cleared = applyCommand(withHandle, relinkCommand(videoAsset.id, { file: undefined }))
    expect(cleared.media[0].file).toBeUndefined()
  })

  it('forwards the validator through a batched relink', () => {
    const { doc, videoAsset } = makeDoc()
    const file = new File(['bytes'], 'clip.mp4')
    const next = applyBatchWithOptions(
      doc,
      [relinkCommand(videoAsset.id, { url: 'blob:batch', file })],
      { validateRelinkFile: (value) => value === file },
    )
    expect(next.media[0].url).toBe('blob:batch')
    expect(next.media[0].file).toBe(file)
  })

  it('relinks an audio asset whose fresh probe has zero geometry', () => {
    const { doc, audioAsset } = makeDoc()
    const offline: Doc = {
      ...doc,
      media: [{ ...structuredClone(audioAsset), url: '', missing: true }],
    }
    const file = new File(['bytes'], 'song.mp3', { type: 'audio/mpeg' })
    const fresh: MediaAsset = {
      ...createMediaAsset({ kind: 'audio', name: 'song.mp3', duration: 30, url: 'blob:audio' }),
      file,
      hasAudio: true,
    }
    // An audio probe carries 0/0 geometry, not absent fields. The command's
    // required width/height therefore accept the real audio relink path.
    expect(fresh.width).toBe(0)
    expect(fresh.height).toBe(0)

    const next = applyWithOptions(
      offline,
      relinkCommand(audioAsset.id, relinkPatchFrom(fresh, 'manual')),
      { validateRelinkFile: (value) => value === file },
    )
    expect(next.media[0]).toMatchObject({
      url: 'blob:audio',
      duration: 30,
      width: 0,
      height: 0,
      missing: false,
    })
    expect(next.media[0].file).toBe(file)
  })

  it('clears optional metadata with the manual-mode undefined patch', () => {
    const { doc, videoAsset } = makeDoc()
    const file = new File(['bytes'], 'clip.mp4')
    const withMeta: Doc = {
      ...doc,
      media: [
        {
          ...structuredClone(videoAsset),
          thumbnail: 'data:image/jpeg;base64,AAAA',
          hasAudio: true,
          waveformPeaks: densePeaks(),
        },
      ],
    }
    const next = applyWithOptions(
      withMeta,
      relinkCommand(videoAsset.id, {
        url: 'blob:new',
        duration: 10,
        width: 640,
        height: 360,
        file,
        thumbnail: undefined,
        hasAudio: undefined,
        waveformPeaks: undefined,
      }),
      { validateRelinkFile: (value) => value === file },
    )
    expect(next.media[0].file).toBe(file)
    expect(next.media[0].thumbnail).toBeUndefined()
    expect(next.media[0].hasAudio).toBeUndefined()
    expect(next.media[0].waveformPeaks).toBeUndefined()
  })

  it('keeps the command core free of platform globals', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/editor/commands.ts'), 'utf8')
    expect(src).not.toMatch(/typeof File|typeof Blob|instanceof File|instanceof Blob|media\/relink/)
  })
})

describe('setClipInPoint (slip command)', () => {
  function slipDoc(keyframes?: Clip['keyframes']): Doc {
    const { doc, videoAsset } = makeDoc()
    return applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'slip-1',
        mediaId: videoAsset.id,
        start: 0,
        duration: 4,
        inPoint: 0,
        keyframes,
      }),
    })
  }

  it('refuses a time-remapped clip exactly like the slip planner', () => {
    const doc = slipDoc({
      timeScale: [
        { time: 0, value: 1, interpolation: 'linear' },
        { time: 4, value: 2, interpolation: 'linear' },
      ],
    })
    expect(() =>
      applyCommand(doc, { type: 'setClipInPoint', clipId: 'slip-1', inPoint: 1 }),
    ).toThrow('A time-remapped clip cannot be slipped')
  })

  it('still slips a clip without a time-remap curve', () => {
    const doc = slipDoc()
    const next = applyCommand(doc, { type: 'setClipInPoint', clipId: 'slip-1', inPoint: 1 })
    expect(videoTrack(next).clips[0].inPoint).toBe(1)
  })
})

describe('tracks', () => {
  it('adds tracks following the text→video→audio convention, newest on top', () => {
    const { doc } = makeDoc()
    let next = applyCommand(doc, { type: 'addTrack', kind: 'text' })
    next = applyCommand(next, { type: 'addTrack', kind: 'video' })
    next = applyCommand(next, { type: 'addTrack', kind: 'audio' })
    expect(next.project.tracks.map((t) => t.kind)).toEqual([
      'text',
      'video',
      'video',
      'audio',
      'audio',
    ])
    expect(next.project.tracks[0].name).toBe('T1')
    // Premiere/Photoshop layering semantics: the newest video track stacks
    // ABOVE the older ones — V2 renders on top of V1. Audio appends BELOW
    // (0.18.0): the newest audio track is the bottom one.
    expect(next.project.tracks[1].name).toBe('V2')
    expect(next.project.tracks[2].name).toBe('V1')
    expect(next.project.tracks[3].name).toBe('A1')
    expect(next.project.tracks[4].name).toBe('A2')
  })

  it('addTrack with atIndex inserts at an exact z-position (drop-between-tracks)', () => {
    const { doc } = makeDoc()
    const next = applyCommand(doc, { type: 'addTrack', kind: 'video', atIndex: 1 })
    // The new video sits below V1, so bottom-to-top numbering makes it V1 and
    // renames the old top lane V2 (0.18.0).
    expect(next.project.tracks.map((t) => t.name)).toEqual(['V2', 'V1', 'A1'])
  })

  it('addTrack atIndex 0 stacks the new track on top of everything', () => {
    const { doc } = makeDoc()
    const next = applyCommand(doc, { type: 'addTrack', kind: 'video', atIndex: 0 })
    expect(next.project.tracks.map((t) => t.name)).toEqual(['V2', 'V1', 'A1'])
  })

  it('addTrack atIndex skips the convention sort — explicit intent wins', () => {
    const { doc } = makeDoc()
    // an audio track BETWEEN V1 and A1 stays exactly there
    const next = applyCommand(doc, { type: 'addTrack', kind: 'audio', atIndex: 1 })
    expect(next.project.tracks.map((t) => t.kind)).toEqual(['video', 'audio', 'audio'])
  })

  it('appends audio below and renumbers top-to-bottom (0.18.0)', () => {
    const { doc } = makeDoc()
    const next = applyCommand(doc, { type: 'addTrack', kind: 'audio' })
    expect(next.project.tracks.map((t) => `${t.kind}:${t.name}`)).toEqual([
      'video:V1',
      'audio:A1',
      'audio:A2',
    ])
  })

  it('prepends video above and renumbers bottom-to-top (0.18.0)', () => {
    const { doc } = makeDoc()
    const next = applyCommand(doc, { type: 'addTrack', kind: 'video' })
    expect(next.project.tracks.map((t) => `${t.kind}:${t.name}`)).toEqual([
      'video:V2',
      'video:V1',
      'audio:A1',
    ])
  })

  it('skips custom names and does not consume a number (0.18.0)', () => {
    const { doc } = makeDoc()
    doc.project.tracks = [
      createTrack('audio', 1, { name: 'A1' }),
      createTrack('audio', 2, { name: 'Music', autoName: false }),
      createTrack('audio', 3, { name: 'A2' }),
    ]
    const next = applyCommand(doc, { type: 'addTrack', kind: 'audio' })
    expect(next.project.tracks.map((t) => t.name)).toEqual(['A1', 'Music', 'A2', 'A3'])
  })

  it('renameTrack pins a custom name even when it matches the auto pattern', () => {
    const { doc } = makeDoc()
    let next = applyCommand(doc, {
      type: 'renameTrack',
      trackId: doc.project.tracks[0].id,
      name: 'V9',
    })
    next = applyCommand(next, { type: 'addTrack', kind: 'video' })
    expect(next.project.tracks.filter((t) => t.kind === 'video').map((t) => t.name)).toEqual([
      'V1',
      'V9',
    ])
  })

  it('scopes order and renumbering to the owning compound sequence', () => {
    const { doc } = makeDoc()
    doc.project.sequences = [
      {
        id: 'seq1',
        name: 'Comp',
        tracks: [createTrack('audio', 1), createTrack('audio', 2)],
      },
    ]
    const next = applyCommand(doc, { type: 'addTrack', kind: 'audio', sequenceId: 'seq1' })
    expect(next.project.tracks.map((t) => t.name)).toEqual(['V1', 'A1'])
    expect(next.project.sequences?.[0].tracks.map((t) => t.name)).toEqual(['A1', 'A2', 'A3'])
  })

  it('previews the renumbered insert name at a boundary (0.18.0)', () => {
    const { doc } = makeDoc()
    expect(
      previewInsertTrackName(doc, 'audio', {
        type: 'after',
        trackId: doc.project.tracks[1].id,
      }),
    ).toBe('A2')
    expect(
      previewInsertTrackName(doc, 'video', {
        type: 'before',
        trackId: doc.project.tracks[0].id,
      }),
    ).toBe('V2')
  })

  it('addTrack clamps atIndex into [0, tracks.length]', () => {
    const { doc } = makeDoc()
    const low = applyCommand(doc, { type: 'addTrack', kind: 'video', atIndex: -5 })
    expect(low.project.tracks[0].kind).toBe('video')
    const high = applyCommand(doc, { type: 'addTrack', kind: 'video', atIndex: 99 })
    expect(high.project.tracks[high.project.tracks.length - 1].kind).toBe('video')
  })

  it('renames and mutes tracks; refuses to remove the last track', () => {
    const { doc } = makeDoc()
    const next = applyCommand(doc, {
      type: 'renameTrack',
      trackId: videoTrack(doc).id,
      name: '  Main  ',
    })
    expect(videoTrack(next).name).toBe('Main')
    const muted = applyCommand(next, {
      type: 'toggleTrackMute',
      trackId: videoTrack(next).id,
    })
    expect(videoTrack(muted).muted).toBe(true)

    const single: Doc = {
      ...doc,
      project: { ...doc.project, tracks: [videoTrack(doc)] },
    }
    expect(() =>
      applyCommand(single, {
        type: 'removeTrack',
        trackId: videoTrack(single).id,
      }),
    ).toThrow(EditorCommandError)
  })
})

describe('addClip', () => {
  it('adds a clip and clamps it to source duration', () => {
    const { doc, videoAsset } = makeDoc()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, duration: 999, inPoint: 8 }),
    })
    expect(videoTrack(next).clips[0].duration).toBe(2) // 10 - 8
  })

  it('rejects material on incompatible tracks', () => {
    const { doc, audioAsset } = makeDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: videoTrack(doc).id,
        clip: createClip({ mediaId: audioAsset.id, duration: 4 }),
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: audioTrack(doc).id,
        clip: createClip({ mediaId: audioAsset.id, duration: 4 }),
      }),
    ).not.toThrow()
  })

  it('rejects a clip carrying both video media and text on a video track', () => {
    const { doc, videoAsset } = makeDoc()
    const textTrack = createTrack('text', 1, { id: 't_hybrid' })
    doc.project.tracks.unshift(textTrack)
    const hybrid = {
      ...createClip({ id: 'clip_hybrid', mediaId: videoAsset.id, start: 0, duration: 4 }),
      text: 'Hi',
    }
    // Hydration classifies a string text as text material and drops it from a
    // video lane. Placement must refuse the same payload instead of accepting a
    // clip that disappears on reload.
    expect(() =>
      applyCommand(doc, { type: 'addClip', trackId: videoTrack(doc).id, clip: hybrid }),
    ).toThrow(EditorCommandError)

    // The clip is legal on a text lane, but moving it to video is refused.
    const seeded = applyCommand(doc, {
      type: 'addClip',
      trackId: textTrack.id,
      clip: hybrid,
    })
    expect(textTrackOf(seeded).clips.map((clip) => clip.id)).toEqual(['clip_hybrid'])
    expect(() =>
      applyCommand(seeded, {
        type: 'moveClip',
        clipId: 'clip_hybrid',
        trackId: videoTrack(doc).id,
        start: 0,
      }),
    ).toThrow(EditorCommandError)
  })

  it('rejects too-short clips and keeps input doc untouched', () => {
    const { doc, videoAsset } = makeDoc()
    const before = JSON.stringify(doc)
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: videoTrack(doc).id,
        clip: createClip({ mediaId: videoAsset.id, duration: 0.01 }),
      }),
    ).toThrow(EditorCommandError)
    expect(JSON.stringify(doc)).toBe(before)
  })
})

describe('command payload trust boundaries (0.28.5)', () => {
  it('normalizes an inPoint for every clip kind, including media-less clips', () => {
    const doc = createDoc()
    const textTrack = createTrack('text', 1, { id: 't_text' })
    doc.project.tracks = [textTrack, ...doc.project.tracks]
    const text = applyCommand(doc, {
      type: 'addClip',
      trackId: 't_text',
      clip: createTextClip({ id: 'text_hostile', inPoint: -5, duration: 2 }),
    })
    expect(textTrackOf(text).clips[0].inPoint).toBe(0)

    const notFinite = applyCommand(doc, {
      type: 'addClip',
      trackId: 't_text',
      clip: createTextClip({ id: 'text_nan', inPoint: Number.NaN, duration: 2 }),
    })
    expect(textTrackOf(notFinite).clips[0].inPoint).toBe(0)

    // An image returns early in clampClipToMedia, so addClip itself must
    // normalize the source offset.
    const image = createMediaAsset({
      kind: 'image',
      name: 'still.png',
      duration: 0,
      width: 100,
      height: 100,
      url: 'blob:still',
    })
    doc.media.push(image)
    const imageDoc = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'image_nan',
        mediaId: image.id,
        inPoint: Number.NaN,
        duration: 1,
      }),
    })
    expect(videoTrack(imageDoc).clips[0].inPoint).toBe(0)
  })

  it('refuses an unknown track kind instead of installing a lane nothing can host', () => {
    const doc = createDoc()
    const before = doc.project.tracks.length
    expect(() => applyCommand(doc, { type: 'addTrack', kind: 'bogus' as never })).toThrow(
      EditorCommandError,
    )
    expect(doc.project.tracks.length).toBe(before)
  })

  it('clamps a hostile text style through the hydration range', () => {
    const doc = createDoc()
    const textTrack = createTrack('text', 1, { id: 't_text' })
    const clip = createTextClip({ id: 'text_edit', duration: 2 })
    textTrack.clips = [clip]
    doc.project.tracks = [textTrack, ...doc.project.tracks]
    const next = applyCommand(doc, {
      type: 'setTextStyle',
      clipId: clip.id,
      style: { x: 2, y: -1, fontSize: Number.POSITIVE_INFINITY },
    })
    const style = textTrackOf(next).clips[0].style!
    expect(style.x).toBe(1)
    expect(style.y).toBe(0)
    expect(style.fontSize).toBe(64)
  })
})

describe('moveClip', () => {
  it('moves within a track and clamps start at 0', () => {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, duration: 4 }),
    })
    const clipId = videoTrack(withClip).clips[0].id
    const next = applyCommand(withClip, {
      type: 'moveClip',
      clipId,
      trackId: videoTrack(withClip).id,
      start: -5,
    })
    expect(videoTrack(next).clips[0].start).toBe(0)
  })

  it('moves across compatible tracks', () => {
    const { doc, videoAsset } = makeDoc()
    const v1 = videoTrack(doc)
    v1.id = 'track_v1'
    const secondVideo = structuredClone(v1)
    secondVideo.id = 'track_v2'
    secondVideo.name = 'V2'
    secondVideo.clips = []
    doc.project.tracks = [secondVideo, v1]
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: 'track_v1',
      clip: createClip({ mediaId: videoAsset.id, duration: 4 }),
    })
    const clipId = withClip.project.tracks.find((t) => t.id === 'track_v1')!.clips[0].id
    const next = applyCommand(withClip, {
      type: 'moveClip',
      clipId,
      trackId: 'track_v2',
      start: 2,
    })
    expect(next.project.tracks.find((t) => t.id === 'track_v1')!.clips).toHaveLength(0)
    expect(next.project.tracks.find((t) => t.id === 'track_v2')!.clips[0].start).toBe(2)
  })

  it('rejects moving audio onto a video track', () => {
    const { doc, audioAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: audioTrack(doc).id,
      clip: createClip({ mediaId: audioAsset.id, duration: 4 }),
    })
    const clipId = audioTrack(withClip).clips[0].id
    expect(() =>
      applyCommand(withClip, {
        type: 'moveClip',
        clipId,
        trackId: videoTrack(withClip).id,
        start: 0,
      }),
    ).toThrow(EditorCommandError)
  })
})

describe('trimClip', () => {
  function clipWithMedia(): {
    doc: Doc
    clipId: string
    videoAsset: MediaAsset
  } {
    const { doc, videoAsset } = makeDoc()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        mediaId: videoAsset.id,
        start: 2,
        inPoint: 1,
        duration: 4,
      }),
    })
    return { doc: next, clipId: videoTrack(next).clips[0].id, videoAsset }
  }

  it('trims within source bounds', () => {
    const { doc, clipId } = clipWithMedia()
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 3,
      inPoint: 2,
      duration: 5,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    expect(clip).toMatchObject({ start: 3, inPoint: 2, duration: 5 })
  })

  it('rejects negative inPoint and source overrun', () => {
    const { doc, clipId, videoAsset } = clipWithMedia()
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 0,
        inPoint: -1,
        duration: 2,
        edge: 'head',
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 0,
        inPoint: 0,
        duration: videoAsset.duration + 1,
        edge: 'head',
      }),
    ).toThrow(EditorCommandError)
  })

  it('rejects too-short results and unknown clips', () => {
    const { doc, clipId } = clipWithMedia()
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 0,
        inPoint: 0,
        duration: MIN_CLIP_DURATION / 2,
        edge: 'head',
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId: 'nope',
        start: 0,
        inPoint: 0,
        duration: 1,
        edge: 'head',
      }),
    ).toThrow(EditorCommandError)
  })

  it('image clips ignore inPoint (unbounded trim)', () => {
    const { doc } = makeDoc()
    const image = createMediaAsset({
      kind: 'image',
      name: 'img.png',
      width: 100,
      height: 100,
    })
    doc.media.push(image)
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: image.id, duration: 4 }),
    })
    const clipId = videoTrack(withClip).clips[0].id
    const next = applyCommand(withClip, {
      type: 'trimClip',
      clipId,
      start: 10,
      inPoint: 99,
      duration: 60,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    expect(clip.duration).toBe(60)
    expect(clip.inPoint).toBe(0)
  })

  /** 2x clip reading source [4, 10] on the 10s fixture asset, start 5. */
  function speedClip(partial: Partial<Clip> = {}) {
    const { doc, videoAsset } = makeDoc()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        mediaId: videoAsset.id,
        start: 5,
        inPoint: 4,
        duration: 3,
        speed: 2,
        ...partial,
      }),
    })
    return { doc: next, clipId: videoTrack(next).clips[0].id }
  }

  it('a constant-rate head trim carries the anchor at the clip rate', () => {
    // A timeline second of head move consumes two source seconds at 2x, so a 1s
    // head trim advances inPoint by 2; using the caller's raw timeline delta
    // re-cut the kept span by the difference.
    const { doc, clipId } = speedClip()
    const before = videoTrack(doc).clips[0]
    const shrunk = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 6,
      inPoint: 5,
      duration: 2,
      edge: 'head',
    })
    const clip = videoTrack(shrunk).clips[0]
    expect(clip.inPoint).toBe(6)
    for (const local of [0, 0.5, 1, 1.5, 2]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(before, 1 + local), 6)
    }
    // An extension gives the source back at the same rate, and the revealed
    // head reads the frames just before the old head.
    const extended = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 4,
      inPoint: 3,
      duration: 4,
      edge: 'head',
    })
    const wide = videoTrack(extended).clips[0]
    expect(wide.inPoint).toBe(2)
    expect(sourceTimeAt(wide, 0)).toBeCloseTo(2, 6)
    for (const local of [0, 0.5, 1, 1.5, 2]) {
      expect(sourceTimeAt(wide, 1 + local)).toBeCloseTo(sourceTimeAt(before, local), 6)
    }
    // A 3s reveal from inPoint 4 would need 6 source seconds and only 4 exist.
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 2,
        inPoint: 1,
        duration: 6,
        edge: 'head',
      }),
    ).toThrow('Trim exceeds the start of the source')
  })

  it('a constant-rate tail trim keeps the anchor and reads to the asset end', () => {
    // The forward window ends at inPoint + duration * speed, so the tail gives
    // up or reveals source without moving the anchor: duration 4 at 2x from
    // inPoint 2 reads exactly the 10s asset's last frame, and nothing past it.
    const { doc, clipId } = speedClip({ inPoint: 2 })
    const before = videoTrack(doc).clips[0]
    const shrunk = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 5,
      inPoint: 2,
      duration: 2,
      edge: 'tail',
    })
    const clip = videoTrack(shrunk).clips[0]
    expect(clip.inPoint).toBe(2)
    for (const local of [0, 1, 2]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(before, local), 6)
    }
    const extended = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 5,
      inPoint: 2,
      duration: 4,
      edge: 'tail',
    })
    const wide = videoTrack(extended).clips[0]
    expect(wide.inPoint).toBe(2)
    expect(sourceTimeAt(wide, wide.duration)).toBeCloseTo(10, 6)
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 5,
        inPoint: 2,
        duration: 4.5,
        edge: 'tail',
      }),
    ).toThrow('Trim exceeds the end of the source')
  })
})

describe('setClipColorParams (temperature/tint grade)', () => {
  function clipInDoc() {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, start: 0, duration: 4 }),
    })
    return { doc: withClip, clipId: videoTrack(withClip).clips[0].id }
  }

  it('clamps the grade into -100..100 and collapses neutral to absent', () => {
    const { doc, clipId } = clipInDoc()
    const warm = applyCommand(doc, {
      type: 'setClipColorParams',
      clipId,
      temperature: 500,
      tint: -30,
    })
    const clip = videoTrack(warm).clips[0]
    expect(clip.temperature).toBe(100)
    expect(clip.tint).toBe(-30)

    const reset = applyCommand(warm, {
      type: 'setClipColorParams',
      clipId,
      temperature: 0,
      tint: 0,
    })
    const cleared = videoTrack(reset).clips[0]
    expect(cleared.temperature).toBeUndefined()
    expect(cleared.tint).toBeUndefined()
    expect('temperature' in cleared).toBe(true) // cleared, not deleted
  })

  it('toggles noise reduction through setClipDenoise', () => {
    const { doc, clipId } = clipInDoc()
    const on = applyCommand(doc, { type: 'setClipDenoise', clipId, enabled: true })
    expect(videoTrack(on).clips[0].denoise).toBe(true)

    const off = applyCommand(on, { type: 'setClipDenoise', clipId, enabled: false })
    expect(videoTrack(off).clips[0].denoise).toBe(false)

    expect(() =>
      applyCommand(doc, { type: 'setClipDenoise', clipId: 'nope', enabled: true }),
    ).toThrow(EditorCommandError)
  })

  it('rejects an unknown clip', () => {
    const { doc } = clipInDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'setClipColorParams',
        clipId: 'nope',
        temperature: 10,
        tint: 0,
      }),
    ).toThrow(EditorCommandError)
  })
})

describe('LUT library commands', () => {
  function clipInDoc() {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, start: 0, duration: 4 }),
    })
    return { doc: withClip, clipId: videoTrack(withClip).clips[0].id }
  }

  it('imports a LUT into the project library and references it from a clip', () => {
    const { doc, clipId } = clipInDoc()
    const lut = parseCubeLut(CUBE_3D, { id: 'lut_warm', name: 'warm' })
    const withLut = applyCommand(doc, { type: 'importProjectLut', lut })
    expect(withLut.project.luts).toEqual([lut])
    // The input doc is never mutated.
    expect(doc.project.luts).toBeUndefined()

    const assigned = applyCommand(withLut, { type: 'setClipLut', clipId, lutId: 'lut_warm' })
    expect(videoTrack(assigned).clips[0].lutId).toBe('lut_warm')

    const cleared = applyCommand(assigned, { type: 'setClipLut', clipId, lutId: null })
    expect(videoTrack(cleared).clips[0].lutId).toBeUndefined()
  })

  it('rejects a duplicate LUT id and a clip reference to no entry', () => {
    const { doc, clipId } = clipInDoc()
    const lut = parseCubeLut(CUBE_3D, { id: 'lut_warm', name: 'warm' })
    const withLut = applyCommand(doc, { type: 'importProjectLut', lut })
    expect(() => applyCommand(withLut, { type: 'importProjectLut', lut })).toThrow(
      EditorCommandError,
    )
    expect(() =>
      applyCommand(withLut, { type: 'setClipLut', clipId, lutId: 'lut_missing' }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(withLut, { type: 'setClipLut', clipId: 'nope', lutId: 'lut_warm' }),
    ).toThrow(EditorCommandError)
  })

  it('refuses an import that would cross the library budget, naming both sizes', () => {
    const { doc } = clipInDoc()
    // A payload that fits on its own, then a library pushed to the edge.
    const big = parseCubeLut(CUBE_3D, { id: 'lut_big', name: 'big' })
    const filler: ProjectLut = {
      id: 'lut_filler',
      name: 'filler',
      kind: '1d',
      size: 2,
      data: 'A'.repeat(LUT_LIBRARY_MAX_CHARS - big.data.length),
    }
    const loaded = applyCommand(doc, { type: 'importProjectLut', lut: big })
    const full = applyCommand(loaded, { type: 'importProjectLut', lut: filler })
    expect(lutLibraryChars(full.project.luts!)).toBe(LUT_LIBRARY_MAX_CHARS)

    let message = ''
    try {
      applyCommand(full, { type: 'importProjectLut', lut: { ...big, id: 'lut_again' } })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/LUT library is full/)
    expect(message).toMatch(/3,000,000/)
  })
})

describe('timeScale ramps', () => {
  /** Linear 1x → 2x over 4 s: rate(t) = 1 + t/4, so I(x) = x + x²/8. */
  const ramp: Keyframe[] = [
    { time: 0, value: 1 },
    { time: 4, value: 2 },
  ]

  function rampedClip(partial: Partial<Clip> = {}) {
    const { doc, videoAsset } = makeDoc()
    videoAsset.duration = 30
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, start: 0, inPoint: 0, duration: 4, ...partial }),
    })
    const clipId = videoTrack(withClip).clips[0].id
    const ramped = applyCommand(withClip, {
      type: 'setClipKeyframes',
      clipId,
      property: 'timeScale',
      keyframes: ramp,
    })
    return { doc: ramped, clipId, videoAsset }
  }

  /** Same fixture with a different OUTGOING interpolation on the first keyframe. */
  function rampedClipWith(interpolation: Keyframe['interpolation'], partial: Partial<Clip> = {}) {
    const { doc, videoAsset } = makeDoc()
    videoAsset.duration = 30
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, start: 0, inPoint: 0, duration: 4, ...partial }),
    })
    const clipId = videoTrack(withClip).clips[0].id
    const ramped = applyCommand(withClip, {
      type: 'setClipKeyframes',
      clipId,
      property: 'timeScale',
      keyframes: [
        { time: 0, value: 1, interpolation },
        { time: 4, value: 2 },
      ],
    })
    return { doc: ramped, clipId }
  }

  it('consumes the curve integral instead of local * speed', () => {
    const { doc } = rampedClip()
    const clip = videoTrack(doc).clips[0]
    expect(sourceTimeAt(clip, 0)).toBe(0)
    // Integral of 1 + t/4 over 0..2 is 2.5, over the whole 4 s span it is 6:
    // 1.5x the timeline span, with the clip's own duration unchanged.
    expect(sourceTimeAt(clip, 2)).toBeCloseTo(2.5, 6)
    expect(sourceTimeAt(clip, 4)).toBeCloseTo(6, 6)
    expect(docDuration(doc)).toBe(4)
  })

  it('a flat curve reproduces the constant-rate formula exactly', () => {
    const plain = createClip({ inPoint: 1.5, duration: 4, speed: 2 })
    const flat = createClip({
      inPoint: 1.5,
      duration: 4,
      speed: 1,
      keyframes: { timeScale: [{ time: 0, value: 2 }] },
    })
    for (const local of [0, 1, 3, 4]) {
      expect(sourceTimeAt(flat, local)).toBeCloseTo(sourceTimeAt(plain, local), 10)
    }
  })

  it('integrates an eased ramp through the bezier solver', () => {
    const eased = createClip({
      duration: 1,
      speed: 1,
      keyframes: {
        timeScale: [
          { time: 0, value: 0, interpolation: 'easeIn' },
          { time: 1, value: 1 },
        ],
      },
    })
    // The integral across the whole segment is the curve's MEAN: easeIn
    // averages 0.374 over its domain (computed independently).
    expect(sourceTimeAt(eased, 1)).toBeCloseTo(0.374, 6)
  })

  it('constant-extends a ramp outside its keyframes', () => {
    const clip = createClip({
      duration: 6,
      speed: 1,
      keyframes: { timeScale: [{ time: 2, value: 3 }] },
    })
    expect(sourceTimeAt(clip, 2)).toBeCloseTo(6, 6) // 2 s at 3x
    expect(sourceTimeAt(clip, 6)).toBeCloseTo(18, 6) // then 4 s more at 3x
  })

  it('mirrors the ramp for a reversed clip', () => {
    const { doc } = rampedClip({ reverse: true })
    const clip = videoTrack(doc).clips[0]
    // Reverse reads the mirrored offset, so local 0 is the span's far end.
    expect(sourceTimeAt(clip, 0)).toBeCloseTo(6, 6)
    expect(sourceTimeAt(clip, 2)).toBeCloseTo(2.5, 6)
    expect(sourceTimeAt(clip, 4)).toBe(0)
  })

  it('clamps ramp values into the speed bounds', () => {
    const { doc, clipId } = rampedClip()
    const next = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId,
      property: 'timeScale',
      keyframes: [{ time: 0, value: 99 }],
    })
    expect(videoTrack(next).clips[0].keyframes?.timeScale?.[0].value).toBe(4)
  })

  it('accepts an over-consuming ramp (render clamps, the command does not)', () => {
    const { doc } = rampedClip()
    const clip = videoTrack(doc).clips[0]
    // 16 s of source from a 30 s asset: legal, and evaluated as written.
    const flatOut = createClip({
      ...clip,
      speed: 1,
      keyframes: { timeScale: [{ time: 0, value: 4 }] },
    })
    expect(sourceTimeAt(flatOut, 4)).toBeCloseTo(16, 6)
    expect(flatOut.keyframes?.timeScale).toHaveLength(1)
  })

  it('trim validates a fitting kept span through the ramp integral', () => {
    const { doc, clipId } = rampedClip()
    // The 4 s span consumes 6 s, so it fits the 10 s asset...
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 0,
        inPoint: 0,
        duration: 4,
        edge: 'tail',
      }),
    ).not.toThrow()
  })

  it('a clip whose CURRENT span over-consumes is clamped, not rejected', () => {
    // An over-consuming ramp is a legal saved state (the render freezes on the
    // last readable frame), and the trim used to throw on it, making the clip
    // untrimmable in the whole 0.1..asset/rate range. The command now clamps
    // the requested duration to the source-reachable length instead.
    const { doc, clipId } = rampedClip()
    const tight = structuredClone(doc)
    tight.media[0].duration = 5
    const next = applyCommand(tight, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 0,
      duration: 4,
      edge: 'tail',
    })
    const clip = videoTrack(next).clips[0]
    expect(clip.duration).toBeLessThan(4)
    // The clamped span fits the asset exactly through the integral.
    expect(clip.inPoint + sourceTimeAt(clip, clip.duration) - clip.inPoint).toBeLessThanOrEqual(
      5 + 1e-6,
    )
    // A request BELOW the reachable length passes through untouched.
    const short = applyCommand(tight, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 0,
      duration: 1,
      edge: 'tail',
    })
    expect(videoTrack(short).clips[0].duration).toBe(1)
  })

  it('a fitting trim that would OVERSHOOT the asset still throws', () => {
    // The clamp above is for a clip that ALREADY over-consumes. A healthy clip
    // whose requested span would newly exceed the asset is still rejected.
    const { doc, clipId } = rampedClip()
    // A 3s span consumes 4.125s (rate 1..2 linear). Give the asset 4.5s: the
    // current state fits. Requesting the full 4s span (6s of source) must throw.
    const medium = structuredClone(doc)
    medium.media[0].duration = 4.5
    const healthy = applyCommand(medium, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 0,
      duration: 3,
      edge: 'tail',
    })
    expect(() =>
      applyCommand(healthy, {
        type: 'trimClip',
        clipId,
        start: 0,
        inPoint: 0,
        duration: 4,
        edge: 'tail',
      }),
    ).toThrow('Trim exceeds the end of the source')
  })

  it('an over-consuming ramp even MIN_CLIP_DURATION cannot fit is rejected', () => {
    // Extending the clamp: when even the minimum length still over-consumes,
    // no trim can make the state valid, so the command throws instead of
    // clamping to a frozen 0.1s stub that still over-consumes.
    let doc = createDoc()
    doc.media = [createMediaAsset({ id: 'm1', kind: 'video', duration: 3.2, url: 'blob:v' })]
    doc = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'c_ovr',
        mediaId: 'm1',
        duration: 3.2,
        inPoint: 3,
        keyframes: { timeScale: [{ time: 0, value: 4 }] },
      }),
    })
    // Minimum trim consumes 3 + 4 * 0.1 = 3.4 > 3.2: nothing fits.
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId: 'c_ovr',
        start: 0,
        inPoint: 3,
        duration: 1,
        edge: 'tail',
      }),
    ).toThrow('Trim exceeds the end of the source')
  })

  it('clamping a head trim keeps the right edge anchored', () => {
    // A trim-start drag whose duration gets clamped must not detach the clip's
    // right edge from where the drag anchored it: start slides so
    // start + duration lands where the command put it.
    let doc = createDoc()
    doc.media = [createMediaAsset({ id: 'm1', kind: 'video', duration: 5, url: 'blob:v' })]
    doc = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'c_edge',
        mediaId: 'm1',
        start: 0,
        duration: 5,
        inPoint: 3,
        keyframes: { timeScale: [{ time: 0, value: 4 }] },
      }),
    })
    // The drag wants start 2, duration 1.2 (right edge 3.2); the clamp shortens
    // the duration to the reachable 0.5s, so start moves to 3.2 - 0.5 = 2.7.
    // `edge: 'tail'` because the caller passes the clip's own inPoint (only the
    // start moved): this exercises the clamp's right-edge rebase, not the ramp
    // REBASE a head trim runs, which assumes the caller's inPoint tracks the head.
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'c_edge',
      start: 2,
      inPoint: 3,
      duration: 1.2,
      edge: 'tail',
    })
    const clip = videoTrack(next).clips[0]
    expect(clip.start + clip.duration).toBeCloseTo(3.2, 6)
    // The clamped span fits the asset through the integral.
    expect(
      clip.inPoint + integrateKeyframes(clip.keyframes!.timeScale!, clip.duration, clip.speed ?? 1),
    ).toBeLessThanOrEqual(5 + 1e-6)
  })

  it('splits inside a forward ramp; both halves read the unsplit frames', () => {
    const { doc, clipId } = rampedClip()
    const original = videoTrack(doc).clips[0]
    const next = applyCommand(doc, { type: 'splitClip', clipId, atTime: 2 })
    const [left, right] = videoTrack(next).clips
    expect(left).toMatchObject({ duration: 2, inPoint: 0 })
    expect(right).toMatchObject({ duration: 2, inPoint: 2.5 }) // I(2)
    for (const local of [0, 0.5, 1, 1.5, 2]) {
      expect(sourceTimeAt(left, local)).toBeCloseTo(sourceTimeAt(original, local), 6)
      expect(sourceTimeAt(right, local)).toBeCloseTo(sourceTimeAt(original, 2 + local), 6)
    }
  })

  it('splits inside a reversed ramp; the halves mirror the same source span', () => {
    const { doc, clipId } = rampedClip({ inPoint: 2, reverse: true })
    const original = videoTrack(doc).clips[0]
    const next = applyCommand(doc, { type: 'splitClip', clipId, atTime: 2 })
    const [left, right] = videoTrack(next).clips
    // Read backwards, the LEFT half owns the source span's tail: it moves up by
    // the right half's consumption. The right half keeps the original inPoint.
    expect(right).toMatchObject({ duration: 2, inPoint: 2 })
    expect(left).toMatchObject({ duration: 2, inPoint: 4.5 }) // 2 + I(2)
    for (const local of [0.25, 0.5, 1, 1.5, 2]) {
      expect(sourceTimeAt(left, local)).toBeCloseTo(sourceTimeAt(original, local), 6)
      expect(sourceTimeAt(right, local)).toBeCloseTo(sourceTimeAt(original, 2 + local), 6)
    }
  })

  it('an eased ramp splits EXACTLY: the segments subdivide at the cut', () => {
    // The eased shape is DATA (an `easeOut` bezier quad on the segment's
    // starting keyframe), so a cut SUBDIVIDES the curve with de Casteljau and
    // both halves re-time the original exactly, instead of re-applying the
    // preset name over the shortened span (which re-timed the interior by up
    // to ~0.4s of source on this fixture).
    for (const interpolation of ['easeIn', 'easeOut', 'easeInOut'] as const) {
      const { doc, clipId } = rampedClipWith(interpolation)
      const original = videoTrack(doc).clips[0]
      const next = applyCommand(doc, { type: 'splitClip', clipId, atTime: 2 })
      const [left, right] = videoTrack(next).clips
      let worst = 0
      for (const local of [0.25, 0.5, 1, 1.5, 1.75]) {
        worst = Math.max(worst, Math.abs(sourceTimeAt(left, local) - sourceTimeAt(original, local)))
        worst = Math.max(
          worst,
          Math.abs(sourceTimeAt(right, local) - sourceTimeAt(original, 2 + local)),
        )
      }
      expect(worst).toBeLessThan(1e-6)
    }
  })

  it('a forward head trim rebases the ramp so the kept span reads the same frames', () => {
    const { doc, clipId } = rampedClip()
    const original = videoTrack(doc).clips[0]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 1,
      inPoint: 1,
      duration: 3,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    // Old local 1..3 must equal new local 0..2 (same source frames).
    for (const local of [0, 0.5, 1, 1.5, 2, 3]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(original, 1 + local), 6)
    }
    // The boundary rate is pinned at local 0; the tail keyframe keeps its value.
    expect(clip.keyframes?.timeScale).toMatchObject([
      { time: 0, value: 1.25 }, // the rate at the cut (evaluate at local 1)
      { time: 3, value: 2 },
    ])
  })

  it('an EASED head trim is exact too: the boundary carries the subdivided shape', () => {
    // Same cut on an eased ramp: the boundary keyframe stamps the crossing
    // segment's de Casteljau right piece, so the rebased span re-times the
    // original exactly instead of re-applying the preset name (which used to
    // drift the interior).
    for (const interpolation of ['easeIn', 'easeOut', 'easeInOut'] as const) {
      const { doc, clipId } = rampedClipWith(interpolation)
      const original = videoTrack(doc).clips[0]
      const next = applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 1,
        inPoint: 1,
        duration: 3,
        edge: 'head',
      })
      const clip = videoTrack(next).clips[0]
      let worst = 0
      for (const local of [0.25, 0.5, 1, 1.5, 2, 2.75]) {
        worst = Math.max(
          worst,
          Math.abs(sourceTimeAt(clip, local) - sourceTimeAt(original, 1 + local)),
        )
      }
      expect(worst).toBeLessThan(1e-5)
      // The shape data rode along.
      expect(clip.keyframes!.timeScale![0].easeOut).toBeDefined()
    }
  })

  it('a forward head trim pins the boundary when the cut lands exactly halfway', () => {
    // The rebase's boundary test used to inspect the END of `kept`, but the
    // forward branch appends its boundary at the START (local 0): a survivor at
    // exactly 2 * cut shifted onto `cut`, the guard read that as "boundary
    // present", and the kept span lost its rate pin (flat 2x here, up to
    // 0.75 s of wrong source by the tail). The cut at 2 is the collision
    // (the fixture's last keyframe sits at 4); the cut at 1 above is not.
    const { doc, clipId } = rampedClip()
    const original = videoTrack(doc).clips[0]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 2,
      inPoint: 2,
      duration: 2,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    // Old local 2..4 must equal new local 0..2 (same source frames).
    for (const local of [0, 0.5, 1, 1.5, 2]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(original, 2 + local), 6)
    }
    // The boundary rate (1.5x) is pinned at local 0.
    expect(clip.keyframes?.timeScale).toMatchObject([
      { time: 0, value: 1.5 },
      { time: 2, value: 2 },
    ])
  })

  it('a multi-frame head shrink with a frozen gesture origin lands on the one-shot anchor', () => {
    // ClipView freezes `orig` at pointerdown and derives every pointermove's
    // inPoint from that snapshot, so after the first frame the caller's inPoint
    // is no longer inPointBefore + spanDelta. Anchoring the rebase off the
    // caller's value re-added each prior frame's delta on top of an already
    // rebased anchor: the kept span read the previous frame's
    // (integral - spanDelta) of wrong source, so the same gesture differed
    // between 30 and 120 Hz (measured ~1.5 frames of source here, ~19 on a
    // 0.25x..2x ramp). The anchor now advances by the consumed integral, and
    // the increments compose back to the one-shot result.
    const { doc, clipId } = rampedClip({ start: 0, inPoint: 2 })
    const orig = videoTrack(doc).clips[0]
    const single = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 1,
      inPoint: 3,
      duration: 3,
      edge: 'head',
    })
    let stepped = doc
    for (let i = 1; i <= 120; i++) {
      const inc = i / 120
      const d = decideTrimStart({
        orig,
        isUnbounded: false,
        headRoom: trimRooms({
          bounded: true,
          reverse: false,
          inPoint: orig.inPoint,
          duration: orig.duration,
          speed: orig.speed ?? 1,
          assetDuration: 10,
        }).head,
        clientX: inc,
        startX: 0,
        scale: 1,
        snapping: false,
        snapPoints: [],
      })
      stepped = applyCommand(stepped, {
        type: 'trimClip',
        clipId,
        start: d.start,
        inPoint: d.inPoint,
        duration: d.duration,
        edge: 'head',
      })
    }
    const one = videoTrack(single).clips[0]
    const many = videoTrack(stepped).clips[0]
    // One frame is already exact, so the assertion needs the stepped drag.
    expect(many.inPoint).toBeCloseTo(one.inPoint, 9)
    expect(many.keyframes!.timeScale!.length).toBe(one.keyframes!.timeScale!.length)
    for (const local of [0, 0.5, 1, 2, 2.9]) {
      expect(sourceTimeAt(many, local)).toBeCloseTo(sourceTimeAt(one, local), 6)
      expect(sourceTimeAt(many, local)).toBeCloseTo(sourceTimeAt(orig, 1 + local), 6)
    }
  })

  it('a head trim of an over-consuming ramp recovers a fitting window', () => {
    // An over-consuming ramp is a legal saved state (a relink leaves windows
    // untouched), but the rebase pins the kept span's read END to what the
    // untrimmed clip read, so a head trim alone cannot heal the over-run: the
    // clamp and the rebase used to compose into a third window that neither
    // fit (read end 5.657 on the 5s asset here) nor stayed continuous. The
    // recovered window slides onto the asset's readable tail; the kept span's
    // curve shape and its right edge survive.
    const { doc, clipId } = rampedClip({ inPoint: 1 })
    const tight = structuredClone(doc)
    tight.media[0].duration = 5 // the span reads [1, 7]: over by 2
    const next = applyCommand(tight, {
      type: 'trimClip',
      clipId,
      start: 1,
      inPoint: 2,
      duration: 3,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    // The result fits through the integral, and lands exactly on the tail.
    const readEnd =
      clip.inPoint + integrateKeyframes(clip.keyframes!.timeScale!, clip.duration, clip.speed ?? 1)
    expect(readEnd).toBeLessThanOrEqual(5 + 1e-6)
    expect(readEnd).toBeCloseTo(5, 6)
    expect(clip.inPoint).toBeGreaterThanOrEqual(0)
    // The clamp kept the right edge where the drag anchored it.
    expect(clip.start + clip.duration).toBeCloseTo(4, 6)
    // The rebased curve shape survives the slide: the boundary rate the cut
    // landed on (1 + cut/4) stays pinned at local 0 and the tail keeps 2x.
    expect(clip.keyframes!.timeScale![0].time).toBeCloseTo(0, 6)
    expect(clip.keyframes!.timeScale![0].value).toBeCloseTo(1.4189, 3)
    expect(clip.keyframes!.timeScale![clip.keyframes!.timeScale!.length - 1].value).toBeCloseTo(
      2,
      6,
    )
  })

  it('a clamped head trim at start 0 still recovers the window onto the readable tail', () => {
    // Same recovery when the trim cannot slide the start (start == clip.start
    // keeps it): the clamp shortens the span, the rebase rebases it, and the
    // slide alone must still land the read end on the asset's last frame.
    const { doc, clipId } = rampedClip({ inPoint: 1 })
    const tight = structuredClone(doc)
    tight.media[0].duration = 5
    const next = applyCommand(tight, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 1,
      duration: 4,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    const readEnd =
      clip.inPoint + integrateKeyframes(clip.keyframes!.timeScale!, clip.duration, clip.speed ?? 1)
    expect(readEnd).toBeCloseTo(5, 6)
    expect(clip.start).toBe(0)
    expect(clip.duration).toBeGreaterThan(MIN_CLIP_DURATION)
  })

  it('an over-consuming head trim that does not move the head never drives inPoint negative', () => {
    // The over-consume clamp shortens a window that already read past the
    // asset, and `spanDelta` picks that clamp up. The head rebase used to read
    // it as a head shrink and move the anchor; on a curve slower than 1x,
    // `integral - span` is negative, so the clip ended up reading source from
    // before 0 (measured -0.2667 here). The head never moved, so the anchor
    // must stay put and the shortened span alone is what fits the asset.
    const { doc, clipId } = rampedClip({ inPoint: 0 })
    const slow = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId,
      property: 'timeScale',
      keyframes: [
        { time: 0, value: 0.6 },
        { time: 4, value: 0.6 },
      ],
    })
    const tight = structuredClone(slow)
    tight.media[0].duration = 2 // the 4s span reads [0, 2.4]: over by 0.4
    const next = applyCommand(tight, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 0,
      duration: 4,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    expect(clip.inPoint).toBe(0)
    // The window shrank to what the asset holds: 0.6x of 3.3333s is 2s.
    expect(clip.duration).toBeCloseTo(10 / 3, 6)
    expect(
      clip.inPoint + integrateKeyframes(clip.keyframes!.timeScale!, clip.duration, clip.speed ?? 1),
    ).toBeLessThanOrEqual(2 + 1e-6)
  })

  it('a reversed tail trim of an over-consuming ramp recovers the high anchor', () => {
    // The mirror: a reversed tail move re-derives the LOW anchor upward after
    // the guard ran, which can push the high anchor past the end the guard
    // validated. The recovered window slides down onto the readable tail.
    const { doc, clipId } = rampedClip({ reverse: true, inPoint: 1 })
    const tight = structuredClone(doc)
    tight.media[0].duration = 5
    const next = applyCommand(tight, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 1,
      duration: 3,
      edge: 'tail',
    })
    const clip = videoTrack(next).clips[0]
    const readEnd =
      clip.inPoint + integrateKeyframes(clip.keyframes!.timeScale!, clip.duration, clip.speed ?? 1)
    expect(readEnd).toBeCloseTo(5, 6)
    // A reversed clip reads its low anchor at the tail end.
    expect(sourceTimeAt(clip, clip.duration)).toBeCloseTo(clip.inPoint, 6)
    expect(clip.inPoint).toBeGreaterThanOrEqual(0)
  })

  it('a reversed tail extension can keep a high end that sits on the asset end', () => {
    // A reversed tail move pins the HIGH end and re-derives the low anchor, so
    // the window to validate is the pinned end. The guard used to check the
    // caller's inPoint at the NEW duration ([4, 12] here), rejecting a legal
    // reveal below the low anchor even though the pinned end sits at 10.
    const { doc, clipId } = rampedClip({ reverse: true, inPoint: 4 })
    const tight = structuredClone(doc)
    tight.media[0].duration = 10 // the clip reads [4, 10]: exactly the asset
    const before = videoTrack(tight).clips[0]
    const next = applyCommand(tight, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 4,
      duration: 5,
      edge: 'tail',
    })
    const clip = videoTrack(next).clips[0]
    expect(clip.duration).toBe(5)
    // 1s revealed at the curve's origin rate (1x): the low anchor moves to 3.
    expect(clip.inPoint).toBeCloseTo(3, 6)
    // The kept head still reads the asset's last instant, and every kept local
    // reads the frame it showed before.
    expect(sourceTimeAt(clip, 0)).toBeCloseTo(10, 6)
    for (const local of [0, 0.5, 1, 2, 3, 4]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(before, local), 6)
    }
    expect(sourceTimeAt(clip, clip.duration)).toBeCloseTo(3, 6)
  })

  it('a forward head extension rebases the ramp so the kept span reads the same frames', () => {
    // The rebase used to fire only on a SHRINK, so extending a ramped head
    // applied the caller's raw inPoint (timeline delta, not the source the
    // reveal consumes) and the picture re-cut: measured on a 1x..4x ramp at
    // inPoint 10, a 1s extension read [9, 23] where the kept span holds
    // [10, 20]. Mirror of the head-trim tests above: the curve shifts right
    // by the revealed head, the old head rate is pinned at local 0 (its
    // constant extension plays the reveal), and the anchor keeps the old
    // head's frame minus the reveal consumed at that rate. Exact for any
    // easing: a shift asks nothing of the curve's shape.
    const { doc, clipId } = rampedClip({ start: 10, inPoint: 10 })
    const original = videoTrack(doc).clips[0]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 9,
      inPoint: 9,
      duration: 5,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    // Old local 0..4 must equal new local 1..5 (same source frames).
    for (const local of [0, 0.5, 1, 2, 3, 4]) {
      expect(sourceTimeAt(clip, 1 + local)).toBeCloseTo(sourceTimeAt(original, local), 6)
    }
    // The revealed head second reads the source just before the old head.
    expect(sourceTimeAt(clip, 0)).toBeCloseTo(9, 6)
    // The curve is the two original keyframes, shifted right by the revealed
    // second. No pin is stored at 0: the old head rate (1x) is what the curve
    // constant-extends across the reveal, so an extra point there would change
    // no rendered value and only grow the array on every drag frame.
    expect(clip.keyframes!.timeScale).toMatchObject([
      { time: 1, value: 1 },
      { time: 5, value: 2 },
    ])
  })

  it('a head extension is idempotent: N steps match one step and do not grow the curve', () => {
    // A drag dispatches one trimClip per pointermove, and each frame rebased the
    // curve on top of the previous one while unshifting a redundant pin: a 1s
    // drag in 60 steps left 62 keyframes and grew without bound (every later
    // sourceTimeAt then scanned 60 extra segments). The shifts compose once the
    // pin is gone, so the incremental path has to land on the one-shot curve.
    const { doc, clipId } = rampedClip({ start: 10, inPoint: 10 })
    const single = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 9,
      inPoint: 9,
      duration: 5,
      edge: 'head',
    })
    let stepped = doc
    for (let i = 1; i <= 60; i++) {
      const inc = i / 60
      stepped = applyCommand(stepped, {
        type: 'trimClip',
        clipId,
        start: 10 - inc,
        inPoint: 10 - inc,
        duration: 4 + inc,
        edge: 'head',
      })
    }
    const one = videoTrack(single).clips[0]
    const many = videoTrack(stepped).clips[0]
    // The count does not grow with N, and the curve is the one-shot curve.
    expect(many.keyframes!.timeScale!.length).toBe(one.keyframes!.timeScale!.length)
    for (let i = 0; i < one.keyframes!.timeScale!.length; i++) {
      expect(many.keyframes!.timeScale![i].time).toBeCloseTo(one.keyframes!.timeScale![i].time, 9)
      expect(many.keyframes!.timeScale![i].value).toBe(one.keyframes!.timeScale![i].value)
    }
    expect(many.inPoint).toBeCloseTo(one.inPoint, 9)
    for (const local of [0, 0.5, 1, 2, 3, 4]) {
      expect(sourceTimeAt(many, local)).toBeCloseTo(sourceTimeAt(one, local), 6)
    }
  })

  it('a REVERSED head extension already reads the kept frames (control)', () => {
    // The asymmetry that proves the forward bug: a reversed head move cannot
    // move the low anchor (pinned by the head rule) and the mirrored read
    // integrates the longer duration by itself, so the extension was already
    // exact. This must keep passing unchanged.
    const { doc, clipId } = rampedClip({ start: 10, inPoint: 10, reverse: true })
    const original = videoTrack(doc).clips[0]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 9,
      inPoint: 9,
      duration: 5,
      edge: 'head',
    })
    const clip = videoTrack(next).clips[0]
    for (const local of [0, 0.5, 1, 2, 3, 4]) {
      expect(sourceTimeAt(clip, 1 + local)).toBeCloseTo(sourceTimeAt(original, local), 6)
    }
    expect(clip.inPoint).toBe(10)
  })

  it('a forward head extension that would rebase past the source start is rejected', () => {
    // The rebase moves the anchor down by the OLD head rate's consumption of
    // the reveal. The gesture's room assumes the static rate, so a 2x ramp
    // head can ask for more reveal than the source holds: inPoint 1 extended
    // by 1s at 2x would land the anchor at -1. The command is the exact check
    // and rejects instead of writing a negative source window.
    const { doc, clipId } = rampedClip({ start: 5, inPoint: 1 })
    const steep = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId,
      property: 'timeScale',
      keyframes: [
        { time: 0, value: 2 },
        { time: 4, value: 4 },
      ],
    })
    expect(() =>
      applyCommand(steep, {
        type: 'trimClip',
        clipId,
        start: 4,
        inPoint: 0,
        duration: 5,
        edge: 'head',
      }),
    ).toThrow('Trim exceeds the start of the source')
  })

  it('an unbounded ramped head move keeps inPoint at zero', () => {
    // An image (or a clip whose asset is gone) has no source window: the guard
    // pins its inPoint at 0, so neither the shrink's rebased anchor nor the
    // extension's negative-anchor rejection applies. The ramp itself still
    // rebases with the head.
    let doc = createDoc()
    doc.media = [createMediaAsset({ id: 'img', kind: 'image', name: 'p.png', url: 'blob:img' })]
    doc = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ id: 'c_img', mediaId: 'img', start: 0, inPoint: 0, duration: 4 }),
    })
    const ramped = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId: 'c_img',
      property: 'timeScale',
      keyframes: [
        { time: 0, value: 1 },
        { time: 4, value: 2 },
      ],
    })
    // Extension: the rebased anchor would land at -1.
    const extended = applyCommand(ramped, {
      type: 'trimClip',
      clipId: 'c_img',
      start: 0,
      inPoint: 0,
      duration: 5,
      edge: 'head',
    })
    expect(videoTrack(extended).clips[0].inPoint).toBe(0)
    expect(videoTrack(extended).clips[0].duration).toBe(5)
    // Shrink: the anchor correction would land at 0.125.
    const shrunk = applyCommand(ramped, {
      type: 'trimClip',
      clipId: 'c_img',
      start: 1,
      inPoint: 0,
      duration: 3,
      edge: 'head',
    })
    expect(videoTrack(shrunk).clips[0].inPoint).toBe(0)
    expect(videoTrack(shrunk).clips[0].duration).toBe(3)
    // A clip whose asset is gone is unbounded too, and must not throw.
    const dangling = applyCommand(ramped, { type: 'removeMediaAsset', mediaId: 'img' })
    const next = applyCommand(dangling, {
      type: 'trimClip',
      clipId: 'c_img',
      start: 0,
      inPoint: 0,
      duration: 5,
      edge: 'head',
    })
    expect(videoTrack(next).clips[0].inPoint).toBe(0)
  })

  it('every over-consuming head trim lands a fitting window (sweep, linear and eased)', () => {
    // The recovery must hold for ANY cut position and easing: the rebased
    // window is always slid onto the asset's readable tail, never left
    // over-consuming (the guard's clamp ran against the pre-rebase anchor and
    // cannot see the rebase's raise).
    for (const interpolation of ['linear', 'easeInOut'] as const) {
      for (const cut of [0.5, 1, 1.5, 2, 2.5, 3, 3.5]) {
        const { doc, clipId } = rampedClip({ inPoint: 1 })
        const withEase = applyCommand(doc, {
          type: 'setClipKeyframes',
          clipId,
          property: 'timeScale',
          keyframes: [
            { time: 0, value: 1, interpolation },
            { time: 4, value: 2 },
          ],
        })
        const tight = structuredClone(withEase)
        tight.media[0].duration = 5 // the span reads [1, 7]: over by 2
        const next = applyCommand(tight, {
          type: 'trimClip',
          clipId,
          start: cut,
          inPoint: 1 + cut,
          duration: 4 - cut,
          edge: 'head',
        })
        const clip = videoTrack(next).clips[0]
        const readEnd =
          clip.inPoint +
          integrateKeyframes(clip.keyframes!.timeScale!, clip.duration, clip.speed ?? 1)
        expect(readEnd).toBeLessThanOrEqual(5 + 1e-6)
        // A head drag's right edge stays where the drag anchored it.
        expect(clip.start + clip.duration).toBeCloseTo(4, 6)
        expect(clip.duration).toBeGreaterThanOrEqual(MIN_CLIP_DURATION)
      }
    }
  })

  it('a reversed head trim keeps the frames the kept locals showed', () => {
    // A reversed clip's head edge shows the span's HIGH end, so a head move
    // removes source from the top: inPoint (the LOW anchor, read at the clip's
    // tail) stays put and the shortened duration carries the change. The
    // caller's inPoint delta is timeline-local and must NOT re-cut the span,
    // which would slide the whole surviving window one head-length up the
    // source. The same rule covers the constant-rate reversed sibling, which
    // shares the branch.
    const trim = { type: 'trimClip', start: 1, inPoint: 1, duration: 3, edge: 'head' } as const
    const ramped = rampedClip({ reverse: true })
    const next = applyCommand(ramped.doc, { ...trim, clipId: ramped.clipId })
    const clip = videoTrack(next).clips[0]
    const original = videoTrack(ramped.doc).clips[0]
    for (const local of [0, 0.5, 1, 1.5, 2, 3]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(original, 1 + local), 6)
    }
    expect(clip.inPoint).toBe(original.inPoint)
    // The boundary rate is pinned at the cut in mirrored time (3 = 4 - 1).
    expect(clip.keyframes?.timeScale).toMatchObject([
      { time: 0, value: 1 },
      { time: 3, value: 1.75 },
    ])
    // Strip the curve from the control so it reads constant-rate material.
    const constant = rampedClip({ reverse: true, speed: 1 })
    delete constant.doc.project.tracks[0].clips[0].keyframes
    const constantNext = applyCommand(constant.doc, { ...trim, clipId: constant.clipId })
    const constantClip = videoTrack(constantNext).clips[0]
    const constantOriginal = videoTrack(constant.doc).clips[0]
    for (const local of [0, 1, 2, 3]) {
      expect(sourceTimeAt(constantClip, local)).toBeCloseTo(
        sourceTimeAt(constantOriginal, 1 + local),
        6,
      )
    }
  })

  it('an EASED reversed head trim subdivides the mirrored crossing segment', () => {
    // The mirrored read integrates the kept curve from the source-side origin,
    // so the segment the cut crosses ENDS at the boundary: its left sub-curve
    // rides on the last surviving keyframe and the boundary append is linear.
    // Re-applying the preset name over the shortened span (pieces.right on a
    // boundary no segment starts at) drifted the interior; the linear sibling
    // above could never catch it.
    const trim = { type: 'trimClip', start: 1, inPoint: 1, duration: 3, edge: 'head' } as const
    for (const interpolation of ['easeIn', 'easeOut', 'easeInOut'] as const) {
      const { doc, clipId } = rampedClipWith(interpolation, { reverse: true })
      const original = videoTrack(doc).clips[0]
      const next = applyCommand(doc, { ...trim, clipId })
      const clip = videoTrack(next).clips[0]
      let worst = 0
      for (const local of [0.25, 0.5, 1, 1.5, 2, 2.75]) {
        worst = Math.max(
          worst,
          Math.abs(sourceTimeAt(clip, local) - sourceTimeAt(original, 1 + local)),
        )
      }
      expect(worst).toBeLessThan(1e-5)
      // The shape data rode along on the survivor, not the boundary.
      expect(clip.keyframes!.timeScale![0].easeOut).toBeDefined()
      expect(clip.keyframes!.timeScale![1].easeOut).toBeUndefined()
    }
  })

  it('a forward tail trim leaves the curve and inPoint untouched', () => {
    const { doc, clipId } = rampedClip()
    const before = videoTrack(doc).clips[0]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 0,
      duration: 3,
      edge: 'tail',
    })
    const clip = videoTrack(next).clips[0]
    expect(clip.inPoint).toBe(before.inPoint)
    expect(clip.keyframes?.timeScale).toEqual(before.keyframes?.timeScale)
  })

  it('a reversed tail trim keeps the frames the kept locals showed', () => {
    // The mirror of the reversed HEAD rule above: a reversed clip's tail edge is
    // the span's LOW source end, so dragging it has to hold the HIGH end (what
    // the head shows) still and re-derive the low anchor. Leaving inPoint alone
    // instead slid the whole picture under the drag, because the reversed read
    // maps local time to `duration - local`: a shrunk duration moved every kept
    // frame up the source by the trimmed amount.
    const constant = rampedClip({ reverse: true, speed: 1 })
    delete constant.doc.project.tracks[0].clips[0].keyframes
    const before = videoTrack(constant.doc).clips[0]
    const next = applyCommand(constant.doc, {
      type: 'trimClip',
      clipId: constant.clipId,
      start: 0,
      inPoint: 0,
      duration: 3,
      edge: 'tail',
    })
    const clip = videoTrack(next).clips[0]
    for (const local of [0, 0.5, 1, 1.5, 2, 3]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(before, local), 6)
    }
    // The tail gave up 1s of source, so the low anchor moved up by exactly that.
    expect(clip.inPoint).toBeCloseTo(before.inPoint + 1, 6)
    expect(clip.duration).toBe(3)
  })

  it('a reversed tail trim rebases the ramp so its kept span reads the same frames', () => {
    // With a curve the low end moves by the curve's INTEGRAL over the timeline
    // the tail gave up, and the curve itself has to shift down onto the new
    // origin (its offset 0 is what the clip's tail reads), pinning the rate at
    // the cut as the new first keyframe. Same boundary pattern as the forward
    // head: exact for a linear ramp.
    const { doc, clipId } = rampedClip({ reverse: true })
    const before = videoTrack(doc).clips[0]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId,
      start: 0,
      inPoint: 0,
      duration: 3,
      edge: 'tail',
    })
    const clip = videoTrack(next).clips[0]
    for (const local of [0, 0.5, 1, 1.5, 2, 3]) {
      expect(sourceTimeAt(clip, local)).toBeCloseTo(sourceTimeAt(before, local), 6)
    }
    // 1s of timeline at the mirrored low end consumes the curve's first second:
    // the 1x..2x ramp integrates to 1.125 source seconds.
    expect(clip.inPoint).toBeCloseTo(before.inPoint + 1.125, 6)
    expect(clip.keyframes?.timeScale).toMatchObject([
      { time: 0, value: 1.25 }, // the rate at the cut (offset 1)
      { time: 3, value: 2 },
    ])
  })

  it('an EASED reversed tail trim subdivides the mirrored crossing segment', () => {
    // The tail branch shifts the curve down onto the new origin and pins the
    // cut's rate at 0 with the crossing segment's right sub-curve, so the kept
    // span re-times the original exactly whatever the easing. The extension
    // mirror reveals source below the low anchor at the curve's origin rate and
    // needs no subdivision.
    for (const interpolation of ['easeIn', 'easeOut', 'easeInOut'] as const) {
      const { doc, clipId } = rampedClipWith(interpolation, { reverse: true })
      const original = videoTrack(doc).clips[0]
      const shrunk = applyCommand(doc, {
        type: 'trimClip',
        clipId,
        start: 0,
        inPoint: 0,
        duration: 3,
        edge: 'tail',
      })
      const clip = videoTrack(shrunk).clips[0]
      let worst = 0
      for (const local of [0.25, 0.5, 1, 1.5, 2, 2.75]) {
        worst = Math.max(worst, Math.abs(sourceTimeAt(clip, local) - sourceTimeAt(original, local)))
      }
      expect(worst).toBeLessThan(1e-5)
      expect(clip.keyframes!.timeScale![0].easeOut).toBeDefined()
      // Extension: inPoint 2 leaves source below the low anchor to reveal.
      const ext = rampedClipWith(interpolation, { reverse: true, inPoint: 2 })
      const extOriginal = videoTrack(ext.doc).clips[0]
      const extended = applyCommand(ext.doc, {
        type: 'trimClip',
        clipId: ext.clipId,
        start: 0,
        inPoint: 2,
        duration: 5,
        edge: 'tail',
      })
      const wide = videoTrack(extended).clips[0]
      let extWorst = 0
      for (const local of [0, 0.5, 1, 2, 3, 4]) {
        extWorst = Math.max(
          extWorst,
          Math.abs(sourceTimeAt(wide, local) - sourceTimeAt(extOriginal, local)),
        )
      }
      expect(extWorst).toBeLessThan(1e-5)
      expect(wide.inPoint).toBeCloseTo(1, 6)
      expect(sourceTimeAt(wide, 5)).toBeCloseTo(1, 6)
    }
  })

  it('a reversed tail trim cannot reveal source before the asset start', () => {
    // The mirrored room is what sits BELOW inPoint, so a clip whose low anchor is
    // already at source 0 has no tail extension left, and the command says so
    // instead of sliding the window down past the material.
    const { doc, clipId } = rampedClip({ reverse: true, inPoint: 0, speed: 1 })
    const bare = structuredClone(doc)
    delete bare.project.tracks[0].clips[0].keyframes
    expect(() =>
      applyCommand(bare, {
        type: 'trimClip',
        clipId,
        start: 0,
        inPoint: 0,
        duration: 5,
        edge: 'tail',
      }),
    ).toThrow('Trim exceeds the start of the source')
  })

  it('leaves other curves on a reversed clip splitting front-to-back', () => {
    const { doc, clipId } = rampedClip({ reverse: true })
    const faded = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId,
      property: 'opacity',
      keyframes: [
        { time: 0, value: 1 },
        { time: 4, value: 0 },
      ],
    })
    const next = applyCommand(faded, { type: 'splitClip', clipId, atTime: 2 })
    const [left, right] = videoTrack(next).clips
    // Opacity is read at plain local time, never mirrored.
    expect(left.keyframes?.opacity).toMatchObject([
      { time: 0, value: 1 },
      { time: 2, value: 0.5 },
    ])
    expect(right.keyframes?.opacity).toMatchObject([
      { time: 0, value: 0.5 },
      { time: 2, value: 0 },
    ])
  })
})

describe('splitClip', () => {
  function splitSetup() {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        mediaId: videoAsset.id,
        start: 1,
        inPoint: 2,
        duration: 6,
      }),
    })
    return { doc: withClip, clipId: videoTrack(withClip).clips[0].id }
  }

  it('splits into two clips with correct inPoints', () => {
    const { doc, clipId } = splitSetup()
    const next = applyCommand(doc, { type: 'splitClip', clipId, atTime: 4 })
    const clips = videoTrack(next).clips
    expect(clips).toHaveLength(2)
    expect(clips[0]).toMatchObject({ start: 1, duration: 3, inPoint: 2 })
    expect(clips[1]).toMatchObject({ start: 4, duration: 3, inPoint: 5 })
    expect(clips[1].id).not.toBe(clips[0].id)
  })

  it('splits a reversed clip without breaking the source traversal', () => {
    const { doc, videoAsset } = makeDoc()
    videoAsset.duration = 60 // room for the 6 s clip at 2x (12 s of source)
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        mediaId: videoAsset.id,
        start: 1,
        inPoint: 2,
        duration: 6,
        speed: 2,
        reverse: true,
      }),
    })
    const original = videoTrack(withClip).clips[0]
    const next = applyCommand(withClip, { type: 'splitClip', clipId: original.id, atTime: 3 })
    const [left, right] = videoTrack(next).clips

    // Split at local 2: the left half owns the span tail, so it moves up by the
    // RIGHT half's source span (4 s x 2 = 8); the right half keeps inPoint 2.
    expect(left).toMatchObject({ start: 1, duration: 2, inPoint: 10 })
    expect(right).toMatchObject({ start: 3, duration: 4, inPoint: 2 })

    // The halves read exactly the frames the unsplit clip did.
    expect(sourceTimeAt(left, 0)).toBe(sourceTimeAt(original, 0))
    expect(sourceTimeAt(left, left.duration)).toBe(sourceTimeAt(right, 0))
    expect(sourceTimeAt(right, right.duration)).toBe(sourceTimeAt(original, original.duration))
  })

  it('rejects splits too close to edges or outside the clip', () => {
    const { doc, clipId } = splitSetup()
    expect(() => applyCommand(doc, { type: 'splitClip', clipId, atTime: 1.05 })).toThrow(
      EditorCommandError,
    )
    expect(() => applyCommand(doc, { type: 'splitClip', clipId, atTime: 6.95 })).toThrow(
      EditorCommandError,
    )
    expect(() => applyCommand(doc, { type: 'splitClip', clipId, atTime: 20 })).toThrow(
      EditorCommandError,
    )
  })

  it('splits a transition holder and the right part inherits the transition', () => {
    const { doc, videoAsset } = makeDoc()
    const trackId = videoTrack(doc).id
    let next = applyCommand(doc, {
      type: 'addClip',
      trackId,
      clip: createClip({ mediaId: videoAsset.id, start: 0, duration: 6 }),
    })
    next = applyCommand(next, {
      type: 'addClip',
      trackId,
      clip: createClip({
        mediaId: videoAsset.id,
        start: 6,
        inPoint: 0,
        duration: 4,
      }),
    })
    const first = videoTrack(next).clips[0].id
    next = applyCommand(next, {
      type: 'addTransition',
      clipId: first,
      duration: 1,
    })
    expect(videoTrack(next).clips[1].start).toBe(5) // pulled left by 1s

    next = applyCommand(next, { type: 'splitClip', clipId: first, atTime: 3 })
    const clips = videoTrack(next).clips
    expect(clips[0].transitionOut).toBeUndefined()
    expect(clips[1].transitionOut?.duration).toBe(1)
  })
})

describe('transitions', () => {
  function twoClips() {
    const { doc, videoAsset } = makeDoc()
    const trackId = videoTrack(doc).id
    let next = applyCommand(doc, {
      type: 'addClip',
      trackId,
      clip: createClip({ mediaId: videoAsset.id, start: 0, duration: 6 }),
    })
    next = applyCommand(next, {
      type: 'addClip',
      trackId,
      clip: createClip({ mediaId: videoAsset.id, start: 6, duration: 4 }),
    })
    return {
      doc: next,
      a: videoTrack(next).clips[0],
      b: videoTrack(next).clips[1],
      trackId,
    }
  }

  it('addTransition creates overlap by pulling the next clip left', () => {
    const { doc, a } = twoClips()
    const next = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
    })
    const [na, nb] = videoTrack(next).clips
    expect(na.transitionOut).toEqual({
      type: 'crossfade',
      duration: 1,
      direction: 'left',
      edge: 'hard',
      feather: 0.1,
    })
    expect(nb.start).toBe(5) // 6 - 1
  })

  it('refuses a repositioned B whose end would pass the timeline cap', () => {
    const { doc, videoAsset } = makeDoc()
    const trackId = videoTrack(doc).id
    const withClips = applyCommands(doc, [
      {
        type: 'addClip',
        trackId,
        clip: createClip({
          id: 'cap_a',
          mediaId: videoAsset.id,
          start: MAX_TIMELINE_SECONDS - 10,
          duration: 8,
        }),
      },
      {
        type: 'addClip',
        trackId,
        clip: createClip({
          id: 'cap_b',
          mediaId: videoAsset.id,
          start: MAX_TIMELINE_SECONDS - 9,
          duration: 5,
        }),
      },
    ])
    // B already overlaps deeper than the requested 2 s, so it would move
    // right to cap - 4 and end one second past the cap.
    expect(() =>
      applyCommand(withClips, {
        type: 'addTransition',
        clipId: 'cap_a',
        duration: 2,
      }),
    ).toThrow(/timeline limit/)
    expect(videoTrack(withClips).clips.find((clip) => clip.id === 'cap_a')?.transitionOut).toBe(
      undefined,
    )
  })

  it('addTransition stamps the requested dip type', () => {
    const { doc, a } = twoClips()
    const next = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'dipToBlack',
    })
    const [na, nb] = videoTrack(next).clips
    expect(na.transitionOut).toEqual({
      type: 'dipToBlack',
      duration: 1,
      direction: 'left',
      edge: 'hard',
      feather: 0.1,
    })
    expect(nb.start).toBe(5) // 6 - 1
  })

  it('duration-only re-dispatch preserves an existing dip type', () => {
    const { doc, a } = twoClips()
    const dipped = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'dipToBlack',
    })
    // Slider drags dispatch duration only; the dip must survive them.
    const next = applyCommand(dipped, {
      type: 'addTransition',
      clipId: a.id,
      duration: 2,
    })
    expect(videoTrack(next).clips[0].transitionOut).toEqual({
      type: 'dipToBlack',
      duration: 2,
      direction: 'left',
      edge: 'hard',
      feather: 0.1,
    })
  })

  it('type-only re-dispatch preserves the next clip placement', () => {
    const { doc, a, b, trackId } = twoClips()
    const dipped = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'dipToBlack',
    })
    // Shorten the overlap without touching the stored duration, then
    // switch the type: the clips must stay where the user put them.
    const moved = applyCommand(dipped, { type: 'moveClip', clipId: b.id, trackId, start: 3.5 })
    expect(videoTrack(moved).clips[1].start).toBe(3.5)
    const next = applyCommand(moved, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'crossfade',
    })
    expect(videoTrack(next).clips[1].start).toBe(3.5)
    expect(videoTrack(next).clips[0].transitionOut).toEqual({
      type: 'crossfade',
      duration: 1,
      direction: 'left',
      edge: 'hard',
      feather: 0.1,
    })
  })

  it('a type-only re-dispatch ignores a sibling at the existing start', () => {
    const { doc, a, b, trackId } = twoClips()
    const dipped = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'dipToBlack',
    })
    const moved = applyCommand(dipped, { type: 'moveClip', clipId: b.id, trackId, start: 3.5 })
    const withSibling = applyCommand(moved, {
      type: 'addClip',
      trackId,
      clip: createClip({ mediaId: doc.media[0]!.id, start: 3.5, duration: 4 }),
    })
    // The stored overlap no longer reaches A's tail, so a type switch moves
    // nothing. The equal-start sibling at B's current start must not be read
    // as an obstruction on that no-move path.
    const next = applyCommand(withSibling, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'crossfade',
    })
    const clips = videoTrack(next).clips
    expect(clips.find((clip) => clip.id === a.id)?.transitionOut?.type).toBe('crossfade')
    expect(clips.find((clip) => clip.id === b.id)?.start).toBe(3.5)
  })

  it('refuses a non-finite duration instead of writing NaN geometry', () => {
    const { doc, a } = twoClips()
    expect(() =>
      applyCommand(doc, { type: 'addTransition', clipId: a.id, duration: Number.NaN }),
    ).toThrow(/finite/)
  })

  it('refuses a non-finite transition duration on an addClip payload', () => {
    const { doc, videoAsset } = makeDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: videoTrack(doc).id,
        clip: createClip({
          id: 'clip_bad_transition',
          mediaId: videoAsset.id,
          start: 0,
          duration: 2,
          transitionOut: { type: 'crossfade', duration: Number.NaN },
        }),
      }),
    ).toThrow(/positive finite/)
  })

  it('refuses a non-object transitionOut on an addClip payload', () => {
    const { doc, videoAsset } = makeDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: videoTrack(doc).id,
        clip: createClip({
          id: 'clip_non_object_transition',
          mediaId: videoAsset.id,
          start: 0,
          duration: 2,
          transitionOut: 5 as never,
        }),
      }),
    ).toThrow(/Transition must be an object/)
  })

  it('clamps an over-max transition duration on an addClip payload', () => {
    const { doc, videoAsset } = makeDoc()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'clip_clamped_transition',
        mediaId: videoAsset.id,
        start: 0,
        duration: 2,
        transitionOut: { type: 'crossfade', duration: 50 },
      }),
    })
    const clip = videoTrack(next).clips.find(
      (candidate) => candidate.id === 'clip_clamped_transition',
    )
    expect(clip?.transitionOut?.duration).toBe(TRANSITION_MAX)
  })

  it('canonicalizes invalid optional transition fields on an addClip payload', () => {
    const { doc, videoAsset } = makeDoc()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'clip_canonical_transition',
        mediaId: videoAsset.id,
        start: 0,
        duration: 2,
        transitionOut: {
          type: 'nonsense',
          duration: 1,
          direction: 'sideways',
          edge: 'fuzzy',
          feather: Number.NaN,
        } as never,
      }),
    })
    const installed = videoTrack(next).clips.find(
      (candidate) => candidate.id === 'clip_canonical_transition',
    )?.transitionOut
    expect(installed).toEqual({ type: 'crossfade', duration: 1, feather: 0.1 })
    const reloaded = deserializeDoc(JSON.parse(JSON.stringify(serializeDoc(next)))).doc
    const saved = videoTrack(reloaded).clips.find(
      (candidate) => candidate.id === 'clip_canonical_transition',
    )
    expect(saved?.transitionOut).toEqual(installed)
  })

  it('canonicalizes invalid optional transition fields on an addSequence payload', () => {
    const { doc, videoAsset } = makeDoc()
    const sequence: Sequence = {
      id: 'seq_transition_fields',
      name: 'Transition fields',
      tracks: [
        createTrack('video', 1, {
          id: 'seq_transition_track',
          clips: [
            createClip({
              id: 'seq_transition_clip',
              mediaId: videoAsset.id,
              start: 0,
              duration: 2,
              transitionOut: {
                type: 'nonsense',
                duration: 1,
                direction: 'sideways',
                edge: 'fuzzy',
                feather: 99,
              } as never,
            }),
          ],
        }),
      ],
    }
    const next = applyCommand(doc, { type: 'addSequence', sequence })
    const installed = next.project.sequences?.find(
      (candidate) => candidate.id === 'seq_transition_fields',
    )?.tracks[0].clips[0].transitionOut
    expect(installed).toEqual({
      type: 'crossfade',
      duration: 1,
      feather: 0.5,
    })
    const reloaded = deserializeDoc(JSON.parse(JSON.stringify(serializeDoc(next)))).doc
    const saved = reloaded.project.sequences?.find(
      (candidate) => candidate.id === 'seq_transition_fields',
    )?.tracks[0].clips[0]
    expect(saved?.transitionOut).toEqual(installed)
  })

  it('refuses an addSequence transition with no positive finite duration', () => {
    const { doc, videoAsset } = makeDoc()
    const sequence: Sequence = {
      id: 'seq_bad_transition',
      name: 'Bad transition',
      tracks: [
        createTrack('video', 1, {
          id: 'seq_bad_track',
          clips: [
            createClip({
              id: 'seq_bad_clip',
              mediaId: videoAsset.id,
              start: 0,
              duration: 2,
              transitionOut: { type: 'crossfade', duration: Number.NaN },
            }),
          ],
        }),
      ],
    }
    expect(() => applyCommand(doc, { type: 'addSequence', sequence })).toThrow(/positive finite/)
  })

  it('clamps duration to the shorter clip', () => {
    const { doc, a } = twoClips()
    const next = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 50,
    })
    expect(videoTrack(next).clips[0].transitionOut?.duration).toBe(4) // min(a.duration - MIN, b.duration, TRANSITION_MAX)
  })

  it('throws without a following clip', () => {
    const { doc, a } = twoClips()
    const withoutB: Doc = {
      ...structuredClone(doc),
      project: {
        ...doc.project,
        tracks: doc.project.tracks.map((t) =>
          t.kind === 'video' ? { ...t, clips: [structuredClone(a)] } : t,
        ),
      },
    }
    expect(() =>
      applyCommand(withoutB, {
        type: 'addTransition',
        clipId: a.id,
        duration: 1,
      }),
    ).toThrow(EditorCommandError)
  })

  it('removeTransition clears the property but keeps positions', () => {
    const { doc, a } = twoClips()
    const withT = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
    })
    const removed = applyCommand(withT, {
      type: 'removeTransition',
      clipId: a.id,
    })
    expect(videoTrack(removed).clips[0].transitionOut).toBeUndefined()
    expect(videoTrack(removed).clips[1].start).toBe(5)
  })

  it('direction-only re-dispatch preserves type and duration', () => {
    const { doc, a } = twoClips()
    const wiped = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'wipe',
      direction: 'right',
    })
    const next = applyCommand(wiped, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      direction: 'up',
    })
    expect(videoTrack(next).clips[0].transitionOut).toEqual({
      type: 'wipe',
      duration: 1,
      direction: 'up',
      edge: 'hard',
      feather: 0.1,
    })
  })

  it('type switch preserves direction, edge, feather and duration', () => {
    const { doc, a } = twoClips()
    const wiped = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'wipe',
      direction: 'right',
      edge: 'feathered',
      feather: 0.2,
    })
    const next = applyCommand(wiped, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'push',
    })
    expect(videoTrack(next).clips[0].transitionOut).toEqual({
      type: 'push',
      duration: 1,
      direction: 'right',
      edge: 'feathered',
      feather: 0.2,
    })
  })

  it('refuses unknown direction and edge values', () => {
    const { doc, a } = twoClips()
    expect(() =>
      applyCommand(doc, {
        type: 'addTransition',
        clipId: a.id,
        duration: 1,
        transitionType: 'wipe',
        direction: 'diagonal' as 'left',
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addTransition',
        clipId: a.id,
        duration: 1,
        transitionType: 'wipe',
        edge: 'dotted' as 'hard',
      }),
    ).toThrow(EditorCommandError)
  })

  it('refuses non-finite feather but clamps finite out-of-range values', () => {
    const { doc, a } = twoClips()
    expect(() =>
      applyCommand(doc, {
        type: 'addTransition',
        clipId: a.id,
        duration: 1,
        transitionType: 'wipe',
        feather: NaN,
      }),
    ).toThrow(EditorCommandError)
    const low = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'wipe',
      feather: -1,
    })
    expect(videoTrack(low).clips[0].transitionOut?.feather).toBe(0)
    const high = applyCommand(doc, {
      type: 'addTransition',
      clipId: a.id,
      duration: 1,
      transitionType: 'wipe',
      feather: 2,
    })
    expect(videoTrack(high).clips[0].transitionOut?.feather).toBe(0.5)
  })
})

describe('clip audio + text properties', () => {
  it('clamps gain into [0, 2] and toggles mute', () => {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, duration: 4 }),
    })
    const clipId = videoTrack(withClip).clips[0].id
    const g1 = applyCommand(withClip, { type: 'setClipGain', clipId, gain: 5 })
    expect(videoTrack(g1).clips[0].gain).toBe(2)
    const g2 = applyCommand(g1, { type: 'setClipGain', clipId, gain: -1 })
    expect(videoTrack(g2).clips[0].gain).toBe(0)
    const m = applyCommand(g2, { type: 'setClipMuted', clipId, muted: true })
    expect(videoTrack(m).clips[0].muted).toBe(true)
  })

  it('updates text content and style', () => {
    const { doc } = makeDoc()
    const textTrack = structuredClone(doc.project.tracks[0])
    textTrack.kind = 'text'
    textTrack.name = 'T1'
    doc.project.tracks = [
      textTrack,
      ...doc.project.tracks.filter((t) => t !== doc.project.tracks[0]),
    ]
    const textClip = createTextClip({ duration: 3 })
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: textTrack.id,
      clip: textClip,
    })
    const clipId = clipIdOf(withClip)
    const next = applyCommand(withClip, {
      type: 'setTextStyle',
      clipId,
      style: { fontSize: 120, color: '#ff0000' },
    })
    const clip = textTrackOf(next).clips[0]
    expect(clip.text).toBe('Your text here')
    expect(clip.style?.fontSize).toBe(120)
    expect(clip.style?.color).toBe('#ff0000')
    expect(clip.style?.align).toBe('center') // untouched
  })

  it('rejects text commands on media clips', () => {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, duration: 4 }),
    })
    const clipId = videoTrack(withClip).clips[0].id
    expect(() => applyCommand(withClip, { type: 'setTextContent', clipId, text: 'nope' })).toThrow(
      EditorCommandError,
    )
  })
})

describe('setProjectSettings + batch', () => {
  it('clamps project settings', () => {
    const { doc } = makeDoc()
    const next = applyCommand(doc, {
      type: 'setProjectSettings',
      patch: { width: 999999, height: -5, fps: 1000, name: 'My Film' },
    })
    expect(next.project).toMatchObject({
      name: 'My Film',
      width: 3840,
      height: 64,
      fps: 60,
    })
  })

  it('applyCommands applies a sequence atomically (one clone)', () => {
    const { doc, videoAsset } = makeDoc()
    const trackId = videoTrack(doc).id
    const next = applyCommands(doc, [
      {
        type: 'addClip',
        trackId,
        clip: createClip({ mediaId: videoAsset.id, duration: 4 }),
      },
      { type: 'addTrack', kind: 'text' },
    ])
    expect(videoTrack(next).clips).toHaveLength(1)
    expect(next.project.tracks[0].kind).toBe('text')
  })
})

describe('docDuration', () => {
  it('returns the latest out-point', () => {
    const { doc, videoAsset } = makeDoc()
    expect(docDuration(doc)).toBe(0)
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        mediaId: videoAsset.id,
        start: 2,
        duration: 4,
      }) as Clip,
    })
    expect(docDuration(next)).toBe(6)
  })
})

// helpers
function clipIdOf(doc: Doc): string {
  for (const t of doc.project.tracks) if (t.clips.length) return t.clips[0].id
  throw new Error('no clip')
}
function textTrackOf(doc: Doc): Track {
  return doc.project.tracks.filter((t) => t.kind === 'text')[0]
}

describe('setClipOpacity', () => {
  it('sets opacity, clamps into 0..1 and rejects unknown clips', () => {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ mediaId: videoAsset.id, duration: 5 }),
    })
    const clipId = clipIdOf(withClip)
    const half = applyCommand(withClip, { type: 'setClipOpacity', clipId, opacity: 0.5 })
    expect(videoTrack(half).clips[0].opacity).toBe(0.5)
    // > 1 clamps to fully opaque, < 0 to invisible
    const high = applyCommand(half, { type: 'setClipOpacity', clipId, opacity: 5 })
    expect(videoTrack(high).clips[0].opacity).toBe(1)
    const low = applyCommand(high, { type: 'setClipOpacity', clipId, opacity: -1 })
    expect(videoTrack(low).clips[0].opacity).toBe(0)
    expect(() =>
      applyCommand(low, { type: 'setClipOpacity', clipId: 'clip_nope', opacity: 0.5 }),
    ).toThrow(EditorCommandError)
  })
})

describe('markers (0.5.5)', () => {
  function docWithClip(): { doc: Doc; clipId: string } {
    const { doc, videoAsset } = makeDoc()
    const withClip = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'clip_m1',
        mediaId: videoAsset.id,
        start: 2,
        duration: 4,
        inPoint: 1,
      }),
    })
    return { doc: withClip, clipId: 'clip_m1' }
  }

  it('addSequenceMarker adds, sorts by time and rejects duplicates', () => {
    const { doc } = docWithClip()
    const next = applyCommand(doc, {
      type: 'addSequenceMarker',
      marker: { id: 'm_late', time: 9, name: '  Late  ' },
    })
    const sorted = applyCommand(next, {
      type: 'addSequenceMarker',
      marker: { id: 'm_early', time: 1 },
    })
    expect(sorted.project.markers!.map((m) => m.id)).toEqual(['m_early', 'm_late'])
    expect(sorted.project.markers![1].name).toBe('Late')
    expect(() =>
      applyCommand(sorted, {
        type: 'addSequenceMarker',
        marker: { id: 'm_early', time: 5 },
      }),
    ).toThrow(EditorCommandError)
    // Input doc untouched.
    expect(doc.project.markers).toBeUndefined()
  })

  it('rejects negative, non-finite and id-less markers', () => {
    const { doc } = docWithClip()
    expect(() =>
      applyCommand(doc, { type: 'addSequenceMarker', marker: { id: 'm', time: -1 } }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addSequenceMarker', marker: { id: 'm', time: Number.NaN } }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequenceMarker',
        marker: { id: 'm', time: MAX_TIMELINE_SECONDS + 1 },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addSequenceMarker', marker: { id: '', time: 1 } }),
    ).toThrow(EditorCommandError)
    const atCap = applyCommand(doc, {
      type: 'addSequenceMarker',
      marker: { id: 'at-cap', time: MAX_TIMELINE_SECONDS },
    })
    expect(atCap.project.markers?.[0].time).toBe(MAX_TIMELINE_SECONDS)
  })

  it('rejects an over-cap sequence or clip marker move', () => {
    const { doc, clipId } = docWithClip()
    const withMarkers = applyCommands(doc, [
      { type: 'addSequenceMarker', marker: { id: 'sm', time: 1 } },
      { type: 'addClipMarker', clipId, marker: { id: 'cm', time: 1 } },
    ])
    const over = MAX_TIMELINE_SECONDS + 1
    expect(() =>
      applyCommand(withMarkers, { type: 'moveSequenceMarker', markerId: 'sm', time: over }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(withMarkers, { type: 'moveClipMarker', clipId, markerId: 'cm', time: over }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addClipMarker', clipId, marker: { id: 'cm2', time: over } }),
    ).toThrow(EditorCommandError)
  })

  it('move/update/delete a sequence marker; deleting the last collapses the array', () => {
    const { doc } = docWithClip()
    const withTwo = applyCommands(doc, [
      { type: 'addSequenceMarker', marker: { id: 'm1', time: 1 } },
      { type: 'addSequenceMarker', marker: { id: 'm2', time: 2 } },
    ])
    const moved = applyCommand(withTwo, { type: 'moveSequenceMarker', markerId: 'm1', time: 5 })
    expect(moved.project.markers!.map((m) => m.id)).toEqual(['m2', 'm1'])
    const updated = applyCommand(moved, {
      type: 'updateSequenceMarker',
      markerId: 'm2',
      patch: { name: 'Cue', color: 'red', notes: 'check' },
    })
    expect(updated.project.markers![0]).toMatchObject({ name: 'Cue', color: 'red', notes: 'check' })
    const one = applyCommand(updated, { type: 'deleteSequenceMarker', markerId: 'm1' })
    const none = applyCommand(one, { type: 'deleteSequenceMarker', markerId: 'm2' })
    expect(none.project.markers).toBeUndefined()
    expect(() => applyCommand(none, { type: 'deleteSequenceMarker', markerId: 'm2' })).toThrow(
      EditorCommandError,
    )
  })

  it('clip markers live on the clip and reject unknown clips/markers', () => {
    const { doc, clipId } = docWithClip()
    const withMarker = applyCommand(doc, {
      type: 'addClipMarker',
      clipId,
      marker: { id: 'cm1', time: 3, name: 'Beat' },
    })
    expect(videoTrack(withMarker).clips[0].markers).toHaveLength(1)
    const moved = applyCommand(withMarker, {
      type: 'moveClipMarker',
      clipId,
      markerId: 'cm1',
      time: 4.5,
    })
    expect(videoTrack(moved).clips[0].markers![0].time).toBe(4.5)
    const updated = applyCommand(moved, {
      type: 'updateClipMarker',
      clipId,
      markerId: 'cm1',
      patch: { notes: 'here' },
    })
    expect(videoTrack(updated).clips[0].markers![0].notes).toBe('here')
    const removed = applyCommand(updated, {
      type: 'deleteClipMarker',
      clipId,
      markerId: 'cm1',
    })
    expect(videoTrack(removed).clips[0].markers).toBeUndefined()
    expect(() =>
      applyCommand(removed, {
        type: 'addClipMarker',
        clipId: 'nope',
        marker: { id: 'x', time: 1 },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(removed, { type: 'moveClipMarker', clipId, markerId: 'cm1', time: 1 }),
    ).toThrow(EditorCommandError)
  })

  it('split keeps source-relative markers on both halves, with FRESH ids on the right', () => {
    const { doc, clipId } = docWithClip()
    const withMarkers = applyCommands(doc, [
      { type: 'addClipMarker', clipId, marker: { id: 'cm1', time: 2 } },
      { type: 'addClipMarker', clipId, marker: { id: 'cm2', time: 4.5 } },
    ])
    const split = applyCommand(withMarkers, { type: 'splitClip', clipId, atTime: 4 })
    const clips = videoTrack(split).clips
    expect(clips).toHaveLength(2)
    // Source-anchored: both halves keep the FULL marker data (hidden cues are
    // data, not deleted, so extending a half brings them back) with unchanged
    // source times; visibility filtering is render-time.
    expect(clips.map((c) => c.markers!.map((m) => m.time).sort())).toEqual([
      [2, 4.5],
      [2, 4.5],
    ])
    // The halves coexist, so the ids must not collide: a delete/edit on one
    // half would otherwise leave the twin behind (and extending the half
    // later resurrects it), and snap exclusion matches by id alone.
    const [left, right] = clips
    expect(left.markers!.map((m) => m.id)).toEqual(['cm1', 'cm2'])
    const rightIds = new Set(right.markers!.map((m) => m.id))
    expect(rightIds.size).toBe(2)
    for (const id of left.markers!.map((m) => m.id)) {
      expect(rightIds.has(id)).toBe(false)
    }
  })
})

describe('captions commands (0.8.5)', () => {
  it('importCaptions stamps flagged clips at cue times on a first-free Captions track', () => {
    const { doc } = makeDoc()
    const next = applyCommand(doc, {
      type: 'importCaptions',
      cues: [
        { start: 4, duration: 1, text: 'Second' },
        { start: 1, duration: 1, text: 'First' },
      ],
    })
    const track = next.project.tracks.find((t) => t.name === 'Captions')
    expect(track?.kind).toBe('text')
    // Convention order: the Captions track stacks above the video and audio
    // lanes (`tracks[0]` is topmost), or opaque video would cover the cues.
    expect(next.project.tracks[0].name).toBe('Captions')
    // Sorted by start despite the input order.
    expect(track?.clips.map((c) => c.text)).toEqual(['First', 'Second'])
    expect(track?.clips.map((c) => c.start)).toEqual([1, 4])
    for (const clip of track?.clips ?? []) {
      expect(clip.isCaption).toBe(true)
      expect(clip.style).toEqual(createCaptionStyle())
    }
    // A second import numbers up instead of reusing the name.
    const twice = applyCommand(next, {
      type: 'importCaptions',
      cues: [{ start: 0, duration: 1, text: 'Third' }],
    })
    expect(twice.project.tracks.map((t) => t.name)).toContain('Captions 2')
  })

  it('importCaptions tops a custom track order without reshuffling it', () => {
    // Drop-between-tracks allows any z-order, and the array order is user
    // intent: a resort would silently re-stack lanes the user arranged.
    const { doc } = makeDoc()
    const [v1, a1] = doc.project.tracks
    doc.project.tracks = [a1, v1] // audio lane deliberately on top
    const next = applyCommand(doc, {
      type: 'importCaptions',
      cues: [{ start: 1, duration: 1, text: 'Hi' }],
    })
    expect(next.project.tracks.map((t) => t.name)).toEqual(['Captions', 'A1', 'V1'])
  })

  it('trimClip refuses non-finite durations without touching the doc', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = doc.project.tracks.find((t) => t.kind === 'video')!
    lane.clips.push(createClip({ id: 'c1', mediaId: videoAsset.id, start: 0, duration: 2 }))
    for (const duration of [NaN, Infinity]) {
      const before = JSON.stringify(doc)
      expect(() =>
        applyCommand(doc, {
          type: 'trimClip',
          clipId: 'c1',
          start: 0,
          inPoint: 0,
          duration,
          edge: 'tail',
        }),
      ).toThrow(EditorCommandError)
      expect(JSON.stringify(doc)).toBe(before)
    }
  })

  it('addClip clamps non-finite starts to zero', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = doc.project.tracks.find((t) => t.kind === 'video')!
    for (const start of [NaN, Infinity]) {
      const next = applyCommand(doc, {
        type: 'addClip',
        trackId: lane.id,
        clip: createClip({ id: 'c1', mediaId: videoAsset.id, start, duration: 2 }),
      })
      expect(next.project.tracks.find((t) => t.id === lane.id)!.clips[0].start).toBe(0)
    }
  })

  it('trimClip refuses non-finite starts and inPoints without touching the doc', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = doc.project.tracks.find((t) => t.kind === 'video')!
    lane.clips.push(createClip({ id: 'c1', mediaId: videoAsset.id, start: 0, duration: 2 }))
    for (const [start, inPoint] of [
      [NaN, 0],
      [0, NaN],
      [Infinity, 0],
    ]) {
      const before = JSON.stringify(doc)
      expect(() =>
        applyCommand(doc, {
          type: 'trimClip',
          clipId: 'c1',
          start,
          inPoint,
          duration: 1,
          edge: 'tail',
        }),
      ).toThrow(EditorCommandError)
      expect(JSON.stringify(doc)).toBe(before)
    }
  })

  it('addClip clamps a non-finite inPoint to zero without poisoning duration', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = doc.project.tracks.find((t) => t.kind === 'video')!
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: lane.id,
      clip: createClip({ id: 'c1', mediaId: videoAsset.id, start: 1, duration: 2, inPoint: NaN }),
    })
    const placed = next.project.tracks.find((t) => t.id === lane.id)!.clips[0]
    expect(placed.inPoint).toBe(0)
    expect(placed.duration).toBe(2)
  })

  it('splitClip refuses a non-finite split point without touching the doc', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = doc.project.tracks.find((t) => t.kind === 'video')!
    lane.clips.push(createClip({ id: 'c1', mediaId: videoAsset.id, start: 0, duration: 4 }))
    for (const atTime of [NaN, Infinity]) {
      const before = JSON.stringify(doc)
      expect(() => applyCommand(doc, { type: 'splitClip', clipId: 'c1', atTime })).toThrow(
        EditorCommandError,
      )
      expect(JSON.stringify(doc)).toBe(before)
    }
  })

  it('moveClip refuses non-finite starts without touching the doc', () => {
    const { doc } = makeDoc()
    const withTrack = applyCommand(doc, { type: 'addTrack', kind: 'text' })
    const trackId = withTrack.project.tracks.find((t) => t.kind === 'text')!.id
    const cued = applyCommand(withTrack, { type: 'addCaptionCue', trackId, start: 3 })
    const clipId = cued.project.tracks.find((t) => t.id === trackId)!.clips[0].id
    for (const start of [NaN, Infinity]) {
      const before = JSON.stringify(cued)
      expect(() => applyCommand(cued, { type: 'moveClip', clipId, trackId, start })).toThrow(
        EditorCommandError,
      )
      expect(JSON.stringify(cued)).toBe(before)
    }
  })

  it('importCaptions refuses zero cues and hostile payloads without touching the doc', () => {
    const bad: { start: number; duration: number; text: string }[][] = [
      [],
      [{ start: NaN, duration: 1, text: 'x' }],
      [{ start: Infinity, duration: 1, text: 'x' }],
      [{ start: 1, duration: Infinity, text: 'x' }],
      [{ start: -1, duration: 1, text: 'x' }],
      [{ start: 1, duration: -1, text: 'x' }],
      [{ start: 1, duration: 1, text: '   ' }],
      [{ start: 1, duration: 0.05, text: 'x' }],
      [{ start: 2_000_000_000, duration: 1, text: 'x' }],
      // Raw end lands exactly on the limit, but the rounded span passes it.
      [{ start: 999999999.8505, duration: 0.1495, text: 'x' }],
    ]
    for (const cues of bad) {
      const { doc } = makeDoc()
      const before = JSON.stringify(doc)
      expect(() => applyCommand(doc, { type: 'importCaptions', cues })).toThrow(EditorCommandError)
      expect(JSON.stringify(doc)).toBe(before)
    }
    // Shape-invalid payloads refuse with EditorCommandError, never TypeError.
    for (const cues of [null, undefined, 'nope', [null], [{ start: 1, duration: 1 }]]) {
      const { doc } = makeDoc()
      expect(() => applyCommand(doc, { type: 'importCaptions', cues: cues as never })).toThrow(
        EditorCommandError,
      )
    }
    for (const text of [42, null, {}]) {
      const { doc } = makeDoc()
      expect(() =>
        applyCommand(doc, {
          type: 'importCaptions',
          cues: [{ start: 1, duration: 1, text: text as never }],
        }),
      ).toThrow(EditorCommandError)
    }
    // Non-string New Cue text refuses the same way.
    const { doc } = makeDoc()
    const withTrack = applyCommand(doc, { type: 'addTrack', kind: 'text' })
    const trackId = withTrack.project.tracks.find((t) => t.kind === 'text')!.id
    expect(() =>
      applyCommand(withTrack, { type: 'addCaptionCue', trackId, start: 1, text: 42 as never }),
    ).toThrow(EditorCommandError)
  })

  it('addCaptionCue stamps a 2 s flagged clip and refuses bad targets', () => {
    const { doc } = makeDoc()
    const withTrack = applyCommand(doc, { type: 'addTrack', kind: 'text' })
    const trackId = withTrack.project.tracks.find((t) => t.kind === 'text')!.id
    const next = applyCommand(withTrack, { type: 'addCaptionCue', trackId, start: 3 })
    const clips = next.project.tracks.find((t) => t.id === trackId)!.clips
    expect(clips).toHaveLength(1)
    expect(clips[0].isCaption).toBe(true)
    expect(clips[0].start).toBe(3)
    expect(clips[0].duration).toBe(2)
    expect(clips[0].text).toBe('')
    expect(() =>
      applyCommand(next, { type: 'addCaptionCue', trackId: 'track_nope', start: 0 }),
    ).toThrow(EditorCommandError)
    const videoId = next.project.tracks.find((t) => t.kind === 'video')!.id
    expect(() => applyCommand(next, { type: 'addCaptionCue', trackId: videoId, start: 0 })).toThrow(
      EditorCommandError,
    )
    for (const start of [NaN, -1]) {
      expect(() => applyCommand(next, { type: 'addCaptionCue', trackId, start })).toThrow(
        EditorCommandError,
      )
    }
    // The import bound applies here too: a cue past the supported range can
    // never be exported, so the dispatch refuses instead of creating one.
    const before = JSON.stringify(next)
    expect(() =>
      applyCommand(next, { type: 'addCaptionCue', trackId, start: 2_000_000_000 }),
    ).toThrow(EditorCommandError)
    expect(JSON.stringify(next)).toBe(before)
  })

  it('caption-flagged clips fit a text track only with a text field', () => {
    const { doc } = makeDoc()
    const textTrack = createTrack('text', 1)
    // Empty text is placeable when flagged (new cues start blank) ...
    expect(clipFitsTrack(doc, createTextClip({ text: '', isCaption: true }), textTrack)).toBe(true)
    // ... but a flagged clip with NO text field is not a text clip at all.
    const fieldless = createTextClip({ text: '', isCaption: true })
    delete fieldless.text
    expect(clipFitsTrack(doc, fieldless, textTrack)).toBe(false)
    // Null and non-string text are not text either, whatever the flag says.
    for (const text of [null, 42, {}]) {
      const odd = createTextClip({ text: '', isCaption: true })
      odd.text = text as never
      expect(clipFitsTrack(doc, odd, textTrack)).toBe(false)
    }
    expect(clipFitsTrack(doc, createTextClip({ text: 'Hi' }), textTrack)).toBe(true)
  })

  it('createCaptionStyle spreads the default style with bottom-center overrides', () => {
    expect(createCaptionStyle()).toEqual({
      ...createDefaultTextStyle(),
      fontSize: 48,
      x: 0.5,
      y: 0.92,
    })
  })

  it('firstFreeCaptionsName skips taken names', () => {
    const { doc } = makeDoc()
    expect(firstFreeCaptionsName(doc)).toBe('Captions')
    doc.project.tracks.push(createTrack('text', 1, { name: 'Captions' }))
    expect(firstFreeCaptionsName(doc)).toBe('Captions 2')
    doc.project.tracks.push(createTrack('text', 2, { name: 'Captions 2' }))
    expect(firstFreeCaptionsName(doc)).toBe('Captions 3')
  })
})

describe('effects commands (0.8.6)', () => {
  /** V1 on top, V2 below, one clip on V2. */
  function fxDoc() {
    const { doc, videoAsset } = makeDoc()
    const v1 = videoTrack(doc)
    const v2 = { ...createTrack('video', 2), id: 'v2' }
    v2.clips.push(createClip({ id: 'clip1', mediaId: videoAsset.id, duration: 8 }))
    doc.project.tracks = [v1, v2]
    return { doc, v1, v2 }
  }

  it('addEffect appends default entries of every type', () => {
    const { doc } = fxDoc()
    let next = applyCommand(doc, { type: 'addEffect', clipId: 'clip1', effectType: 'crop' })
    next = applyCommand(next, { type: 'addEffect', clipId: 'clip1', effectType: 'motionBlur' })
    const clip = next.project.tracks[1].clips[0]
    expect(clip.effects?.map((e) => e.type)).toEqual(['crop', 'motionBlur'])
    expect(clip.effects?.[0].enabled).toBe(true)
    expect(clip.effects?.[0].id).not.toBe(clip.effects?.[1].id)
  })

  it('addEffect refuses unknown types and colliding ids', () => {
    const { doc } = fxDoc()
    expect(() =>
      applyCommand(doc, { type: 'addEffect', clipId: 'clip1', effectType: 'bloom' as never }),
    ).toThrow(EditorCommandError)
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: 'fx_dup',
    })
    expect(() =>
      applyCommand(next, {
        type: 'addEffect',
        clipId: 'clip1',
        effectType: 'crop',
        effectId: 'fx_dup',
      }),
    ).toThrow(EditorCommandError)
  })

  it('addEffect keeps the generated-id fallback for an ordinary empty id', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: '',
    })
    const effect = next.project.tracks[1].clips[0].effects?.[0]
    expect(effect?.id).toMatch(/^fx_/)
  })

  it('addEffect matte requires a valid above-track id', () => {
    const { doc, v1, v2 } = fxDoc()
    // No trackId at all.
    expect(() =>
      applyCommand(doc, { type: 'addEffect', clipId: 'clip1', effectType: 'trackMatte' }),
    ).toThrow(EditorCommandError)
    // The clip's own track and unknown ids.
    for (const trackId of [v2.id, 'ghost']) {
      expect(() =>
        applyCommand(doc, {
          type: 'addEffect',
          clipId: 'clip1',
          effectType: 'trackMatte',
          trackId,
        }),
      ).toThrow(EditorCommandError)
    }
    // V1 sits above the V2 clip: accepted.
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'trackMatte',
      trackId: v1.id,
    })
    expect(next.project.tracks[1].clips[0].effects?.[0]).toMatchObject({
      type: 'trackMatte',
      trackId: v1.id,
    })
  })

  it('addEffect matte refuses audio lanes and cross-sequence tracks', () => {
    const { doc } = fxDoc()
    const audio = createTrack('audio', 1, { id: 'a_hide' })
    doc.project.tracks.unshift(audio)
    expect(() =>
      applyCommand(doc, {
        type: 'addEffect',
        clipId: 'clip1',
        effectType: 'trackMatte',
        trackId: 'a_hide',
      }),
    ).toThrow(EditorCommandError)
    const seqTrack = createTrack('video', 1, { id: 'seq_v1' })
    doc.project.sequences = [{ id: 'seq1', name: 'S', tracks: [seqTrack] }]
    expect(() =>
      applyCommand(doc, {
        type: 'addEffect',
        clipId: 'clip1',
        effectType: 'trackMatte',
        trackId: 'seq_v1',
      }),
    ).toThrow(EditorCommandError)
  })

  it('a matte still resolves after a track insert above it (ids, not indices)', () => {
    const { doc, v1 } = fxDoc()
    const matted = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'trackMatte',
      effectId: 'fx',
      trackId: v1.id,
    })
    const grown = applyCommand(matted, { type: 'addTrack', kind: 'video', trackId: 'v_new' })
    const clip = grown.project.tracks.flatMap((t) => t.clips).find((c) => c.id === 'clip1')!
    const entry = clip.effects?.[0] as Extract<EffectEntry, { type: 'trackMatte' }>
    expect(entry?.type).toBe('trackMatte')
    expect(resolveMatteTrack(grown, 'clip1', entry)?.id).toBe(v1.id)
  })

  it('createCompoundClip remaps matte refs that move into the compound', () => {
    const { doc, videoAsset } = makeDoc()
    const src = createTrack('video', 1, { id: 'v_src' })
    src.clips.push(
      createClip({ id: 'src', mediaId: videoAsset.id, start: 0, duration: 4, inPoint: 0 }),
    )
    const main = createTrack('video', 2, { id: 'v_main' })
    main.clips.push(
      createClip({
        id: 'clip1',
        mediaId: videoAsset.id,
        start: 0,
        duration: 4,
        inPoint: 0,
        effects: [{ id: 'fx', type: 'trackMatte', trackId: 'v_src' }],
      }),
    )
    const dest = createTrack('video', 3, { id: 'v_dest' })
    doc.project.tracks = [src, main, dest]
    const next = applyCommand(doc, {
      type: 'createCompoundClip',
      clipIds: ['src', 'clip1'],
      trackId: 'v_dest',
    })
    const seq = next.project.sequences?.[0]
    expect(seq).toBeDefined()
    const copiedSrc = seq!.tracks.find((t) => t.name === src.name)
    const copiedMain = seq!.tracks.find((t) => t.name === main.name)
    expect(copiedSrc).toBeDefined()
    expect(copiedMain).toBeDefined()
    const copiedClip = copiedMain!.clips.find((c) => c.id === 'clip1')!
    const entry = copiedClip.effects?.[0] as Extract<EffectEntry, { type: 'trackMatte' }>
    // The ref follows its source: old id gone, new sequence-local id in place.
    expect(entry?.type).toBe('trackMatte')
    expect(entry.trackId).toBe(copiedSrc!.id)
    expect(entry.trackId).not.toBe('v_src')
    expect(resolveMatteTrack(next, 'clip1', entry)?.id).toBe(copiedSrc!.id)
  })

  it('createCompoundClip drops mattes whose source stays outside', () => {
    const { doc, videoAsset } = makeDoc()
    const src = createTrack('video', 1, { id: 'v_src' })
    src.clips.push(
      createClip({ id: 'src', mediaId: videoAsset.id, start: 0, duration: 4, inPoint: 0 }),
    )
    const main = createTrack('video', 2, { id: 'v_main' })
    main.clips.push(
      createClip({
        id: 'clip1',
        mediaId: videoAsset.id,
        start: 0,
        duration: 4,
        inPoint: 0,
        effects: [{ id: 'fx', type: 'trackMatte', trackId: 'v_src' }],
      }),
    )
    const dest = createTrack('video', 3, { id: 'v_dest' })
    doc.project.tracks = [src, main, dest]
    // Only the matted clip moves: the source stays on the root timeline, so
    // the ref would go cross-sequence (unresolvable) and drops with the move.
    const next = applyCommand(doc, {
      type: 'createCompoundClip',
      clipIds: ['clip1'],
      trackId: 'v_dest',
    })
    const seq = next.project.sequences?.[0]
    expect(seq).toBeDefined()
    const copiedClip = seq!.tracks.flatMap((t) => t.clips).find((c) => c.id === 'clip1')!
    expect((copiedClip.effects ?? []).some((e) => e.type === 'trackMatte')).toBe(false)
  })

  it('setEffectParams clamps ranges and refuses hostile input', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: 'fx',
    })
    const patched = applyCommand(next, {
      type: 'setEffectParams',
      clipId: 'clip1',
      effectId: 'fx',
      params: { left: 150, feather: -5, zoom: true },
    })
    expect(patched.project.tracks[1].clips[0].effects?.[0]).toMatchObject({
      left: 100,
      feather: 0,
      zoom: true,
    })
    expect(() =>
      applyCommand(next, {
        type: 'setEffectParams',
        clipId: 'clip1',
        effectId: 'fx',
        params: { left: Number.NaN },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(next, {
        type: 'setEffectParams',
        clipId: 'clip1',
        effectId: 'fx',
        params: { zoom: 'yes' },
      }),
    ).toThrow(EditorCommandError)
  })

  it('setEffectParams refuses non-object params with EditorCommandError', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: 'fx',
    })
    for (const params of [null, undefined, 5, 'left', [{ left: 1 }]]) {
      expect(() =>
        applyCommand(next, {
          type: 'setEffectParams',
          clipId: 'clip1',
          effectId: 'fx',
          params: params as unknown as Record<string, unknown>,
        }),
      ).toThrow(EditorCommandError)
    }
  })

  it('setEffectParams stores the trimmed chroma key', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'chromaKey',
      effectId: 'fx',
    })
    const patched = applyCommand(next, {
      type: 'setEffectParams',
      clipId: 'clip1',
      effectId: 'fx',
      params: { key: '  #ff0000  ' },
    })
    expect(patched.project.tracks[1].clips[0].effects?.[0]).toMatchObject({ key: '#ff0000' })
  })

  it('setEffectParams validates chroma colors and the clip range', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'chromaKey',
      effectId: 'fx',
    })
    expect(() =>
      applyCommand(next, {
        type: 'setEffectParams',
        clipId: 'clip1',
        effectId: 'fx',
        params: { key: 'green' },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(next, {
        type: 'setEffectParams',
        clipId: 'clip1',
        effectId: 'fx',
        params: { clipBlack: 0.8, clipWhite: 0.2 },
      }),
    ).toThrow(EditorCommandError)
    const ok = applyCommand(next, {
      type: 'setEffectParams',
      clipId: 'clip1',
      effectId: 'fx',
      params: { key: '#00ff00', similarity: 2, clipBlack: 0.2, clipWhite: 0.8 },
    })
    expect(ok.project.tracks[1].clips[0].effects?.[0]).toMatchObject({
      key: '#00ff00',
      similarity: 1,
      clipBlack: 0.2,
      clipWhite: 0.8,
    })
  })

  it('setEffectKeyframes animates keyframable props and refuses the rest', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: 'fx',
    })
    const keyed = applyCommand(next, {
      type: 'setEffectKeyframes',
      clipId: 'clip1',
      effectId: 'fx',
      property: 'left',
      keyframes: [
        { time: 0, value: 0 },
        { time: 8, value: 200 },
      ],
    })
    expect(keyed.project.tracks[1].clips[0].effects?.[0].keyframes?.left?.[1].value).toBe(100)
    expect(() =>
      applyCommand(next, {
        type: 'setEffectKeyframes',
        clipId: 'clip1',
        effectId: 'fx',
        property: 'zoom',
        keyframes: [{ time: 0, value: 1 }],
      }),
    ).toThrow(EditorCommandError)
    // Empty array clears the curve.
    const cleared = applyCommand(keyed, {
      type: 'setEffectKeyframes',
      clipId: 'clip1',
      effectId: 'fx',
      property: 'left',
      keyframes: [],
    })
    expect(cleared.project.tracks[1].clips[0].effects?.[0].keyframes).toBeUndefined()
    // A non-array payload refuses instead of throwing a TypeError.
    expect(() =>
      applyCommand(next, {
        type: 'setEffectKeyframes',
        clipId: 'clip1',
        effectId: 'fx',
        property: 'left',
        keyframes: 'nope' as never,
      }),
    ).toThrow(EditorCommandError)
  })

  it('removeEffect / setEffectEnabled / resetEffect keep curves on reset', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: 'fx',
    })
    const keyed = applyCommand(next, {
      type: 'setEffectKeyframes',
      clipId: 'clip1',
      effectId: 'fx',
      property: 'left',
      keyframes: [{ time: 0, value: 40 }],
    })
    const disabled = applyCommand(keyed, {
      type: 'setEffectEnabled',
      clipId: 'clip1',
      effectId: 'fx',
      enabled: false,
    })
    expect(disabled.project.tracks[1].clips[0].effects?.[0].enabled).toBe(false)
    const reset = applyCommand(disabled, { type: 'resetEffect', clipId: 'clip1', effectId: 'fx' })
    const entry = reset.project.tracks[1].clips[0].effects?.[0]
    expect(entry?.enabled).toBe(false)
    expect(entry?.keyframes?.left).toHaveLength(1)
    expect(entry).toMatchObject({ left: undefined })
    const removed = applyCommand(reset, { type: 'removeEffect', clipId: 'clip1', effectId: 'fx' })
    expect(removed.project.tracks[1].clips[0].effects).toBeUndefined()
  })

  it('resetEffect on a matte keeps the source and restores mode/reverse', () => {
    const { doc, v1 } = fxDoc()
    const matted = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'trackMatte',
      effectId: 'fx',
      trackId: v1.id,
    })
    const changed = applyCommand(matted, {
      type: 'setEffectParams',
      clipId: 'clip1',
      effectId: 'fx',
      params: { mode: 'alpha', reverse: true },
    })
    const reset = applyCommand(changed, { type: 'resetEffect', clipId: 'clip1', effectId: 'fx' })
    expect(reset.project.tracks[1].clips[0].effects?.[0]).toMatchObject({
      type: 'trackMatte',
      trackId: v1.id,
      mode: undefined,
      reverse: undefined,
    })
  })

  it('setClipBlendMode sets, clears, and refuses unknown modes', () => {
    const { doc } = fxDoc()
    const next = applyCommand(doc, {
      type: 'setClipBlendMode',
      clipId: 'clip1',
      blendMode: 'multiply',
    })
    expect(next.project.tracks[1].clips[0].blendMode).toBe('multiply')
    const cleared = applyCommand(next, {
      type: 'setClipBlendMode',
      clipId: 'clip1',
      blendMode: null,
    })
    expect(cleared.project.tracks[1].clips[0].blendMode).toBeUndefined()
    expect(() =>
      applyCommand(doc, {
        type: 'setClipBlendMode',
        clipId: 'clip1',
        blendMode: 'vividLight' as never,
      }),
    ).toThrow(EditorCommandError)
  })

  it('setTrackVisible flips the flag and refuses non-booleans', () => {
    const { doc, v2 } = fxDoc()
    const next = applyCommand(doc, { type: 'setTrackVisible', trackId: v2.id, visible: false })
    expect(next.project.tracks[1].visible).toBe(false)
    expect(() =>
      applyCommand(doc, { type: 'setTrackVisible', trackId: v2.id, visible: 'no' as never }),
    ).toThrow(EditorCommandError)
  })

  it('setTrackVisible refuses audio lanes and keeps video and text working', () => {
    const { doc } = fxDoc()
    const audio = { ...createTrack('audio', 1), id: 'a1' }
    const text = { ...createTrack('text', 1), id: 't1' }
    const lanes: Doc = {
      ...doc,
      project: { ...doc.project, tracks: [...doc.project.tracks, audio, text] },
    }
    const refuseAudio = () =>
      applyCommand(lanes, { type: 'setTrackVisible', trackId: 'a1', visible: false })
    expect(refuseAudio).toThrow(EditorCommandError)
    expect(refuseAudio).toThrow(AUDIO_VISIBILITY_REFUSAL)
    // The refused dispatch leaves the source doc untouched.
    expect(lanes.project.tracks[2].visible).toBeUndefined()

    const textNext = applyCommand(lanes, {
      type: 'setTrackVisible',
      trackId: 't1',
      visible: false,
    })
    expect(textNext.project.tracks[3].visible).toBe(false)
  })

  it('moveClip drops mattes orphaned by the move in the same step', () => {
    const { doc, v1 } = fxDoc()
    const matted = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'trackMatte',
      trackId: v1.id,
    })
    // Moving the clip UP onto V1 puts it above its matte source: dropped.
    const moved = applyCommand(matted, {
      type: 'moveClip',
      clipId: 'clip1',
      trackId: v1.id,
      start: 0,
    })
    expect(moved.project.tracks[0].clips.map((c) => c.id)).toContain('clip1')
    expect(moved.project.tracks[0].clips.find((c) => c.id === 'clip1')?.effects).toBeUndefined()
    // A same-track nudge keeps the matte.
    const nudged = applyCommand(matted, {
      type: 'moveClip',
      clipId: 'clip1',
      trackId: 'v2',
      start: 1,
    })
    expect(nudged.project.tracks[1].clips[0].effects).toHaveLength(1)
  })

  it('removeTrack drops mattes pointing at the removed track', () => {
    const { doc, v1 } = fxDoc()
    const matted = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'trackMatte',
      trackId: v1.id,
    })
    const next = applyCommand(matted, { type: 'removeTrack', trackId: v1.id })
    expect(next.project.tracks.map((t) => t.id)).not.toContain(v1.id)
    expect(next.project.tracks[0].clips[0].effects).toBeUndefined()
  })

  it('splitClip subdivides entry curves without sharing objects', () => {
    const { doc } = fxDoc()
    const withFx = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: 'fx',
    })
    const curved = applyCommand(withFx, {
      type: 'setEffectKeyframes',
      clipId: 'clip1',
      effectId: 'fx',
      property: 'left',
      keyframes: [
        { time: 0, value: 0 },
        { time: 8, value: 80 },
      ],
    })
    const split = applyCommand(curved, { type: 'splitClip', clipId: 'clip1', atTime: 2 })
    const clips = split.project.tracks[1].clips
    expect(clips).toHaveLength(2)
    const [left, right] = clips
    expect(left.effects?.[0].keyframes?.left?.map((k) => k.time)).toEqual([0, 2])
    expect(right.effects?.[0].keyframes?.left?.map((k) => k.time)).toEqual([0, 6])
    expect(right.effects?.[0].keyframes?.left?.[0].value).toBe(20)
    expect(right.effects?.[0]).not.toBe(left.effects?.[0])
  })

  it('trimClip leaves entry curves untouched like flat curves', () => {
    const { doc } = fxDoc()
    const withFx = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'clip1',
      effectType: 'crop',
      effectId: 'fx',
    })
    const curved = applyCommand(withFx, {
      type: 'setEffectKeyframes',
      clipId: 'clip1',
      effectId: 'fx',
      property: 'left',
      keyframes: [
        { time: 0, value: 10 },
        { time: 8, value: 20 },
      ],
    })
    const trimmed = applyCommand(curved, {
      type: 'trimClip',
      clipId: 'clip1',
      edge: 'head',
      start: 2,
      inPoint: 2,
      duration: 6,
    })
    const keys = trimmed.project.tracks[1].clips[0].effects?.[0].keyframes?.left
    expect(keys?.map((k) => k.time)).toEqual([0, 8])
  })
})

describe('timeline cap commands', () => {
  it('addClip refuses a new clip whose end exceeds the cap', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = videoTrack(doc)
    const before = JSON.stringify(doc)
    for (const clip of [
      createClip({
        id: 'c1',
        mediaId: videoAsset.id,
        start: MAX_TIMELINE_SECONDS - 1,
        duration: 10,
      }),
      createClip({ id: 'c2', mediaId: videoAsset.id, start: 1e308, duration: 1e308 }),
    ]) {
      expect(() => applyCommand(doc, { type: 'addClip', trackId: lane.id, clip })).toThrow(
        EditorCommandError,
      )
    }
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('moveClip refuses a position that would push the end past the cap', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = videoTrack(doc)
    const added = applyCommand(doc, {
      type: 'addClip',
      trackId: lane.id,
      clip: createClip({ id: 'c1', mediaId: videoAsset.id, start: 0, duration: 2 }),
    })
    const before = JSON.stringify(added)
    expect(() =>
      applyCommand(added, {
        type: 'moveClip',
        clipId: 'c1',
        trackId: lane.id,
        start: MAX_TIMELINE_SECONDS - 1,
      }),
    ).toThrow(EditorCommandError)
    expect(JSON.stringify(added)).toBe(before)
  })

  it('trimClip refuses a duration that would end past the cap', () => {
    const { doc, videoAsset } = makeDoc()
    const lane = videoTrack(doc)
    const added = applyCommand(doc, {
      type: 'addClip',
      trackId: lane.id,
      clip: createClip({ id: 'c1', mediaId: videoAsset.id, start: 0, duration: 2 }),
    })
    const before = JSON.stringify(added)
    expect(() =>
      applyCommand(added, {
        type: 'trimClip',
        clipId: 'c1',
        edge: 'tail',
        start: 0,
        inPoint: 0,
        duration: MAX_TIMELINE_SECONDS,
      }),
    ).toThrow(EditorCommandError)
    expect(JSON.stringify(added)).toBe(before)
  })

  it('allows the 1e-6 boundary tolerance but rejects a larger overrun', () => {
    const { doc } = makeDoc()
    const image = createMediaAsset({ id: 'img1', kind: 'image', name: 'still.png', duration: 0 })
    doc.media.push(image)
    const lane = videoTrack(doc)
    const accepted = applyCommand(doc, {
      type: 'addClip',
      trackId: lane.id,
      clip: createClip({
        id: 'edge',
        mediaId: image.id,
        start: MAX_TIMELINE_SECONDS - 1,
        duration: 1 + 5e-7,
      }),
    })
    expect(accepted.project.tracks[0].clips[0].duration).toBe(1 + 5e-7)

    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: lane.id,
        clip: createClip({
          id: 'over',
          mediaId: image.id,
          start: MAX_TIMELINE_SECONDS - 1,
          duration: 1 + 1e-5,
        }),
      }),
    ).toThrow(EditorCommandError)
  })

  it('caption commands refuse cues that end past the cap', () => {
    const { doc } = makeDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'importCaptions',
        cues: [{ start: MAX_TIMELINE_SECONDS - 1, duration: 2, text: 'Late' }],
      }),
    ).toThrow(EditorCommandError)

    const withTrack = applyCommand(doc, { type: 'addTrack', kind: 'text' })
    const trackId = withTrack.project.tracks.find((t) => t.kind === 'text')!.id
    expect(() =>
      applyCommand(withTrack, {
        type: 'addCaptionCue',
        trackId,
        start: MAX_TIMELINE_SECONDS - 1,
      }),
    ).toThrow(EditorCommandError)
  })
})

describe('clip transform commands (0.24.0)', () => {
  function docWithClip() {
    const { doc } = makeDoc()
    const video = doc.project.tracks.find((track) => track.kind === 'video')!
    video.clips = [createClip({ id: 'clip_t', mediaId: doc.media[0].id, start: 0, duration: 4 })]
    return doc
  }

  it('clamps rotation into ten turns and removes the neutral value', () => {
    const doc = docWithClip()
    const turned = applyCommand(doc, { type: 'setClipRotation', clipId: 'clip_t', rotation: 10000 })
    expect(turned.project.tracks[0].clips[0].rotation).toBe(3600)

    const reset = applyCommand(turned, { type: 'setClipRotation', clipId: 'clip_t', rotation: 0 })
    expect(reset.project.tracks[0].clips[0].rotation).toBeUndefined()

    // The authored turn count survives: 720 is not folded to 0.
    const turns = applyCommand(doc, { type: 'setClipRotation', clipId: 'clip_t', rotation: 720 })
    expect(turns.project.tracks[0].clips[0].rotation).toBe(720)

    expect(() =>
      applyCommand(doc, {
        type: 'setClipRotation',
        clipId: 'clip_t',
        rotation: Number.NaN,
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'setClipRotation',
        clipId: 'clip_t',
        rotation: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(EditorCommandError)
  })

  it('sets and clears the explicit flip pair', () => {
    const doc = docWithClip()
    const flipped = applyCommand(doc, {
      type: 'setClipFlip',
      clipId: 'clip_t',
      flipX: true,
      flipY: true,
    })
    const clip = flipped.project.tracks[0].clips[0]
    expect(clip.flipX).toBe(true)
    expect(clip.flipY).toBe(true)

    const cleared = applyCommand(flipped, {
      type: 'setClipFlip',
      clipId: 'clip_t',
      flipX: false,
      flipY: true,
    })
    expect(cleared.project.tracks[0].clips[0].flipX).toBeUndefined()
    expect(cleared.project.tracks[0].clips[0].flipY).toBe(true)
  })

  it('clamps static stretch, removes the neutral pair, and refuses audio carriers', () => {
    const doc = docWithClip()
    const stretched = applyCommand(doc, {
      type: 'setClipStretch',
      clipId: 'clip_t',
      stretchX: 99,
      stretchY: 0.01,
    })
    const clip = stretched.project.tracks[0].clips[0]
    expect(clip.stretchX).toBe(4)
    expect(clip.stretchY).toBe(0.1)

    const reset = applyCommand(stretched, {
      type: 'setClipStretch',
      clipId: 'clip_t',
      stretchX: 1,
      stretchY: 1,
    })
    expect(reset.project.tracks[0].clips[0].stretchX).toBeUndefined()
    expect(reset.project.tracks[0].clips[0].stretchY).toBeUndefined()

    expect(() =>
      applyCommand(doc, {
        type: 'setClipStretch',
        clipId: 'clip_t',
        stretchX: Number.NaN,
        stretchY: 1,
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'setClipStretch',
        clipId: 'clip_t',
        stretchX: 1,
        stretchY: Number.POSITIVE_INFINITY,
      }),
    ).toThrow(EditorCommandError)

    // An audio-only carrier on a video lane and any clip on an audio lane
    // have no picture to stretch.
    const carrierDoc = docWithClip()
    carrierDoc.project.tracks[0].clips[0].audioOnly = true
    expect(() =>
      applyCommand(carrierDoc, {
        type: 'setClipStretch',
        clipId: 'clip_t',
        stretchX: 2,
        stretchY: 2,
      }),
    ).toThrow('Stretch applies to visual clips only')

    const audioDoc = docWithClip()
    const audioTrack = createTrack('audio', 1)
    audioTrack.clips = [
      createClip({
        id: 'clip_audio',
        mediaId: audioDoc.media[0].id,
        start: 0,
        duration: 4,
        audioOnly: true,
      }),
    ]
    audioDoc.project.tracks = [audioTrack]
    expect(() =>
      applyCommand(audioDoc, {
        type: 'setClipStretch',
        clipId: 'clip_audio',
        stretchX: 2,
        stretchY: 2,
      }),
    ).toThrow('Stretch applies to visual clips only')
  })

  it('refuses hostile flip payloads instead of coercing them', () => {
    const doc = docWithClip()
    expect(() =>
      applyCommand(doc, {
        type: 'setClipFlip',
        clipId: 'clip_t',
        flipX: 1 as unknown as boolean,
        flipY: false,
      }),
    ).toThrow(EditorCommandError)
  })

  it('stores rotation curves through setClipKeyframes with the shared bounds', () => {
    const doc = docWithClip()
    const next = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId: 'clip_t',
      property: 'rotation',
      keyframes: [
        { time: 0, value: 0, interpolation: 'linear' },
        { time: 2, value: 7200, interpolation: 'linear' },
      ],
    })
    const curve = next.project.tracks[0].clips[0].keyframes?.rotation
    expect(curve?.map((k) => k.value)).toEqual([0, 3600])
  })
})

describe('fonts, shapes, and text animations (0.25.0)', () => {
  const FONT_ID = 'font_123e4567-e89b-12d3-a456-426614174000'
  const HASH = 'a'.repeat(64)
  const font = (): ProjectFont => ({
    id: FONT_ID,
    name: 'Inter',
    family: fontFamilyForId(FONT_ID),
    contentHash: HASH,
  })

  function docWithText(): Doc {
    const { doc } = makeDoc()
    const text = createTrack('text', 1, { name: 'T1' })
    text.clips.push(
      createTextClip({
        id: 'clip_text',
        text: 'Title',
        style: { ...createDefaultTextStyle(), fontFamily: fontFamilyForId(FONT_ID) },
      }),
    )
    doc.project.tracks.unshift(text)
    const video = doc.project.tracks.find((track) => track.kind === 'video')!
    video.clips.push(createClip({ id: 'clip_v', mediaId: doc.media[0].id, start: 0, duration: 4 }))
    return doc
  }

  function docWithShape(): Doc {
    const { doc } = makeDoc()
    const video = doc.project.tracks.find((track) => track.kind === 'video')!
    video.clips.push(
      createClip({ id: 'clip_v', mediaId: doc.media[0].id, start: 0, duration: 4 }),
      createShapeClip({ id: 'clip_shape', start: 6, shape: createShapeStyle('star') }),
    )
    return doc
  }

  it('adds, renames, and removes an unreferenced project font', () => {
    const base = makeDoc().doc
    const added = applyCommand(base, { type: 'addProjectFont', font: font() })
    expect(added.project.fonts).toEqual([font()])

    const renamed = applyCommand(added, {
      type: 'renameProjectFont',
      fontId: FONT_ID,
      name: '  Inter Display  ',
    })
    expect(renamed.project.fonts?.[0]).toEqual({ ...font(), name: 'Inter Display' })
    // The family is the immutable reference; the rename cannot change it.
    expect(renamed.project.fonts?.[0].family).toBe(fontFamilyForId(FONT_ID))

    const removed = applyCommand(renamed, { type: 'removeProjectFont', fontId: FONT_ID })
    expect(removed.project.fonts).toBeUndefined()
  })

  it('rejects a malformed font entry and duplicate ids or families', () => {
    const base = makeDoc().doc
    expect(() =>
      applyCommand(base, {
        type: 'addProjectFont',
        font: { ...font(), family: 'Arial, sans-serif' },
      }),
    ).toThrow(EditorCommandError)
    const added = applyCommand(base, { type: 'addProjectFont', font: font() })
    expect(() => applyCommand(added, { type: 'addProjectFont', font: font() })).toThrow(
      /already exists/,
    )
    const other = {
      ...font(),
      id: 'font_other',
      family: fontFamilyForId('font_other'),
    }
    expect(applyCommand(added, { type: 'addProjectFont', font: other }).project.fonts).toHaveLength(
      2,
    )
  })

  it('rejects families that differ only by case (CSS matches them as one)', () => {
    // Font ids are case-sensitive, but CSS family names are not: `font_A` and
    // `font_a` generate families that would answer the same face, so the
    // second add refuses.
    const upper = {
      id: 'font_A',
      name: 'Case',
      family: fontFamilyForId('font_A'),
      contentHash: 'a'.repeat(64),
    }
    const lower = {
      id: 'font_a',
      name: 'Case',
      family: fontFamilyForId('font_a'),
      contentHash: 'b'.repeat(64),
    }
    expect(upper.family).not.toBe(lower.family)
    expect(upper.family.toLowerCase()).toBe(lower.family.toLowerCase())
    const added = applyCommand(makeDoc().doc, { type: 'addProjectFont', font: upper })
    expect(() => applyCommand(added, { type: 'addProjectFont', font: lower })).toThrow(
      /already exists/,
    )
  })

  it('refuses to remove a font a text clip, compound text, or preset still uses', () => {
    const withFont = applyCommand(docWithText(), { type: 'addProjectFont', font: font() })
    expect(() => applyCommand(withFont, { type: 'removeProjectFont', fontId: FONT_ID })).toThrow(
      /still used by a text clip/,
    )

    const nested = structuredClone(withFont)
    const rootText = nested.project.tracks.find((track) => track.kind === 'text')!
    const sequence = {
      id: 'seq_nested',
      name: 'Nested',
      tracks: [rootText],
    }
    nested.project.sequences = [sequence]
    nested.project.tracks = nested.project.tracks.filter((track) => track.kind !== 'text')
    expect(() => applyCommand(nested, { type: 'removeProjectFont', fontId: FONT_ID })).toThrow(
      /compound clip/,
    )

    const presetDoc = applyCommand(makeDoc().doc, { type: 'addProjectFont', font: font() })
    presetDoc.project.textPresets = [
      {
        id: 'preset_x',
        name: 'Mine',
        style: { ...createDefaultTextStyle(), fontFamily: font().family },
      },
    ]
    expect(() => applyCommand(presetDoc, { type: 'removeProjectFont', fontId: FONT_ID })).toThrow(
      /saved title preset/,
    )
  })

  it('refuses to remove a font whose family appears in a different stack', () => {
    // The reference keeps the generated token but changes its fallbacks, is
    // quoted, and is uppercased: the stack string differs while canvas still
    // resolves the same face.
    const token = fontFaceFamily(FONT_ID)
    const withFont = applyCommand(docWithText(), { type: 'addProjectFont', font: font() })
    const clip = withFont.project.tracks
      .flatMap((track) => track.clips)
      .find((entry) => entry.id === 'clip_text')!
    clip.style = { ...clip.style!, fontFamily: `"${token.toUpperCase()}", serif` }
    expect(() => applyCommand(withFont, { type: 'removeProjectFont', fontId: FONT_ID })).toThrow(
      /still used by a text clip/,
    )

    // A clip on the shared fallback (plain Arial) does not use the custom
    // family, so it must not block removal.
    const unrelated = applyCommand(docWithText(), { type: 'addProjectFont', font: font() })
    const other = unrelated.project.tracks
      .flatMap((track) => track.clips)
      .find((entry) => entry.id === 'clip_text')!
    other.style = { ...other.style!, fontFamily: 'Arial, sans-serif' }
    expect(
      applyCommand(unrelated, { type: 'removeProjectFont', fontId: FONT_ID }).project.fonts,
    ).toBeUndefined()
  })

  it('refuses to remove a font a differently-cased reference still names', () => {
    // Canvas resolves families case-insensitively and the sanitizer preserves
    // case, so a payload that uppercases the family still renders with it:
    // exact comparison would remove a font that is in use.
    const upper = font().family.toUpperCase()
    expect(upper).not.toBe(font().family)
    const clipDoc = applyCommand(docWithText(), { type: 'addProjectFont', font: font() })
    clipDoc.project.tracks
      .flatMap((track) => track.clips)
      .find((clip) => clip.id === 'clip_text')!.style!.fontFamily = upper
    expect(() => applyCommand(clipDoc, { type: 'removeProjectFont', fontId: FONT_ID })).toThrow(
      /still used by a text clip/,
    )

    const presetDoc = applyCommand(makeDoc().doc, { type: 'addProjectFont', font: font() })
    presetDoc.project.textPresets = [
      {
        id: 'preset_x',
        name: 'Mine',
        style: { ...createDefaultTextStyle(), fontFamily: upper },
      },
    ]
    expect(() => applyCommand(presetDoc, { type: 'removeProjectFont', fontId: FONT_ID })).toThrow(
      /saved title preset/,
    )
  })

  it('validates the font family on setTextStyle', () => {
    const doc = docWithText()
    const next = applyCommand(doc, {
      type: 'setTextStyle',
      clipId: 'clip_text',
      style: { fontFamily: font().family },
    })
    expect(next.project.tracks[0].clips[0].style?.fontFamily).toBe(font().family)
    expect(() =>
      applyCommand(doc, {
        type: 'setTextStyle',
        clipId: 'clip_text',
        style: { fontFamily: 'url(https://example.com/x.woff2)' },
      }),
    ).toThrow(/Invalid font family/)
  })

  it('adds a shape only to a video track and refuses source or retiming fields', () => {
    const { doc } = makeDoc()
    const video = videoTrack(doc)
    const added = applyCommand(doc, {
      type: 'addClip',
      trackId: video.id,
      clip: createShapeClip({ id: 'clip_shape', shape: createShapeStyle('heart') }),
    })
    expect(added.project.tracks.find((track) => track.kind === 'video')?.clips[0].shape).toEqual(
      createShapeStyle('heart'),
    )
    expect(clipFitsTrack(added, createShapeClip(), video)).toBe(true)
    const text = createTrack('text', 1, { name: 'T1' })
    doc.project.tracks.push(text)
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: text.id,
        clip: createShapeClip(),
      }),
    ).toThrow(/cannot be placed/)

    for (const bad of [
      createShapeClip({ mediaId: doc.media[0].id }),
      createShapeClip({ text: 'x', style: createDefaultTextStyle() }),
      createShapeClip({ sequenceId: 'seq_x' }),
      createShapeClip({ speed: 2 }),
      createShapeClip({ reverse: true }),
      createShapeClip({ linkId: 'link_x' }),
      createShapeClip({ lutId: 'lut_x' }),
    ]) {
      expect(() => applyCommand(doc, { type: 'addClip', trackId: video.id, clip: bad })).toThrow(
        /Shape clips cannot carry/,
      )
    }
  })

  it('sanitizes a hostile shape payload on add and refuses an invalid one', () => {
    const { doc } = makeDoc()
    const video = videoTrack(doc)
    const added = applyCommand(doc, {
      type: 'addClip',
      trackId: video.id,
      clip: createShapeClip({
        id: 'clip_hostile',
        shape: {
          kind: 'rectangle',
          fill: '#AABBCC',
          stroke: '#001122',
          strokeWidth: 9999,
          radius: 10_000,
          points: 500,
        },
      }),
    })
    // Same sanitize behavior as `setClipShape`: colors normalize, stroke
    // width and radius clamp, and the kind-ignored point count drops.
    expect(added.project.tracks.find((track) => track.kind === 'video')?.clips[0].shape).toEqual({
      kind: 'rectangle',
      fill: '#aabbcc',
      stroke: '#001122',
      strokeWidth: 40,
      radius: 400,
    })
    const badKind = createShapeClip({
      id: 'clip_bad',
      shape: { kind: 'blob', fill: '#ffffff' } as unknown as ShapeStyle,
    })
    expect(() => applyCommand(doc, { type: 'addClip', trackId: video.id, clip: badKind })).toThrow(
      /Invalid shape settings/,
    )
    const badFill = createShapeClip({ id: 'clip_bad', shape: { kind: 'ellipse', fill: 'red' } })
    expect(() => applyCommand(doc, { type: 'addClip', trackId: video.id, clip: badFill })).toThrow(
      /Invalid shape settings/,
    )
  })

  it('sanitizes shape edits and refuses hostile colors', () => {
    const doc = docWithShape()
    const next = applyCommand(doc, {
      type: 'setClipShape',
      clipId: 'clip_shape',
      shape: {
        kind: 'rectangle',
        fill: '#AABBCC',
        stroke: '#001122',
        strokeWidth: 12,
        radius: 20,
      },
    })
    expect(next.project.tracks[0].clips.find((clip) => clip.id === 'clip_shape')?.shape).toEqual({
      kind: 'rectangle',
      fill: '#aabbcc',
      stroke: '#001122',
      strokeWidth: 12,
      radius: 20,
    })
    expect(() =>
      applyCommand(doc, {
        type: 'setClipShape',
        clipId: 'clip_shape',
        shape: { kind: 'rectangle', fill: 'url(#x)' },
      }),
    ).toThrow(/Invalid shape/)
    expect(() =>
      applyCommand(doc, {
        type: 'setClipShape',
        clipId: 'clip_v',
        shape: createShapeStyle('star'),
      }),
    ).toThrow(/Not a shape clip/)
    expect(() =>
      applyCommand(doc, { type: 'setClipSpeed', clipId: 'clip_shape', speed: 2 }),
    ).toThrow(/Shape clips cannot change speed/)
    expect(() =>
      applyCommand(doc, { type: 'setClipReverse', clipId: 'clip_shape', reverse: true }),
    ).toThrow(/Shape clips cannot reverse/)
  })

  it('refuses a LUT on a shape clip instead of storing a silent no-op grade', () => {
    // The renderer has no decoded pixels to grade for a shape, and the
    // Inspector hides the row; accepting the reference would make the clip
    // read as graded while drawing ungraded. Clearing stays a no-op.
    const doc = docWithShape()
    expect(() =>
      applyCommand(doc, { type: 'setClipLut', clipId: 'clip_shape', lutId: 'lut_x' }),
    ).toThrow(/Shape clips do not support 3D LUTs/)
    const cleared = applyCommand(doc, { type: 'setClipLut', clipId: 'clip_shape', lutId: null })
    expect(
      cleared.project.tracks[0].clips.find((clip) => clip.id === 'clip_shape')?.lutId,
    ).toBeUndefined()
  })

  it('applies an animated preset as ordinary keyframes', () => {
    const doc = docWithText()
    const next = applyCommand(doc, {
      type: 'applyTextAnimation',
      clipId: 'clip_text',
      presetId: 'anim_slide_up',
    })
    const curve = next.project.tracks[0].clips[0].keyframes?.positionY
    expect(curve?.map((keyframe) => keyframe.value)).toEqual([120, 0])
    expect(curve?.[0].interpolation).toBe('easeOut')
    // The input doc is untouched (commands clone).
    expect(doc.project.tracks[0].clips[0].keyframes).toBeUndefined()
  })

  it('refuses a preset over an existing curve and names the property', () => {
    const doc = docWithText()
    const animated = applyCommand(doc, {
      type: 'applyTextAnimation',
      clipId: 'clip_text',
      presetId: 'anim_fade_in',
    })
    expect(() =>
      applyCommand(animated, {
        type: 'applyTextAnimation',
        clipId: 'clip_text',
        presetId: 'anim_slow_reveal',
      }),
    ).toThrow(/already animates Opacity/)
    expect(() =>
      applyCommand(doc, {
        type: 'applyTextAnimation',
        clipId: 'clip_v',
        presetId: 'anim_fade_in',
      }),
    ).toThrow(/text clips only/)
    expect(() =>
      applyCommand(doc, {
        type: 'applyTextAnimation',
        clipId: 'clip_text',
        presetId: 'missing',
      }),
    ).toThrow(/Unknown text animation/)
  })

  it('refuses a preset on a clip shorter than the animation window', () => {
    const doc = docWithText()
    doc.project.tracks[0].clips[0].duration = 0.05
    expect(() =>
      applyCommand(doc, {
        type: 'applyTextAnimation',
        clipId: 'clip_text',
        presetId: 'anim_fade_in',
      }),
    ).toThrow(/too short/)
  })
})

describe('structural id trust boundary (0.28.2)', () => {
  function payload(id: string, trackId: string, clipId?: string): Sequence {
    return {
      id,
      name: 'Payload',
      tracks: [
        createTrack('video', 1, {
          id: trackId,
          clips: clipId
            ? [createClip({ id: clipId, mediaId: 'media_payload', start: 0, duration: 1 })]
            : [],
        }),
      ],
    }
  }

  function clipDoc() {
    const { doc, videoAsset } = makeDoc()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({
        id: 'clip_existing',
        mediaId: videoAsset.id,
        start: 0,
        duration: 4,
      }),
    })
    return {
      doc: next,
      videoId: videoTrack(next).id,
      audioId: audioTrack(next).id,
      mediaId: next.media[0].id,
    }
  }

  it('addTrack refuses a track id already used by a clip', () => {
    const { doc } = clipDoc()
    expect(() =>
      applyCommand(doc, { type: 'addTrack', kind: 'video', trackId: 'clip_existing' }),
    ).toThrow(EditorCommandError)
  })

  it('addClip refuses a clip id already used by a track', () => {
    const { doc, videoId, audioId, mediaId } = clipDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: videoId,
        clip: createClip({ id: audioId, mediaId, start: 0, duration: 2 }),
      }),
    ).toThrow(EditorCommandError)
  })

  it('splitClip refuses a rightId already used in the document', () => {
    const { doc, videoId, audioId } = clipDoc()
    const clips = doc.project.tracks.find((track) => track.id === videoId)!.clips
    expect(() =>
      applyCommand(doc, {
        type: 'splitClip',
        clipId: clips[0].id,
        atTime: 2,
        rightId: audioId,
      }),
    ).toThrow(EditorCommandError)
  })

  it('addSequence refuses a payload track id already in the document', () => {
    const { doc, videoId } = clipDoc()
    expect(() =>
      applyCommand(doc, { type: 'addSequence', sequence: payload('seq_new', videoId) }),
    ).toThrow(EditorCommandError)
  })

  it('addSequence refuses a sequence id equal to one of its own payload ids', () => {
    const { doc } = clipDoc()
    expect(() =>
      applyCommand(doc, { type: 'addSequence', sequence: payload('seq_self', 'seq_self') }),
    ).toThrow(EditorCommandError)
  })

  it('addSequence refuses duplicate ids inside the supplied payload', () => {
    const { doc } = clipDoc()
    const sequence: Sequence = {
      id: 'seq_dup',
      name: 'Dup',
      tracks: [
        createTrack('video', 1, { id: 'dup_track' }),
        createTrack('video', 2, { id: 'dup_track' }),
      ],
    }
    expect(() => applyCommand(doc, { type: 'addSequence', sequence })).toThrow(EditorCommandError)
  })

  it('refuses empty and blank structural ids', () => {
    const { doc, videoId, mediaId } = clipDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: videoId,
        clip: createClip({ id: '', mediaId, start: 0, duration: 2 }),
      }),
    ).toThrow(EditorCommandError)
    const clips = doc.project.tracks.find((track) => track.id === videoId)!.clips
    expect(() =>
      applyCommand(doc, {
        type: 'splitClip',
        clipId: clips[0].id,
        atTime: 2,
        rightId: '',
      }),
    ).toThrow(EditorCommandError)
    expect(() => applyCommand(doc, { type: 'addTrack', kind: 'video', trackId: '' })).toThrow(
      EditorCommandError,
    )
    expect(() =>
      applyCommand(doc, { type: 'addSequence', sequence: payload('', 'track_blank') }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addSequence', sequence: payload('seq_blank', '   ') }),
    ).toThrow(EditorCommandError)
  })

  it('still accepts fresh supplied ids and cross-namespace media ids', () => {
    const { doc, videoId, mediaId } = clipDoc()
    const withTrack = applyCommand(doc, {
      type: 'addTrack',
      kind: 'video',
      trackId: 'track_fresh',
    })
    expect(withTrack.project.tracks.some((track) => track.id === 'track_fresh')).toBe(true)

    const withClip = applyCommand(withTrack, {
      type: 'addClip',
      trackId: videoId,
      clip: createClip({ id: 'clip_fresh', mediaId, start: 0, duration: 2 }),
    })
    const clips = withClip.project.tracks.find((track) => track.id === videoId)!.clips
    expect(clips.some((clip) => clip.id === 'clip_fresh')).toBe(true)

    const withSequence = applyCommand(withClip, {
      type: 'addSequence',
      sequence: payload('seq_fresh', 'seq_track_fresh', 'seq_clip_fresh'),
    })
    expect(withSequence.project.sequences?.some((seq) => seq.id === 'seq_fresh')).toBe(true)

    const split = applyCommand(withSequence, {
      type: 'splitClip',
      clipId: 'clip_fresh',
      atTime: 1,
      rightId: 'clip_right_fresh',
    })
    expect(
      split.project.tracks
        .find((track) => track.id === videoId)!
        .clips.some((clip) => clip.id === 'clip_right_fresh'),
    ).toBe(true)

    // A media id may equal a structural id: the namespaces stay separate.
    const cross = structuredClone(withSequence)
    cross.media[0].id = 'clip_same'
    const withSame = applyCommand(cross, {
      type: 'addClip',
      trackId: videoId,
      clip: createClip({ id: 'clip_same', mediaId: 'clip_same', start: 0, duration: 2 }),
    })
    expect(
      withSame.project.tracks
        .find((track) => track.id === videoId)!
        .clips.some((clip) => clip.id === 'clip_same'),
    ).toBe(true)
  })

  it('refuses cross-type id collisions inside an unreferenced stored sequence', () => {
    const { doc, videoId, mediaId } = clipDoc()
    const orphan: Sequence = {
      id: 'seq_orphan',
      name: 'Orphan',
      tracks: [
        createTrack('video', 1, {
          id: 'orphan_track',
          clips: [createClip({ id: 'orphan_clip', mediaId, start: 0, duration: 2 })],
        }),
      ],
    }
    const withOrphan = applyCommand(doc, { type: 'addSequence', sequence: orphan })
    // Nothing references seq_orphan, and hydration still counts its ids.
    expect(() =>
      applyCommand(withOrphan, {
        type: 'addTrack',
        kind: 'video',
        trackId: 'orphan_clip',
      }),
    ).toThrow(/already in use/)
    expect(() =>
      applyCommand(withOrphan, {
        type: 'addClip',
        trackId: videoId,
        clip: createClip({ id: 'orphan_track', mediaId, start: 0, duration: 2 }),
      }),
    ).toThrow(/already in use/)
  })
})

describe('compound clip command boundary (0.28.2)', () => {
  function compoundDoc() {
    const { doc } = makeDoc()
    doc.project.sequences = [
      { id: 'seq_child', name: 'Child', tracks: [createTrack('video', 1, { id: 'child_v' })] },
    ]
    return doc
  }

  it('addClip refuses a compound carrying media', () => {
    const doc = compoundDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: videoTrack(doc).id,
        clip: createClip({
          id: 'compound_bad',
          sequenceId: 'seq_child',
          mediaId: doc.media[0].id,
          start: 0,
          duration: 2,
        }),
      }),
    ).toThrow(EditorCommandError)
  })

  it('still adds a valid compound clip', () => {
    const doc = compoundDoc()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: videoTrack(doc).id,
      clip: createClip({ id: 'compound_ok', sequenceId: 'seq_child', start: 0, duration: 2 }),
    })
    expect(
      next.project.tracks
        .find((track) => track.kind === 'video')!
        .clips.some((clip) => clip.id === 'compound_ok'),
    ).toBe(true)
  })
})

describe('addSequence payload clip invariants (0.28.2)', () => {
  function sequenceWith(clip: Clip, id = 'seq_payload'): Sequence {
    return {
      id,
      name: 'Payload',
      tracks: [createTrack('video', 1, { id: 'seq_track_payload', clips: [clip] })],
    }
  }

  it('refuses a payload shape clip carrying media', () => {
    const { doc } = makeDoc()
    const shape = { ...createShapeClip({ id: 'shape_payload' }), mediaId: doc.media[0].id }
    expect(() => applyCommand(doc, { type: 'addSequence', sequence: sequenceWith(shape) })).toThrow(
      /Shape clips cannot carry/,
    )
  })

  it('refuses a payload shape clip on a non-video lane', () => {
    const { doc } = makeDoc()
    const sequence: Sequence = {
      id: 'seq_shape_text',
      name: 'Bad lane',
      tracks: [
        createTrack('text', 1, {
          id: 'seq_text_track',
          clips: [createShapeClip({ id: 'shape_on_text' })],
        }),
      ],
    }
    expect(() => applyCommand(doc, { type: 'addSequence', sequence })).toThrow(
      /cannot be placed on a text track/,
    )
  })

  it('refuses a payload compound clip carrying media', () => {
    const { doc } = makeDoc()
    const compound = createClip({
      id: 'compound_payload',
      sequenceId: 'seq_child',
      mediaId: doc.media[0].id,
      start: 0,
      duration: 2,
    })
    expect(() =>
      applyCommand(doc, { type: 'addSequence', sequence: sequenceWith(compound) }),
    ).toThrow(/Compound clips cannot carry/)
  })

  it('still accepts shape and compound clips without incompatible fields', () => {
    const { doc } = makeDoc()
    doc.project.sequences = [{ id: 'seq_child', name: 'Child', tracks: [] }]
    const sequence: Sequence = {
      id: 'seq_mixed',
      name: 'Mixed',
      tracks: [
        createTrack('video', 1, {
          id: 'seq_mixed_shape',
          clips: [createShapeClip({ id: 'shape_ok' })],
        }),
        createTrack('video', 2, {
          id: 'seq_mixed_compound',
          clips: [
            createClip({ id: 'compound_ok', sequenceId: 'seq_child', start: 0, duration: 2 }),
          ],
        }),
      ],
    }
    const next = applyCommand(doc, { type: 'addSequence', sequence })
    expect(next.project.sequences?.some((entry) => entry.id === 'seq_mixed')).toBe(true)
  })

  it('refuses an audio clip on a video lane payload', () => {
    const { doc, audioAsset } = makeDoc()
    const sequence: Sequence = {
      id: 'seq_audio_video',
      name: 'Audio on video',
      tracks: [
        createTrack('video', 1, {
          id: 'seq_audio_video_track',
          clips: [
            createClip({
              id: 'audio_on_video',
              mediaId: audioAsset.id,
              start: 0,
              duration: 2,
            }),
          ],
        }),
      ],
    }
    expect(() => applyCommand(doc, { type: 'addSequence', sequence })).toThrow(
      /cannot be placed on a video track/,
    )
  })

  it('refuses a text clip on an audio lane payload', () => {
    const { doc } = makeDoc()
    const sequence: Sequence = {
      id: 'seq_text_audio',
      name: 'Text on audio',
      tracks: [
        createTrack('audio', 1, {
          id: 'seq_text_audio_track',
          clips: [createTextClip({ id: 'text_on_audio', start: 0, duration: 2 })],
        }),
      ],
    }
    expect(() => applyCommand(doc, { type: 'addSequence', sequence })).toThrow(/audio track/)
  })

  it('refuses a compound clip on an audio lane payload', () => {
    const { doc } = makeDoc()
    doc.project.sequences = [{ id: 'seq_child', name: 'Child', tracks: [] }]
    const sequence: Sequence = {
      id: 'seq_compound_audio',
      name: 'Compound on audio',
      tracks: [
        createTrack('audio', 1, {
          id: 'seq_compound_audio_track',
          clips: [
            createClip({
              id: 'compound_on_audio',
              sequenceId: 'seq_child',
              start: 0,
              duration: 2,
            }),
          ],
        }),
      ],
    }
    expect(() => applyCommand(doc, { type: 'addSequence', sequence })).toThrow(/audio track/)
  })

  it('accepts the hydration lane exceptions and keeps them across a save and reload', () => {
    const { doc } = makeDoc()
    const sequence: Sequence = {
      id: 'seq_lane_keep',
      name: 'Kept',
      tracks: [
        createTrack('video', 1, {
          id: 'seq_lane_video',
          clips: [
            createClip({ id: 'dangling_media', mediaId: 'missing_asset', start: 0, duration: 2 }),
            createClip({
              id: 'media_less',
              start: 0,
              duration: 2,
              markers: [{ id: 'marker_keep', time: 0 }],
            }),
          ],
        }),
        createTrack('text', 1, {
          id: 'seq_lane_text',
          clips: [createTextClip({ id: 'empty_text', start: 0, duration: 2, text: '' })],
        }),
      ],
    }
    const next = applyCommand(doc, { type: 'addSequence', sequence })
    const reloaded = deserializeDoc(serializeDoc(next)).doc
    const saved = reloaded.project.sequences?.find((entry) => entry.id === 'seq_lane_keep')
    expect(saved).toBeDefined()
    expect(
      saved?.tracks.find((track) => track.id === 'seq_lane_video')?.clips.map((clip) => clip.id),
    ).toEqual(['dangling_media', 'media_less'])
    expect(
      saved?.tracks.find((track) => track.id === 'seq_lane_text')?.clips.map((clip) => clip.id),
    ).toEqual(['empty_text'])
  })

  it('normalizes negative and non-finite starts and inPoints like addClip', () => {
    const { doc } = makeDoc()
    const cases = [
      ['clip_negative', -3, -2] as const,
      ['clip_non_finite', Number.NaN, Number.NaN] as const,
    ]
    for (const [id, start, inPoint] of cases) {
      const sequence = sequenceWith(
        createClip({ id, mediaId: doc.media[0].id, start, inPoint, duration: 2 }),
        `seq_timing_${id}`,
      )
      const next = applyCommand(doc, { type: 'addSequence', sequence })
      const saved = next.project.sequences!.flatMap((entry) =>
        entry.tracks.flatMap((track) => track.clips),
      )
      const clip = saved.find((entry) => entry.id === id)!
      expect(clip.start).toBe(0)
      expect(clip.inPoint).toBe(0)
      // The normalized values survive the save boundary instead of turning
      // into nulls or loader clamps on reload.
      const reloaded = deserializeDoc(serializeDoc(next)).doc
      const reloadedClip = reloaded.project
        .sequences!.flatMap((entry) => entry.tracks.flatMap((track) => track.clips))
        .find((entry) => entry.id === id)!
      expect(reloadedClip.start).toBe(0)
      expect(reloadedClip.inPoint).toBe(0)
    }
  })

  it('refuses a payload clip whose duration or end cannot survive reload', () => {
    const { doc } = makeDoc()
    for (const duration of [Number.NaN, -5]) {
      expect(() =>
        applyCommand(doc, {
          type: 'addSequence',
          sequence: sequenceWith(
            createClip({ id: `clip_duration_${String(duration)}`, start: 0, duration }),
            'seq_timing_duration',
          ),
        }),
      ).toThrow(/Clip duration is too short/)
    }
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequenceWith(
          createClip({
            id: 'clip_over_end',
            start: MAX_TIMELINE_SECONDS - 1,
            duration: 2,
          }),
          'seq_timing_end',
        ),
      }),
    ).toThrow(/timeline limit/)
  })

  it('refuses self-referencing and dangling compound payloads', () => {
    const { doc } = makeDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequenceWith(
          createClip({ id: 'compound_self', sequenceId: 'seq_self_ref', start: 0, duration: 2 }),
          'seq_self_ref',
        ),
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequenceWith(
          createClip({ id: 'compound_missing', sequenceId: 'seq_gone', start: 0, duration: 2 }),
          'seq_missing_ref',
        ),
      }),
    ).toThrow(/Unknown sequence/)
  })

  function chainSequences(length: number): Sequence[] {
    return Array.from({ length }, (_, index) => {
      const next = index + 1 < length ? `seq_chain_${index + 1}` : undefined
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
  }

  it('refuses an unreferenced over-depth payload that save would reject', () => {
    const { doc } = makeDoc()
    doc.project.sequences = chainSequences(MAX_SEQUENCE_DEPTH)
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequenceWith(
          createClip({ id: 'compound_deep', sequenceId: 'seq_chain_0', start: 0, duration: 1 }),
          'seq_unreferenced_deep',
        ),
      }),
    ).toThrow(/nesting is too deep/)
  })

  it('refuses an unreferenced cyclic payload that save would reject', () => {
    const { doc } = makeDoc()
    doc.project.sequences = chainSequences(2)
    doc.project.sequences[1]!.tracks[0]!.clips.push(
      createClip({ id: 'clip_chain_close', sequenceId: 'seq_chain_0', start: 0, duration: 1 }),
    )
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequenceWith(
          createClip({ id: 'compound_cycle', sequenceId: 'seq_chain_0', start: 0, duration: 1 }),
          'seq_unreferenced_cycle',
        ),
      }),
    ).toThrow(/nesting is too deep/)
  })

  it('accepts a valid unreferenced payload at the depth cap', () => {
    const { doc } = makeDoc()
    doc.project.sequences = chainSequences(MAX_SEQUENCE_DEPTH - 1)
    const sequence = sequenceWith(
      createClip({ id: 'compound_ok', sequenceId: 'seq_chain_0', start: 0, duration: 1 }),
      'seq_unreferenced_ok',
    )
    const next = applyCommand(doc, { type: 'addSequence', sequence })
    expect(next.project.sequences?.some((entry) => entry.id === 'seq_unreferenced_ok')).toBe(true)
    // It is unreferenced from the root, so the root-scoped walk cannot see it;
    // the save boundary still accepts the whole graph.
    expect(() => serializeDoc(next)).not.toThrow()
    const reloaded = deserializeDoc(serializeDoc(next)).doc
    expect(reloaded.project.sequences?.some((entry) => entry.id === 'seq_unreferenced_ok')).toBe(
      true,
    )
  })
})

describe('command payload boundary', () => {
  function boundaryDoc(): Doc {
    const { doc, videoAsset } = makeDoc()
    const video = videoTrack(doc)
    video.clips = [
      createClip({ id: 'clip_a', mediaId: videoAsset.id, start: 0, duration: 4 }),
      createClip({ id: 'clip_b', mediaId: videoAsset.id, start: 4, duration: 4 }),
    ]
    video.clips[0].markers = [{ id: 'clip_marker', time: 0 }]
    doc.project.tracks.unshift(
      createTrack('text', 1, {
        id: 'track_text_boundary',
        clips: [createTextClip({ id: 'clip_text_boundary' })],
      }),
    )
    doc.project.markers = [{ id: 'marker_a', time: 1 }]
    return doc
  }

  for (const [name, make] of COMMAND_BOUNDARY_CASES) {
    it(`refuses ${name}`, () => {
      const doc = boundaryDoc()
      expect(() => applyCommand(doc, make(doc))).toThrow(EditorCommandError)
    })
  }

  it('applies a single-field project settings patch', () => {
    const doc = boundaryDoc()
    const next = applyCommand(doc, { type: 'setProjectSettings', patch: { width: 1920 } })
    expect(next.project.width).toBe(1920)
    expect(next.project.height).toBe(doc.project.height)
  })

  it('refuses patches that inherit fields or come from a class instance', () => {
    const doc = boundaryDoc()
    const width = doc.project.width
    const height = doc.project.height
    // `width` lives on the prototype: without a plain-object check the handler
    // reads it through the prototype chain and accepts it as a patch field.
    const inherited = Object.create({ width: 640 })
    expect(() =>
      applyCommand(doc, {
        type: 'setProjectSettings',
        patch: inherited as Partial<Pick<Project, 'name' | 'width' | 'height' | 'fps'>>,
      }),
    ).toThrow(EditorCommandError)
    class Patch {
      height = 480
    }
    expect(() =>
      applyCommand(doc, {
        type: 'setProjectSettings',
        patch: new Patch() as Partial<Pick<Project, 'name' | 'width' | 'height' | 'fps'>>,
      }),
    ).toThrow(EditorCommandError)
    expect(doc.project.width).toBe(width)
    expect(doc.project.height).toBe(height)
  })
})

describe('command branch matrix (0.29.0)', () => {
  function base() {
    const doc = createDoc()
    const media = createMediaAsset({
      id: 'm1',
      kind: 'video',
      name: 'clip.mp4',
      duration: 10,
      width: 640,
      height: 360,
      url: 'blob:m1',
    })
    const video = createTrack('video', 1, {
      id: 'v1',
      clips: [createClip({ id: 'c1', mediaId: 'm1', start: 0, duration: 2 })],
    })
    const audio = createTrack('audio', 1, { id: 'a1', clips: [] })
    doc.project.tracks = [video, audio]
    doc.media = [media]
    return { doc, media, video, audio }
  }

  it('rejects malformed media assets and unknown relink targets', () => {
    const { doc, media } = base()
    expect(() =>
      applyCommand(doc, { type: 'addMediaAsset', asset: { ...media, id: '  ' } }),
    ).toThrow(/non-empty string/)
    expect(() =>
      applyCommand(doc, {
        type: 'addMediaAsset',
        asset: { ...media, id: 'm2', duration: Number.NaN },
      }),
    ).toThrow(/finite non-negative/)
    expect(() => applyCommand(doc, { type: 'removeMediaAsset', mediaId: 'gone' })).toThrow(
      'Unknown media asset',
    )
    expect(() =>
      applyCommand(doc, { type: 'relinkMedia', mediaId: 'gone', patch: { url: 'blob:x' } }),
    ).toThrow('Unknown media asset')
    expect(() =>
      applyCommand(doc, { type: 'relinkMedia', mediaId: 'm1', patch: { contentHash: 'bad' } }),
    ).toThrow('Invalid relink patch')
    class Patch {}
    expect(() =>
      applyCommand(doc, {
        type: 'relinkMedia',
        mediaId: 'm1',
        patch: new Patch() as never,
      }),
    ).toThrow('Invalid relink patch')
  })

  it('refuses a sequence id that collides with the project id', () => {
    const { doc } = base()
    const sequence = {
      id: doc.project.id,
      name: 'S',
      tracks: [],
    } as unknown as Sequence
    expect(() => applyCommand(doc, { type: 'addSequence', sequence })).toThrow(/collides/)
  })

  it('guards compound creation and expands a linked group once', () => {
    const { doc, video, audio } = base()
    expect(() =>
      applyCommand(doc, { type: 'createCompoundClip', clipIds: [], trackId: 'v1' }),
    ).toThrow('Select at least one clip')
    expect(() =>
      applyCommand(doc, { type: 'createCompoundClip', clipIds: ['c1'], trackId: 'gone' }),
    ).toThrow('Unknown track')
    expect(() =>
      applyCommand(doc, { type: 'createCompoundClip', clipIds: ['c1'], trackId: 'a1' }),
    ).toThrow('Compound clips live on video tracks')

    video.clips[0]!.linkId = 'pair'
    const twin = createClip({
      id: 'c2',
      mediaId: 'm1',
      start: 0,
      duration: 2,
      linkId: 'pair',
      audioOnly: true,
    })
    audio.clips.push(twin)
    const next = applyCommand(doc, { type: 'createCompoundClip', clipIds: ['c1'], trackId: 'v1' })
    const compound = next.project.sequences![0]!
    expect(compound.tracks.flatMap((t) => t.clips)).toHaveLength(2)
  })

  it('rejects a compound selection that spans two sequences', () => {
    const { doc } = base()
    const seqClip = createClip({ id: 'seq_clip', mediaId: 'm1', start: 0, duration: 2 })
    doc.project.sequences = [
      {
        id: 'seq1',
        name: 'S',
        tracks: [{ id: 'sv1', kind: 'video', name: 'V', clips: [seqClip] }],
      } as never,
    ]
    expect(() =>
      applyCommand(doc, {
        type: 'createCompoundClip',
        clipIds: ['c1', 'seq_clip'],
        trackId: 'v1',
      }),
    ).toThrow('Cannot combine clips across sequences')
  })

  it('rebases matte references that move into the compound', () => {
    const { doc, media } = base()
    const top = createTrack('video', 1, {
      id: 'v2',
      clips: [createClip({ id: 'matte', mediaId: 'm1', start: 0, duration: 2 })],
    })
    doc.project.tracks.unshift(top)
    doc.project.tracks[1]!.clips[0]!.effects = [{ id: 'fx1', type: 'trackMatte', trackId: 'v2' }]
    const next = applyCommand(doc, {
      type: 'createCompoundClip',
      clipIds: ['c1', 'matte'],
      trackId: 'v2',
    })
    const clips = next.project.sequences![0]!.tracks.flatMap((t) => t.clips)
    const effect = clips.find((c) => c.id === 'c1')!.effects![0]!
    expect(effect.type).toBe('trackMatte')
    if (effect.type === 'trackMatte') {
      expect(effect.trackId).not.toBe('v2')
      expect(next.project.sequences![0]!.tracks.some((t) => t.id === effect.trackId)).toBe(true)
    }
    void media
  })

  it('guards track edits and strips mattes when a lane is removed', () => {
    const { doc } = base()
    expect(() =>
      applyCommand(doc, { type: 'addTrack', kind: 'video', sequenceId: 'gone' }),
    ).toThrow('Unknown sequence')
    expect(() => applyCommand(doc, { type: 'removeTrack', trackId: 'gone' })).toThrow(
      'Unknown track',
    )
    const renamed = applyCommand(doc, { type: 'renameTrack', trackId: 'v1', name: '   ' })
    expect(renamed.project.tracks[0]!.name).toBe(doc.project.tracks[0]!.name)

    const top = createTrack('video', 1, {
      id: 'v2',
      clips: [createClip({ id: 'matte', mediaId: 'm1', start: 0, duration: 2 })],
    })
    doc.project.tracks.unshift(top)
    doc.project.tracks[1]!.clips[0]!.effects = [{ id: 'fx1', type: 'trackMatte', trackId: 'v2' }]
    const next = applyCommand(doc, { type: 'removeTrack', trackId: 'v2' })
    expect(next.project.tracks.find((t) => t.id === 'v1')!.clips[0]!.effects).toBeUndefined()
  })

  it('validates and applies the full track group lifecycle', () => {
    const { doc } = base()
    doc.project.tracks.push(createTrack('video', 1, { id: 'v2' }))
    expect(() =>
      applyCommand(doc, {
        type: 'createTrackGroup',
        name: 'G',
        trackIds: ['v1', 'v2'],
        groupId: 'bad id',
      }),
    ).toThrow('Invalid group id')
    const grouped = applyCommand(doc, {
      type: 'createTrackGroup',
      name: 'G',
      trackIds: ['v1', 'v2'],
      groupId: 'g1',
    })
    expect(() =>
      applyCommand(grouped, {
        type: 'createTrackGroup',
        name: 'H',
        trackIds: ['v1', 'v2'],
        groupId: 'g1',
      }),
    ).toThrow(/already exists/)
    expect(() =>
      applyCommand(doc, { type: 'createTrackGroup', name: '  ', trackIds: ['v1', 'v2'] }),
    ).toThrow('Group name is invalid')
    expect(() =>
      applyCommand(grouped, { type: 'createTrackGroup', name: 'g', trackIds: ['v1', 'v2'] }),
    ).toThrow(/already exists/)
    expect(() =>
      applyCommand(grouped, { type: 'addTrackToGroup', groupId: 'g1', trackId: 'gone' }),
    ).toThrow('Unknown track')
    expect(() => applyCommand(grouped, { type: 'removeTrackFromGroup', trackId: 'gone' })).toThrow(
      'Unknown track',
    )
    expect(
      applyCommand(grouped, { type: 'removeTrackFromGroup', trackId: 'a1' }).project.trackGroups,
    ).toEqual(grouped.project.trackGroups)
    expect(() =>
      applyCommand(grouped, {
        type: 'setTrackGroupFlag',
        groupId: 'g1',
        flag: 'hidden',
        value: 1 as never,
      }),
    ).toThrow(/boolean/)
    expect(() =>
      applyCommand(grouped, {
        type: 'setTrackGroupFlag',
        groupId: 'gone',
        flag: 'hidden',
        value: true,
      }),
    ).toThrow('Unknown group')
    const hidden = applyCommand(grouped, {
      type: 'setTrackGroupFlag',
      groupId: 'g1',
      flag: 'hidden',
      value: false,
    })
    expect(hidden.project.tracks[0]!.visible).toBeUndefined()
    expect(() =>
      applyCommand(grouped, {
        type: 'setTrackGroupFlag',
        groupId: 'g1',
        flag: 'solo',
        value: true,
      }),
    ).toThrow(/audio tracks only/)
    const audioBase = structuredClone(grouped)
    audioBase.project.tracks.push(createTrack('audio', 1, { id: 'a2' }))
    const audioGroup = applyCommand(audioBase, {
      type: 'createTrackGroup',
      name: 'Audio',
      trackIds: ['a1', 'a2'],
      groupId: 'ag',
    })
    const soloed = applyCommand(audioGroup, {
      type: 'setTrackGroupFlag',
      groupId: 'ag',
      flag: 'solo',
      value: true,
    })
    expect(soloed.project.tracks.find((t) => t.id === 'a1')!.solo).toBe(true)
    const ungrouped = applyCommand(grouped, { type: 'removeTrackGroup', groupId: 'g1' })
    expect(ungrouped.project.trackGroups).toBeUndefined()
    expect(ungrouped.project.tracks[0]!.groupId).toBeUndefined()

    const many = base().doc
    many.project.trackGroups = Array.from({ length: TRACK_GROUPS_MAX }, (_, index) => ({
      id: `g${index}`,
      name: `Group ${index}`,
    }))
    many.project.tracks.push(createTrack('video', 1, { id: 'v2' }))
    expect(() =>
      applyCommand(many, { type: 'createTrackGroup', name: 'Overflow', trackIds: ['v1', 'v2'] }),
    ).toThrow(/at most/)
  })

  it('guards template placement and invalid ranges', () => {
    const { doc } = base()
    const template = createBuiltinTemplates()[0]!
    expect(() => applyCommand(doc, { type: 'applyTemplate', template, start: Number.NaN })).toThrow(
      /position/,
    )
    expect(() =>
      applyCommand(doc, { type: 'applyTemplate', template, start: 0, sequenceId: 'gone' }),
    ).toThrow('Unknown sequence')
    expect(() =>
      applyCommand(doc, { type: 'applyTemplate', template, start: 0, trackId: 'gone' }),
    ).toThrow('Unknown template destination track')
    const badDuration = structuredClone(template)
    badDuration.sequence.tracks[0]!.clips[0]!.duration = 0
    expect(() =>
      applyCommand(doc, { type: 'applyTemplate', template: badDuration, start: 0 }),
    ).toThrow(/duration/)
  })

  it('guards trim, split, unlink, and link boundaries', () => {
    const { doc } = base()
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId: 'c1',
        start: 0,
        inPoint: 0,
        duration: 20,
        edge: 'tail',
      }),
    ).toThrow(/end of the source/)
    expect(() => applyCommand(doc, { type: 'linkClips', clipIds: ['c1'] })).toThrow(
      'Linking needs at least two clips',
    )

    const { doc: pairDoc, video, audio } = base()
    video.clips[0]!.linkId = 'pair'
    audio.clips.push(createClip({ id: 'c2', mediaId: 'm1', start: 0, duration: 2, linkId: 'pair' }))
    const unlinked = applyCommand(pairDoc, { type: 'unlinkClip', clipId: 'c1' })
    expect(unlinked.project.tracks.flatMap((t) => t.clips).every((c) => !c.linkId)).toBe(true)
  })

  it('guards keyframes, reverse, EQ, text style, presets, fonts, and brand kit', () => {
    const { doc } = base()
    expect(() =>
      applyCommand(doc, {
        type: 'setClipKeyframes',
        clipId: 'c1',
        property: 'bogus' as never,
        keyframes: [],
      }),
    ).toThrow(/Unknown animatable property/)
    const keyed = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId: 'c1',
      property: 'opacity',
      keyframes: [{ time: 0, value: 0.5 }],
    })
    const cleared = applyCommand(keyed, {
      type: 'setClipKeyframes',
      clipId: 'c1',
      property: 'opacity',
      keyframes: [],
    })
    expect(cleared.project.tracks[0]!.clips[0]!.keyframes).toBeUndefined()

    const textTrack = createTrack('text', 1, { id: 't1' })
    const textClip = createTextClip({ id: 'tc', text: 'Hi', start: 0, duration: 2 })
    textTrack.clips = [textClip]
    doc.project.tracks.push(textTrack)
    expect(() =>
      applyCommand(doc, { type: 'setClipReverse', clipId: 'tc', reverse: true }),
    ).toThrow('Text clips cannot reverse')
    expect(() => applyCommand(doc, { type: 'setTextStyle', clipId: 'c1', style: {} })).toThrow(
      'Not a text clip',
    )
    const styled = applyCommand(doc, {
      type: 'setTextStyle',
      clipId: 'tc',
      style: undefined as never,
    })
    const styledClip = styled.project.tracks
      .find((track) => track.id === 't1')!
      .clips.find((clip) => clip.id === 'tc')!
    expect(styledClip.style).toEqual(textClip.style)

    const noEq = applyCommand(doc, { type: 'setClipEq', clipId: 'c1', eq: null })
    expect(noEq.project.tracks[0]!.clips[0]!.eq).toBeUndefined()

    const renamed = applyCommand(doc, { type: 'setProjectSettings', patch: { name: '   ' } })
    expect(renamed.project.name).toBe(doc.project.name)

    const withPreset = applyCommand(doc, {
      type: 'saveTextPreset',
      preset: {
        id: 'p1',
        name: 'P',
        style: createDefaultTextStyle(),
      },
    })
    expect(withPreset.project.textPresets).toHaveLength(1)
    expect(() =>
      applyCommand(withPreset, {
        type: 'renameTextPreset',
        presetId: 'p1',
        name: 'x'.repeat(61),
      }),
    ).toThrow(/too long/)

    expect(() => applyCommand(doc, { type: 'removeProjectFont', fontId: 'gone' })).toThrow(
      'Unknown font',
    )
    expect(() =>
      applyCommand(doc, { type: 'renameProjectFont', fontId: 'gone', name: 'A' }),
    ).toThrow('Unknown font')
    expect(() =>
      applyCommand(doc, { type: 'renameProjectFont', fontId: 'gone', name: '  ' }),
    ).toThrow('Font name cannot be empty')
    expect(() => applyCommand(doc, { type: 'removeBrandColor', colorId: 'gone' })).toThrow(
      /Unknown brand color/,
    )
    expect(() => applyCommand(doc, { type: 'removeBrandFont', family: 'Arial' })).toThrow(
      'This project has no brand kit',
    )
    expect(() => applyCommand(doc, { type: 'removeBrandFont', family: 7 as never })).toThrow(
      'Unknown brand font',
    )
  })

  it('guards effects and resets each effect family', () => {
    const { doc } = base()
    const clip = doc.project.tracks[0]!.clips[0]!
    clip.effects = [
      { id: 'fx_crop', type: 'crop', left: 0.2, right: 0, top: 0, bottom: 0, feather: 0 },
      {
        id: 'fx_chroma',
        type: 'chromaKey',
        key: '#ff0000',
        similarity: 0.5,
        blend: 0.5,
        clipBlack: 0,
        clipWhite: 1,
        despill: 0,
      },
      { id: 'fx_blur', type: 'motionBlur', shutter: 90 },
    ]
    expect(() =>
      applyCommand(doc, { type: 'removeEffect', clipId: 'c1', effectId: 'gone' }),
    ).toThrow('Unknown effect')
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectEnabled',
        clipId: 'c1',
        effectId: 'gone',
        enabled: true,
      }),
    ).toThrow('Unknown effect')
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectEnabled',
        clipId: 'c1',
        effectId: 'fx_crop',
        enabled: 1 as never,
      }),
    ).toThrow(/boolean/)
    expect(() =>
      applyCommand(doc, { type: 'resetEffect', clipId: 'c1', effectId: 'gone' }),
    ).toThrow('Unknown effect')
    expect(() =>
      applyCommand(doc, { type: 'setEffectParams', clipId: 'c1', effectId: 'gone', params: {} }),
    ).toThrow('Unknown effect')
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectKeyframes',
        clipId: 'c1',
        effectId: 'gone',
        property: 'left',
        keyframes: [],
      }),
    ).toThrow('Unknown effect')
    const resetCrop = applyCommand(doc, { type: 'resetEffect', clipId: 'c1', effectId: 'fx_crop' })
    const cropEntry = resetCrop.project.tracks[0]!.clips[0]!.effects![0]!
    expect(cropEntry).toMatchObject({ id: 'fx_crop', type: 'crop' })
    expect(cropEntry.type === 'crop' ? cropEntry.left : undefined).toBeUndefined()
    const resetChroma = applyCommand(doc, {
      type: 'resetEffect',
      clipId: 'c1',
      effectId: 'fx_chroma',
    })
    const chromaEntry = resetChroma.project.tracks[0]!.clips[0]!.effects![1]!
    expect(chromaEntry).toMatchObject({ id: 'fx_chroma', type: 'chromaKey', key: '#00ff00' })
    expect(chromaEntry.type === 'chromaKey' ? chromaEntry.similarity : undefined).toBeUndefined()
    const resetBlur = applyCommand(doc, { type: 'resetEffect', clipId: 'c1', effectId: 'fx_blur' })
    const blurEntry = resetBlur.project.tracks[0]!.clips[0]!.effects![2]!
    expect(blurEntry).toMatchObject({ id: 'fx_blur', type: 'motionBlur' })
    expect(blurEntry.type === 'motionBlur' ? blurEntry.shutter : undefined).toBeUndefined()
    const removed = applyCommand(doc, { type: 'removeEffect', clipId: 'c1', effectId: 'fx_crop' })
    expect(removed.project.tracks[0]!.clips[0]!.effects).toHaveLength(2)
    const cleared = applyCommand(removed, {
      type: 'removeEffect',
      clipId: 'c1',
      effectId: 'fx_chroma',
    })
    const twice = applyCommand(cleared, { type: 'removeEffect', clipId: 'c1', effectId: 'fx_blur' })
    expect(twice.project.tracks[0]!.clips[0]!.effects).toBeUndefined()
  })

  it('guards matte params, blend modes, markers, and track visibility', () => {
    const { doc } = base()
    doc.project.tracks.unshift(
      createTrack('video', 1, {
        id: 'v2',
        clips: [createClip({ id: 'matte', mediaId: 'm1', start: 0, duration: 2 })],
      }),
    )
    const clip = doc.project.tracks[1]!.clips[0]!
    clip.effects = [{ id: 'fx_matte', type: 'trackMatte', trackId: 'v2' }]
    const badId = {
      type: 'setEffectParams',
      clipId: 'c1',
      effectId: 'fx_matte',
      params: { trackId: '' },
    } as const
    expect(() => applyCommand(doc, badId)).toThrow('Matte source must be a track id')
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectParams',
        clipId: 'c1',
        effectId: 'fx_matte',
        params: { trackId: 'gone' },
      }),
    ).toThrow(/track above/)
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectParams',
        clipId: 'c1',
        effectId: 'fx_matte',
        params: { mode: 'bogus' },
      }),
    ).toThrow(/Unknown matte mode/)
    const matte = applyCommand(doc, {
      type: 'setEffectParams',
      clipId: 'c1',
      effectId: 'fx_matte',
      params: { reverse: true },
    })
    expect(
      matte.project.tracks[1]!.clips[0]!.effects?.find((entry) => entry.id === 'fx_matte'),
    ).toMatchObject({ reverse: true })

    expect(
      applyCommand(doc, { type: 'setClipBlendMode', clipId: 'c1', blendMode: 'normal' }).project
        .tracks[1]!.clips[0]!.blendMode,
    ).toBeUndefined()
    expect(() =>
      applyCommand(doc, { type: 'setClipBlendMode', clipId: 'c1', blendMode: 'bogus' as never }),
    ).toThrow(/Unknown blend mode/)
    expect(() =>
      applyCommand(doc, { type: 'setTrackVisible', trackId: 'v1', visible: 1 as never }),
    ).toThrow(/boolean/)

    doc.project.markers = [{ id: 'm1', time: 0 }]
    expect(() =>
      applyCommand(doc, { type: 'addSequenceMarker', marker: { id: 'm1', time: 1 } }),
    ).toThrow(/already exists/)
    expect(() => applyCommand(doc, { type: 'deleteSequenceMarker', markerId: 'gone' })).toThrow(
      'Unknown marker',
    )
    expect(() =>
      applyCommand(doc, { type: 'moveClipMarker', clipId: 'c1', markerId: 'gone', time: 1 }),
    ).toThrow('Unknown marker')

    const withMarker = applyCommand(doc, {
      type: 'addClipMarker',
      clipId: 'c1',
      marker: { id: 'cm', time: 0.5 },
    })
    const removedMarker = applyCommand(withMarker, {
      type: 'deleteClipMarker',
      clipId: 'c1',
      markerId: 'cm',
    })
    expect(removedMarker.project.tracks[1]!.clips[0]!.markers).toBeUndefined()
  })

  it('adds a track with a generated id and convention prefix', () => {
    const { doc } = base()
    const before = new Set(doc.project.tracks.map((track) => track.id))
    const next = applyCommand(doc, { type: 'addTrack', kind: 'audio' })
    const addedTracks = next.project.tracks.filter((track) => !before.has(track.id))
    expect(addedTracks).toHaveLength(1)
    const added = addedTracks[0]!
    expect(added.id.length).toBeGreaterThan(0)
    expect(before.has(added.id)).toBe(false)
    expect(added.kind).toBe('audio')
    expect(added.name).toMatch(/^A\d+$/)
  })
})

describe('command branch matrix two (0.29.0)', () => {
  function base() {
    const doc = createDoc()
    const media = createMediaAsset({
      id: 'm1',
      kind: 'video',
      name: 'clip.mp4',
      duration: 10,
      url: 'blob:m1',
    })
    const video = createTrack('video', 1, {
      id: 'v1',
      clips: [createClip({ id: 'c1', mediaId: 'm1', start: 0, duration: 2 })],
    })
    doc.project.tracks = [video]
    doc.media = [media]
    return { doc, media, video }
  }

  it('applies pan, compressor, and denoise', () => {
    const { doc } = base()
    expect(
      applyCommand(doc, { type: 'setClipPan', clipId: 'c1', pan: 0.5 }).project.tracks[0]!.clips[0]!
        .pan,
    ).toBe(0.5)
    expect(
      applyCommand(doc, { type: 'setClipCompressor', clipId: 'c1', enabled: true }).project
        .tracks[0]!.clips[0]!.compressor,
    ).toBe(true)
    expect(
      applyCommand(doc, { type: 'setClipDenoise', clipId: 'c1', enabled: true }).project.tracks[0]!
        .clips[0]!.denoise,
    ).toBe(true)
  })

  it('removes a track inside its owning sequence', () => {
    const doc = createDoc()
    doc.project.sequences = [
      {
        id: 'seq1',
        name: 'S',
        tracks: [
          { id: 'sv1', kind: 'video', name: 'V', clips: [] },
          { id: 'sv2', kind: 'video', name: 'V2', clips: [] },
        ],
      },
    ] as never
    const next = applyCommand(doc, { type: 'removeTrack', trackId: 'sv1' })
    expect(next.project.sequences![0]!.tracks.map((t) => t.id)).toEqual(['sv2'])
  })

  it('refuses a template destination that is not a video track', () => {
    const { doc } = base()
    doc.project.tracks.push(createTrack('text', 1, { id: 't1' }))
    expect(() =>
      applyCommand(doc, {
        type: 'applyTemplate',
        template: createBuiltinTemplates()[0]!,
        start: 0,
        trackId: 't1',
      }),
    ).toThrow(/video track/)
  })

  it('refuses moving a clip to an unknown track', () => {
    const { doc } = base()
    expect(() =>
      applyCommand(doc, { type: 'moveClip', clipId: 'c1', trackId: 'gone', start: 0 }),
    ).toThrow('Unknown track')
  })

  it('splits a clip with effect curves and keeps the right link group fresh', () => {
    const { doc, video } = base()
    video.clips[0]!.linkId = 'pair'
    video.clips[0]!.effects = [
      {
        id: 'fx1',
        type: 'crop',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        feather: 0,
        keyframes: {
          left: [
            { time: 0, value: 0 },
            { time: 2, value: 0.2 },
          ],
        },
      },
    ]
    const next = applyCommand(doc, {
      type: 'splitClip',
      clipId: 'c1',
      atTime: 1,
      rightId: 'right1',
      rightLinkId: 'rightPair',
    })
    const right = next.project.tracks[0]!.clips.find((c) => c.id === 'right1')!
    expect(right.linkId).toBe('rightPair')
    expect(right.effects?.[0]?.keyframes).toBeDefined()
  })

  it('clears a keyframe default when linear is chosen', () => {
    const { doc } = base()
    const eased = applyCommand(doc, {
      type: 'setKeyframeDefault',
      property: 'opacity',
      interpolation: 'easeIn',
    })
    expect(eased.project.keyframeDefaults).toEqual({ opacity: 'easeIn' })
    const linear = applyCommand(eased, {
      type: 'setKeyframeDefault',
      property: 'opacity',
      interpolation: 'linear',
    })
    expect(linear.project.keyframeDefaults).toBeUndefined()
  })

  it('adds and removes the last project font', () => {
    const { doc } = base()
    const font = {
      id: 'font_x',
      name: 'X',
      family: fontFamilyForId('font_x'),
      contentHash: 'a'.repeat(64),
    }
    const added = applyCommand(doc, { type: 'addProjectFont', font })
    expect(added.project.fonts).toHaveLength(1)
    const removed = applyCommand(added, { type: 'removeProjectFont', fontId: 'font_x' })
    expect(removed.project.fonts).toBeUndefined()
  })

  it('caps brand font families and removes an unknown one from an existing kit', () => {
    const { doc } = base()
    doc.project.brandKit = {
      colors: [],
      fontFamilies: Array.from({ length: BRAND_FONT_FAMILIES_MAX }, (_, i) => `F${i}`),
    }
    expect(() => applyCommand(doc, { type: 'addBrandFont', family: 'Overflow' })).toThrow(/at most/)
    expect(() => applyCommand(doc, { type: 'removeBrandFont', family: 'Missing' })).toThrow(
      /Unknown brand font/,
    )
  })

  it('clears effect curves, sets crop zoom, and rejects a duplicated preset name', () => {
    const { doc } = base()
    const clip = doc.project.tracks[0]!.clips[0]!
    clip.effects = [
      {
        id: 'fx1',
        type: 'crop',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        feather: 0,
        keyframes: { left: [{ time: 0, value: 0.2 }] },
      },
    ]
    const cleared = applyCommand(doc, {
      type: 'setEffectKeyframes',
      clipId: 'c1',
      effectId: 'fx1',
      property: 'left',
      keyframes: [],
    })
    expect(cleared.project.tracks[0]!.clips[0]!.effects![0]!.keyframes).toBeUndefined()
    const zoomed = applyCommand(doc, {
      type: 'setEffectParams',
      clipId: 'c1',
      effectId: 'fx1',
      params: { zoom: true },
    })
    expect(zoomed.project.tracks[0]!.clips[0]!.effects![0]).toMatchObject({ zoom: true })

    const withPreset = applyCommand(doc, {
      type: 'saveTextPreset',
      preset: { id: 'p1', name: 'Same', style: createDefaultTextStyle() },
    })
    expect(() =>
      applyCommand(withPreset, {
        type: 'saveTextPreset',
        preset: { id: 'p2', name: 'Same', style: createDefaultTextStyle() },
      }),
    ).toThrow(/already/)
  })

  it('normalizes a hostile clip in-point and names a text track with T', () => {
    const { doc } = base()
    const next = applyCommand(doc, {
      type: 'addClip',
      trackId: 'v1',
      clip: createClip({ id: 'c2', mediaId: 'm1', start: 3, duration: 1, inPoint: Number.NaN }),
    })
    expect(next.project.tracks[0]!.clips.find((c) => c.id === 'c2')!.inPoint).toBe(0)
    const added = applyCommand(doc, { type: 'addTrack', kind: 'text' })
    const textTrack = added.project.tracks.find((t) => t.kind === 'text')!
    expect(textTrack.name).toMatch(/^T\d+$/)
  })
})

describe('command coverage gaps', () => {
  function gapDoc() {
    const doc = createDoc()
    const media = createMediaAsset({
      id: 'm1',
      kind: 'video',
      name: 'clip.mp4',
      duration: 10,
      width: 640,
      height: 360,
      url: 'blob:m1',
    })
    const v1 = createTrack('video', 1, {
      id: 'v1',
      clips: [createClip({ id: 'c1', mediaId: 'm1', start: 0, duration: 2 })],
    })
    const a1 = createTrack('audio', 1, { id: 'a1', clips: [] })
    const t1 = createTrack('text', 1, {
      id: 't1',
      clips: [createTextClip({ id: 'tc', text: 'Hi', start: 0, duration: 2 })],
    })
    doc.project.tracks = [v1, a1, t1]
    doc.media = [media]
    return { doc, media, v1, a1, t1 }
  }

  it('dedupes a media lane seen at the root and in a sequence', () => {
    const { doc, media } = gapDoc()
    const dup = createTrack('video', 1, {
      id: 'same',
      clips: [createClip({ id: 'dup', mediaId: 'm1', start: 0, duration: 2 })],
    })
    doc.project.tracks = [dup]
    doc.project.sequences = [{ id: 'seq', name: 'S', tracks: [structuredClone(dup)] }]
    const next = applyCommand(doc, { type: 'removeMediaAsset', mediaId: media.id })
    expect(next.media).toHaveLength(0)
  })

  it('refuses a compound destination in another sequence', () => {
    const { doc } = gapDoc()
    doc.project.sequences = [
      { id: 'seq', name: 'S', tracks: [createTrack('video', 1, { id: 'sv' })] },
    ]
    expect(() =>
      applyCommand(doc, {
        type: 'createCompoundClip',
        clipIds: ['c1'],
        trackId: 'sv',
      }),
    ).toThrow('Destination track is in another sequence')
  })

  it('keeps non-matte effects and drops a matte without a source in a compound', () => {
    const { doc } = gapDoc()
    doc.project.tracks[0]!.clips[0]!.effects = [
      { id: 'crop', type: 'crop', left: 0.1, right: 0, top: 0, bottom: 0, feather: 0 },
      { id: 'matte', type: 'trackMatte' },
    ]
    const next = applyCommand(doc, {
      type: 'createCompoundClip',
      clipIds: ['c1'],
      trackId: 'v1',
    })
    const copied = next.project.sequences![0]!.tracks[0]!.clips[0]!
    expect(copied.effects).toHaveLength(1)
    expect(copied.effects![0]!.type).toBe('crop')
  })

  it('keeps a non-matte effect when removing a lane strips its matte', () => {
    const { doc } = gapDoc()
    doc.project.tracks.unshift(
      createTrack('video', 1, { id: 'v2', clips: [createClip({ id: 'top', mediaId: 'm1' })] }),
    )
    doc.project.tracks.find((track) => track.id === 'v1')!.clips[0]!.effects = [
      { id: 'crop', type: 'crop', left: 0.1, right: 0, top: 0, bottom: 0, feather: 0 },
      { id: 'matte', type: 'trackMatte', trackId: 'v2' },
    ]
    const next = applyCommand(doc, { type: 'removeTrack', trackId: 'v2' })
    const effects = next.project.tracks.find((track) => track.id === 'v1')!.clips[0]!.effects!
    expect(effects).toHaveLength(1)
    expect(effects[0]!.type).toBe('crop')
  })

  it('refuses a blank group name and a cross-sequence member', () => {
    const { doc } = gapDoc()
    doc.project.sequences = [
      { id: 'seq', name: 'S', tracks: [createTrack('video', 1, { id: 'sv' })] },
    ]
    doc.project.tracks[0]!.groupId = 'g1'
    doc.project.trackGroups = [{ id: 'g1', name: 'G' }]
    expect(() =>
      applyCommand(doc, { type: 'renameTrackGroup', groupId: 'g1', name: '   ' }),
    ).toThrow('Group name is invalid')
    expect(() =>
      applyCommand(doc, { type: 'addTrackToGroup', groupId: 'g1', trackId: 'sv' }),
    ).toThrow('A group cannot span sequences')
  })

  it('removes group membership from root and sequence lanes', () => {
    const { doc } = gapDoc()
    const seqTrack = createTrack('video', 1, { id: 'sv' })
    seqTrack.groupId = 'g1'
    doc.project.sequences = [{ id: 'seq', name: 'S', tracks: [seqTrack] }]
    doc.project.tracks[0]!.groupId = 'g1'
    doc.project.trackGroups = [{ id: 'g1', name: 'G' }]
    const next = applyCommand(doc, { type: 'removeTrackGroup', groupId: 'g1' })
    expect(next.project.sequences![0]!.tracks[0]!.groupId).toBeUndefined()
    expect(next.project.tracks[0]!.groupId).toBeUndefined()
  })

  it('clears a solo flag through a group', () => {
    const { doc } = gapDoc()
    doc.project.tracks = [
      createTrack('audio', 1, { id: 'a1' }),
      createTrack('audio', 1, { id: 'a2' }),
    ]
    const grouped = applyCommand(doc, {
      type: 'createTrackGroup',
      name: 'Audio',
      trackIds: ['a1', 'a2'],
      groupId: 'g1',
    })
    const soloed = applyCommand(grouped, {
      type: 'setTrackGroupFlag',
      groupId: 'g1',
      flag: 'solo',
      value: true,
    })
    const cleared = applyCommand(soloed, {
      type: 'setTrackGroupFlag',
      groupId: 'g1',
      flag: 'solo',
      value: false,
    })
    expect(cleared.project.tracks.every((track) => track.solo === undefined)).toBe(true)
  })

  it('installs a template into an explicit compound sequence', () => {
    const { doc } = gapDoc()
    const seqTrack = createTrack('video', 1, { id: 'sv' })
    doc.project.sequences = [{ id: 'seq', name: 'S', tracks: [seqTrack] }]
    const template = createBuiltinTemplates()[0]!
    const next = applyCommand(doc, {
      type: 'applyTemplate',
      template,
      start: 0,
      sequenceId: 'seq',
    })
    expect(next.project.sequences![0]!.tracks[0]!.clips).toHaveLength(1)
  })

  it('keeps valid mattes and drops non-matte effects only when needed on move', () => {
    const { doc } = gapDoc()
    const v2 = createTrack('video', 1, {
      id: 'v2',
      clips: [createClip({ id: 'top', mediaId: 'm1' })],
    })
    const v3 = createTrack('video', 1, { id: 'v3' })
    doc.project.tracks = [v2, v3, doc.project.tracks[0]!]
    doc.project.tracks[2]!.clips[0]!.effects = [
      { id: 'crop', type: 'crop', left: 0.1, right: 0, top: 0, bottom: 0, feather: 0 },
      { id: 'matte', type: 'trackMatte', trackId: 'v2' },
    ]
    const next = applyCommand(doc, { type: 'moveClip', clipId: 'c1', trackId: 'v3', start: 0 })
    expect(next.project.tracks[1]!.clips[0]!.effects).toHaveLength(2)
  })

  it('splits an effect without keyframes by copying it to both halves', () => {
    const { doc } = gapDoc()
    doc.project.tracks[0]!.clips[0]!.effects = [
      { id: 'crop', type: 'crop', left: 0.1, right: 0, top: 0, bottom: 0, feather: 0 },
    ]
    const next = applyCommand(doc, { type: 'splitClip', clipId: 'c1', atTime: 1 })
    const clips = next.project.tracks[0]!.clips
    expect(clips).toHaveLength(2)
    expect(clips.every((clip) => clip.effects?.[0]?.id === 'crop')).toBe(true)
  })

  it('gives a split linked right half a fresh link id', () => {
    const { doc } = gapDoc()
    doc.project.tracks[0]!.clips[0]!.linkId = 'pair'
    const next = applyCommand(doc, { type: 'splitClip', clipId: 'c1', atTime: 1 })
    const right = next.project.tracks[0]!.clips.find((c) => c.id !== 'c1')!
    expect(right.linkId).toBeDefined()
    expect(right.linkId).not.toBe('pair')
  })

  it('unlinks only the group members and leaves unrelated clips alone', () => {
    const { doc } = gapDoc()
    doc.project.tracks[0]!.clips[0]!.linkId = 'pair'
    doc.project.tracks[1]!.clips.push(
      createClip({ id: 'a2', mediaId: 'm1', linkId: 'pair', audioOnly: true }),
    )
    doc.project.tracks[1]!.clips.push(createClip({ id: 'solo', mediaId: 'm1', audioOnly: true }))
    const next = applyCommand(doc, { type: 'unlinkClip', clipId: 'c1' })
    const clips = next.project.tracks.flatMap((track) => track.clips)
    expect(clips.find((c) => c.id === 'c1')!.linkId).toBeUndefined()
    expect(clips.find((c) => c.id === 'a2')!.linkId).toBeUndefined()
    expect(clips.find((c) => c.id === 'solo')!.linkId).toBeUndefined()
  })

  it('removes the last keyframe default entry', () => {
    const { doc } = gapDoc()
    const withDefault = applyCommand(doc, {
      type: 'setKeyframeDefault',
      property: 'opacity',
      interpolation: 'easeIn',
    })
    expect(withDefault.project.keyframeDefaults).toBeDefined()
    const cleared = applyCommand(withDefault, {
      type: 'setKeyframeDefault',
      property: 'opacity',
      interpolation: 'linear',
    })
    expect(cleared.project.keyframeDefaults).toBeUndefined()
  })

  it('removes the last project font and the last brand font and color', () => {
    const { doc } = gapDoc()
    const fontId = 'font_123e4567-e89b-12d3-a456-426614174000'
    const withFont = applyCommand(doc, {
      type: 'addProjectFont',
      font: {
        id: fontId,
        name: 'Inter',
        family: fontFamilyForId(fontId),
        contentHash: 'a'.repeat(64),
      },
    })
    const noFont = applyCommand(withFont, { type: 'removeProjectFont', fontId })
    expect(noFont.project.fonts).toBeUndefined()

    const withColor = applyCommand(doc, {
      type: 'addBrandColor',
      color: { id: 'c', name: 'Ink', value: '#112233' },
    })
    const withFamily = applyCommand(withColor, {
      type: 'addBrandFont',
      family: 'Inter',
    })
    expect(withFamily.project.brandKit!.fontFamilies).toEqual(['Inter'])
    const noFamily = applyCommand(withFamily, {
      type: 'removeBrandFont',
      family: 'Inter',
    })
    expect(noFamily.project.brandKit!.fontFamilies).toBeUndefined()
    expect(() =>
      applyCommand(doc, { type: 'renameBrandColor', colorId: 'gone', name: 'X' }),
    ).toThrow(/Unknown brand color/)
  })

  it('refuses a transition shorter than the minimum overlap', () => {
    const { doc } = gapDoc()
    doc.project.tracks[0]!.clips.push(
      createClip({ id: 'c2', mediaId: 'm1', start: 2, duration: TRANSITION_MIN / 2 }),
    )
    expect(() =>
      applyCommand(doc, { type: 'addTransition', clipId: 'c1', duration: TRANSITION_MIN }),
    ).toThrow(/Not enough room/)
  })

  it('covers effect params and marker cleanup paths', () => {
    const { doc } = gapDoc()
    const clip = doc.project.tracks[0]!.clips[0]!
    clip.effects = [
      { id: 'crop', type: 'crop', left: 0.1, right: 0, top: 0, bottom: 0, feather: 0 },
      { id: 'blur', type: 'motionBlur', shutter: 90 },
    ]
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectParams',
        clipId: 'c1',
        effectId: 'crop',
        params: { zoom: true },
      }),
    ).not.toThrow()
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectParams',
        clipId: 'c1',
        effectId: 'blur',
        params: { shutter: 180 },
      }),
    ).not.toThrow()
    expect(() =>
      applyCommand(doc, { type: 'removeEffect', clipId: 'c1', effectId: 'gone' }),
    ).toThrow('Unknown effect')

    const withCurve = applyCommand(doc, {
      type: 'setEffectKeyframes',
      clipId: 'c1',
      effectId: 'crop',
      property: 'left',
      keyframes: [{ time: 0, value: 0.2 }],
    })
    const cleared = applyCommand(withCurve, {
      type: 'setEffectKeyframes',
      clipId: 'c1',
      effectId: 'crop',
      property: 'left',
      keyframes: [],
    })
    expect(
      cleared.project.tracks[0]!.clips[0]!.effects![0]!.type === 'crop'
        ? cleared.project.tracks[0]!.clips[0]!.effects![0]!.keyframes
        : undefined,
    ).toBeUndefined()
  })

  it('covers clip marker duplicate, missing list, and last removal', () => {
    const { doc } = gapDoc()
    const marker = { id: 'mk', time: 0 }
    const added = applyCommand(doc, { type: 'addClipMarker', clipId: 'c1', marker })
    expect(added.project.tracks[0]!.clips[0]!.markers).toHaveLength(1)
    expect(() => applyCommand(added, { type: 'addClipMarker', clipId: 'c1', marker })).toThrow(
      /already exists/,
    )
    expect(() =>
      applyCommand(doc, { type: 'deleteClipMarker', clipId: 'c1', markerId: 'gone' }),
    ).toThrow('Unknown marker')
    const removed = applyCommand(added, {
      type: 'deleteClipMarker',
      clipId: 'c1',
      markerId: 'mk',
    })
    expect(removed.project.tracks[0]!.clips[0]!.markers).toBeUndefined()
  })

  it('covers matte params and missing sequence markers', () => {
    const { doc } = gapDoc()
    doc.project.tracks.unshift(
      createTrack('video', 1, { id: 'v2', clips: [createClip({ id: 'top', mediaId: 'm1' })] }),
    )
    const clip = doc.project.tracks[1]!.clips[0]!
    clip.effects = [{ id: 'matte', type: 'trackMatte', trackId: 'v2' }]
    expect(() =>
      applyCommand(doc, {
        type: 'setEffectParams',
        clipId: 'c1',
        effectId: 'matte',
        params: { trackId: 'v1' },
      }),
    ).toThrow(/track above/)
    const reversed = applyCommand(doc, {
      type: 'setEffectParams',
      clipId: 'c1',
      effectId: 'matte',
      params: { reverse: true },
    })
    expect(reversed.project.tracks[1]!.clips[0]!.effects![0]).toMatchObject({ reverse: true })
    delete doc.project.markers
    expect(() => applyCommand(doc, { type: 'deleteSequenceMarker', markerId: 'gone' })).toThrow(
      'Unknown marker',
    )
  })

  it('names a missing-media clip and samples a text track prefix', () => {
    const { doc } = gapDoc()
    const text = createTrack('text', 1, { id: 't2' })
    doc.project.tracks.push(text)
    expect(previewInsertTrackName(doc, 'text', { atIndex: 0 } as never)).toMatch(/^T\d+$/)
    expect(() =>
      applyCommand(doc, {
        type: 'addClip',
        trackId: 'a1',
        clip: createClip({ id: 'bad', mediaId: 'gone', start: 0, duration: 1 }),
      }),
    ).toThrow(/Clip cannot be placed/)
  })

  it('assigns a time-scale curve to a clip without keyframes', () => {
    const { doc } = gapDoc()
    const next = applyCommand(doc, { type: 'setClipSpeed', clipId: 'c1', speed: 2 })
    expect(next.project.tracks[0]!.clips[0]!.speed).toBe(2)
  })
})

describe('command coverage: remaining branch arms', () => {
  function coverageDoc() {
    const doc = createDoc()
    const clip = createClip({ id: 'c1', start: 0, duration: 2 })
    const v1 = createTrack('video', 1, { id: 'v1', clips: [clip] })
    const t1 = createTrack('text', 1, { id: 't1', clips: [] })
    doc.project.tracks = [v1, t1]
    return { doc, clip }
  }

  /** Nested compound chain: root -> seq1 -> ... -> seqN, plus an unused seq. */
  function depthDoc(depth = MAX_SEQUENCE_DEPTH) {
    const doc = createDoc()
    const sequences: Sequence[] = []
    for (let i = 1; i <= depth; i++) {
      const childId = i < depth ? `seq${i + 1}` : undefined
      sequences.push({
        id: `seq${i}`,
        name: `S${i}`,
        tracks: [
          createTrack('video', 1, {
            id: `sv${i}`,
            clips: childId
              ? [createClip({ id: `chain${i}`, sequenceId: childId, start: 0, duration: 1 })]
              : [],
          }),
        ],
      })
    }
    sequences.push({ id: 'nested', name: 'Nested', tracks: [] })
    doc.project.sequences = sequences
    doc.project.tracks = [
      createTrack('video', 1, {
        id: 'rootv',
        clips: [createClip({ id: 'rootchain', sequenceId: 'seq1', start: 0, duration: 1 })],
      }),
    ]
    return { doc, deepestTrackId: `sv${depth}` }
  }

  function rampDoc(
    assetDuration: number,
    inPoint: number,
    duration: number,
    keyframes: Keyframe[],
  ) {
    const doc = createDoc()
    doc.media = [
      createMediaAsset({
        id: 'm1',
        kind: 'video',
        name: 'ramp.mp4',
        duration: assetDuration,
        width: 640,
        height: 360,
        url: 'blob:m1',
      }),
    ]
    const clip = createClip({
      id: 'c1',
      mediaId: 'm1',
      start: 0,
      duration,
      inPoint,
      keyframes: { timeScale: keyframes },
    })
    doc.project.tracks = [createTrack('video', 1, { id: 'v1', clips: [clip] })]
    return { doc }
  }

  it('removes group membership from sequence lanes that do not match', () => {
    const doc = createDoc()
    doc.project.tracks = [
      createTrack('video', 1, { id: 'v1', groupId: 'g1' }),
      createTrack('video', 1, { id: 'v2' }),
    ]
    doc.project.sequences = [
      {
        id: 'seq',
        name: 'S',
        tracks: [
          createTrack('video', 1, { id: 'sv1', groupId: 'g1' }),
          createTrack('video', 1, { id: 'sv2' }),
        ],
      },
    ]
    doc.project.trackGroups = [{ id: 'g1', name: 'G' }]
    const next = applyCommand(doc, { type: 'removeTrackGroup', groupId: 'g1' })
    expect(next.project.sequences![0]!.tracks[0]!.groupId).toBeUndefined()
    expect(next.project.sequences![0]!.tracks[1]!.groupId).toBeUndefined()
    expect(next.project.trackGroups).toBeUndefined()
  })

  it('refuses a sequence marker update when the project carries no markers', () => {
    const { doc } = coverageDoc()
    expect(doc.project.markers).toBeUndefined()
    expect(() =>
      applyCommand(doc, { type: 'updateSequenceMarker', markerId: 'gone', patch: {} }),
    ).toThrow('Unknown marker')
  })

  it('deletes one clip marker without clearing the remaining one', () => {
    const { doc } = coverageDoc()
    const withOne = applyCommand(doc, {
      type: 'addClipMarker',
      clipId: 'c1',
      marker: { id: 'm1', time: 0 },
    })
    const withTwo = applyCommand(withOne, {
      type: 'addClipMarker',
      clipId: 'c1',
      marker: { id: 'm2', time: 1 },
    })
    const next = applyCommand(withTwo, { type: 'deleteClipMarker', clipId: 'c1', markerId: 'm1' })
    const markers = next.project.tracks[0]!.clips[0]!.markers
    expect(markers).toHaveLength(1)
    expect(markers![0]!.id).toBe('m2')
  })

  it('clears one clip curve while another property keeps the keyframe map', () => {
    const { doc } = coverageDoc()
    const withOpacity = applyCommand(doc, {
      type: 'setClipKeyframes',
      clipId: 'c1',
      property: 'opacity',
      keyframes: [{ time: 0, value: 0.5 }],
    })
    const withScale = applyCommand(withOpacity, {
      type: 'setClipKeyframes',
      clipId: 'c1',
      property: 'scale',
      keyframes: [{ time: 0, value: 1.2 }],
    })
    const next = applyCommand(withScale, {
      type: 'setClipKeyframes',
      clipId: 'c1',
      property: 'opacity',
      keyframes: [],
    })
    const keyframes = next.project.tracks[0]!.clips[0]!.keyframes
    expect(keyframes).toBeDefined()
    expect(keyframes!.opacity).toBeUndefined()
    expect(keyframes!.scale).toHaveLength(1)
  })

  it('keeps keyframe defaults absent when a linear default deletes nothing', () => {
    const { doc } = coverageDoc()
    const next = applyCommand(doc, {
      type: 'setKeyframeDefault',
      property: 'opacity',
      interpolation: 'linear',
    })
    expect(next.project.keyframeDefaults).toBeUndefined()
  })

  it('removes one of two project fonts without deleting the font list', () => {
    const { doc } = coverageDoc()
    const first = 'font_coverage_one'
    const second = 'font_coverage_two'
    const withFirst = applyCommand(doc, {
      type: 'addProjectFont',
      font: {
        id: first,
        name: 'One',
        family: fontFamilyForId(first),
        contentHash: 'a'.repeat(64),
      },
    })
    const withBoth = applyCommand(withFirst, {
      type: 'addProjectFont',
      font: {
        id: second,
        name: 'Two',
        family: fontFamilyForId(second),
        contentHash: 'b'.repeat(64),
      },
    })
    const next = applyCommand(withBoth, { type: 'removeProjectFont', fontId: first })
    expect(next.project.fonts).toHaveLength(1)
    expect(next.project.fonts![0]!.id).toBe(second)
  })

  it('removes one of two brand fonts without deleting the family list', () => {
    const { doc } = coverageDoc()
    const withInter = applyCommand(doc, { type: 'addBrandFont', family: 'Inter' })
    const withBoth = applyCommand(withInter, { type: 'addBrandFont', family: 'Georgia' })
    const next = applyCommand(withBoth, { type: 'removeBrandFont', family: 'Inter' })
    expect(next.project.brandKit).toBeDefined()
    expect(next.project.brandKit!.fontFamilies).toEqual(['Georgia'])
  })

  it('refuses removeEffect on a clip carrying no effects', () => {
    const { doc } = coverageDoc()
    expect(() =>
      applyCommand(doc, { type: 'removeEffect', clipId: 'c1', effectId: 'gone' }),
    ).toThrow('Unknown effect')
  })

  it('updates crop params when zoom is omitted', () => {
    const { doc } = coverageDoc()
    const withEffect = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'c1',
      effectType: 'crop',
      effectId: 'crop',
    })
    const next = applyCommand(withEffect, {
      type: 'setEffectParams',
      clipId: 'c1',
      effectId: 'crop',
      params: { left: 0.25 },
    })
    const entry = next.project.tracks[0]!.clips[0]!.effects![0]!
    expect(entry.type).toBe('crop')
    if (entry.type === 'crop') {
      expect(entry.left).toBe(0.25)
      expect(entry.zoom).toBeUndefined()
    }
  })

  it('clears one effect curve while another property keeps the effect map', () => {
    const { doc } = coverageDoc()
    const withEffect = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'c1',
      effectType: 'crop',
      effectId: 'crop',
    })
    const withLeft = applyCommand(withEffect, {
      type: 'setEffectKeyframes',
      clipId: 'c1',
      effectId: 'crop',
      property: 'left',
      keyframes: [{ time: 0, value: 0.2 }],
    })
    const withBoth = applyCommand(withLeft, {
      type: 'setEffectKeyframes',
      clipId: 'c1',
      effectId: 'crop',
      property: 'right',
      keyframes: [{ time: 0, value: 0.1 }],
    })
    const next = applyCommand(withBoth, {
      type: 'setEffectKeyframes',
      clipId: 'c1',
      effectId: 'crop',
      property: 'left',
      keyframes: [],
    })
    const keyframes = next.project.tracks[0]!.clips[0]!.effects![0]!.keyframes
    expect(keyframes).toBeDefined()
    expect(keyframes!.left).toBeUndefined()
    expect(keyframes!.right).toHaveLength(1)
  })

  it('updates a matte to a valid source track without touching reverse', () => {
    const { doc } = coverageDoc()
    doc.project.tracks.unshift(createTrack('video', 1, { id: 'v2' }))
    doc.project.tracks.find((track) => track.id === 'v1')!.clips[0]!.effects = [
      { id: 'matte', type: 'trackMatte', trackId: 'v2' },
    ]
    const next = applyCommand(doc, {
      type: 'setEffectParams',
      clipId: 'c1',
      effectId: 'matte',
      params: { trackId: 'v2' },
    })
    const entry = next.project.tracks.find((track) => track.id === 'v1')!.clips[0]!.effects![0]!
    expect(entry.type).toBe('trackMatte')
    if (entry.type === 'trackMatte') {
      expect(entry.trackId).toBe('v2')
      expect(entry.reverse).toBeUndefined()
    }
  })

  it('accepts motion blur params when shutter is omitted', () => {
    const { doc } = coverageDoc()
    const withEffect = applyCommand(doc, {
      type: 'addEffect',
      clipId: 'c1',
      effectType: 'motionBlur',
      effectId: 'blur',
    })
    const next = applyCommand(withEffect, {
      type: 'setEffectParams',
      clipId: 'c1',
      effectId: 'blur',
      params: {},
    })
    const entry = next.project.tracks[0]!.clips[0]!.effects![0]!
    expect(entry.type).toBe('motionBlur')
    if (entry.type === 'motionBlur') expect(entry.shutter).toBeUndefined()
  })

  it('extends an unbounded ramped text head by shifting its curve', () => {
    const doc = createDoc()
    doc.project.tracks = [
      createTrack('text', 1, {
        id: 't1',
        clips: [
          createTextClip({
            id: 'tc',
            start: 0,
            duration: 1,
            keyframes: {
              timeScale: [
                { time: 0, value: 1 },
                { time: 1, value: 2 },
              ],
            },
          }),
        ],
      }),
    ]
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'tc',
      start: 0,
      inPoint: 0.1,
      duration: 1.5,
      edge: 'head',
    })
    const clip = next.project.tracks[0]!.clips[0]!
    expect(clip.duration).toBe(1.5)
    expect(clip.inPoint).toBe(0)
    expect(clip.keyframes!.timeScale!.map((k) => k.time)).toEqual([0.5, 1.5])
  })

  it('refuses an extended ramp whose minimum span cannot fit the source', () => {
    const { doc } = rampDoc(1, 5, 0.2, [
      { time: 0, value: 0 },
      { time: 0.1, value: 0.001 },
      { time: 0.2, value: 100 },
    ])
    expect(() =>
      applyCommand(doc, {
        type: 'trimClip',
        clipId: 'c1',
        start: 0,
        inPoint: 0,
        duration: MIN_CLIP_DURATION,
        edge: 'head',
      }),
    ).toThrow('Trim exceeds the end of the source')
  })

  it('slides an over-consuming ramp window onto the readable tail', () => {
    const { doc } = rampDoc(1, 5, 1, [
      { time: 0, value: 0 },
      { time: 0.3, value: 1 },
      { time: 1, value: 3 },
    ])
    const next = applyCommand(doc, {
      type: 'trimClip',
      clipId: 'c1',
      start: 0,
      inPoint: 0,
      duration: 1,
      edge: 'head',
    })
    const clip = next.project.tracks[0]!.clips[0]!
    expect(clip.duration).toBeLessThan(0.797)
    expect(clip.duration).toBeGreaterThanOrEqual(MIN_CLIP_DURATION)
    expect(clip.inPoint).toBeLessThan(1e-6)
  })

  it('refuses a template installed under the deepest sequence', () => {
    const { doc, deepestTrackId } = depthDoc()
    expect(deepestTrackId).toBe(`sv${MAX_SEQUENCE_DEPTH}`)
    expect(() =>
      applyCommand(doc, {
        type: 'applyTemplate',
        template: createBuiltinTemplates()[0]!,
        start: 0,
        sequenceId: `seq${MAX_SEQUENCE_DEPTH}`,
      }),
    ).toThrow(/nesting is too deep/)
  })

  it('refuses a compound clip inserted at the deepest sequence', () => {
    const { doc, deepestTrackId } = depthDoc()
    const clip = createClip({ id: 'fresh', sequenceId: 'nested', start: 0, duration: 1 })
    expect(() => applyCommand(doc, { type: 'addClip', trackId: deepestTrackId, clip })).toThrow(
      /nesting is too deep/,
    )
  })

  it('refuses moving a compound clip under the deepest sequence', () => {
    const { doc, deepestTrackId } = depthDoc()
    doc.project.tracks[0]!.clips.push(
      createClip({ id: 'mover', sequenceId: 'nested', start: 2, duration: 1 }),
    )
    expect(() =>
      applyCommand(doc, { type: 'moveClip', clipId: 'mover', trackId: deepestTrackId, start: 2 }),
    ).toThrow(/nesting is too deep/)
    expect(doc.project.tracks[0]!.clips.some((clip) => clip.id === 'mover')).toBe(true)
  })
})

describe('setSequenceRange (0.33.0)', () => {
  function withClip(): Doc {
    const { doc, videoAsset } = makeDoc()
    videoTrack(doc).clips = [
      createClip({ id: 'c1', mediaId: videoAsset.id, start: 0, duration: 10, inPoint: 0 }),
    ]
    return doc
  }

  it('sets both marks and a single mark, then clears them', () => {
    const doc = withClip()
    const paired = applyCommand(doc, {
      type: 'setSequenceRange',
      sequenceIn: 2,
      sequenceOut: 8,
    })
    expect(paired.project.sequenceIn).toBe(2)
    expect(paired.project.sequenceOut).toBe(8)

    const inOnly = applyCommand(paired, { type: 'setSequenceRange', sequenceIn: 3 })
    expect(inOnly.project.sequenceIn).toBe(3)
    expect(inOnly.project.sequenceOut).toBe(8)

    const outOnly = applyCommand(withClip(), { type: 'setSequenceRange', sequenceOut: 8 })
    expect(outOnly.project.sequenceIn).toBeUndefined()
    expect(outOnly.project.sequenceOut).toBe(8)

    const cleared = applyCommand(inOnly, {
      type: 'setSequenceRange',
      sequenceIn: null,
      sequenceOut: null,
    })
    expect(cleared.project.sequenceIn).toBeUndefined()
    expect(cleared.project.sequenceOut).toBeUndefined()
  })

  it('rejects inverted, sub-frame, past-the-end, and non-finite marks', () => {
    const doc = withClip()
    expect(() =>
      applyCommand(doc, { type: 'setSequenceRange', sequenceIn: 5, sequenceOut: 5 }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'setSequenceRange', sequenceIn: 5, sequenceOut: 5 + 1 / 120 }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'setSequenceRange', sequenceIn: 0, sequenceOut: 11 }),
    ).toThrow(EditorCommandError)
    expect(() => applyCommand(doc, { type: 'setSequenceRange', sequenceIn: Number.NaN })).toThrow(
      EditorCommandError,
    )
    expect(() =>
      applyCommand(doc, { type: 'setSequenceRange', sequenceOut: Number.POSITIVE_INFINITY }),
    ).toThrow(EditorCommandError)
  })

  it('does not mutate the input doc', () => {
    const doc = withClip()
    const next = applyCommand(doc, { type: 'setSequenceRange', sequenceIn: 2, sequenceOut: 8 })
    expect(doc.project.sequenceIn).toBeUndefined()
    expect(next).not.toBe(doc)

    // A rejected pair is written on the disposable clone and discarded with
    // it, so the installed doc never sees either endpoint.
    expect(() =>
      applyCommand(doc, { type: 'setSequenceRange', sequenceIn: 9, sequenceOut: 2 }),
    ).toThrow(EditorCommandError)
    expect(doc.project.sequenceIn).toBeUndefined()
    expect(doc.project.sequenceOut).toBeUndefined()
  })
})

describe('track mix commands (0.35.0)', () => {
  it('sets, clamps, and clears track gain and pan on audio lanes only', () => {
    const { doc } = makeDoc()
    const audio = audioTrack(doc)
    const video = videoTrack(doc)
    const loud = applyCommand(doc, { type: 'setTrackGain', trackId: audio.id, gain: 0.5 })
    expect(audioTrack(loud).gain).toBe(0.5)
    const clamped = applyCommand(loud, { type: 'setTrackGain', trackId: audio.id, gain: 9 })
    expect(audioTrack(clamped).gain).toBe(2)
    const pan = applyCommand(clamped, { type: 'setTrackPan', trackId: audio.id, pan: -0.4 })
    expect(audioTrack(pan).pan).toBe(-0.4)
    const centered = applyCommand(pan, { type: 'setTrackPan', trackId: audio.id, pan: 0 })
    expect(audioTrack(centered).pan).toBeUndefined()
    const unity = applyCommand(centered, { type: 'setTrackGain', trackId: audio.id, gain: 1 })
    expect(audioTrack(unity).gain).toBeUndefined()
    expect(() => applyCommand(doc, { type: 'setTrackGain', trackId: video.id, gain: 0.5 })).toThrow(
      EditorCommandError,
    )
    expect(() => applyCommand(doc, { type: 'setTrackPan', trackId: video.id, pan: 0.5 })).toThrow(
      EditorCommandError,
    )
    expect(() =>
      applyCommand(doc, { type: 'setTrackGain', trackId: audio.id, gain: Number.NaN }),
    ).toThrow(EditorCommandError)
    const locked = structuredClone(doc)
    audioTrack(locked).locked = true
    expect(
      audioTrack(applyCommand(locked, { type: 'setTrackGain', trackId: audio.id, gain: 0.5 })).gain,
    ).toBe(0.5)
    expect(
      audioTrack(applyCommand(locked, { type: 'setTrackPan', trackId: audio.id, pan: 0.25 })).pan,
    ).toBe(0.25)
  })

  it('sanitizes every supplied sequence lane mix at the addSequence boundary', () => {
    const { doc } = makeDoc()
    const sequence: Sequence = {
      id: 'seq_mix',
      name: 'Mix',
      tracks: [
        {
          id: 'seq_audio',
          kind: 'audio',
          name: 'A1',
          gain: Number.NaN,
          pan: 9,
          clips: [],
        },
        {
          id: 'seq_video',
          kind: 'video',
          name: 'V1',
          gain: 0.5,
          pan: -0.5,
          clips: [],
        },
      ],
    }
    const next = applyCommand(doc, { type: 'addSequence', sequence })
    const stored = next.project.sequences!.find((s) => s.id === 'seq_mix')!
    expect(stored.tracks[0]).toMatchObject({ kind: 'audio', pan: 1 })
    expect(stored.tracks[0].gain).toBeUndefined()
    expect(stored.tracks[1].gain).toBeUndefined()
    expect(stored.tracks[1].pan).toBeUndefined()

    const valid = applyCommand(doc, {
      type: 'addSequence',
      sequence: {
        ...sequence,
        id: 'seq_mix_valid',
        tracks: [
          { id: 'seq_audio_valid', kind: 'audio', name: 'A1', gain: 0.5, pan: -0.25, clips: [] },
        ],
      },
    })
    expect(valid.project.sequences![0].tracks[0]).toMatchObject({ gain: 0.5, pan: -0.25 })
  })

  it('copies gain, pan, and mute into a compound, omitting defaults and solo', () => {
    const { doc, audioAsset } = makeDoc()
    const audio = audioTrack(doc)
    let next = applyCommand(doc, {
      type: 'addClip',
      trackId: audio.id,
      clip: { id: 'audio_src', mediaId: audioAsset.id, start: 0, duration: 2, inPoint: 0 },
    })
    next = applyCommand(next, { type: 'setTrackGain', trackId: audio.id, gain: 0.5 })
    next = applyCommand(next, { type: 'setTrackPan', trackId: audio.id, pan: -0.25 })
    next = applyCommand(next, { type: 'toggleTrackMute', trackId: audio.id })
    next = applyCommand(next, { type: 'setTrackSolo', trackId: audio.id, solo: true })
    next.project.tracks.push(createTrack('audio', 2, { id: 'other_audio', solo: true }))
    const destination = videoTrack(next)
    next = applyCommand(next, {
      type: 'createCompoundClip',
      clipIds: ['audio_src'],
      trackId: destination.id,
    })
    const compound = next.project.sequences![0].tracks[0]
    expect(compound).toMatchObject({ kind: 'audio', gain: 0.5, pan: -0.25, muted: true })
    expect(compound.solo).toBeUndefined()

    const omitted = applyCommand(doc, {
      type: 'addClip',
      trackId: audio.id,
      clip: { id: 'audio_default', mediaId: audioAsset.id, start: 0, duration: 2, inPoint: 0 },
    })
    audioTrack(omitted).gain = 1
    audioTrack(omitted).pan = 0
    const withCompound = applyCommand(omitted, {
      type: 'createCompoundClip',
      clipIds: ['audio_default'],
      trackId: videoTrack(omitted).id,
    })
    const fresh = withCompound.project.sequences![0].tracks[0]
    expect(fresh.gain).toBeUndefined()
    expect(fresh.pan).toBeUndefined()
  })
})
