import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createClip, createDoc, createMediaAsset, createTextClip, createTrack } from '../factories'
import { hasOfflineMedia, offlineAudibleMedia, offlineMediaAt, scanOfflineClips } from '../offline'
import type { Clip, Doc, MediaAsset, TrackKind } from '../types'

/**
 * offline.ts locks the restored-session UX fix: a frame whose media is offline
 * used to render black with no explanation, which reads as a broken preview.
 * The monitor now names the missing files, so this decides exactly when that
 * overlay may appear.
 */

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

const video = (name: string, overrides: Partial<MediaAsset> = {}): MediaAsset =>
  createMediaAsset({ kind: 'video', name, duration: 6, ...overrides })

/** One track of `kind` holding `clips`, plus the given assets. */
function buildDoc(media: MediaAsset[], clips: Clip[], kind: TrackKind = 'video'): Doc {
  const doc = createDoc()
  return { project: { ...doc.project, tracks: [createTrack(kind, 1, { clips })] }, media }
}

describe('offlineMediaAt', () => {
  it('names the asset a frame needs when it is offline', () => {
    const asset = video('restored.mp4', { url: '', missing: true })
    const doc = buildDoc([asset], [createClip({ mediaId: asset.id, start: 0, duration: 4 })])
    expect(offlineMediaAt(doc, 1)).toEqual(['restored.mp4'])
  })

  it('stays quiet once the asset is online again', () => {
    const asset = video('relinked.mp4', { url: 'blob:http://localhost/x' })
    const doc = buildDoc([asset], [createClip({ mediaId: asset.id, start: 0, duration: 4 })])
    expect(offlineMediaAt(doc, 1)).toEqual([])
  })

  it('stays quiet in a gap between clips', () => {
    const asset = video('gone.mp4', { url: '', missing: true })
    const doc = buildDoc([asset], [createClip({ mediaId: asset.id, start: 4, duration: 2 })])
    expect(offlineMediaAt(doc, 1)).toEqual([])
  })

  it('reports an A/V pair of one file a single time', () => {
    const asset = video('pair.mp4', { url: '', missing: true })
    const doc = buildDoc(
      [asset],
      [
        createClip({ mediaId: asset.id, start: 0, duration: 5 }),
        createClip({ mediaId: asset.id, start: 0, duration: 5, audioOnly: true }),
      ],
    )
    expect(offlineMediaAt(doc, 2)).toEqual(['pair.mp4'])
  })

  it('covers silent offline audio too', () => {
    const asset = createMediaAsset({
      kind: 'audio',
      name: 'score.mp3',
      duration: 8,
      url: '',
      missing: true,
    })
    const doc = buildDoc(
      [asset],
      [createClip({ mediaId: asset.id, start: 1, duration: 4 })],
      'audio',
    )
    expect(offlineMediaAt(doc, 2)).toEqual(['score.mp3'])
  })

  it('ignores text clips and clips whose asset vanished entirely', () => {
    const doc = buildDoc(
      [],
      [
        createTextClip({ start: 0, duration: 4 }),
        createClip({ mediaId: 'media_gone', start: 0, duration: 4 }),
      ],
    )
    expect(offlineMediaAt(doc, 1)).toEqual([])
  })
})

describe('preview offline overlay wiring', () => {
  it('renders the overlay from the playhead frame', () => {
    const panel = read('src/components/editor/PreviewPanel.tsx')
    expect(panel).toMatch(/offlineMediaAt\(doc, playhead, activeSequencePath\)/)
    expect(panel).toMatch(/data-testid="media-offline-overlay"/)
    expect(panel).toMatch(/Media offline/)
    expect(panel).toMatch(/Relink in the Media bin/)
  })
})

describe('hasOfflineMedia (the export gate predicate)', () => {
  it('blocks when a used clip no longer resolves', () => {
    // A dangling mediaId is not an asset at all: the old media-bin predicate
    // passed it through and the export rendered that clip black and silent.
    const online = video('online.mp4', { url: 'blob:x' })
    const doc = buildDoc([online], [createClip({ mediaId: 'media_gone', start: 0, duration: 4 })])
    expect(hasOfflineMedia(doc)).toBe(true)
  })

  it('does not block on an offline asset nothing uses', () => {
    // The mirror over-block: an offline asset sitting in the bin must not
    // refuse an export whose every used clip is online.
    const used = video('used.mp4', { url: 'blob:x' })
    const doc = buildDoc(
      [used, video('unused.mp4', { url: '', missing: true })],
      [createClip({ mediaId: used.id, start: 0, duration: 4 })],
    )
    expect(hasOfflineMedia(doc)).toBe(false)
  })

  it('passes a fully online doc', () => {
    const asset = video('online.mp4', { url: 'blob:x' })
    const doc = buildDoc([asset], [createClip({ mediaId: asset.id, start: 0, duration: 4 })])
    expect(hasOfflineMedia(doc)).toBe(false)
  })

  it('ignores nested offline media outside the compound visible span', () => {
    const offline = video('nested-gone.mp4', { url: '', missing: true })
    const root = createDoc()
    const sequence: Doc['project']['sequences'] = [
      {
        id: 'seq_inner',
        name: 'Inner',
        tracks: [
          createTrack('video', 1, {
            id: 'inner_v',
            clips: [createClip({ id: 'nested', mediaId: offline.id, start: 4, duration: 2 })],
          }),
        ],
      },
    ]
    const doc: Doc = {
      project: {
        ...root.project,
        tracks: [
          createTrack('video', 1, {
            id: 'v1',
            clips: [createClip({ id: 'comp', sequenceId: 'seq_inner', start: 0, duration: 2 })],
          }),
        ],
        sequences: sequence,
      },
      media: [offline],
    }
    // The compound renders inner local 0..2; the offline clip starts at 4.
    expect(hasOfflineMedia(doc)).toBe(false)

    // Moving it inside the visible span blocks the export again.
    sequence![0].tracks[0].clips[0].start = 1
    expect(hasOfflineMedia(doc)).toBe(true)
  })

  it('ignores a compound inPoint, matching the child-time-zero renderer', () => {
    const offline = video('head-gone.mp4', { url: '', missing: true })
    const root = createDoc()
    const doc: Doc = {
      project: {
        ...root.project,
        tracks: [
          createTrack('video', 1, {
            id: 'v1',
            clips: [
              createClip({
                id: 'comp',
                sequenceId: 'seq_inner',
                start: 0,
                duration: 2,
                inPoint: 5,
              }),
            ],
          }),
        ],
        sequences: [
          {
            id: 'seq_inner',
            name: 'Inner',
            tracks: [
              createTrack('video', 1, {
                id: 'inner_v',
                clips: [createClip({ id: 'nested', mediaId: offline.id, start: 0, duration: 1 })],
              }),
            ],
          },
        ],
      },
      media: [offline],
    }
    // Preview and export pass container-local time to the child and never read
    // a compound's inPoint; the scan must use the same child window.
    expect(hasOfflineMedia(doc)).toBe(true)
  })

  it('clips a child compound window to the parent that renders it', () => {
    const offline = video('deep-gone.mp4', { url: '', missing: true })
    const root = createDoc()
    const doc: Doc = {
      project: {
        ...root.project,
        tracks: [
          createTrack('video', 1, {
            id: 'v1',
            clips: [createClip({ id: 'outer', sequenceId: 'seq_outer', start: 8, duration: 2 })],
          }),
        ],
        sequences: [
          {
            id: 'seq_outer',
            name: 'Outer',
            tracks: [
              createTrack('video', 1, {
                id: 'outer_v',
                clips: [
                  createClip({ id: 'inner', sequenceId: 'seq_deep', start: 0, duration: 10 }),
                ],
              }),
            ],
          },
          {
            id: 'seq_deep',
            name: 'Deep',
            tracks: [
              createTrack('video', 1, {
                id: 'deep_v',
                clips: [createClip({ id: 'deep', mediaId: offline.id, start: 5, duration: 1 })],
              }),
            ],
          },
        ],
      },
      media: [offline],
    }
    // The outer compound is visible at root 8..10, so the child window is only
    // child time 0..2: offline media at child time 5 is never rendered.
    expect(hasOfflineMedia(doc)).toBe(false)
  })
})

describe('offlineAudibleMedia (the audio-only export gate)', () => {
  const audioAsset = (name: string, overrides: Partial<MediaAsset> = {}): MediaAsset =>
    createMediaAsset({ kind: 'audio', name, duration: 4, ...overrides })

  function docWithTracks(tracks: Doc['project']['tracks'], media: MediaAsset[]): Doc {
    const doc = createDoc()
    return { project: { ...doc.project, tracks }, media }
  }

  it('ignores an offline image beside an online audio clip', () => {
    const image = createMediaAsset({
      kind: 'image',
      name: 'still.png',
      duration: 0,
      url: '',
      missing: true,
    })
    const song = audioAsset('song.mp3', { url: 'blob:song' })
    const doc = docWithTracks(
      [
        createTrack('audio', 1, {
          id: 'a1',
          clips: [createClip({ id: 'song', mediaId: song.id, duration: 4, audioOnly: true })],
        }),
        createTrack('video', 1, {
          id: 'v1',
          clips: [createClip({ id: 'still', mediaId: image.id, duration: 4 })],
        }),
      ],
      [image, song],
    )
    expect(offlineAudibleMedia(doc)).toEqual([])
  })

  it('ignores an offline video without audio', () => {
    const mute = video('mute.mp4', { url: '', missing: true, hasAudio: false })
    const doc = docWithTracks(
      [createTrack('video', 1, { id: 'v1', clips: [createClip({ mediaId: mute.id })] })],
      [mute],
    )
    expect(offlineAudibleMedia(doc)).toEqual([])
  })

  it('names an offline video that carries embedded audio', () => {
    const movie = video('gone.mp4', { url: '', missing: true, hasAudio: true })
    const doc = docWithTracks(
      [createTrack('video', 1, { id: 'v1', clips: [createClip({ mediaId: movie.id })] })],
      [movie],
    )
    expect(offlineAudibleMedia(doc)).toEqual(['gone.mp4'])
  })

  it('ignores muted, reversed and rate-dropped offline audio', () => {
    const muted = audioAsset('muted.mp3', { missing: true, url: '' })
    const reversed = audioAsset('reversed.mp3', { missing: true, url: '' })
    const ramped = audioAsset('ramped.mp3', { missing: true, url: '' })
    const doc = docWithTracks(
      [
        createTrack('audio', 1, {
          id: 'a1',
          clips: [
            createClip({ mediaId: muted.id, audioOnly: true, muted: true }),
            createClip({ mediaId: reversed.id, audioOnly: true, reverse: true }),
            createClip({
              mediaId: ramped.id,
              audioOnly: true,
              keyframes: {
                timeScale: [
                  { time: 0, value: 1 },
                  { time: 4, value: 2 },
                ],
              },
            }),
          ],
        }),
      ],
      [muted, reversed, ramped],
    )
    expect(offlineAudibleMedia(doc)).toEqual([])
  })

  it('ignores offline audio on a muted or soloed-out track', () => {
    const hushed = audioAsset('hushed.mp3', { missing: true, url: '' })
    const soloed = audioAsset('soloed.mp3', { url: 'blob:soloed' })
    const doc = docWithTracks(
      [
        createTrack('audio', 1, {
          id: 'a1',
          muted: true,
          clips: [createClip({ mediaId: hushed.id, audioOnly: true })],
        }),
        createTrack('audio', 2, {
          id: 'a2',
          solo: true,
          clips: [createClip({ mediaId: soloed.id, audioOnly: true })],
        }),
      ],
      [hushed, soloed],
    )
    expect(offlineAudibleMedia(doc)).toEqual([])
  })

  it('names an offline carrier whose video half is online', () => {
    const carrier = audioAsset('voice.mp3', { missing: true, url: '' })
    const picture = video('picture.mp4', { url: 'blob:picture', hasAudio: true })
    const doc = docWithTracks(
      [
        createTrack('video', 1, {
          id: 'v1',
          clips: [createClip({ mediaId: picture.id, linkId: 'g' })],
        }),
        createTrack('audio', 1, {
          id: 'a1',
          clips: [createClip({ mediaId: carrier.id, audioOnly: true, linkId: 'g' })],
        }),
      ],
      [carrier, picture],
    )
    expect(offlineAudibleMedia(doc)).toEqual(['voice.mp3'])
  })

  it('ignores offline audio inside a muted container', () => {
    const song = audioAsset('nested.mp3', { missing: true, url: '' })
    const doc = docWithTracks(
      [
        createTrack('video', 1, {
          id: 'v1',
          clips: [createClip({ id: 'comp', sequenceId: 'seq1', duration: 4, muted: true })],
        }),
      ],
      [song],
    )
    doc.project.sequences = [
      {
        id: 'seq1',
        name: 'Nested',
        tracks: [
          createTrack('audio', 1, {
            clips: [createClip({ mediaId: song.id, audioOnly: true })],
          }),
        ],
      },
    ]
    expect(offlineAudibleMedia(doc)).toEqual([])
  })

  it('treats an unresolved media reference as possibly audible', () => {
    const doc = docWithTracks(
      [createTrack('audio', 1, { clips: [createClip({ mediaId: 'ghost', audioOnly: true })] })],
      [],
    )
    expect(offlineAudibleMedia(doc)).toEqual(['ghost'])
  })

  it('ignores a nested offline clip outside its container span', () => {
    const inside = audioAsset('inside.mp3', { missing: true, url: '' })
    const outside = audioAsset('outside.mp3', { missing: true, url: '' })
    const doc = docWithTracks(
      [
        createTrack('video', 1, {
          id: 'v1',
          clips: [createClip({ id: 'comp', sequenceId: 'seq1', start: 2, duration: 2 })],
        }),
      ],
      [inside, outside],
    )
    doc.project.sequences = [
      {
        id: 'seq1',
        name: 'Nested',
        tracks: [
          createTrack('audio', 1, {
            id: 'a1',
            clips: [
              createClip({ id: 'in', mediaId: inside.id, audioOnly: true, start: 0, duration: 4 }),
              createClip({
                id: 'out',
                mediaId: outside.id,
                audioOnly: true,
                start: 4,
                duration: 2,
              }),
            ],
          }),
        ],
      },
    ]
    // The container is 2s..4s. The first child spans into it; the second starts
    // at 6s, after the container ends, so the mix never schedules it.
    expect(offlineAudibleMedia(doc)).toEqual(['inside.mp3'])
  })

  it('filters the audio and visual preflights to the export range', () => {
    const online = audioAsset('online.mp3', { url: 'blob:online' })
    const gone = audioAsset('gone.mp3', { missing: true, url: '' })
    const doc = docWithTracks(
      [
        createTrack('audio', 1, {
          id: 'a1',
          clips: [
            createClip({
              id: 'online',
              mediaId: online.id,
              audioOnly: true,
              start: 0,
              duration: 4,
            }),
            createClip({
              id: 'gone',
              mediaId: gone.id,
              audioOnly: true,
              start: 8,
              duration: 2,
            }),
          ],
        }),
      ],
      [online, gone],
    )
    expect(offlineAudibleMedia(doc, { start: 1, end: 4 })).toEqual([])
    expect(hasOfflineMedia(doc, { start: 1, end: 4 })).toBe(false)
    expect(offlineAudibleMedia(doc, { start: 7, end: 9 })).toEqual(['gone.mp3'])
    expect(hasOfflineMedia(doc, { start: 7, end: 9 })).toBe(true)
  })

  it('allows a range after an offline clip while the full timeline still blocks', () => {
    const gone = audioAsset('early-gone.mp3', { missing: true, url: '' })
    const online = audioAsset('late-online.mp3', { url: 'blob:late' })
    const doc = docWithTracks(
      [
        createTrack('audio', 1, {
          id: 'a1',
          clips: [
            createClip({
              id: 'gone',
              mediaId: gone.id,
              audioOnly: true,
              start: 0,
              duration: 1,
            }),
            createClip({
              id: 'online',
              mediaId: online.id,
              audioOnly: true,
              start: 2,
              duration: 1,
            }),
          ],
        }),
      ],
      [gone, online],
    )
    // The marks select only the online [2, 3) clip, so the offline [0, 1)
    // clip cannot block the ranged export. Without marks it still does.
    expect(offlineAudibleMedia(doc, { start: 2, end: 3 })).toEqual([])
    expect(hasOfflineMedia(doc, { start: 2, end: 3 })).toBe(false)
    expect(offlineAudibleMedia(doc)).toEqual(['early-gone.mp3'])
    expect(hasOfflineMedia(doc)).toBe(true)
  })
})

describe('offline media across compound clips (0.8.1)', () => {
  function compoundDoc(media: MediaAsset[]): Doc {
    const doc = buildDoc(media, [
      createClip({ id: 'comp', sequenceId: 'seq1', start: 0, duration: 4 }),
    ])
    doc.project.sequences = [
      {
        id: 'seq1',
        name: 'C',
        tracks: [
          createTrack('video', 1, {
            clips: [createClip({ id: 'child', mediaId: media[0].id, start: 0, duration: 4 })],
          }),
        ],
      },
    ]
    return doc
  }

  it('names a nested offline clip only while its container is active', () => {
    const asset = video('nested.mp4', { url: '', missing: true })
    const doc = compoundDoc([asset])
    expect(offlineMediaAt(doc, 1)).toEqual(['nested.mp4'])
    expect(offlineMediaAt(doc, 5)).toEqual([])
  })

  it('hasOfflineMedia sees a nested offline clip', () => {
    const asset = video('nested.mp4', { url: '', missing: true })
    expect(hasOfflineMedia(compoundDoc([asset]))).toBe(true)
  })

  it('ignores an offline clip in an unreachable (orphan) sequence', () => {
    const asset = video('orphan.mp4', { url: '', missing: true })
    const doc = buildDoc([asset], [])
    // A sequence no root container references: export never renders it.
    doc.project.sequences = [
      {
        id: 'orphan',
        name: 'Orphan',
        tracks: [
          createTrack('video', 1, {
            clips: [createClip({ mediaId: asset.id, start: 0, duration: 4 })],
          }),
        ],
      },
    ]
    expect(hasOfflineMedia(doc)).toBe(false)
  })
})

describe('offline scan graph bounds', () => {
  it('scans an identical shared sequence window once', () => {
    const asset = video('online.mp4', { url: 'blob:online' })
    const doc = createDoc()
    doc.media = [asset]
    doc.project.sequences = [
      {
        id: 'seq_shared',
        name: 'Shared',
        tracks: [
          createTrack('video', 1, {
            id: 'seq_shared_track',
            clips: [createClip({ id: 'shared_clip', mediaId: asset.id, start: 0, duration: 8 })],
          }),
        ],
      },
    ]
    doc.project.tracks = [
      createTrack('video', 1, {
        id: 'root_shared',
        clips: [
          createClip({ id: 'c1', sequenceId: 'seq_shared', start: 0, duration: 2 }),
          createClip({ id: 'c2', sequenceId: 'seq_shared', start: 0, duration: 2 }),
          createClip({ id: 'c3', sequenceId: 'seq_shared', start: 0, duration: 2 }),
        ],
      }),
    ]
    let visits = 0
    scanOfflineClips(doc, () => {
      visits += 1
    })
    expect(visits).toBe(1)
  })

  it('scans an equivalent shared window at different root positions once', () => {
    const asset = video('online.mp4', { url: 'blob:online' })
    const doc = createDoc()
    doc.media = [asset]
    doc.project.sequences = [
      {
        id: 'seq_shared',
        name: 'Shared',
        tracks: [
          createTrack('video', 1, {
            id: 'seq_shared_track',
            clips: [createClip({ id: 'shared_clip', mediaId: asset.id, start: 0, duration: 8 })],
          }),
        ],
      },
    ]
    doc.project.tracks = [
      createTrack('video', 1, {
        id: 'root_shared',
        clips: [
          createClip({ id: 'c1', sequenceId: 'seq_shared', start: 0, duration: 2 }),
          createClip({ id: 'c2', sequenceId: 'seq_shared', start: 10, duration: 2 }),
          createClip({ id: 'c3', sequenceId: 'seq_shared', start: 20, duration: 2 }),
        ],
      }),
    ]
    let visits = 0
    scanOfflineClips(doc, () => {
      visits += 1
    })
    expect(visits).toBe(1)
  })

  it('does not reuse a range-filtered child scan across root offsets', () => {
    const offline = video('range-gone.mp4', { url: '', missing: true })
    const doc = createDoc()
    doc.media = [offline]
    doc.project.sequences = [
      {
        id: 'seq_shared',
        name: 'Shared',
        tracks: [
          createTrack('video', 1, {
            id: 'seq_shared_track',
            clips: [
              createClip({ id: 'range_clip', mediaId: offline.id, start: 0.5, duration: 0.5 }),
            ],
          }),
        ],
      },
    ]
    doc.project.tracks = [
      createTrack('video', 1, {
        id: 'root_shared',
        clips: [
          // 10..14 exposes child 1..4, so the 0.5..1 clip ends before the
          // [11, 12) range. 11..15 exposes child 0..3 and includes it.
          createClip({ id: 'before', sequenceId: 'seq_shared', start: 10, duration: 4 }),
          createClip({ id: 'inside', sequenceId: 'seq_shared', start: 11, duration: 4 }),
        ],
      }),
    ]
    expect(hasOfflineMedia(doc, { start: 11, end: 12 })).toBe(true)
  })

  it('keeps distinct visible windows of one shared sequence', () => {
    const offline = video('window-gone.mp4', { url: '', missing: true })
    const doc = createDoc()
    doc.media = [offline]
    doc.project.sequences = [
      {
        id: 'seq_shared',
        name: 'Shared',
        tracks: [
          createTrack('video', 1, {
            id: 'seq_shared_track',
            clips: [createClip({ id: 'window_clip', mediaId: offline.id, start: 3, duration: 1 })],
          }),
        ],
      },
    ]
    doc.project.tracks = [
      createTrack('video', 1, {
        id: 'root_shared',
        clips: [
          // The short reference shows child time 0..2; the long one shows
          // 0..4 and therefore reaches the offline clip at 3.
          createClip({ id: 'short', sequenceId: 'seq_shared', start: 0, duration: 2 }),
          createClip({ id: 'long', sequenceId: 'seq_shared', start: 10, duration: 4 }),
        ],
      }),
    ]
    let visits = 0
    scanOfflineClips(doc, () => {
      visits += 1
    })
    expect(visits).toBe(1)
    expect(hasOfflineMedia(doc)).toBe(true)
  })

  it('stops visiting after the callback reports done', () => {
    const offline = video('gone.mp4', { url: '', missing: true })
    const online = video('online.mp4', { url: 'blob:online' })
    const doc = buildDoc(
      [offline, online],
      [
        createClip({ id: 'offline_clip', mediaId: offline.id, start: 0, duration: 1 }),
        createClip({ id: 'online_clip', mediaId: online.id, start: 2, duration: 1 }),
      ],
    )
    let visits = 0
    scanOfflineClips(doc, ({ clip }) => {
      visits += 1
      return clip.id === 'offline_clip'
    })
    expect(visits).toBe(1)
  })
})

describe('offline scan short-circuits and dedupe', () => {
  it('stops the inner and outer loops once the visitor reports done', () => {
    const offline = video('gone.mp4', { url: '', missing: true })
    const doc = createDoc()
    doc.media = [offline]
    doc.project.tracks = [
      createTrack('video', 1, {
        clips: [
          createClip({ id: 'one', mediaId: offline.id, start: 0, duration: 1 }),
          createClip({ id: 'two', mediaId: offline.id, start: 2, duration: 1 }),
        ],
      }),
      createTrack('video', 1, {
        clips: [createClip({ id: 'three', mediaId: offline.id, start: 0, duration: 1 })],
      }),
    ]
    let visits = 0
    scanOfflineClips(doc, () => {
      visits += 1
      return true
    })
    expect(visits).toBe(1)
  })

  it('names a repeated offline asset once and skips a sourceless clip', () => {
    const offline = createMediaAsset({
      kind: 'audio',
      name: 'same.mp3',
      duration: 6,
      url: '',
      missing: true,
    })
    const doc = createDoc()
    doc.media = [offline]
    doc.project.tracks = [
      createTrack('audio', 1, {
        clips: [
          createClip({ id: 'a', mediaId: offline.id, start: 0, duration: 1 }),
          createClip({ id: 'b', mediaId: offline.id, start: 2, duration: 1 }),
          createClip({ id: 'c', start: 4, duration: 1 }),
        ],
      }),
    ]
    expect(offlineAudibleMedia(doc)).toEqual(['same.mp3'])
  })
})

describe('offline scan short-circuit propagation (0.31.x)', () => {
  const offline = video('gone.mp4', { url: '', missing: true })
  const online = video('online.mp4', { url: 'blob:online' })
  const sequence = (offlineId: string) => [
    {
      id: 'seq1',
      name: 'Nested',
      tracks: [
        createTrack('video', 1, {
          id: 'inner',
          clips: [createClip({ id: 'nested', mediaId: offlineId, start: 0, duration: 4 })],
        }),
      ],
    },
  ]

  it('stops the remaining clips of a parent track after a nested scan is done', () => {
    const root = createDoc()
    const doc: Doc = {
      project: {
        ...root.project,
        tracks: [
          createTrack('video', 1, {
            id: 'v1',
            clips: [
              createClip({ id: 'comp', sequenceId: 'seq1', start: 0, duration: 4 }),
              createClip({ id: 'after', mediaId: online.id, start: 5, duration: 1 }),
            ],
          }),
        ],
        sequences: sequence(offline.id) as never,
      },
      media: [offline, online],
    }
    let visits = 0
    scanOfflineClips(doc, ({ clip }) => {
      visits += 1
      return clip.id === 'nested'
    })
    // Without the parent clip guard the visitor would also see `after`.
    expect(visits).toBe(1)
  })

  it('stops the remaining parent tracks after a nested scan is done', () => {
    const root = createDoc()
    const doc: Doc = {
      project: {
        ...root.project,
        tracks: [
          createTrack('video', 1, {
            id: 'v1',
            clips: [createClip({ id: 'comp', sequenceId: 'seq1', start: 0, duration: 4 })],
          }),
          createTrack('video', 1, {
            id: 'v2',
            clips: [createClip({ id: 'later', mediaId: online.id, start: 0, duration: 1 })],
          }),
        ],
        sequences: sequence(offline.id) as never,
      },
      media: [offline, online],
    }
    let visits = 0
    scanOfflineClips(doc, ({ clip }) => {
      visits += 1
      return clip.id === 'nested'
    })
    // Without the parent track guard the visitor would also see `later`.
    expect(visits).toBe(1)
  })
})

describe('offline track-mix path keys (0.35.0)', () => {
  const audioAsset = createMediaAsset({
    kind: 'audio',
    name: 'gone.mp3',
    duration: 8,
    url: '',
    missing: true,
  })
  function mixDoc(firstGain: number, secondGain: number): Doc {
    const doc = createDoc()
    doc.media = [audioAsset]
    doc.project.sequences = [
      {
        id: 'seq_child',
        name: 'Child',
        tracks: [
          createTrack('audio', 1, {
            id: 'child_audio',
            clips: [
              createClip({ id: 'child_clip', mediaId: audioAsset.id, start: 0, duration: 4 }),
            ],
          }),
        ],
      },
    ]
    doc.project.tracks = [
      createTrack('audio', 1, {
        id: 'root_a',
        gain: firstGain,
        clips: [createClip({ id: 'container_a', sequenceId: 'seq_child', start: 0, duration: 4 })],
      }),
      createTrack('audio', 2, {
        id: 'root_b',
        gain: secondGain,
        clips: [createClip({ id: 'container_b', sequenceId: 'seq_child', start: 0, duration: 4 })],
      }),
    ]
    return doc
  }

  it('walks a shared child under different ancestor mixes twice', () => {
    const doc = mixDoc(0.1 + 0.2, 0.3)
    let visits = 0
    scanOfflineClips(doc, () => {
      visits += 1
    })
    expect(visits).toBe(2)

    const hostile = mixDoc(1, 1)
    const child = hostile.project.sequences!.find((sequence) => sequence.id === 'seq_child')!
    const midClip = createClip({
      id: 'mid_container',
      sequenceId: 'seq_child',
      start: 0,
      duration: 4,
    })
    hostile.project.sequences = [
      ...hostile.project.sequences!,
      {
        id: 'seq_mid',
        name: 'Mid',
        tracks: [createTrack('audio', 1, { id: 'b', clips: [midClip] })],
      },
      {
        id: 'seq_mid2',
        name: 'Mid 2',
        tracks: [createTrack('audio', 1, { id: 'd', clips: [midClip] })],
      },
    ]
    hostile.project.tracks = [
      createTrack('audio', 1, {
        id: 'a',
        clips: [createClip({ id: 'root_mid', sequenceId: 'seq_mid', start: 0, duration: 4 })],
      }),
      createTrack('audio', 2, {
        id: 'c',
        clips: [createClip({ id: 'root_mid2', sequenceId: 'seq_mid2', start: 0, duration: 4 })],
      }),
    ]
    expect(child.tracks[0]!.id).toBe('child_audio')
    let hostileVisits = 0
    scanOfflineClips(hostile, () => {
      hostileVisits += 1
    })
    // Equal neutral mixes share one scan even when the ancestor track ids
    // differ. The old identity-based key paid for both paths.
    expect(hostileVisits).toBe(1)
  })

  it('does not let a silent path mask an audible path for the same child', () => {
    const doc = mixDoc(0, 0.5)
    expect(offlineAudibleMedia(doc)).toEqual(['gone.mp3'])
  })
})
