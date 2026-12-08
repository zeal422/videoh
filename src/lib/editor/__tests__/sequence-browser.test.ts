import { describe, expect, it } from 'vitest'

import { applyCommands } from '../commands'
import { MAX_TIMELINE_SECONDS, MIN_CLIP_DURATION } from '../constants'
import {
  createClip,
  createDoc,
  createShapeClip,
  createTextClip,
  createTrack,
  findSequence,
  sequenceDuration,
} from '../factories'
import { createEffectEntry } from '../effects'
import { planSequenceDuplicate, sequenceBrowserRows, sequencePathFor } from '../sequence-browser'
import type { Doc, Sequence } from '../types'

function rootCompounds(doc: Doc, ids: string[]) {
  const root = doc.project.tracks.find((track) => track.kind === 'video')!
  root.clips = ids.map((id, index) =>
    createClip({ id: `root-${id}`, sequenceId: id, start: index, duration: 1 }),
  )
}

function sequence(id: string, name: string, tracks: Sequence['tracks'] = []): Sequence {
  return { id, name, tracks }
}

function rowsFor(doc: Doc) {
  return sequenceBrowserRows(doc)
}

function row(doc: Doc, id: string) {
  return rowsFor(doc).find((entry) => entry.id === id)!
}

function escapeDoc(): Doc {
  const doc = createDoc()
  rootCompounds(doc, ['s1', 's2', 's3', 'slash'])
  doc.project.sequences = [
    sequence('s1', 'A', [
      createTrack('video', 1, {
        id: 't1',
        clips: [createClip({ id: 'leaf-container', sequenceId: 'leaf' })],
      }),
    ]),
    sequence('s2', 'A'),
    sequence('s3', 'A #1'),
    sequence('slash', 'A / B'),
    sequence('leaf', 'Leaf'),
    sequence('orphan', 'Orphan'),
  ]
  return doc
}

describe('sequenceBrowserRows paths and labels', () => {
  it('builds root, nested, shared and orphan rows with counts', () => {
    const doc = escapeDoc()
    const s1 = row(doc, 's1')
    expect(s1.pathIds).toEqual(['s1'])
    expect(s1.depth).toBe(1)
    expect(s1.reachable).toBe(true)
    expect(s1.trackCount).toBe(1)
    expect(s1.duration).toBe(4)
    expect(s1.containerCount).toBe(1)

    expect(row(doc, 'leaf').pathIds).toEqual(['s1', 'leaf'])
    expect(row(doc, 'leaf').pathLabel).toBe('A #1 / Leaf')
    expect(row(doc, 'orphan')).toMatchObject({
      pathIds: ['orphan'],
      pathLabel: 'Orphan',
      reachable: false,
      containerCount: 0,
    })
  })

  it('disambiguates duplicate siblings and escapes literal ordinal and slash suffixes', () => {
    const doc = escapeDoc()
    expect(row(doc, 's1').pathLabel).toBe('A #1')
    expect(row(doc, 's2').pathLabel).toBe('A #2')
    expect(row(doc, 's3').pathLabel).toBe('A ##1')
    expect(row(doc, 'slash').pathLabel).toBe('A // B')
  })

  it('recomputes labels after a rename', () => {
    const doc = escapeDoc()
    const sequenced = doc.project.sequences!.find((entry) => entry.id === 's1')!
    sequenced.name = 'Renamed'
    expect(row(doc, 's1').pathLabel).toBe('Renamed')
    expect(row(doc, 'leaf').pathLabel).toBe('Renamed / Leaf')
  })

  it('keeps orphan labels unique against a reachable sequence of the same name', () => {
    const doc = createDoc()
    rootCompounds(doc, ['reachable'])
    doc.project.sequences = [sequence('reachable', 'Same'), sequence('orphan', 'Same')]
    const rows = rowsFor(doc)
    expect(rows.every((entry) => entry.reachable === (entry.id === 'reachable'))).toBe(true)
    expect(new Set(rows.map((entry) => entry.pathLabel)).size).toBe(rows.length)
  })

  it('re-applies the id suffix when a name collides with a suffixed label', () => {
    const doc = createDoc()
    rootCompounds(doc, ['reach'])
    doc.project.sequences = [
      sequence('reach', 'Same'),
      sequence('orphan', 'Same'),
      sequence('literal', 'Same [reach]'),
    ]
    const rows = rowsFor(doc)
    expect(new Set(rows.map((entry) => entry.pathLabel)).size).toBe(rows.length)
  })

  it('returns the first reachable path and null for an orphan', () => {
    const doc = escapeDoc()
    expect(sequencePathFor(doc, 'leaf')).toEqual(['s1', 'leaf'])
    expect(sequencePathFor(doc, 'orphan')).toBeNull()
    expect(sequencePathFor(doc, 'missing')).toBeNull()
  })

  it('terminates on a hostile cycle and still reports each reachable row', () => {
    const doc = createDoc()
    rootCompounds(doc, ['a'])
    doc.project.sequences = [
      sequence('a', 'A', [
        createTrack('video', 1, {
          id: 'ta',
          clips: [createClip({ id: 'ca', sequenceId: 'b' })],
        }),
      ]),
      sequence('b', 'B', [
        createTrack('video', 1, {
          id: 'tb',
          clips: [createClip({ id: 'cb', sequenceId: 'a' })],
        }),
      ]),
    ]
    expect(row(doc, 'a').pathLabel).toBe('A')
    expect(row(doc, 'b').pathLabel).toBe('A / B')
  })

  it('returns an empty list and no path for a project with no sequences', () => {
    const doc = createDoc()
    expect(rowsFor(doc)).toEqual([])
    expect(sequencePathFor(doc, 'missing')).toBeNull()
  })

  it('disambiguates duplicate orphan names', () => {
    const doc = createDoc()
    doc.project.sequences = [sequence('o1', 'Same'), sequence('o2', 'Same')]
    expect(rowsFor(doc).map((entry) => entry.pathLabel)).toEqual(['Same #1', 'Same #2'])
  })
})

function duplicateDoc(): Doc {
  const doc = createDoc()
  doc.project.sequences = [
    sequence('child', 'Child'),
    sequence('src', 'Source', [
      createTrack('video', 1, {
        id: 'st1',
        groupId: 'grp',
        clips: [
          createClip({
            id: 'c1',
            mediaId: 'm1',
            start: 0,
            duration: 2,
            linkId: 'L',
            keyframes: { opacity: [{ time: 0, value: 1 }] },
            effects: [
              { id: 'matte-in', type: 'trackMatte', trackId: 'st2' },
              { id: 'matte-out', type: 'trackMatte', trackId: 'outside' },
              createEffectEntry('crop'),
            ],
          }),
          createClip({ id: 'c2', mediaId: 'm1', start: 2, duration: 1, linkId: 'L' }),
          createTextClip({ id: 'ct', start: 0, duration: 1, text: 'Hello' }),
          createShapeClip({ id: 'cs', start: 0, duration: 1 }),
          createClip({ id: 'cc', sequenceId: 'child', start: 0, duration: 1 }),
        ],
      }),
      createTrack('video', 2, { id: 'st2' }),
    ]),
    sequence('audio-only', 'Audio Only', [createTrack('audio', 1, { id: 'at' })]),
    sequence('matte-only', 'Matte Only', [
      createTrack('video', 1, {
        id: 'mt',
        clips: [
          createClip({
            id: 'mc',
            duration: 1,
            effects: [{ id: 'no-track', type: 'trackMatte' }],
          }),
        ],
      }),
    ]),
    sequence('empty', 'Empty'),
  ]
  doc.media = [
    {
      id: 'm1',
      name: 'm1',
      kind: 'video',
      duration: 10,
      width: 100,
      height: 100,
      url: 'blob:m1',
    },
  ]
  return doc
}

describe('planSequenceDuplicate', () => {
  it('clones ids, links, mattes and deep content without mutating the source', () => {
    const doc = duplicateDoc()
    const before = JSON.stringify(doc)
    const plan = planSequenceDuplicate(doc, 'src', undefined, 5)
    if ('error' in plan) throw new Error(plan.error)
    expect(JSON.stringify(doc)).toBe(before)
    expect(plan.container).toMatchObject({
      sequenceId: plan.sequence.id,
      start: 5,
      duration: 3,
      inPoint: 0,
    })
    expect(plan.commands[1]).toMatchObject({
      type: 'addClip',
      trackId: doc.project.tracks.find((track) => track.kind === 'video')!.id,
      clip: plan.container,
    })
    expect(plan.sequence.tracks).toHaveLength(2)
    expect(plan.sequence.tracks[0]!.id).not.toBe('st1')
    expect(plan.sequence.tracks[0]!.groupId).toBeUndefined()
    const source = findSequence(doc, 'src')!
    expect(source.tracks[0]!.id).toBe('st1')
    expect(source.tracks[0]!.groupId).toBe('grp')

    const clips = plan.sequence.tracks[0]!.clips
    const first = clips.find((clip) => clip.mediaId === 'm1' && clip.linkId)!
    const second = clips.find((clip) => clip.mediaId === 'm1' && clip.id !== first.id)!
    expect(first.linkId).not.toBe('L')
    expect(first.linkId).toBe(second.linkId)
    expect(first.keyframes).toEqual(source.tracks[0]!.clips[0]!.keyframes)
    expect(first.effects).toHaveLength(2)
    expect(first.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'trackMatte', trackId: plan.sequence.tracks[1]!.id }),
        expect.objectContaining({ type: 'crop' }),
      ]),
    )

    const text = clips.find((clip) => clip.text === 'Hello')!
    expect(text).not.toBe(source.tracks[0]!.clips[2])
    expect(text.style).toEqual(source.tracks[0]!.clips[2]!.style)
    const shape = clips.find((clip) => clip.shape)!
    expect(shape.shape).toEqual(source.tracks[0]!.clips[3]!.shape)
    const compound = clips.find((clip) => clip.sequenceId === 'child')!
    expect(compound.sequenceId).toBe('child')
    expect(plan.sequence.id).not.toBe('src')
    expect(plan.container.id).not.toBe('cc')
  })

  it('drops a matte with no track reference and an emptied effect stack', () => {
    const doc = duplicateDoc()
    const plan = planSequenceDuplicate(doc, 'matte-only', undefined, 0)
    if ('error' in plan) throw new Error(plan.error)
    expect(plan.sequence.tracks[0]!.clips[0]!.effects).toBeUndefined()
  })

  it('uses the minimum container duration for a tiny source', () => {
    const doc = duplicateDoc()
    const source = findSequence(doc, 'empty')!
    source.tracks = [
      createTrack('video', 1, {
        id: 'tiny',
        clips: [createClip({ id: 'tiny-clip', duration: 0.05 })],
      }),
    ]
    const plan = planSequenceDuplicate(doc, 'empty', undefined, 0)
    if ('error' in plan) throw new Error(plan.error)
    expect(plan.container.duration).toBe(MIN_CLIP_DURATION)
    expect(sequenceDuration(plan.sequence)).toBe(0.05)
  })

  it('accepts a container that ends exactly at the timeline cap', () => {
    const doc = duplicateDoc()
    const duration = sequenceDuration(findSequence(doc, 'src')!)
    const plan = planSequenceDuplicate(doc, 'src', undefined, MAX_TIMELINE_SECONDS - duration)
    expect('error' in plan).toBe(false)
  })

  it('refuses missing and empty sources, missing owners and no video lane', () => {
    const doc = duplicateDoc()
    expect(planSequenceDuplicate(doc, 'missing', undefined, 0)).toEqual({
      error: 'Unknown sequence',
    })
    expect(planSequenceDuplicate(doc, 'empty', undefined, 0)).toEqual({
      error: 'Sequence is empty',
    })
    expect(planSequenceDuplicate(doc, 'src', 'missing-owner', 0)).toEqual({
      error: 'Unknown owner sequence',
    })
    expect(planSequenceDuplicate(doc, 'src', 'audio-only', 0)).toEqual({
      error: 'No video lane',
    })
  })

  it('refuses non-finite, negative and over-cap starts', () => {
    const doc = duplicateDoc()
    expect(planSequenceDuplicate(doc, 'src', undefined, Number.NaN)).toEqual({
      error: 'Invalid start',
    })
    expect(planSequenceDuplicate(doc, 'src', undefined, -1)).toEqual({
      error: 'Invalid start',
    })
    expect(planSequenceDuplicate(doc, 'src', undefined, MAX_TIMELINE_SECONDS)).toEqual({
      error: 'Container end is past the timeline limit',
    })
  })

  it('duplicates a sequence with a source-less recovery clip', () => {
    const doc = createDoc()
    doc.project.sequences = [
      sequence('src', 'Source', [
        createTrack('video', 1, {
          id: 'src_track',
          clips: [
            createClip({ id: 'valid', mediaId: 'm1', start: 0, duration: 2 }),
            createClip({ id: 'recovered_empty', start: 2, duration: 2 }),
          ],
        }),
      ]),
    ]
    const plan = planSequenceDuplicate(doc, 'src', undefined, 0)
    if ('error' in plan) throw new Error(plan.error)
    const next = applyCommands(doc, plan.commands)
    const clone = next.project.sequences!.find((entry) => entry.id === plan.sequence.id)!
    const clips = clone.tracks[0]!.clips
    expect(clips).toHaveLength(2)
    expect(clips.map((clip) => [clip.start, clip.duration])).toEqual([
      [0, 2],
      [2, 2],
    ])
    expect(clips.some((clip) => clip.id === 'recovered_empty')).toBe(false)
    const recovered = clips.find((clip) => clip.start === 2)!
    expect(recovered.mediaId).toBeUndefined()
    expect(recovered.text).toBeUndefined()
  })

  it('preserves track gain and pan in the duplicated sequence', () => {
    const doc = duplicateDoc()
    const source = findSequence(doc, 'audio-only')!
    source.tracks[0] = {
      ...source.tracks[0]!,
      gain: 0.5,
      pan: -0.25,
      clips: [createClip({ id: 'ac', mediaId: 'm1', start: 0, duration: 1 })],
    }
    const plan = planSequenceDuplicate(doc, 'audio-only', undefined, 0)
    if ('error' in plan) throw new Error(plan.error)
    expect(plan.sequence.tracks[0]).toMatchObject({ gain: 0.5, pan: -0.25 })
  })
})
