import { MAX_TIMELINE_SECONDS, MIN_CLIP_DURATION } from './constants'
import type { EditorCommand } from './commands'
import {
  findSequence,
  rootReferences,
  sequenceDuration,
  sequenceReferences,
  uid,
} from './factories'
import type { Clip, Doc, Sequence } from './types'

export interface SequenceBrowserRow {
  id: string
  name: string
  pathIds: string[]
  pathLabel: string
  depth: number
  trackCount: number
  duration: number
  containerCount: number
  reachable: boolean
}

export type SequenceDuplicatePlan =
  { sequence: Sequence; container: Clip; commands: EditorCommand[] } | { error: string }

/** Escape the characters that carry meaning in a joined path label. */
function escapeName(name: string): string {
  return name.replace(/#/g, '##').replace(/\//g, '//')
}

/** First reachable path from the project root to every sequence. */
function reachablePaths(doc: Doc): Map<string, string[]> {
  const sequences = doc.project.sequences ?? []
  const known = new Set(sequences.map((sequence) => sequence.id))
  const paths = new Map<string, string[]>()
  const seen = new Set<string>()
  const queue: string[][] = rootReferences(doc)
    .filter((id) => known.has(id))
    .map((id) => [id])
  for (let head = 0; head < queue.length; head += 1) {
    const path = queue[head] as string[]
    const id = path[path.length - 1] as string
    if (seen.has(id)) continue
    seen.add(id)
    const sequence = sequences.find((entry) => entry.id === id)!
    paths.set(id, path)
    for (const child of sequenceReferences(sequence)) {
      if (known.has(child) && !seen.has(child)) queue.push([...path, child])
    }
  }
  return paths
}

/** First root-reachable path for a sequence, or null when it is unused. */
export function sequencePathFor(doc: Doc, sequenceId: string): string[] | null {
  return reachablePaths(doc).get(sequenceId) ?? null
}

/**
 * The sequence list projection. Reachable sequences get their first root path;
 * unused sequences stay visible until the next committed prune. Duplicate-name
 * siblings get stable ordinals, and `#` and `/` in names are doubled so a
 * literal "A #1" cannot be mistaken for a generated "A #1". A final id suffix
 * only appears if two different paths still share a label.
 */
export function sequenceBrowserRows(doc: Doc): SequenceBrowserRow[] {
  const sequences = doc.project.sequences ?? []
  if (sequences.length === 0) return []
  const byId = new Map(sequences.map((sequence) => [sequence.id, sequence]))
  const order = new Map(sequences.map((sequence, index) => [sequence.id, index]))
  const paths = reachablePaths(doc)
  const childCache = new Map<string | undefined, string[]>()

  const childrenOf = (parentId: string | undefined): string[] => {
    const cached = childCache.get(parentId)
    if (cached) return cached
    const parent = parentId ? byId.get(parentId) : undefined
    const refs = parent ? sequenceReferences(parent) : rootReferences(doc)
    const unique = [...new Set(refs)].filter((id) => byId.has(id))
    unique.sort((a, b) => (order.get(a) as number) - (order.get(b) as number))
    childCache.set(parentId, unique)
    return unique
  }

  const segmentLabel = (parentId: string | undefined, childId: string): string => {
    const sequence = byId.get(childId) as Sequence
    const siblings = childrenOf(parentId)
    const sameName = siblings.filter((id) => byId.get(id)?.name === sequence.name)
    const ordinal = sameName.length > 1 ? ` #${sameName.indexOf(childId) + 1}` : ''
    return `${escapeName(sequence.name)}${ordinal}`
  }

  const orphanIds = sequences.filter((sequence) => !paths.has(sequence.id)).map((s) => s.id)
  const orphanLabel = (sequence: Sequence): string => {
    const sameName = orphanIds.filter((id) => byId.get(id)?.name === sequence.name)
    const ordinal = sameName.length > 1 ? ` #${sameName.indexOf(sequence.id) + 1}` : ''
    return `${escapeName(sequence.name)}${ordinal}`
  }

  const containerCounts = new Map<string, number>()
  const count = (tracks: Doc['project']['tracks']) => {
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (!clip.sequenceId) continue
        containerCounts.set(clip.sequenceId, (containerCounts.get(clip.sequenceId) ?? 0) + 1)
      }
    }
  }
  count(doc.project.tracks)
  for (const sequence of sequences) count(sequence.tracks)

  const rows = sequences.map((sequence): SequenceBrowserRow => {
    const path = paths.get(sequence.id)
    if (path) {
      return {
        id: sequence.id,
        name: sequence.name,
        pathIds: path,
        pathLabel: path
          .map((id, index) => segmentLabel(index === 0 ? undefined : path[index - 1], id))
          .join(' / '),
        depth: path.length,
        trackCount: sequence.tracks.length,
        duration: sequenceDuration(sequence),
        containerCount: containerCounts.get(sequence.id) as number,
        reachable: true,
      }
    }
    return {
      id: sequence.id,
      name: sequence.name,
      pathIds: [sequence.id],
      pathLabel: orphanLabel(sequence),
      depth: 1,
      trackCount: sequence.tracks.length,
      duration: sequenceDuration(sequence),
      containerCount: containerCounts.get(sequence.id) ?? 0,
      reachable: false,
    }
  })

  // Escaping and sibling ordinals make labels unique for every normal case.
  // Shared or orphan paths can still coincide across different families; the
  // full id is the one suffix guaranteed unique by the project id invariant.
  for (;;) {
    const labelCounts = new Map<string, number>()
    for (const row of rows) {
      labelCounts.set(row.pathLabel, (labelCounts.get(row.pathLabel) ?? 0) + 1)
    }
    const colliding = rows.filter((row) => (labelCounts.get(row.pathLabel) as number) > 1)
    if (colliding.length === 0) break
    for (const row of colliding) row.pathLabel = `${row.pathLabel} [${row.id}]`
  }
  return rows
}

/**
 * Build a duplicate command batch without touching the doc. Track, clip, and
 * link ids are fresh; matte references inside the clone follow their tracks
 * and outside mattes drop. Child sequence references stay shared. The caller
 * applies the batch as one undo step; addClip owns cycle and lock refusal.
 */
export function planSequenceDuplicate(
  doc: Doc,
  sequenceId: string,
  ownerSequenceId: string | undefined,
  start: number,
): SequenceDuplicatePlan {
  const source = findSequence(doc, sequenceId)
  if (!source) return { error: 'Unknown sequence' }
  const sourceDuration = sequenceDuration(source)
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) {
    return { error: 'Sequence is empty' }
  }
  const owner = ownerSequenceId ? findSequence(doc, ownerSequenceId) : undefined
  if (ownerSequenceId && !owner) return { error: 'Unknown owner sequence' }
  const ownerTracks = owner ? owner.tracks : doc.project.tracks
  const videoLane = ownerTracks.find((track) => track.kind === 'video')
  if (!videoLane) return { error: 'No video lane' }
  if (!Number.isFinite(start) || start < 0) return { error: 'Invalid start' }
  const duration = Math.max(sourceDuration, MIN_CLIP_DURATION)
  if (start + duration > MAX_TIMELINE_SECONDS + 1e-6) {
    return { error: 'Container end is past the timeline limit' }
  }

  const trackIds = new Map(source.tracks.map((track) => [track.id, uid('track')]))
  const linkIds = new Map<string, string>()
  for (const track of source.tracks) {
    for (const clip of track.clips) {
      if (clip.linkId && !linkIds.has(clip.linkId)) linkIds.set(clip.linkId, uid('link'))
    }
  }

  const tracks = source.tracks.map((track) => {
    const copy = structuredClone(track)
    copy.id = trackIds.get(track.id) as string
    delete copy.groupId
    copy.clips = track.clips.map((clip) => {
      const cloned = structuredClone(clip)
      cloned.id = uid('clip')
      if (cloned.linkId) cloned.linkId = linkIds.get(cloned.linkId) as string
      if (cloned.effects) {
        const kept: NonNullable<Clip['effects']> = []
        for (const effect of cloned.effects) {
          if (effect.type !== 'trackMatte') {
            kept.push(effect)
            continue
          }
          const mapped = effect.trackId ? trackIds.get(effect.trackId) : undefined
          if (mapped) kept.push({ ...effect, trackId: mapped })
        }
        cloned.effects = kept.length > 0 ? kept : undefined
      }
      return cloned
    })
    return copy
  })

  const sequenceIdForClone = uid('seq')
  const sequence: Sequence = { id: sequenceIdForClone, name: source.name, tracks }
  const container: Clip = {
    id: uid('clip'),
    sequenceId: sequenceIdForClone,
    start,
    duration,
    inPoint: 0,
  }
  return {
    sequence,
    container,
    commands: [
      // A duplicated sequence must preserve legacy source-less recovery clips
      // hydration kept; only duplicate/recovery handoffs set this.
      { type: 'addSequence', sequence, allowEmptyClips: true },
      { type: 'addClip', trackId: videoLane.id, clip: container },
    ],
  }
}
