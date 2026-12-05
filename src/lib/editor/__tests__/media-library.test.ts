import { describe, expect, it } from 'vitest'

import {
  defaultMediaQuery,
  filterAndSortMedia,
  folderForAsset,
  folderById,
  mediaDurationBucket,
  usedMediaIds,
  type MediaQuery,
} from '../media-library'
import { createClip, createDoc, createMediaAsset, createTextClip, createTrack } from '../factories'
import type { Doc, MediaAsset } from '../types'

function asset(partial: Partial<MediaAsset> & Pick<MediaAsset, 'id' | 'name'>): MediaAsset {
  return createMediaAsset({ kind: 'video', duration: 5, url: `blob:${partial.id}`, ...partial })
}

function query(overrides: Partial<MediaQuery> = {}) {
  return { ...defaultMediaQuery(), ...overrides }
}

function libraryDoc(): Doc {
  const doc = createDoc()
  doc.media = [
    asset({ id: 'a', name: 'Alpha.mp4', duration: 5, favorite: true, folderId: 'f1' }),
    asset({ id: 'b', name: 'beta.mp4', duration: 10 }),
    asset({ id: 'c', name: 'Gamma.mp4', duration: 60, favorite: true }),
    asset({ id: 'd', name: 'delta.mp4', duration: 61, folderId: 'f1' }),
  ]
  doc.project.mediaFolders = [
    { id: 'f1', name: 'Interviews' },
    { id: 'f2', name: 'B-roll' },
  ]
  const root = doc.project.tracks.find((track) => track.kind === 'video')!
  root.clips = [createClip({ id: 'root-clip', mediaId: 'a', duration: 2 })]
  const text = createTrack('text', 1, { id: 'text-track' })
  text.clips = [createTextClip({ id: 'text-clip', text: 'Title' })]
  doc.project.tracks.push(text)
  doc.project.sequences = [
    {
      id: 'orphan',
      name: 'Orphan',
      tracks: [
        createTrack('video', 1, {
          id: 'orphan-track',
          clips: [createClip({ id: 'orphan-clip', mediaId: 'b', duration: 2 })],
        }),
      ],
    },
  ]
  return doc
}

describe('usedMediaIds', () => {
  it('counts root and orphan-sequence clips', () => {
    const used = usedMediaIds(libraryDoc())
    expect([...used].sort()).toEqual(['a', 'b'])
  })
})

describe('mediaDurationBucket', () => {
  it('uses the short, medium and long boundaries', () => {
    expect(mediaDurationBucket(asset({ id: 's', name: 's', duration: 9.9 }))).toBe('short')
    expect(mediaDurationBucket(asset({ id: 'm1', name: 'm1', duration: 10 }))).toBe('medium')
    expect(mediaDurationBucket(asset({ id: 'm2', name: 'm2', duration: 60 }))).toBe('medium')
    expect(mediaDurationBucket(asset({ id: 'l', name: 'l', duration: 60.1 }))).toBe('long')
  })
})

describe('folder lookups', () => {
  it('resolves a stored folder and an asset folder', () => {
    const doc = libraryDoc()
    expect(folderById(doc, 'f1')?.name).toBe('Interviews')
    expect(folderById(doc, 'missing')).toBeUndefined()
    expect(folderForAsset(doc, doc.media[0]!)?.name).toBe('Interviews')
    expect(folderForAsset(doc, doc.media[1]!)).toBeUndefined()
  })

  it('returns undefined when the project has no folder list', () => {
    const doc = createDoc()
    expect(folderById(doc, 'f1')).toBeUndefined()
  })
})

describe('filterAndSortMedia', () => {
  it('searches trimmed and case-insensitively', () => {
    const doc = libraryDoc()
    expect(filterAndSortMedia(doc, query({ search: '  ALPHA  ' })).map((m) => m.id)).toEqual(['a'])
  })

  it('filters kind, usage, favorites, duration and folder', () => {
    const doc = libraryDoc()
    expect(filterAndSortMedia(doc, query({ kind: 'audio' }))).toEqual([])
    expect(filterAndSortMedia(doc, query({ usage: 'used' })).map((m) => m.id)).toEqual(['a', 'b'])
    expect(filterAndSortMedia(doc, query({ usage: 'unused' })).map((m) => m.id)).toEqual(['c', 'd'])
    expect(filterAndSortMedia(doc, query({ favoritesOnly: true })).map((m) => m.id)).toEqual([
      'a',
      'c',
    ])
    expect(filterAndSortMedia(doc, query({ duration: 'medium' })).map((m) => m.id)).toEqual([
      'b',
      'c',
    ])
    expect(filterAndSortMedia(doc, query({ folderId: 'f1' })).map((m) => m.id)).toEqual(['a', 'd'])
    expect(filterAndSortMedia(doc, query({ folderId: null })).map((m) => m.id)).toEqual(['b', 'c'])
    expect(filterAndSortMedia(doc, query({ folderId: undefined }))).toHaveLength(4)
  })

  it('sorts date added in doc order', () => {
    expect(filterAndSortMedia(libraryDoc(), query({ sort: 'dateAdded' })).map((m) => m.id)).toEqual(
      ['a', 'b', 'c', 'd'],
    )
  })

  it('sorts name case-insensitively with a stable tie and duration longest first', () => {
    const doc = libraryDoc()
    doc.media.push(asset({ id: 'e', name: 'alpha.MP4', duration: 5 }))
    expect(filterAndSortMedia(doc, query({ sort: 'name' })).map((m) => m.name)).toEqual([
      'Alpha.mp4',
      'alpha.MP4',
      'beta.mp4',
      'delta.mp4',
      'Gamma.mp4',
    ])
    expect(filterAndSortMedia(doc, query({ sort: 'duration' })).map((m) => m.id)).toEqual([
      'd',
      'c',
      'b',
      'a',
      'e',
    ])
  })

  it('never mutates doc.media', () => {
    const doc = libraryDoc()
    const before = doc.media.map((m) => m.id)
    filterAndSortMedia(doc, query({ sort: 'name' }))
    expect(doc.media.map((m) => m.id)).toEqual(before)
  })
})
