/**
 * Tests for pruneEmptiedTracks — the rule behind "an empty layer does not
 * linger": the edit that takes a lane's last clip takes the lane with it.
 *
 * The three things that must never happen: removing a lane that was already
 * empty (that would eat the lane you just added), removing the last lane (the
 * model requires one), and removing anything when nothing was emptied.
 */
import { describe, expect, it } from 'vitest'
import { pruneEmptiedTracks, pruneOrphanSequences } from '../tracks'
import { createClip, createDoc, createTrack } from '../factories'
import type { Doc, TrackKind } from '../types'

/** Structural doc: a list of [kind, clipCount] lanes, ids t0..tN. */
function docWith(lanes: [TrackKind, number][]): Doc {
  const base = createDoc()
  return {
    ...base,
    project: {
      ...base.project,
      tracks: lanes.map(([kind, count], i) => ({
        id: `t${i}`,
        kind,
        name: `${kind}${i}`,
        clips: Array.from({ length: count }, (_, c) => createClip({ mediaId: `m${i}-${c}` })),
      })),
    },
  }
}

describe('pruneEmptiedTracks', () => {
  it('removes the lane this edit emptied', () => {
    const prev = docWith([
      ['video', 1],
      ['audio', 1],
    ])
    const next = docWith([
      ['video', 0],
      ['audio', 1],
    ])
    const pruned = pruneEmptiedTracks(prev, next)
    expect(pruned.project.tracks.map((t) => t.id)).toEqual(['t1'])
  })

  it('keeps a lane that was ALREADY empty (add-a-lane-then-fill-it survives)', () => {
    const prev = docWith([
      ['video', 1],
      ['audio', 0],
    ])
    const next = docWith([
      ['video', 1],
      ['audio', 0],
    ])
    expect(pruneEmptiedTracks(prev, next)).toBe(next)
  })

  it('never removes the last lane', () => {
    const prev = docWith([['video', 1]])
    const next = docWith([['video', 0]])
    const pruned = pruneEmptiedTracks(prev, next)
    expect(pruned.project.tracks).toHaveLength(1)
    expect(pruned).toBe(next)
  })

  it('keeps one lane when a single edit emptied every lane', () => {
    const prev = docWith([
      ['video', 1],
      ['audio', 2],
    ])
    const next = docWith([
      ['video', 0],
      ['audio', 0],
    ])
    const pruned = pruneEmptiedTracks(prev, next)
    expect(pruned.project.tracks.map((t) => t.id)).toEqual(['t0'])
  })

  it('removes only the emptied lane, preserving order and the other lanes', () => {
    const prev = docWith([
      ['text', 2],
      ['video', 1],
      ['audio', 3],
    ])
    const next = docWith([
      ['text', 2],
      ['video', 0],
      ['audio', 3],
    ])
    const pruned = pruneEmptiedTracks(prev, next)
    expect(pruned.project.tracks.map((t) => t.id)).toEqual(['t0', 't2'])
    expect(pruned.project.tracks[0].clips).toHaveLength(2)
    expect(pruned.project.tracks[1].clips).toHaveLength(3)
  })

  it('is a no-op for a lane added by the same edit (empty, never had clips)', () => {
    const prev = docWith([['video', 1]])
    const next = docWith([
      ['video', 1],
      ['video', 0],
    ])
    const pruned = pruneEmptiedTracks(prev, next)
    expect(pruned.project.tracks.map((t) => t.id)).toEqual(['t0', 't1'])
    expect(pruned).toBe(next)
  })
})

describe('pruneOrphanSequences and unchanged roots (0.29.0)', () => {
  it('returns the same doc when a root lane is unchanged and no sequences exist', () => {
    const prev = docWith([['video', 1]])
    expect(pruneEmptiedTracks(prev, prev)).toBe(prev)
  })

  it('keeps an unchanged sequence lane identity and omits sequences when only root changed', () => {
    const prev = docWith([['video', 1]])
    prev.project.sequences = [
      { id: 's1', name: 'S', tracks: [createTrack('video', 1, { id: 'st' })] },
    ]
    const next = structuredClone(prev)
    next.project.tracks[0]!.clips = []
    const pruned = pruneEmptiedTracks(prev, next)
    expect(pruned.project.tracks).toHaveLength(1)
    expect(pruned.project.tracks[0]!.id).toBe('t0')

    const rootOnly = docWith([['video', 1]])
    const changed = structuredClone(rootOnly)
    changed.project.tracks[0]!.clips = []
    changed.project.sequences = undefined
    const result = pruneEmptiedTracks(rootOnly, changed)
    expect(result.project.sequences).toBeUndefined()
  })

  it('drops every unreachable sequence and keeps a reachable cycle once', () => {
    const doc = docWith([['video', 0]])
    doc.project.sequences = [
      { id: 'a', name: 'A', tracks: [] },
      { id: 'b', name: 'B', tracks: [] },
    ] as never
    // No root compound references: both are orphaned and disappear.
    const pruned = pruneOrphanSequences(doc)
    expect(pruned.project.sequences).toBeUndefined()
  })

  it('drops a group that lived only in the last pruned sequence', () => {
    const doc = docWith([['video', 0]])
    doc.project.sequences = [
      {
        id: 's',
        name: 'S',
        tracks: [createTrack('video', 1, { id: 'st', groupId: 'g' })],
      },
    ]
    doc.project.trackGroups = [{ id: 'g', name: 'Group' }]
    const pruned = pruneOrphanSequences(doc)
    expect(pruned.project.sequences).toBeUndefined()
    expect(pruned.project.trackGroups).toBeUndefined()
  })

  it('drops a group in a descendant while keeping a reachable sequence', () => {
    const doc = docWith([['video', 0]])
    const root = doc.project.tracks[0]!
    root.clips = [createClip({ id: 'root', sequenceId: 'keep', duration: 1 })]
    doc.project.sequences = [
      { id: 'keep', name: 'Keep', tracks: [] },
      {
        id: 'drop',
        name: 'Drop',
        tracks: [createTrack('video', 1, { id: 'dt', groupId: 'g' })],
      },
    ]
    doc.project.trackGroups = [{ id: 'g', name: 'Group' }]
    const pruned = pruneOrphanSequences(doc)
    expect(pruned.project.sequences!.map((sequence) => sequence.id)).toEqual(['keep'])
    expect(pruned.project.trackGroups).toBeUndefined()
  })
})

describe('reachable sequence cycles (0.29.0)', () => {
  it('keeps a reachable cycle and drops an orphan in the same pass', () => {
    const doc = docWith([['video', 0]])
    doc.project.tracks[0]!.clips = [
      createClip({ id: 'root', start: 0, duration: 1, sequenceId: 'a' }),
    ]
    doc.project.sequences = [
      {
        id: 'a',
        name: 'A',
        tracks: [
          {
            id: 'ta',
            kind: 'video',
            name: 'V',
            clips: [{ id: 'ca', start: 0, duration: 1, sequenceId: 'b' }],
          },
        ],
      },
      {
        id: 'b',
        name: 'B',
        tracks: [
          {
            id: 'tb',
            kind: 'video',
            name: 'V',
            clips: [{ id: 'cb', start: 0, duration: 1, sequenceId: 'a' }],
          },
        ],
      },
      { id: 'orphan', name: 'O', tracks: [] },
    ] as never
    const pruned = pruneOrphanSequences(doc)
    expect(pruned.project.sequences!.map((s) => s.id)).toEqual(['a', 'b'])
  })
})

describe('pruning an emptied compound lane (0.31.x)', () => {
  it('replaces the changed sequence and keeps the sequences list on the result', () => {
    const prev = docWith([['video', 1]])
    prev.project.sequences = [
      {
        id: 's1',
        name: 'S',
        tracks: [
          createTrack('video', 1, {
            id: 'st',
            clips: [createClip({ id: 'inner', start: 0, duration: 1 })],
          }),
          createTrack('audio', 1, { id: 'sa', clips: [createClip({ id: 'sound' })] }),
        ],
      },
    ]
    const next = structuredClone(prev)
    next.project.sequences![0].tracks[0]!.clips = []

    const pruned = pruneEmptiedTracks(prev, next)
    expect(pruned).not.toBe(next)
    expect(pruned.project.sequences).toBeDefined()
    expect(pruned.project.sequences![0].tracks.map((track) => track.id)).toEqual(['sa'])
    // The untouched sequence lane keeps its identity.
    expect(pruned.project.sequences![0].tracks[0]).toBe(next.project.sequences![0].tracks[1])
  })
})
