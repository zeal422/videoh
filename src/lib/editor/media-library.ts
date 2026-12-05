import { MEDIA_DURATION_MEDIUM_MAX, MEDIA_DURATION_SHORT_MAX } from './constants'
import type { Doc, MediaAsset, MediaFolder, MediaKind, Track } from './types'

/** The three fixed media-bin sort orders. */
export type MediaSort = 'dateAdded' | 'name' | 'duration'
export type MediaKindFilter = 'all' | MediaKind
export type MediaUsageFilter = 'all' | 'used' | 'unused'
export type MediaDurationFilter = 'all' | 'short' | 'medium' | 'long'

/**
 * Media folder selection: undefined means all assets, null means unfiled, and
 * a string names one stored folder. The two non-id states cannot collide with
 * a generated folder id.
 */
export type MediaFolderFilter = string | null | undefined

export interface MediaQuery {
  /** Trimmed, case-insensitive name substring. */
  search: string
  kind: MediaKindFilter
  usage: MediaUsageFilter
  duration: MediaDurationFilter
  favoritesOnly: boolean
  folderId: MediaFolderFilter
  sort: MediaSort
}

/** A fresh session query. Query state never lives in the Doc. */
export function defaultMediaQuery(): MediaQuery {
  return {
    search: '',
    kind: 'all',
    usage: 'all',
    duration: 'all',
    favoritesOnly: false,
    folderId: undefined,
    sort: 'dateAdded',
  }
}

/**
 * Every media id referenced by a clip anywhere in the project, including
 * orphan sequences. The media bin's Used filter must see those references
 * until the next committed apply prunes them.
 */
export function usedMediaIds(doc: Doc): Set<string> {
  const used = new Set<string>()
  const scan = (tracks: readonly Track[]) => {
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (clip.mediaId) used.add(clip.mediaId)
      }
    }
  }
  scan(doc.project.tracks)
  for (const sequence of doc.project.sequences ?? []) scan(sequence.tracks)
  return used
}

export function mediaDurationBucket(asset: MediaAsset): Exclude<MediaDurationFilter, 'all'> {
  if (asset.duration < MEDIA_DURATION_SHORT_MAX) return 'short'
  if (asset.duration <= MEDIA_DURATION_MEDIUM_MAX) return 'medium'
  return 'long'
}

export function folderById(doc: Doc, folderId: string | undefined): MediaFolder | undefined {
  if (!folderId) return undefined
  return (doc.project.mediaFolders ?? []).find((folder) => folder.id === folderId)
}

export function folderForAsset(doc: Doc, asset: MediaAsset): MediaFolder | undefined {
  return folderById(doc, asset.folderId)
}

/**
 * The visible media list. Sorting is stable: ties keep the asset's original
 * `doc.media` index, which is the Date added order. Never mutates the doc or
 * the passed array.
 */
export function filterAndSortMedia(doc: Doc, query: MediaQuery): MediaAsset[] {
  const needle = query.search.trim().toLowerCase()
  const used = query.usage === 'all' ? new Set<string>() : usedMediaIds(doc)
  const indexed: { asset: MediaAsset; index: number }[] = []
  for (let index = 0; index < doc.media.length; index += 1) {
    const asset = doc.media[index]!
    if (needle && !asset.name.trim().toLowerCase().includes(needle)) continue
    if (query.kind !== 'all' && asset.kind !== query.kind) continue
    if (query.favoritesOnly && asset.favorite !== true) continue
    if (query.usage !== 'all') {
      const isUsed = used.has(asset.id)
      if (query.usage === 'used' ? !isUsed : isUsed) continue
    }
    if (query.duration !== 'all' && mediaDurationBucket(asset) !== query.duration) continue
    if (query.folderId === null) {
      if (asset.folderId) continue
    } else if (typeof query.folderId === 'string' && asset.folderId !== query.folderId) {
      continue
    }
    indexed.push({ asset, index })
  }

  if (query.sort === 'name') {
    indexed.sort((a, b) => {
      const aName = a.asset.name.trim().toLowerCase()
      const bName = b.asset.name.trim().toLowerCase()
      if (aName < bName) return -1
      if (aName > bName) return 1
      return a.index - b.index
    })
  } else if (query.sort === 'duration') {
    indexed.sort((a, b) => b.asset.duration - a.asset.duration || a.index - b.index)
  }
  return indexed.map((entry) => entry.asset)
}
