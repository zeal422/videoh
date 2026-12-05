import { describe, expect, it } from 'vitest'

import { applyCommand, EditorCommandError } from '../commands'
import {
  MEDIA_FOLDER_ID_MAX,
  MEDIA_FOLDER_NAME_MAX,
  MEDIA_FOLDERS_MAX,
  SEQUENCE_NAME_MAX,
} from '../constants'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'
import type { Doc, MediaAsset, Sequence } from '../types'

function asset(partial: Partial<MediaAsset> & Pick<MediaAsset, 'id'>): MediaAsset {
  return createMediaAsset({
    kind: 'video',
    name: partial.id,
    duration: 5,
    url: `blob:${partial.id}`,
    ...partial,
  })
}

function folderDoc(): Doc {
  const doc = createDoc()
  doc.project.mediaFolders = [{ id: 'f1', name: 'Interviews' }]
  doc.media = [
    asset({ id: 'm1', folderId: 'f1', favorite: true }),
    asset({ id: 'm2', folderId: 'f1' }),
    asset({ id: 'm3' }),
  ]
  return doc
}

function sequence(id: string, name: string, tracks: Sequence['tracks'] = []): Sequence {
  return { id, name, tracks }
}

function compoundDoc(): Doc {
  const doc = createDoc()
  const m = asset({ id: 'm1', name: 'clip.mp4' })
  doc.media = [m]
  const root = doc.project.tracks.find((track) => track.kind === 'video')!
  root.clips = [createClip({ id: 'c1', mediaId: m.id, start: 0, duration: 2 })]
  return doc
}

describe('media folder commands', () => {
  it('adds a folder with trimmed id and name', () => {
    const doc = createDoc()
    const next = applyCommand(doc, {
      type: 'addMediaFolder',
      folder: { id: ' f1 ', name: '  Interviews  ' },
    })
    expect(next.project.mediaFolders).toEqual([{ id: 'f1', name: 'Interviews' }])
    expect(doc.project.mediaFolders).toBeUndefined()
  })

  it('refuses blank, overlong, duplicate id and duplicate name payloads', () => {
    const doc = folderDoc()
    expect(() =>
      applyCommand(doc, { type: 'addMediaFolder', folder: { id: '', name: 'New' } }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addMediaFolder', folder: { id: 'f2', name: '   ' } }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addMediaFolder',
        folder: { id: 'f2', name: 'x'.repeat(MEDIA_FOLDER_NAME_MAX + 1) },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addMediaFolder', folder: { id: 'f1', name: 'Other' } }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addMediaFolder', folder: { id: 'f2', name: 'interviews' } }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'addMediaFolder', folder: { id: 'f2', name: 'Bad\u0000' } }),
    ).toThrow(EditorCommandError)
  })

  it('refuses more than the folder cap', () => {
    const doc = createDoc()
    doc.project.mediaFolders = Array.from({ length: MEDIA_FOLDERS_MAX }, (_, index) => ({
      id: `f${index}`,
      name: `Folder ${index}`,
    }))
    expect(() =>
      applyCommand(doc, { type: 'addMediaFolder', folder: { id: 'extra', name: 'Extra' } }),
    ).toThrow(EditorCommandError)
  })

  it('renames a folder, excluding itself from the duplicate check', () => {
    const doc = folderDoc()
    const same = applyCommand(doc, {
      type: 'renameMediaFolder',
      folderId: 'f1',
      name: 'Interviews',
    })
    expect(same.project.mediaFolders).toEqual([{ id: 'f1', name: 'Interviews' }])
    expect(() =>
      applyCommand(doc, { type: 'renameMediaFolder', folderId: 'missing', name: 'Other' }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'renameMediaFolder', folderId: 'f1', name: '   ' }),
    ).toThrow(EditorCommandError)
  })

  it('removes a folder, unfiles its assets and keeps favorites', () => {
    const doc = folderDoc()
    const next = applyCommand(doc, { type: 'removeMediaFolder', folderId: 'f1' })
    expect(next.project.mediaFolders).toBeUndefined()
    expect(next.media.map((entry) => entry.folderId)).toEqual([undefined, undefined, undefined])
    expect(next.media[0]!.favorite).toBe(true)
    expect(doc.media[0]!.folderId).toBe('f1')
    expect(() => applyCommand(doc, { type: 'removeMediaFolder', folderId: 'missing' })).toThrow(
      EditorCommandError,
    )
  })
})

describe('asset folder and favorite commands', () => {
  it('moves an asset, clears it with null and refuses unknown targets', () => {
    const doc = folderDoc()
    expect(
      applyCommand(doc, { type: 'setMediaFolder', mediaId: 'm3', folderId: 'f1' }).media[2]!
        .folderId,
    ).toBe('f1')
    expect(
      applyCommand(doc, { type: 'setMediaFolder', mediaId: 'm1', folderId: null }).media[0]!
        .folderId,
    ).toBeUndefined()
    expect(() =>
      applyCommand(doc, { type: 'setMediaFolder', mediaId: 'missing', folderId: null }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'setMediaFolder', mediaId: 'm1', folderId: 'missing' }),
    ).toThrow(EditorCommandError)
  })

  it('sets and clears a favorite, and refuses a non-boolean', () => {
    const doc = folderDoc()
    expect(
      applyCommand(doc, { type: 'setMediaFavorite', mediaId: 'm2', favorite: true }).media[1]!
        .favorite,
    ).toBe(true)
    expect(
      applyCommand(doc, { type: 'setMediaFavorite', mediaId: 'm1', favorite: false }).media[0]!
        .favorite,
    ).toBeUndefined()
    expect(() =>
      applyCommand(doc, { type: 'setMediaFavorite', mediaId: 'missing', favorite: true }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'setMediaFavorite',
        mediaId: 'm1',
        favorite: 'yes' as unknown as boolean,
      }),
    ).toThrow(EditorCommandError)
  })
})

describe('addMediaAsset organization boundary', () => {
  it('keeps a valid folder and true favorite', () => {
    const doc = folderDoc()
    const next = applyCommand(doc, {
      type: 'addMediaAsset',
      asset: asset({ id: 'new', folderId: 'f1', favorite: true }),
    })
    expect(next.media.at(-1)).toMatchObject({ id: 'new', folderId: 'f1', favorite: true })
  })

  it('drops a dangling folder and non-true favorite', () => {
    const doc = folderDoc()
    const next = applyCommand(doc, {
      type: 'addMediaAsset',
      asset: asset({
        id: 'new',
        folderId: 'missing',
        favorite: 'yes' as unknown as boolean,
      }),
    })
    expect(next.media.at(-1)).not.toHaveProperty('folderId')
    expect(next.media.at(-1)).not.toHaveProperty('favorite')
  })

  it('relink preserves folder and favorite metadata', () => {
    const doc = folderDoc()
    const next = applyCommand(doc, {
      type: 'relinkMedia',
      mediaId: 'm1',
      patch: { url: 'blob:new', duration: 6, width: 10, height: 10 },
    })
    expect(next.media[0]).toMatchObject({
      folderId: 'f1',
      favorite: true,
      url: 'blob:new',
      missing: false,
    })
  })
})

describe('sequence name and removal commands', () => {
  it('renames a sequence with trimming and allows duplicate names', () => {
    const doc = createDoc()
    doc.project.sequences = [sequence('s1', 'A'), sequence('s2', 'B')]
    const next = applyCommand(doc, { type: 'renameSequence', sequenceId: 's1', name: '  B  ' })
    expect(next.project.sequences!.map((entry) => entry.name)).toEqual(['B', 'B'])
    expect(() =>
      applyCommand(doc, { type: 'renameSequence', sequenceId: 'missing', name: 'X' }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, { type: 'renameSequence', sequenceId: 's1', name: '   ' }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'renameSequence',
        sequenceId: 's1',
        name: 'x'.repeat(SEQUENCE_NAME_MAX + 1),
      }),
    ).toThrow(EditorCommandError)
  })

  it('caps names at creation and falls back on blank', () => {
    const doc = createDoc()
    const next = applyCommand(doc, {
      type: 'addSequence',
      sequence: sequence('s1', 'x'.repeat(SEQUENCE_NAME_MAX + 20), [
        createTrack('video', 1, { id: 't1' }),
      ]),
    })
    expect(next.project.sequences![0]!.name).toHaveLength(SEQUENCE_NAME_MAX)
    const blank = applyCommand(doc, {
      type: 'addSequence',
      sequence: sequence('s2', '   '),
    })
    expect(blank.project.sequences![0]!.name).toBe('Compound Clip')
    expect(() =>
      applyCommand(doc, {
        type: 'addSequence',
        sequence: sequence('s3', 'A\u0000B'),
      }),
    ).toThrow(EditorCommandError)
  })

  it('caps createCompoundClip names', () => {
    const doc = compoundDoc()
    const root = doc.project.tracks.find((track) => track.kind === 'video')!
    const next = applyCommand(doc, {
      type: 'createCompoundClip',
      clipIds: ['c1'],
      trackId: root.id,
      name: 'x'.repeat(SEQUENCE_NAME_MAX + 1),
    })
    expect(next.project.sequences![0]!.name).toHaveLength(SEQUENCE_NAME_MAX)
    const blank = applyCommand(doc, {
      type: 'createCompoundClip',
      clipIds: ['c1'],
      trackId: root.id,
      name: '   ',
    })
    expect(blank.project.sequences![0]!.name).toBe('Compound Clip')
    expect(() =>
      applyCommand(doc, {
        type: 'createCompoundClip',
        clipIds: ['c1'],
        trackId: root.id,
        name: 'A\u0000B',
      }),
    ).toThrow(EditorCommandError)
  })

  it('removes an unreferenced sequence and its last group', () => {
    const doc = createDoc()
    doc.project.sequences = [
      sequence('s1', 'S', [createTrack('video', 1, { id: 'st', groupId: 'grp' })]),
    ]
    doc.project.trackGroups = [{ id: 'grp', name: 'Group' }]
    const next = applyCommand(doc, { type: 'removeSequence', sequenceId: 's1' })
    expect(next.project.sequences).toBeUndefined()
    expect(next.project.trackGroups).toBeUndefined()
  })

  it('refuses a sequence referenced by a root or another sequence', () => {
    const rootDoc = createDoc()
    rootDoc.project.sequences = [sequence('s1', 'S')]
    rootDoc.project.tracks.find((track) => track.kind === 'video')!.clips = [
      createClip({ id: 'root', sequenceId: 's1' }),
    ]
    expect(() => applyCommand(rootDoc, { type: 'removeSequence', sequenceId: 's1' })).toThrow(
      EditorCommandError,
    )

    const nested = createDoc()
    nested.project.sequences = [
      sequence('a', 'A', [
        createTrack('video', 1, {
          id: 'ta',
          clips: [createClip({ id: 'ca', sequenceId: 'b' })],
        }),
      ]),
      sequence('b', 'B'),
    ]
    expect(() => applyCommand(nested, { type: 'removeSequence', sequenceId: 'b' })).toThrow(
      EditorCommandError,
    )
  })

  it('refuses an unknown sequence and leaves the list undefined after the last removal', () => {
    const doc = createDoc()
    doc.project.sequences = [sequence('s1', 'S')]
    expect(() => applyCommand(doc, { type: 'removeSequence', sequenceId: 'missing' })).toThrow(
      EditorCommandError,
    )
    expect(
      applyCommand(doc, { type: 'removeSequence', sequenceId: 's1' }).project.sequences,
    ).toBeUndefined()
  })
})

describe('media organization hostile types', () => {
  it('rejects non-string and control-character names and ids', () => {
    const doc = folderDoc()
    doc.project.sequences = [sequence('s1', 'S')]
    expect(() =>
      applyCommand(doc, {
        type: 'addMediaFolder',
        folder: { id: 1 as unknown as string, name: 'Type' },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addMediaFolder',
        folder: { id: 'x'.repeat(MEDIA_FOLDER_ID_MAX + 1), name: 'Long id' },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addMediaFolder',
        folder: { id: 'bad\nid', name: 'Control id' },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'addMediaFolder',
        folder: { id: 'f2', name: 1 as unknown as string },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'renameMediaFolder',
        folderId: 'f1',
        name: 1 as unknown as string,
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'renameSequence',
        sequenceId: 's1',
        name: 'A\u0000',
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'renameSequence',
        sequenceId: 's1',
        name: 1 as unknown as string,
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'setMediaFolder',
        mediaId: 'm1',
        folderId: 3 as unknown as string,
      }),
    ).toThrow(EditorCommandError)
  })

  it('drops a non-string folder id and handles a project without folders', () => {
    const doc = createDoc()
    doc.media = [asset({ id: 'm1' })]
    const added = applyCommand(doc, {
      type: 'addMediaAsset',
      asset: asset({ id: 'm2', folderId: 7 as unknown as string }),
    })
    expect(added.media.at(-1)).not.toHaveProperty('folderId')
    const plain = applyCommand(doc, {
      type: 'addMediaAsset',
      asset: asset({ id: 'm3', folderId: 'f1' }),
    })
    expect(plain.media.at(-1)).not.toHaveProperty('folderId')
    expect(() =>
      applyCommand(doc, { type: 'renameMediaFolder', folderId: 'f1', name: 'F' }),
    ).toThrow(EditorCommandError)
    expect(() => applyCommand(doc, { type: 'removeMediaFolder', folderId: 'f1' })).toThrow(
      EditorCommandError,
    )
    expect(() =>
      applyCommand(doc, { type: 'setMediaFolder', mediaId: 'm1', folderId: 'f1' }),
    ).toThrow(EditorCommandError)
    expect(() => applyCommand(doc, { type: 'removeSequence', sequenceId: 's1' })).toThrow(
      EditorCommandError,
    )
  })

  it('refuses a rename that collides with another folder', () => {
    const doc = folderDoc()
    doc.project.mediaFolders!.push({ id: 'f2', name: 'B-roll' })
    expect(() =>
      applyCommand(doc, { type: 'renameMediaFolder', folderId: 'f1', name: 'b-roll' }),
    ).toThrow(EditorCommandError)
  })
})
