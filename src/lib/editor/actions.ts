import type { EditorCommand } from './commands'
import { firstFreeCaptionsName } from './commands'
import {
  activeTracks,
  createClip,
  createShapeClip,
  createTextClip,
  docDuration,
  findClip,
  firstTargetedTrack,
  sequenceTracks,
  trackKindForMedia,
  uid,
} from './factories'
import {
  DEFAULT_ADJUSTMENT_DURATION,
  DEFAULT_SHAPE_DURATION,
  DEFAULT_TEXT_DURATION,
  MAX_TIMELINE_SECONDS,
  MIN_CLIP_DURATION,
  MIN_SPLIT_HEADROOM,
} from './constants'
import { createShapeStyle } from './shapes'
import { type PlacementMode, type SourceRange } from './sequence-ops'
import {
  avPairCommands,
  clipFromAsset,
  pendingTrackId,
  planMediaPlacement,
  resolveMediaTarget,
  type PlacementOutcome,
} from './placement'
import {
  assetHasAudio,
  canLinkClips,
  linkedClips,
  resolveSelectionGroups,
  splitGroupIsUnlocked,
} from './links'
import {
  createMarker,
  markerFromSelection,
  reIdMarkers,
  sourceTimeForClipMarker,
  type MarkerSelection,
} from './markers'
import { clamp } from './time'
import {
  SEQUENCE_RANGE_EPSILON,
  sequenceRangeActive,
  sequenceRangeFor,
  sequenceRangeMin,
} from './sequence-range'
import { planJoinSelection } from './timeline-edit-plan'
import type { Clip, Doc, MediaAsset, ShapeKind, TextStyle } from './types'

/**
 * High-level UI actions that compose MULTIPLE commands into a single undoable
 * step (e.g. "create a track, then drop the clip onto it").
 * Call them with `store.apply(commandsToAddMedia(...))`.
 */

// ————— add-media routes —————
// The lane resolution, A/V pair builder, and source-window helpers live in
// `placement.ts`. These routes keep their existing signatures.

export function commandsToAddMedia(
  doc: Doc,
  asset: MediaAsset,
  start: number,
  trackId?: string,
  untargetedTrackIds: readonly string[] = [],
  sequenceId?: string,
): EditorCommand[] | null {
  if (!Number.isFinite(start)) return null
  const { target, newTrackId } = resolveMediaTarget(
    doc,
    asset,
    trackId,
    untargetedTrackIds,
    sequenceId,
  )
  if (!target) return null
  const commands: EditorCommand[] = []
  if (newTrackId) {
    commands.push({
      type: 'addTrack',
      kind: target.kind,
      trackId: newTrackId,
      ...(sequenceId ? { sequenceId } : {}),
    })
  }

  if (asset.kind === 'video' && assetHasAudio(asset)) {
    commands.push(
      ...avPairCommands(
        doc,
        asset,
        start,
        target.id,
        undefined,
        untargetedTrackIds,
        null,
        sequenceId,
      ),
    )
  } else {
    commands.push({ type: 'addClip', trackId: target.id, clip: clipFromAsset(asset, start) })
  }
  return commands
}

/**
 * Commands that drop media into a NEW track created at an exact z-position
 * (`atIndex` into the tracks array — 0 is the topmost compositing layer).
 * Powers the timeline's drop-between-tracks affordance: dragging media onto a
 * row edge (or the empty strip below the tracks) inserts the layer exactly
 * there — above, between or below existing tracks. One undoable batch.
 *
 * Video-with-audio assets place the A/V pair: the video part on the new layer
 * and the audio twin on the first audio track (creating one right BELOW the
 * new video layer when none exists — still an explicit placement, so the
 * convention sort is bypassed for both tracks).
 */
export function commandsToAddMediaInNewTrack(
  doc: Doc,
  asset: MediaAsset,
  start: number,
  atIndex: number,
  untargetedTrackIds: readonly string[] = [],
  sequenceId?: string,
): EditorCommand[] {
  if (!Number.isFinite(start)) return []
  const kind = trackKindForMedia(asset.kind)
  const newId = pendingTrackId()
  const commands: EditorCommand[] = [
    { type: 'addTrack', kind, trackId: newId, atIndex, ...(sequenceId ? { sequenceId } : {}) },
  ]

  if (asset.kind === 'video' && assetHasAudio(asset)) {
    commands.push(
      ...avPairCommands(
        doc,
        asset,
        start,
        newId,
        atIndex + 1,
        untargetedTrackIds,
        null,
        sequenceId,
      ),
    )
  } else {
    commands.push({ type: 'addClip', trackId: newId, clip: clipFromAsset(asset, start) })
  }
  return commands
}

/** Commands that add a text clip at `start`, creating a text track if needed. */
export function commandsToAddText(
  doc: Doc,
  start: number,
  untargetedTrackIds: readonly string[] = [],
  sequenceId?: string,
  // A picked title preset style (0.8.3): the clip is born styled, in the
  // same batch. Absent means the default style; the keyboard path passes
  // nothing, so `T` behavior is unchanged.
  style?: TextStyle,
): EditorCommand[] {
  if (!Number.isFinite(start)) return []
  const commands: EditorCommand[] = []
  let textTrack =
    firstTargetedTrack(doc, untargetedTrackIds, (t) => t.kind === 'text', sequenceId) ??
    sequenceTracks(doc, sequenceId).find((t) => t.kind === 'text')
  if (!textTrack) {
    const newId = pendingTrackId()
    commands.push({
      type: 'addTrack',
      kind: 'text',
      trackId: newId,
      ...(sequenceId ? { sequenceId } : {}),
    })
    textTrack = { id: newId, kind: 'text', name: '', clips: [] }
  }
  const clip = createTextClip({
    start: Math.max(0, start),
    duration: DEFAULT_TEXT_DURATION,
    ...(style ? { style: structuredClone(style) } : {}),
  })
  commands.push({ type: 'addClip', trackId: textTrack.id, clip })
  return commands
}

/**
 * Commands that add a shape clip at `start` (0.25.0), creating a video track
 * when none exists. Shapes are generated picture sources, so they live on a
 * video lane exactly like media.
 */
export function commandsToAddShape(
  doc: Doc,
  kind: ShapeKind,
  start: number,
  untargetedTrackIds: readonly string[] = [],
  sequenceId?: string,
): EditorCommand[] {
  if (!Number.isFinite(start)) return []
  const commands: EditorCommand[] = []
  let videoTrack =
    firstTargetedTrack(doc, untargetedTrackIds, (t) => t.kind === 'video', sequenceId) ??
    sequenceTracks(doc, sequenceId).find((t) => t.kind === 'video')
  if (!videoTrack) {
    const newId = pendingTrackId()
    commands.push({
      type: 'addTrack',
      kind: 'video',
      trackId: newId,
      ...(sequenceId ? { sequenceId } : {}),
    })
    videoTrack = { id: newId, kind: 'video', name: '', clips: [] }
  }
  const clip = createShapeClip({
    start: Math.max(0, start),
    duration: DEFAULT_SHAPE_DURATION,
    shape: createShapeStyle(kind),
  })
  commands.push({ type: 'addClip', trackId: videoTrack.id, clip })
  return commands
}

/**
 * Commands that add an adjustment layer at `start` on a new top video track.
 * One batch, so a rejected clip cannot leave an orphan lane and the store's
 * single `apply` records one undo entry.
 */
export function commandsToAddAdjustmentLayer(
  doc: Doc,
  start: number,
  sequenceId?: string,
): EditorCommand[] {
  if (!Number.isFinite(start)) return []
  const normalized = Math.max(0, start)
  // Strict: an epsilon over the cap would emit an end hydration cannot trim
  // back to MIN_CLIP_DURATION, so the saved adjustment would drop on reload.
  if (normalized + MIN_CLIP_DURATION > MAX_TIMELINE_SECONDS) return []
  const duration = Math.min(
    DEFAULT_ADJUSTMENT_DURATION,
    Math.max(MIN_CLIP_DURATION, MAX_TIMELINE_SECONDS - normalized),
  )
  const trackId = pendingTrackId()
  return [
    {
      type: 'addTrack',
      kind: 'video',
      trackId,
      atIndex: 0,
      ...(sequenceId ? { sequenceId } : {}),
    },
    {
      type: 'addClip',
      trackId,
      clip: createClip({ adjustment: true, start: normalized, duration }),
    },
  ]
}

/**
 * Fresh-track New Cue batch (0.8.5): a first-free Captions text track plus
 * one flagged cue at `start`, applied as ONE history entry. Plain `addTrack`
 * would name it T1, T2, …, so the batch renames it explicitly.
 */
export function commandsToAddCaptionCue(doc: Doc, start: number): EditorCommand[] {
  if (!Number.isFinite(start)) return []
  const newId = newTrackId()
  return [
    { type: 'addTrack', kind: 'text', trackId: newId },
    { type: 'renameTrack', trackId: newId, name: firstFreeCaptionsName(doc) },
    { type: 'addCaptionCue', trackId: newId, start },
  ]
}

/** Generates a fresh track id (used by UI actions that create tracks). */
export function newTrackId(): string {
  return uid('track')
}

// ————— A/V link-group operations (one undoable batch per action) —————

/** (Re-exported for backwards compatibility with UI/tests.) */
export { resolveSelectionGroups }

// ————— marker operations (0.5.5) —————

/**
 * Adds a marker at the playhead: a clip marker on the primary selected clip
 * (clamped into the clip's visible source span) when there is a selection,
 * otherwise a sequence marker at the playhead.
 */
export function commandsToAddMarker(
  doc: Doc,
  playhead: number,
  selectedIds: string[],
  activeSequencePath: readonly string[] = [],
): EditorCommand[] | null {
  const primaryId = selectedIds[0]
  const found = primaryId ? findClip(doc, primaryId) : undefined
  if (found && found.clip.adjustment !== true) {
    return [
      {
        type: 'addClipMarker',
        clipId: found.clip.id,
        marker: createMarker(sourceTimeForClipMarker(found.clip, playhead)),
      },
    ]
  }
  // A child sequence has no sequence-level markers of its own (0.8.1): adding
  // one there would land at the root, hidden while the child is open.
  if (activeSequencePath.length > 0) return null
  // A sequence marker cannot live past the sequence end (the playhead cannot
  // seek there, so navigation could never reach it).
  return [{ type: 'addSequenceMarker', marker: createMarker(clamp(playhead, 0, docDuration(doc))) }]
}

/** The delete command for a selected marker, or null when it no longer exists. */
export function commandsToDeleteMarker(
  doc: Doc,
  selection: MarkerSelection,
): EditorCommand[] | null {
  const marker = markerFromSelection(doc, selection)
  if (!marker) return null
  return selection.scope === 'sequence'
    ? [{ type: 'deleteSequenceMarker', markerId: marker.id }]
    : [{ type: 'deleteClipMarker', clipId: selection.clipId, markerId: marker.id }]
}

/**
 * Deletes the WHOLE link group of every selected clip. A linked A/V pair dies
 * together until the user explicitly unlinks it (Premiere behavior).
 */
export function commandsToDeleteClips(doc: Doc, clipIds: string[]): EditorCommand[] {
  return resolveSelectionGroups(doc, clipIds).map((clip) => ({
    type: 'deleteClip',
    clipId: clip.id,
  }))
}

/**
 * Deletes the selection AND closes the gap it leaves behind (Premiere
 * Shift+Delete / Ripple Delete): on every affected track, clips that start
 * after the removed material slide left by the removed span (overlap-safe —
 * removed intervals are merged first, as crossfades make clips overlap).
 */
export function commandsToRippleDeleteClips(
  doc: Doc,
  clipIds: string[],
  activeSequencePath: readonly string[] = [],
): EditorCommand[] | null {
  const members = resolveSelectionGroups(doc, clipIds)
  if (members.length === 0) return null
  const memberIds = new Set(members.map((c) => c.id))

  const commands: EditorCommand[] = members.map((clip) => ({
    type: 'deleteClip',
    clipId: clip.id,
  }))

  const EPS = 1e-6
  for (const track of activeTracks(doc, activeSequencePath)) {
    const removed = track.clips.filter((c) => memberIds.has(c.id))
    if (removed.length === 0) continue
    // Merge removed intervals (transitions make same-track clips overlap).
    const intervals: [number, number][] = []
    for (const [s, e] of removed
      .map((c) => [c.start, c.start + c.duration] as [number, number])
      .sort((a, b) => a[0] - b[0])) {
      const last = intervals[intervals.length - 1]
      if (last && s <= last[1] + EPS) last[1] = Math.max(last[1], e)
      else intervals.push([s, e])
    }
    for (const clip of track.clips) {
      if (memberIds.has(clip.id)) continue
      let delta = 0
      for (const [s, e] of intervals) {
        if (e <= clip.start + EPS) delta += e - s
      }
      if (delta > EPS) {
        commands.push({
          type: 'moveClip',
          clipId: clip.id,
          trackId: track.id,
          start: Math.max(0, clip.start - delta),
        })
      }
    }
  }
  return commands
}

/**
 * Splits every member of every selected link group that the playhead crosses;
 * each original group's right halves re-link with ONE fresh link id so split
 * pairs stay paired (left halves keep the original bond).
 * Returns null when the playhead crosses nothing.
 */
export function commandsToSplitClipsAt(
  doc: Doc,
  clipIds: string[],
  atTime: number,
): EditorCommand[] | null {
  return splitGroupMembers(doc, resolveSelectionGroups(doc, clipIds), atTime)
}

/**
 * Premiere "Add Edit" (Ctrl+K) with NO selection: splits every clip on every
 * unlocked track that the playhead crosses (link groups treated as units).
 * Locked lanes are skipped: because the cut is implicit across all tracks, one
 * locked crossing clip must not refuse the otherwise eligible clips. A linked
 * group with any locked member is skipped whole.
 */
export function commandsToSplitAllAt(
  doc: Doc,
  atTime: number,
  activeSequencePath: readonly string[] = [],
): EditorCommand[] | null {
  const all = activeTracks(doc, activeSequencePath)
    .flatMap((t) => t.clips)
    .filter((clip) => splitGroupIsUnlocked(doc, clip.id))
  return splitGroupMembers(
    doc,
    resolveSelectionGroups(
      doc,
      all.map((c) => c.id),
    ),
    atTime,
  )
}

/**
 * Join Clips (0.22.0): resolves the selection into two same-source link groups
 * and emits ONE join command. The command re-expands both groups and merges
 * them lane by lane, so an A/V pair joins both halves or refuses the batch.
 * Null when the selection cannot be joined safely; the planner is the one
 * answer the menu enablement and this route share.
 */
export function commandsToJoinClips(doc: Doc, clipIds: string[]): EditorCommand[] | null {
  const plan = planJoinSelection(doc, clipIds)
  if (!plan.ok) return null
  const [first] = plan.pairs
  if (!first) return null
  return [{ type: 'joinClips', clipId: first.previousId, nextId: first.nextId }]
}

function splitGroupMembers(doc: Doc, members: Clip[], atTime: number): EditorCommand[] | null {
  const splittable = members.filter(
    (c) =>
      atTime > c.start + MIN_SPLIT_HEADROOM && atTime < c.start + c.duration - MIN_SPLIT_HEADROOM,
  )
  if (splittable.length === 0) return null
  // One fresh link id per ORIGINAL group — the right halves of each group
  // re-link with each other, never across groups.
  const rightLinkByGroup = new Map<string, string>()
  return splittable.map((clip) => {
    const isLinked = !!clip.linkId
    let rightLinkId: string | undefined
    if (isLinked && clip.linkId) {
      let fresh = rightLinkByGroup.get(clip.linkId)
      if (!fresh) {
        fresh = uid('link')
        rightLinkByGroup.set(clip.linkId, fresh)
      }
      rightLinkId = fresh
    }
    return {
      type: 'splitClip',
      clipId: clip.id,
      atTime,
      ...(rightLinkId ? { rightLinkId } : {}),
    }
  })
}

/**
 * Duplicates the whole selection right after itself (butt-to-tail per
 * member). Each original link group's copies share a FRESH linkId so the
 * duplicate pair is linked independently of the source; unlinked clips stay
 * unlinked.
 */
export function commandsToDuplicateClips(doc: Doc, clipIds: string[]): EditorCommand[] | null {
  const members = resolveSelectionGroups(doc, clipIds)
  if (members.length === 0) return null
  const freshLinkByGroup = new Map<string, string>()
  return members.map((clip) => {
    let linkId: string | undefined
    if (clip.linkId) {
      let fresh = freshLinkByGroup.get(clip.linkId)
      if (!fresh) {
        fresh = uid('link')
        freshLinkByGroup.set(clip.linkId, fresh)
      }
      linkId = fresh
    }
    return {
      type: 'addClip',
      trackId: requireTrackIdOf(doc, clip.id),
      clip: {
        ...structuredClone(clip),
        id: uid('clip'),
        start: clip.start + clip.duration,
        ...(linkId ? { linkId } : {}),
        // Fresh marker ids too: the original keeps its markers, and shared ids
        // would make delete/edit on one copy leave the twin behind and drop
        // the twin from snap exclusion (`excludeMarkerId` matches by id).
        markers: reIdMarkers(clip.markers),
      },
    }
  })
}

/** Unlinks EVERY distinct link group represented in the selection. */
export function commandsToUnlinkClips(doc: Doc, clipIds: string[]): EditorCommand[] | null {
  const members = resolveSelectionGroups(doc, clipIds)
  if (members.length === 0) return null
  // One unlinkClip per DISTINCT group — the command clears the whole group.
  const anchors = new Map<string, string>()
  for (const clip of members) {
    if (clip.linkId && !anchors.has(clip.linkId)) anchors.set(clip.linkId, clip.id)
  }
  if (anchors.size === 0) return null
  return [...anchors.values()].map((clipId) => ({ type: 'unlinkClip', clipId }))
}

/**
 * Links the given selected clips into ONE group (Premiere: Shift+click the
 * video and audio clips, then Ctrl+L / right-click > Link). Returns null
 * when the selection cannot be linked (fewer than 2 clips, text clips, or
 * everything already in a single group).
 */
export function commandsToLinkClips(doc: Doc, clipIds: string[]): EditorCommand[] | null {
  if (!canLinkClips(doc, clipIds)) return null
  return [{ type: 'linkClips', clipIds: [...clipIds] }]
}

function requireTrackIdOf(doc: Doc, clipId: string): string {
  const found = findClip(doc, clipId)
  if (!found) throw new Error(`Clip ${clipId} not found`)
  return found.track.id
}

/**
 * A lane-drop placement in insert or overwrite mode: the shared planner owns
 * lane resolution, the displacement plan, and the placed clip or A/V pair.
 * `place` mode delegates to `commandsToAddMedia` (today's behavior, including
 * its silent lane relocation).
 */
export function commandsToPlaceMedia(
  doc: Doc,
  asset: MediaAsset,
  start: number,
  mode: PlacementMode,
  trackId?: string,
  untargetedTrackIds: readonly string[] = [],
  sequenceId?: string,
): PlacementOutcome {
  if (!Number.isFinite(start)) return { commands: null, refusal: 'time' }
  if (mode === 'place') {
    const commands = commandsToAddMedia(doc, asset, start, trackId, untargetedTrackIds, sequenceId)
    return commands ? { commands, refusal: null } : { commands: null, refusal: 'span' }
  }
  return planMediaPlacement(doc, asset, start, mode, {
    trackId,
    untargetedTrackIds,
    sequenceId,
  })
}

/**
 * Three-point placement from the Source monitor: the marked source range (or
 * the whole asset) lands at the sequence playhead in insert or overwrite
 * mode. The lane resolution is the targeting rule (no pointed lane on this
 * route); images ignore `range`. Both halves of an A/V pair receive the SAME
 * window, so the pair stays aligned.
 */
export function commandsToPlaceSource(
  doc: Doc,
  asset: MediaAsset,
  start: number,
  mode: PlacementMode,
  range: SourceRange | null,
  untargetedTrackIds: readonly string[] = [],
  sequenceId?: string,
): PlacementOutcome {
  // `place` is not a Source-monitor mode; the route has always treated every
  // non-insert mode as overwrite.
  return planMediaPlacement(doc, asset, start, mode === 'insert' ? 'insert' : 'overwrite', {
    range,
    untargetedTrackIds,
    sequenceId,
  })
}

// Re-exported for the add-media routes and existing callers/tests. The leaf
// definitions live in `placement.ts` and `factories.ts`.
export {
  avPairCommands,
  clipDurationFor,
  clipFromAsset,
  planMediaPlacement,
  resolveAudioTwinTrack,
  resolveMediaTarget,
  type MediaPlacementOptions,
  type PlacementOutcome,
  type SourceWindow,
} from './placement'
export { trackFitsAsset, trackKindForMedia } from './factories'

// ————— compound clips (0.8.1) —————

/**
 * Commands that fold the selected clips into a compound clip (one undoable
 * batch). The container replaces the selection in place on the selected
 * clips' video lane; when the selection was audio or text only it lands on the
 * first video lane. Returns null when the selection is empty, spans more than
 * one sequence, or the owning sequence has no video lane to host the container.
 * The cycle, depth and single-owner guards live in the command itself, so every
 * caller pays them.
 */
export function commandsToCreateCompoundClip(
  doc: Doc,
  clipIds: string[],
  name?: string,
): EditorCommand[] | null {
  const found = clipIds
    .map((id) => findClip(doc, id))
    .filter((f): f is NonNullable<typeof f> => f !== undefined)
  if (found.length === 0) return null
  const owner = found[0].sequenceId
  if (found.some((f) => f.sequenceId !== owner)) return null

  const videoLanes = sequenceTracks(doc, owner).filter((t) => t.kind === 'video')
  if (videoLanes.length === 0) return null
  const selectedIds = new Set(found.map((f) => f.clip.id))
  const sourceVideo = videoLanes.find((t) => t.clips.some((c) => selectedIds.has(c.id)))
  const trackId = (sourceVideo ?? videoLanes[0]).id

  return [
    {
      type: 'createCompoundClip',
      clipIds: found.map((f) => f.clip.id),
      trackId,
      ...(name ? { name } : {}),
    },
  ]
}

// ————— root sequence In/Out range (0.33.0) —————

/**
 * Mark the root sequence In at the playhead. The mark is clamped to leave room
 * for one frame before the current Out (or the sequence end). A sequence
 * shorter than one frame has no representable range and returns null.
 */
export function commandsToMarkSequenceIn(doc: Doc, playhead: number): EditorCommand[] | null {
  if (!Number.isFinite(playhead)) return null
  const duration = docDuration(doc)
  const min = sequenceRangeMin(doc)
  if (!(duration >= min)) return null
  // A trim can leave the stored Out past the new sequence end, and a rate
  // change can leave it below one frame. Clamp the effective Out into the
  // representable window before deriving maxIn, or Mark In refuses until the
  // range is cleared. A still-valid Out is left untouched.
  const out = Math.min(Math.max(sequenceRangeFor(doc).end, min), duration)
  const maxIn = out - min
  const sequenceIn = clamp(playhead, 0, maxIn)
  // Emit any repair in the same command so the batch passes validation.
  const storedOut = doc.project.sequenceOut
  const sequenceOut =
    storedOut !== undefined &&
    (storedOut > duration + SEQUENCE_RANGE_EPSILON ||
      storedOut < sequenceIn + min - SEQUENCE_RANGE_EPSILON)
      ? clamp(storedOut, sequenceIn + min, duration)
      : undefined
  return [
    {
      type: 'setSequenceRange',
      sequenceIn,
      ...(sequenceOut !== undefined ? { sequenceOut } : {}),
    },
  ]
}

/** Mark the root sequence Out at the playhead, leaving one frame after In. */
export function commandsToMarkSequenceOut(doc: Doc, playhead: number): EditorCommand[] | null {
  if (!Number.isFinite(playhead)) return null
  const duration = docDuration(doc)
  const min = sequenceRangeMin(doc)
  if (!(duration >= min)) return null
  const start = Math.min(sequenceRangeFor(doc).start, duration - min)
  if (start < 0) return null
  const sequenceOut = clamp(playhead, start + min, duration)
  // The same trim can leave the stored In past the new sequence end. Clamp it
  // against the new Out so the batch is accepted; keep a valid In unchanged.
  const storedIn = doc.project.sequenceIn
  const sequenceIn =
    storedIn !== undefined &&
    (storedIn < -SEQUENCE_RANGE_EPSILON || storedIn > sequenceOut - min + SEQUENCE_RANGE_EPSILON)
      ? clamp(storedIn, 0, sequenceOut - min)
      : undefined
  return [
    {
      type: 'setSequenceRange',
      sequenceOut,
      ...(sequenceIn !== undefined ? { sequenceIn } : {}),
    },
  ]
}

/** Clear both root sequence marks; null when no range is set. */
export function commandsToClearSequenceRange(doc: Doc): EditorCommand[] | null {
  if (!sequenceRangeActive(doc)) return null
  return [{ type: 'setSequenceRange', sequenceIn: null, sequenceOut: null }]
}
