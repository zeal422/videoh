import {
  BLUR_SHUTTER_MAX,
  BLUR_SHUTTER_MIN,
  CHROMA_BLEND_MAX,
  CHROMA_BLEND_MIN,
  CHROMA_CLIP_MAX,
  CHROMA_CLIP_MIN,
  CHROMA_DESPILL_MAX,
  CHROMA_DESPILL_MIN,
  CHROMA_SIMILARITY_MAX,
  CHROMA_SIMILARITY_MIN,
  CROP_FEATHER_MAX,
  CROP_FEATHER_MIN,
  CROP_MAX,
  CROP_MIN,
  EQ_DB_MAX,
  EQ_DB_MIN,
  FPS_MAX,
  FPS_MIN,
  KEYFRAME_PROPERTY_BOUNDS,
  MAX_SEQUENCE_DEPTH,
  MAX_TIMELINE_SECONDS,
  MEDIA_FOLDER_NAME_MAX,
  MEDIA_FOLDERS_MAX,
  MIN_CLIP_DURATION,
  OPACITY_MAX,
  OPACITY_MIN,
  PROJECT_MAX_H,
  PROJECT_MAX_W,
  PROJECT_MIN_H,
  PROJECT_MIN_W,
  ROTATION_MAX,
  ROTATION_MIN,
  SCALE_MAX,
  SCALE_MIN,
  SPEED_MAX,
  SPEED_MIN,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  TINT_MAX,
  TINT_MIN,
  TRACK_GROUPS_MAX,
} from './constants'
import { parseKeyColor } from './chroma-key'
import {
  adjustmentClipViolations,
  compoundClipViolations,
  shapeClipViolations,
} from './clip-invariants'
import {
  isBlendMode,
  isEffectKeyframable,
  resolveMatteTrack,
  sanitizeEffectKeyframes,
} from './effects'
import {
  clampPropertyValue,
  isAnimatableProperty,
  isKeyframeInterpolation,
  sanitizeKeyframes,
} from './keyframes'
import {
  LUT_LIBRARY_MAX_CHARS,
  LUT_MAX_SIZE_1D,
  LUT_MAX_SIZE_3D,
  base64ToBytes,
  lutGridByteLength,
} from './lut'
import { sanitizeSequenceRangeField } from './sequence-range'
import { eqIsNeutral, sanitizeTrackEq, sanitizeTrackPan } from './audio-mixer'
import { stableTextHash } from './retention'
import { applyMarkerPatch, isMarkerColor } from './markers'
import {
  isValidContentHash,
  isValidMediaFolderId,
  isValidProjectId,
  isValidWaveformPeaks,
  recoveredProjectId,
  sanitizeGain,
  sanitizeThumbnail,
  sanitizeTransitionDuration,
} from './project-validation'
import {
  TEXT_PRESET_FONT_MAX,
  TEXT_PRESET_FONT_MIN,
  createBuiltinTextPresets,
  createDefaultTextStyle,
  findMedia,
  findSequence,
  laneKindFits,
  sanitizePresetStyle,
  uid,
} from './factories'
import { sanitizeFontFamily, sanitizeProjectFont } from './fonts'
import { sanitizeShape } from './shapes'
import { sanitizeBrandKit } from './brand-kit'
import { sanitizeTransitionOut } from './transition'
import { normalizeProjectTrackGroups, sanitizeTrackGroup } from './track-groups'
import { clamp } from './time'
import type {
  AnimStaticProperty,
  BrandKit,
  Clip,
  Doc,
  EffectEntry,
  Keyframe,
  KeyframeDefaults,
  KeyframeMap,
  KeyframeProperty,
  LutKind,
  Marker,
  MediaAsset,
  MediaFolder,
  Project,
  ProjectFont,
  ProjectLut,
  Sequence,
  TextPreset,
  Track,
  TrackGroup,
  TrackKind,
} from './types'

/**
 * Project serialization: `Doc` → JSON file (and back).
 *
 * `MediaAsset.url` (object URLs) can never persist across sessions, so it is
 * stripped on save. On load, assets without a URL are flagged `missing: true`
 * and rendered as "offline" in the UI until the user relinks them.
 */

/**
 * v2 added markers (0.5.5); v3 added the LUT library (0.7.0); v4 added
 * compound-clip sequences (0.8.1); v5 added the per-asset media content hash
 * (0.23.0); v6 added clip rotation and the flip pair (0.24.0); v7 added the
 * project font library and shape clips (0.25.0); v8 added track groups and the
 * brand kit (0.26.0); v9 added the static stretch pair (0.29.5); v10 added the
 * root sequence In/Out range (0.33.0); v11 added flat media folders and pinned
 * assets (0.34.0); v12 added audio-track gain and pan (0.35.0); v13 added
 * adjustment layers (0.36.0). The loader accepts every version from 1 up to the
 * current one, so older files load with the newer features absent; only files
 * from a NEWER app version are refused.
 */
export const SERIALIZATION_VERSION = 14
export const PROJECT_FILE_EXTENSION = '.veproj.json'

export interface SerializedMedia {
  id: string
  name: string
  kind: string
  duration: number
  width: number
  height: number
  thumbnail?: string
  hasAudio?: boolean
  waveformPeaks?: number[]
  missing?: boolean
  /** SHA-256 of the stored source bytes (0.23.0); absent for a session-only asset. */
  contentHash?: string
  /** Stored media folder id (0.34.0); absent for unfiled. */
  folderId?: string
  /** Pinned in the media bin (0.34.0); written only when true. */
  favorite?: boolean
}

export interface SerializedDoc {
  version: number
  savedAt: string
  project: Project
  media: SerializedMedia[]
}

export class SerializationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SerializationError'
  }
}

/** Strips non-serializable fields (object URLs) from the doc. */
export function serializeDoc(doc: Doc, savedAt = new Date().toISOString()): SerializedDoc {
  const folderIds = new Set((doc.project.mediaFolders ?? []).map((folder) => folder.id))
  return {
    version: SERIALIZATION_VERSION,
    savedAt,
    project: structuredClone(doc.project),
    media: doc.media.map((m) => ({
      id: m.id,
      name: m.name,
      kind: m.kind,
      duration: m.duration,
      width: m.width,
      height: m.height,
      ...(m.thumbnail ? { thumbnail: m.thumbnail } : {}),
      ...(m.hasAudio !== undefined ? { hasAudio: m.hasAudio } : {}),
      ...(m.waveformPeaks ? { waveformPeaks: m.waveformPeaks } : {}),
      // Only a valid path-safe key is persisted; a malformed hash would name
      // nothing the store can read, so it is dropped instead of round-tripped.
      ...(isValidContentHash(m.contentHash) ? { contentHash: m.contentHash } : {}),
      ...(m.folderId && folderIds.has(m.folderId) ? { folderId: m.folderId } : {}),
      ...(m.favorite === true ? { favorite: true } : {}),
    })),
  }
}

/** Parses + validates serialized JSON text into a Doc. Throws SerializationError. */
export function parseSerializedDoc(text: string): {
  doc: Doc
  missingMediaIds: string[]
  warnings: string[]
} {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new SerializationError('File is not valid JSON')
  }
  // A legacy file has no durable document id. Derive one from the file text so
  // reopening the unchanged original keeps its session version history; a
  // save persists the id and later edits keep it.
  return deserializeDoc(data, `doc_legacy_${stableTextHash(text)}`)
}

/**
 * Migration counters for values a previous release accepted that the current
 * timeline cap cannot represent. One warning per class is surfaced to the
 * user; the file itself is never rewritten until they save.
 */
interface HydrationStats {
  trimmedClips: number
  droppedOverCapClips: number
  droppedOverflowClips: number
  droppedMarkers: number
  droppedInvalidClips: number
  droppedLaneClips: number
  droppedSourceLessClips: number
  droppedAdjustmentFlags: number
  droppedAdjustmentEffects: number
  droppedMediaFolders: number
}

interface HydrationSideMaps {
  /** Raw material-key validity, before the sweeps can clear a dangling id. */
  rawMaterial: WeakMap<Clip, 'valid' | 'malformed' | 'none'>
  /** A raw `adjustment` field that was present but not exactly `true`. */
  nonTrueAdjustment: WeakSet<Clip>
}

function hydrationWarnings(stats: HydrationStats): string[] {
  const warnings: string[] = []
  if (stats.trimmedClips > 0) {
    warnings.push(
      `Trimmed ${stats.trimmedClips} clip${stats.trimmedClips === 1 ? '' : 's'} to the ${MAX_TIMELINE_SECONDS / 3600}-hour timeline limit.`,
    )
  }
  if (stats.droppedOverCapClips > 0) {
    warnings.push(
      `Dropped ${stats.droppedOverCapClips} clip${stats.droppedOverCapClips === 1 ? '' : 's'} that started past the ${MAX_TIMELINE_SECONDS / 3600}-hour timeline limit.`,
    )
  }
  if (stats.droppedOverflowClips > 0) {
    warnings.push(
      `Dropped ${stats.droppedOverflowClips} clip${stats.droppedOverflowClips === 1 ? '' : 's'} whose end overflowed the supported timeline range.`,
    )
  }
  if (stats.droppedMarkers > 0) {
    warnings.push(
      `Dropped ${stats.droppedMarkers} marker${stats.droppedMarkers === 1 ? '' : 's'} past the ${MAX_TIMELINE_SECONDS / 3600}-hour timeline limit.`,
    )
  }
  if (stats.droppedInvalidClips > 0) {
    warnings.push(
      `Dropped ${stats.droppedInvalidClips} malformed shape clip${stats.droppedInvalidClips === 1 ? '' : 's'}.`,
    )
  }
  if (stats.droppedLaneClips > 0) {
    warnings.push(
      `Dropped ${stats.droppedLaneClips} clip${stats.droppedLaneClips === 1 ? '' : 's'} that ${stats.droppedLaneClips === 1 ? 'does not fit its' : 'do not fit their'} track kind.`,
    )
  }
  if (stats.droppedSourceLessClips > 0) {
    warnings.push(
      `Dropped ${stats.droppedSourceLessClips} clip${stats.droppedSourceLessClips === 1 ? '' : 's'} with no valid source or attached data.`,
    )
  }
  if (stats.droppedAdjustmentFlags > 0) {
    warnings.push(
      `Removed ${stats.droppedAdjustmentFlags} invalid adjustment flag${stats.droppedAdjustmentFlags === 1 ? '' : 's'}.`,
    )
  }
  if (stats.droppedAdjustmentEffects > 0) {
    warnings.push(
      `Removed ${stats.droppedAdjustmentEffects} effect${stats.droppedAdjustmentEffects === 1 ? '' : 's'} that an adjustment layer cannot use.`,
    )
  }
  if (stats.droppedMediaFolders > 0) {
    warnings.push(
      `Dropped ${stats.droppedMediaFolders} media folder${stats.droppedMediaFolders === 1 ? '' : 's'} that could not be loaded.`,
    )
  }
  return warnings
}

/** Validates an unknown parsed value and converts it into a live Doc. */
export function deserializeDoc(
  data: unknown,
  legacyDocumentId?: string,
): {
  doc: Doc
  missingMediaIds: string[]
  warnings: string[]
} {
  if (typeof data !== 'object' || data === null) {
    throw new SerializationError('Invalid project file: root is not an object')
  }
  const obj = data as Record<string, unknown>
  const version = obj.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new SerializationError(`Unsupported project version: ${String(version)}`)
  }
  if (version > SERIALIZATION_VERSION) {
    throw new SerializationError(
      `Unsupported project version: ${String(version)}. This project was made by a newer version of videoh; update the app to open it.`,
    )
  }
  const projectRaw = obj.project as Record<string, unknown> | undefined
  if (!projectRaw || !Array.isArray(projectRaw.tracks)) {
    throw new SerializationError('Invalid project file: missing project tracks')
  }

  const stats: HydrationStats = {
    trimmedClips: 0,
    droppedOverCapClips: 0,
    droppedOverflowClips: 0,
    droppedMarkers: 0,
    droppedInvalidClips: 0,
    droppedLaneClips: 0,
    droppedSourceLessClips: 0,
    droppedAdjustmentFlags: 0,
    droppedAdjustmentEffects: 0,
    droppedMediaFolders: 0,
  }
  const side: HydrationSideMaps = {
    rawMaterial: new WeakMap(),
    nonTrueAdjustment: new WeakSet(),
  }
  const supportsMediaOrganization = version >= 11
  const projectFolders = supportsMediaOrganization
    ? hydrateMediaFolders(projectRaw.mediaFolders, stats)
    : undefined
  const folderIds = new Set((projectFolders ?? []).map((folder) => folder.id))
  const media: MediaAsset[] = (Array.isArray(obj.media) ? obj.media : []).map((raw) =>
    hydrateMedia(raw as Record<string, unknown>, folderIds, supportsMediaOrganization),
  )

  const projectMarkers = hydrateMarkers(projectRaw.markers, stats)
  const projectDefaults = hydrateKeyframeDefaults(projectRaw.keyframeDefaults)
  const projectLuts = hydrateLuts(projectRaw.luts)
  const projectSequences = hydrateSequences(projectRaw.sequences, media, stats, version, side)
  const projectPresets = hydrateTextPresets(projectRaw.textPresets)
  const projectFonts = hydrateProjectFonts(projectRaw.fonts)
  const projectGroups = hydrateTrackGroups(projectRaw.trackGroups)
  const projectBrandKit = hydrateBrandKit(projectRaw.brandKit)
  const projectId =
    projectRaw.id === undefined
      ? 'proj_loaded'
      : isValidProjectId(projectRaw.id)
        ? projectRaw.id
        : recoveredProjectId(projectRaw.id)
  // The same clamps `setProjectSettings` applies: a hand-edited file cannot
  // install a value the UI would reject. Without them a hostile fps makes
  // the export frame count Infinity (the render loop never terminates) and a
  // hostile width lands on canvas.width unchecked.
  const projectWidth = clamp(
    Math.round(numOr(projectRaw.width, 1920)),
    PROJECT_MIN_W,
    PROJECT_MAX_W,
  )
  const projectHeight = clamp(
    Math.round(numOr(projectRaw.height, 1080)),
    PROJECT_MIN_H,
    PROJECT_MAX_H,
  )
  const projectFps = clamp(Math.round(numOr(projectRaw.fps, 30)), FPS_MIN, FPS_MAX)
  const projectRange = hydrateSequenceRange(projectRaw.sequenceIn, projectRaw.sequenceOut)
  const project: Project = {
    id: projectId,
    // A missing or blank identity regenerates once; every save then persists
    // it, so version history stays attached to this document across reloads.
    documentId: (() => {
      const raw = typeof projectRaw.documentId === 'string' ? projectRaw.documentId.trim() : ''
      return raw && raw.length <= 160 && !/[\u0000-\u001f\u007f]/.test(raw)
        ? raw
        : (legacyDocumentId ?? uid('doc'))
    })(),
    name: typeof projectRaw.name === 'string' ? projectRaw.name : 'Imported Project',
    width: projectWidth,
    height: projectHeight,
    fps: projectFps,
    ...projectRange,
    ...(projectMarkers ? { markers: projectMarkers } : {}),
    ...(projectDefaults ? { keyframeDefaults: projectDefaults } : {}),
    ...(projectLuts ? { luts: projectLuts } : {}),
    ...(projectSequences ? { sequences: projectSequences } : {}),
    ...(projectPresets ? { textPresets: projectPresets } : {}),
    ...(projectFonts ? { fonts: projectFonts } : {}),
    ...(projectGroups ? { trackGroups: projectGroups } : {}),
    ...(projectBrandKit ? { brandKit: projectBrandKit } : {}),
    ...(projectFolders ? { mediaFolders: projectFolders } : {}),
    tracks: hydrateTracks(projectRaw.tracks, media, stats, version, side),
  }

  // Group membership is resolved only once every owner track list exists:
  // dangling ids clear, a group spanning sequences keeps its first owner's
  // members, and a group left empty disappears.
  normalizeProjectTrackGroups(project)

  // Identity is the invariant the recursive lookups rest on: a repeated track,
  // clip or sequence id would resolve the wrong object, so the file is refused
  // (no regeneration, which would silently repoint references).
  assertUniqueIds(project)
  assertUniqueMediaIds(media)
  // A compound clip's shape is mutually exclusive with media, text and
  // retiming: a file that carries both is malformed and refused.
  assertCompoundShapes(project)
  // A shape clip is likewise exclusive with media, text, captions, compounds,
  // audio-only fields, and retiming.
  assertShapeClips(project)
  // Link groups are sequence-local: a link id shared across sequences has no
  // safe move semantics and is refused.
  assertLinkScopes(project)
  // The graph the render, duration and id walks traverse must be acyclic and
  // within the nesting limit; both are refused rather than trusted.
  assertSequenceGraph(project)

  const mediaIds = new Set(media.map((m) => m.id))
  const lutIds = new Set((project.luts ?? []).map((l) => l.id))
  const sequenceIds = new Set((project.sequences ?? []).map((s) => s.id))
  const missingMediaIds = media.filter((m) => m.missing).map((m) => m.id)
  // Clips whose media did not survive the round-trip also count as missing refs
  // (and the same for a lutId naming no library entry: a dangling reference
  // must hydrate to nothing, never to a url() that names no mounted node). A
  // compound clip naming no sequence is dropped with one warning, matching the
  // LUT-hydration policy.
  let droppedCompound = false
  const sweep = (tracks: Track[]) => {
    for (const track of tracks) {
      track.clips = track.clips.filter((clip) => {
        if (clip.mediaId !== undefined && !mediaIds.has(clip.mediaId)) {
          clip.mediaId = undefined
        }
        if (clip.lutId !== undefined && !lutIds.has(clip.lutId)) clip.lutId = undefined
        if (clip.sequenceId && !sequenceIds.has(clip.sequenceId)) {
          droppedCompound = true
          return false
        }
        return true
      })
    }
  }
  sweep(project.tracks)
  for (const sequence of project.sequences ?? []) sweep(sequence.tracks)
  if (droppedCompound) {
    console.warn('[serialization] dropped a compound clip whose referenced sequence is missing')
  }
  const doc: Doc = { project, media }
  // Lane-kind compatibility needs the assembled doc. The shared `laneKindFits`
  // predicate is deliberately narrower than `clipFitsTrack`: hydration's
  // existing contract keeps a clip whose media did not survive (the sweep
  // clears the dangling mediaId) and keeps an empty text clip on its text lane.
  // Only a material/lane disagreement is dropped, and the command layer uses
  // the same predicate for a supplied sequence so accepted clips round-trip.
  const dropLaneClips = (tracks: Track[]) => {
    for (const track of tracks) {
      const before = track.clips.length
      track.clips = track.clips.filter((clip) => laneKindFits(doc, clip, track))
      stats.droppedLaneClips += before - track.clips.length
    }
  }
  dropLaneClips(project.tracks)
  for (const sequence of project.sequences ?? []) dropLaneClips(sequence.tracks)
  // Adjustment layers may keep only crop and chroma key. Filter before the
  // silent matte sweep so a track matte on an adjustment is counted, not
  // quietly swallowed.
  const trimAdjustmentEffects = (tracks: Track[]) => {
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (clip.adjustment !== true || !clip.effects) continue
        const before = clip.effects.length
        clip.effects = clip.effects.filter((e) => e.type === 'crop' || e.type === 'chromaKey')
        stats.droppedAdjustmentEffects += before - clip.effects.length
        if (clip.effects.length === 0) clip.effects = undefined
      }
    }
  }
  trimAdjustmentEffects(project.tracks)
  for (const sequence of project.sequences ?? []) trimAdjustmentEffects(sequence.tracks)
  // Matte references need the ASSEMBLED track lists (a clip hydrates before
  // any complete list exists, and sequences hydrate before root tracks), so
  // unresolvable entries drop here, not in hydrateClip: unknown track, a
  // track in another sequence, or one no longer above the clip's track.
  const dropBadMattes = (tracks: Track[]) => {
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (!clip.effects) continue
        clip.effects = clip.effects.filter(
          (e) =>
            e.type !== 'trackMatte' ||
            resolveMatteTrack(doc, clip.id, e as Extract<EffectEntry, { type: 'trackMatte' }>) !==
              undefined,
        )
        if (clip.effects.length === 0) clip.effects = undefined
      }
    }
  }
  dropBadMattes(project.tracks)
  for (const sequence of project.sequences ?? []) dropBadMattes(sequence.tracks)
  // A surviving adjustment may contain only the allowed fields. Hydration has
  // installed everything it could, so a remaining violation is fatal: no
  // warning, no repair, the file did not come from this build.
  const assertAdjustmentFields = (tracks: Track[]) => {
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (adjustmentClipViolations(clip)) {
          throw new SerializationError('Adjustment clip carries incompatible fields')
        }
      }
    }
  }
  assertAdjustmentFields(project.tracks)
  for (const sequence of project.sequences ?? []) assertAdjustmentFields(sequence.tracks)
  // Legacy bare clips are preserved; only a clip with neither surviving
  // content nor a valid raw material key is a malformed ghost worth dropping.
  // The raw side map keeps a dangling media id as recovery content after the
  // media sweep clears it.
  const applySurvivingContent = (tracks: Track[]) => {
    for (const track of tracks) {
      track.clips = track.clips.filter((clip) => {
        const rawKind = side.rawMaterial.get(clip) ?? 'none'
        const content = rawKind === 'valid' || clipHasSurvivingContent(doc, clip)
        if (!content && rawKind === 'malformed') {
          stats.droppedSourceLessClips += 1
          return false
        }
        if (side.nonTrueAdjustment.has(clip)) stats.droppedAdjustmentFlags += 1
        return true
      })
    }
  }
  applySurvivingContent(project.tracks)
  for (const sequence of project.sequences ?? []) applySurvivingContent(sequence.tracks)

  return { doc, missingMediaIds, warnings: hydrationWarnings(stats) }
}

/**
 * Hydrates the root sequence range. A valid single mark survives, so a user
 * can save Mark In without Mark Out. A finite pair also survives when a
 * project-rate change makes it shorter than one frame: dropping both authored
 * marks would lose the user's range, and `sequenceRangeError` already blocks
 * export until it is corrected. An inverted pair still drops both because no
 * command can author it, so it is file corruption rather than a repairable
 * range.
 */
function hydrateSequenceRange(
  rawIn: unknown,
  rawOut: unknown,
): Pick<Project, 'sequenceIn' | 'sequenceOut'> {
  const inValue = sanitizeSequenceRangeField(rawIn)
  const outValue = sanitizeSequenceRangeField(rawOut)
  const sequenceIn = typeof inValue === 'number' ? inValue : undefined
  const sequenceOut = typeof outValue === 'number' ? outValue : undefined
  if (sequenceIn !== undefined && sequenceOut !== undefined && sequenceOut < sequenceIn) return {}
  return {
    ...(sequenceIn !== undefined ? { sequenceIn } : {}),
    ...(sequenceOut !== undefined ? { sequenceOut } : {}),
  }
}

/** Hydrates a track list (root or a compound sequence). */
function hydrateTracks(
  rawTracks: unknown,
  media: MediaAsset[],
  stats: HydrationStats,
  version: number,
  side: HydrationSideMaps,
): Track[] {
  return (Array.isArray(rawTracks) ? (rawTracks as Record<string, unknown>[]) : []).map((t) => {
    const kind = (t.kind === 'audio' || t.kind === 'text' ? t.kind : 'video') as TrackKind
    const rawName = typeof t.name === 'string' ? t.name.trim() : ''
    const name = rawName || 'Track'
    const gain = version >= 12 && kind === 'audio' ? sanitizeGain(t.gain) : undefined
    const pan = version >= 12 && kind === 'audio' ? sanitizeTrackPan(t.pan) : undefined
    const eq = version >= 14 && kind === 'audio' ? sanitizeTrackEq(t.eq) : undefined
    const compressor = version >= 14 && kind === 'audio' && t.compressor === true
    const denoise = version >= 14 && kind === 'audio' && t.denoise === true
    // 0.18.0 autoName. An explicit false is the only way to pin a custom
    // name; otherwise a name matching `^[VAT]\d+$` is editor-generated and
    // may renumber. Legacy files have no flag, so they take that fallback.
    const autoName = t.autoName === false || !/^[VAT]\d+$/.test(name) ? false : undefined
    return {
      id: typeof t.id === 'string' ? t.id : `track_${Math.random().toString(36).slice(2)}`,
      kind,
      name,
      ...(autoName === false ? { autoName: false as const } : {}),
      muted: t.muted === true,
      // Absent means visible; only an explicit false survives, so hydrated
      // docs (and the files saved from them) stay clean.
      ...(t.visible === false ? { visible: false as const } : {}),
      // Solo and lock (0.14.0) read the opposite way: absent means false, so
      // only an explicit true survives. Solo is audio-only; a hostile `true`
      // on a video or text lane hydrates as absent, the same refusal the
      // command layer applies.
      ...(t.solo === true && kind === 'audio' ? { solo: true as const } : {}),
      ...(gain !== undefined && gain !== 1 ? { gain } : {}),
      ...(pan !== undefined && pan !== 0 ? { pan } : {}),
      ...(eq !== undefined && !eqIsNeutral(eq) ? { eq } : {}),
      ...(compressor ? { compressor: true as const } : {}),
      ...(denoise ? { denoise: true as const } : {}),
      ...(t.locked === true ? { locked: true as const } : {}),
      ...(typeof t.groupId === 'string' && t.groupId ? { groupId: t.groupId } : {}),
      clips: (Array.isArray(t.clips) ? (t.clips as Record<string, unknown>[]) : []).flatMap((c) => {
        const clip = hydrateClip(c, media, stats, side)
        // Shapes render picture and live on video lanes only, the same rule
        // `addClip` enforces: a foreign file that parks one elsewhere drops
        // it with a warning instead of leaving an inert clip on the lane.
        // The shape body itself is already sanitized; only the lane mismatches.
        if (clip?.shape && kind !== 'video') {
          stats.droppedInvalidClips += 1
          return []
        }
        // An audio lane has no picture, so a hostile stretch pair on a clip
        // parked there is dropped after the track kind is known.
        if (clip && kind === 'audio') {
          delete clip.stretchX
          delete clip.stretchY
        }
        return clip ? [clip] : []
      }),
    }
  })
}

/**
 * Sequence names from a file are stripped of control characters and trimmed.
 * Existing names keep their length because re-saving a project must not
 * rewrite a name the user already had; creation and rename enforce the cap.
 */
function hydrateSequenceName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Compound Clip'
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!name) return 'Compound Clip'
  return name
}

/** Hydrates the project's compound sequences, dropping non-object entries. */
function hydrateSequences(
  raw: unknown,
  media: MediaAsset[],
  stats: HydrationStats,
  version: number,
  side: HydrationSideMaps,
): Sequence[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const sequences: Sequence[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const s = entry as Record<string, unknown>
    sequences.push({
      // An explicit string id is preserved so `assertUniqueIds` can refuse an
      // empty or blank one; a missing id still regenerates.
      id: typeof s.id === 'string' ? s.id : `seq_${Math.random().toString(36).slice(2)}`,
      name: hydrateSequenceName(s.name),
      tracks: hydrateTracks(s.tracks, media, stats, version, side),
    })
  }
  return sequences.length > 0 ? sequences : undefined
}

/** Rejects a project where a track, clip or sequence id repeats or is empty. */
function assertUniqueIds(project: Project): void {
  const seen = new Set<string>()
  const add = (id: string, what: string) => {
    if (id.trim().length === 0) throw new SerializationError(`Empty ${what} id`)
    if (seen.has(id)) throw new SerializationError(`Duplicate ${what} id: ${id}`)
    seen.add(id)
  }
  const visit = (tracks: Track[]) => {
    for (const track of tracks) {
      add(track.id, 'track')
      for (const clip of track.clips) add(clip.id, 'clip')
    }
  }
  visit(project.tracks)
  for (const sequence of project.sequences ?? []) {
    add(sequence.id, 'sequence')
    visit(sequence.tracks)
  }
}

/** Rejects a file with an empty or repeated media id. */
function assertUniqueMediaIds(media: MediaAsset[]): void {
  const seen = new Set<string>()
  for (const asset of media) {
    if (asset.id.trim().length === 0) throw new SerializationError('Empty media id')
    if (seen.has(asset.id)) throw new SerializationError(`Duplicate media id: ${asset.id}`)
    seen.add(asset.id)
  }
}

/**
 * Rejects a file where one link id is shared across sequences (0.8.1): link
 * groups are sequence-local, so a cross-sequence id could never be moved as a
 * unit and the command layer refuses to create one.
 */
function assertLinkScopes(project: Project): void {
  const owner = new Map<string, string>()
  const visit = (tracks: Track[], sequenceId?: string): void => {
    const key = sequenceId ?? '__root__'
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (!clip.linkId) continue
        const previous = owner.get(clip.linkId)
        if (previous !== undefined && previous !== key) {
          throw new SerializationError('A link id is shared across sequences')
        }
        owner.set(clip.linkId, key)
      }
    }
  }
  visit(project.tracks)
  for (const sequence of project.sequences ?? []) visit(sequence.tracks, sequence.id)
}

/** Rejects a compound clip that also carries media, text or retiming fields. */
function assertCompoundShapes(project: Project): void {
  const check = (tracks: Track[]) => {
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (compoundClipViolations(clip)) {
          throw new SerializationError(
            'Compound clip carries incompatible media, text or retiming fields',
          )
        }
      }
    }
  }
  check(project.tracks)
  for (const sequence of project.sequences ?? []) check(sequence.tracks)
}

/** Rejects a shape clip that also carries media, text, compound, LUT, or retiming fields. */
function assertShapeClips(project: Project): void {
  const check = (tracks: Track[]) => {
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (shapeClipViolations(clip)) {
          throw new SerializationError(
            'Shape clip carries incompatible media, text, compound, LUT or retiming fields',
          )
        }
      }
    }
  }
  check(project.tracks)
  for (const sequence of project.sequences ?? []) check(sequence.tracks)
}

/**
 * Rejects a cyclic sequence graph and one deeper than {@link MAX_SEQUENCE_DEPTH}.
 * A cycle bypasses the command-time guard and would recurse forever in the
 * render, duration and id walks, so it is refused at the trust boundary.
 *
 * Iterative on purpose: the depth cap must trip before a crafted 20k-deep
 * chain can overflow the JS call stack, and unreachable chains count too.
 */
function assertSequenceGraph(project: Project): void {
  const sequences = project.sequences
  if (!sequences || sequences.length === 0) return
  const byId = new Map(sequences.map((s) => [s.id, s]))

  // Child references (sequences this one renders), and the reverse edges used
  // to propagate heights from the leaves up.
  const children = new Map<string, Set<string>>()
  const parents = new Map<string, string[]>()
  for (const sequence of sequences) {
    const refs = new Set<string>()
    for (const track of sequence.tracks) {
      for (const clip of track.clips) {
        if (clip.sequenceId && byId.has(clip.sequenceId)) refs.add(clip.sequenceId)
      }
    }
    children.set(sequence.id, refs)
    for (const ref of refs) {
      const list = parents.get(ref)
      if (list) list.push(sequence.id)
      else parents.set(ref, [sequence.id])
    }
  }

  const unresolved = new Map<string, number>()
  const heights = new Map<string, number>()
  const queue: string[] = []
  for (const sequence of sequences) {
    const count = children.get(sequence.id)!.size
    unresolved.set(sequence.id, count)
    if (count === 0) {
      heights.set(sequence.id, 1)
      queue.push(sequence.id)
    }
  }
  // A queue index instead of shift() keeps a long chain linear.
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]
    const height = heights.get(id) ?? 1
    if (height > MAX_SEQUENCE_DEPTH) {
      throw new SerializationError('Compound sequence nesting is too deep')
    }
    for (const parent of parents.get(id) ?? []) {
      const remaining = (unresolved.get(parent) ?? 0) - 1
      unresolved.set(parent, remaining)
      if (height + 1 > (heights.get(parent) ?? 0)) heights.set(parent, height + 1)
      if (remaining === 0) queue.push(parent)
    }
  }
  // A node whose children never all resolve sits on (or behind) a cycle.
  if (queue.length < sequences.length) {
    throw new SerializationError('Compound sequence graph contains a cycle')
  }
}

function hydrateMediaFolders(raw: unknown, stats: HydrationStats): MediaFolder[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const folders: MediaFolder[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (let index = 0; index < raw.length; index += 1) {
    if (folders.length >= MEDIA_FOLDERS_MAX) {
      stats.droppedMediaFolders += raw.length - index
      break
    }
    const entry = raw[index]
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      stats.droppedMediaFolders += 1
      continue
    }
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (
      !isValidMediaFolderId(id) ||
      !name ||
      name.length > MEDIA_FOLDER_NAME_MAX ||
      /[\u0000-\u001f\u007f]/.test(name) ||
      ids.has(id) ||
      names.has(name.toLowerCase())
    ) {
      stats.droppedMediaFolders += 1
      continue
    }
    ids.add(id)
    names.add(name.toLowerCase())
    folders.push({ id, name })
  }
  return folders.length > 0 ? folders : undefined
}

function hydrateMedia(
  raw: Record<string, unknown>,
  folderIds: ReadonlySet<string>,
  includeOrganization: boolean,
): MediaAsset {
  const kind =
    raw.kind === 'video' || raw.kind === 'audio' || raw.kind === 'image' ? raw.kind : 'video'
  const thumbnail = sanitizeThumbnail(raw.thumbnail)
  const folderId =
    includeOrganization && typeof raw.folderId === 'string' ? raw.folderId.trim() : ''
  return {
    id: typeof raw.id === 'string' ? raw.id : `media_${Math.random().toString(36).slice(2)}`,
    name: typeof raw.name === 'string' ? raw.name : 'Media',
    kind,
    duration: Math.max(0, numOr(raw.duration, 0)),
    width: Math.max(0, numOr(raw.width, 0)),
    height: Math.max(0, numOr(raw.height, 0)),
    url: '', // object URLs can never persist — asset starts "missing"
    ...(thumbnail ? { thumbnail } : {}),
    ...(typeof raw.hasAudio === 'boolean' ? { hasAudio: raw.hasAudio } : {}),
    ...(isValidWaveformPeaks(raw.waveformPeaks) ? { waveformPeaks: [...raw.waveformPeaks] } : {}),
    // A malformed, uppercase, non-string, or path-like hash is dropped: the
    // asset falls back to the missing/relink path instead of naming a path.
    ...(isValidContentHash(raw.contentHash) ? { contentHash: raw.contentHash } : {}),
    ...(folderId && folderIds.has(folderId) ? { folderId } : {}),
    ...(includeOrganization && raw.favorite === true ? { favorite: true } : {}),
    missing: true,
  }
}

/** A finite stretch value clamped to the scale bounds; undefined otherwise. */
function clampFiniteStretch(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
  return clamp(raw, SCALE_MIN, SCALE_MAX)
}

/** True when a present raw material key cannot be installed or would be dropped. */
export function clipHasMalformedMaterialKey(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false
  const rec = raw as Record<string, unknown>
  // An own undefined value serializes away, so it is absent for an in-memory
  // recovered clip. Null, blank, and non-string defined values still fail.
  const present = (key: string) =>
    Object.prototype.hasOwnProperty.call(rec, key) && rec[key] !== undefined
  if (present('mediaId') && !(typeof rec.mediaId === 'string' && rec.mediaId.trim().length > 0)) {
    return true
  }
  if (present('text') && typeof rec.text !== 'string') return true
  if (present('style')) {
    // A style without a string text has nothing to describe. A present style
    // must also be an object; hydration would replace a scalar with defaults,
    // so a command must not install one.
    if (typeof rec.text !== 'string') return true
    if (typeof rec.style !== 'object' || rec.style === null || Array.isArray(rec.style)) {
      return true
    }
  }
  if (present('sequenceId') && (typeof rec.sequenceId !== 'string' || rec.sequenceId === '')) {
    return true
  }
  return false
}

function validMarkerArray(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false
  const ids = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return false
    const rec = entry as Record<string, unknown>
    if (typeof rec.time !== 'number' || !Number.isFinite(rec.time) || rec.time < 0) return false
    if (rec.time > MAX_TIMELINE_SECONDS) return false
    // Hydration generates a missing id and drops a duplicate in the same
    // scope. Both would make the reload differ from the installed sequence,
    // so a command requires a non-empty unique id.
    if (typeof rec.id !== 'string' || rec.id === '') return false
    if (ids.has(rec.id)) return false
    ids.add(rec.id)
  }
  return true
}

function validEaseOut(raw: unknown): boolean {
  if (!Array.isArray(raw) || raw.length !== 4) return false
  for (let index = 0; index < 4; index += 1) {
    const value = raw[index]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      return false
    }
  }
  return true
}

function validEffectKeyframesForContent(type: EffectEntry['type'], raw: unknown): boolean {
  if (raw === undefined) return true
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false
  for (const [property, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isEffectKeyframable(type, property)) return false
    if (!Array.isArray(value)) return false
    for (const keyframe of value) {
      if (typeof keyframe !== 'object' || keyframe === null) return false
      const rec = keyframe as Record<string, unknown>
      if (typeof rec.time !== 'number' || !Number.isFinite(rec.time) || rec.time < 0) return false
      if (typeof rec.value !== 'number' || !Number.isFinite(rec.value)) return false
      if (rec.interpolation !== undefined && !isKeyframeInterpolation(rec.interpolation)) {
        return false
      }
      if (rec.easeOut !== undefined && !validEaseOut(rec.easeOut)) return false
    }
  }
  return true
}

function validEffectForContent(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false
  const rec = raw as Record<string, unknown>
  if (
    rec.type !== 'crop' &&
    rec.type !== 'chromaKey' &&
    rec.type !== 'trackMatte' &&
    rec.type !== 'motionBlur'
  ) {
    return false
  }
  if (typeof rec.id !== 'string' || rec.id === '') return false
  if (rec.enabled !== undefined && typeof rec.enabled !== 'boolean') return false
  if (!validEffectKeyframesForContent(rec.type, rec.keyframes)) return false
  if (rec.type === 'chromaKey') {
    if (typeof rec.key !== 'string' || !parseKeyColor(rec.key)) return false
    if (
      typeof rec.clipBlack === 'number' &&
      typeof rec.clipWhite === 'number' &&
      rec.clipBlack > rec.clipWhite
    ) {
      return false
    }
  }
  if (rec.type === 'trackMatte') {
    if (typeof rec.trackId !== 'string' || rec.trackId === '') return false
  }
  return true
}

function validKeyframeMapForContent(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false
  for (const [property, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isAnimatableProperty(property) || !Array.isArray(value)) return false
    for (const keyframe of value) {
      if (typeof keyframe !== 'object' || keyframe === null) return false
      const rec = keyframe as Record<string, unknown>
      if (typeof rec.time !== 'number' || !Number.isFinite(rec.time) || rec.time < 0) return false
      if (typeof rec.value !== 'number' || !Number.isFinite(rec.value)) return false
      if (rec.interpolation !== undefined && !isKeyframeInterpolation(rec.interpolation)) {
        return false
      }
      if (rec.easeOut !== undefined && !validEaseOut(rec.easeOut)) return false
    }
  }
  return true
}

export type ClipContentState = 'valid' | 'empty' | 'invalid'

/**
 * Three-way content state for command boundaries. `valid` means the clip has
 * material or attached data hydration keeps, `empty` means it has neither but
 * is a legal legacy recovery clip, and `invalid` means a field hydration would
 * drop or repair, so a new command must not install it.
 *
 * Side-effect free: it never calls a sanitizer that generates ids, consumes
 * randomness, or mutates hydration stats. Clampable values count after the
 * same clamp hydration applies; a field hydration would drop makes the whole
 * predicate invalid so one valid field cannot mask a malformed one. A track
 * matte with an unreachable target is structurally counted here; its target
 * can only be resolved after the whole track list exists.
 */
export function clipContentState(doc: Doc, clip: Clip): ClipContentState {
  if (clip.adjustment === true) return 'valid'
  if (clip.adjustment !== undefined) return 'invalid'
  let content = false
  if (clip.shape !== undefined) {
    if (!sanitizeShape(clip.shape)) return 'invalid'
    content = true
  } else if (clip.sequenceId !== undefined) {
    if (typeof clip.sequenceId !== 'string' || clip.sequenceId === '') return 'invalid'
    if (findSequence(doc, clip.sequenceId) === undefined) return 'invalid'
    content = true
  } else if (clip.text !== undefined) {
    if (typeof clip.text !== 'string') return 'invalid'
    content = true
  } else if (clip.style !== undefined) {
    return 'invalid'
  }
  if (clip.mediaId !== undefined) {
    if (typeof clip.mediaId !== 'string' || clip.mediaId.trim().length === 0) return 'invalid'
    content = true
  }
  if (clip.linkId !== undefined) {
    if (typeof clip.linkId !== 'string') return 'invalid'
    if (clip.linkId.trim().length > 0) content = true
  }
  if (clip.markers !== undefined) {
    if (!validMarkerArray(clip.markers)) return 'invalid'
    if (clip.markers.length > 0) content = true
  }
  if (clip.effects !== undefined) {
    if (!Array.isArray(clip.effects)) return 'invalid'
    const ids = new Set<string>()
    for (const entry of clip.effects) {
      if (!validEffectForContent(entry)) return 'invalid'
      const id = (entry as unknown as Record<string, unknown>).id
      if (typeof id === 'string' && id !== '') {
        if (ids.has(id)) return 'invalid'
        ids.add(id)
      }
    }
    if (clip.effects.length > 0) content = true
  }
  if (clip.lutId !== undefined) {
    if (
      typeof clip.lutId !== 'string' ||
      clip.lutId.length === 0 ||
      !(doc.project.luts ?? []).some((lut) => lut.id === clip.lutId)
    ) {
      return 'invalid'
    }
    content = true
  }
  if (clip.transitionOut !== undefined) {
    if (
      typeof clip.transitionOut !== 'object' ||
      clip.transitionOut === null ||
      sanitizeTransitionDuration(
        (clip.transitionOut as unknown as Record<string, unknown>).duration,
      ) === undefined
    ) {
      return 'invalid'
    }
    content = true
  }
  if (clip.keyframes !== undefined) {
    if (!validKeyframeMapForContent(clip.keyframes)) return 'invalid'
    // Hydration drops an empty curve, so a map holding only empty arrays is
    // not surviving content. A real animatable curve still counts.
    if (Object.values(clip.keyframes).some((curve) => Array.isArray(curve) && curve.length > 0)) {
      content = true
    }
  }
  if (clip.animStatics !== undefined) {
    if (typeof clip.animStatics !== 'object' || clip.animStatics === null) return 'invalid'
    for (const [property, value] of Object.entries(clip.animStatics)) {
      if (!isAnimStaticProperty(property)) return 'invalid'
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'invalid'
    }
    if (Object.keys(clip.animStatics).length > 0) content = true
  }
  const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
  if (clip.opacity !== undefined) {
    if (!finite(clip.opacity)) return 'invalid'
    if (clamp(clip.opacity, OPACITY_MIN, OPACITY_MAX) !== 1) content = true
  }
  if (clip.blendMode !== undefined) {
    if (!isBlendMode(clip.blendMode)) return 'invalid'
    if (clip.blendMode !== 'normal') content = true
  }
  for (const field of ['temperature', 'tint', 'rotation'] as const) {
    const value = clip[field]
    if (value !== undefined) {
      if (!finite(value)) return 'invalid'
      if (value !== 0) content = true
    }
  }
  for (const field of ['stretchX', 'stretchY', 'speed'] as const) {
    const value = clip[field]
    if (value !== undefined) {
      if (!finite(value)) return 'invalid'
      if (value !== 1) content = true
    }
  }
  if (clip.gain !== undefined) {
    if (!finite(clip.gain)) return 'invalid'
    if (clip.gain !== 1) content = true
  }
  if (clip.pan !== undefined) {
    if (!finite(clip.pan)) return 'invalid'
    if (clip.pan !== 0) content = true
  }
  if (clip.eq !== undefined) {
    if (typeof clip.eq !== 'object' || clip.eq === null) return 'invalid'
    const eq = clip.eq as Record<string, unknown>
    for (const band of ['low', 'mid', 'high']) {
      if (eq[band] !== undefined) {
        if (typeof eq[band] !== 'number' || !Number.isFinite(eq[band])) return 'invalid'
        if (eq[band] !== 0) content = true
      }
    }
  }
  if (clip.reverse === true) content = true
  if (clip.flipX === true) content = true
  if (clip.flipY === true) content = true
  if (clip.audioOnly === true) content = true
  if (clip.isCaption === true) content = true
  if (clip.muted === true) content = true
  if (clip.compressor === true) content = true
  if (clip.denoise === true) content = true
  return content ? 'valid' : 'empty'
}

/** True when the clip has valid material or attached data hydration keeps. */
export function clipHasSurvivingContent(doc: Doc, clip: Clip): boolean {
  return clipContentState(doc, clip) === 'valid'
}

function hydrateClip(
  raw: Record<string, unknown>,
  media: MediaAsset[],
  stats: HydrationStats,
  side: HydrationSideMaps,
): Clip | undefined {
  const start = Math.max(0, numOr(raw.start, 0))
  let duration = Math.max(0.05, numOr(raw.duration, 1))
  // A previous release accepted any finite start/duration. Migration stays
  // compatible with those files: clamp the end to the cap and warn, and drop
  // only a clip the cap cannot represent. A non-finite sum is overflow from
  // two finite values (1e308 + 1e308), not a legacy edit, so it is dropped
  // rather than clamped to a meaningless end.
  const end = start + duration
  if (!Number.isFinite(end)) {
    stats.droppedOverflowClips += 1
    return undefined
  }
  if (end > MAX_TIMELINE_SECONDS) {
    if (start >= MAX_TIMELINE_SECONDS) {
      stats.droppedOverCapClips += 1
      return undefined
    }
    const clamped = MAX_TIMELINE_SECONDS - start
    if (clamped < MIN_CLIP_DURATION) {
      stats.droppedOverCapClips += 1
      return undefined
    }
    duration = clamped
    stats.trimmedClips += 1
  }
  const asset =
    typeof raw.mediaId === 'string' ? media.find((entry) => entry.id === raw.mediaId) : undefined
  let inPoint = Math.max(0, numOr(raw.inPoint, 0))
  // When the asset's duration survived the file, clamp the source offset at
  // the trust boundary too. A missing/zero-duration asset keeps the stored
  // value for relink; the offline export clamps the decoded buffer as the
  // second line of defense.
  if (asset && Number.isFinite(asset.duration) && asset.duration > 0) {
    inPoint = Math.min(inPoint, asset.duration)
  }
  const clip: Clip = {
    id: typeof raw.id === 'string' ? raw.id : `clip_${Math.random().toString(36).slice(2)}`,
    start,
    duration,
    inPoint,
  }
  if (typeof raw.mediaId === 'string') clip.mediaId = raw.mediaId
  if (raw.adjustment === true) {
    clip.adjustment = true
  } else if (raw.adjustment !== undefined) {
    side.nonTrueAdjustment.add(clip)
  }
  const rawMaterialValid =
    raw.adjustment === true ||
    typeof raw.text === 'string' ||
    raw.shape !== undefined ||
    (typeof raw.sequenceId === 'string' && raw.sequenceId !== '') ||
    (typeof raw.mediaId === 'string' && raw.mediaId.trim().length > 0)
  side.rawMaterial.set(
    clip,
    clipHasMalformedMaterialKey(raw) ? 'malformed' : rawMaterialValid ? 'valid' : 'none',
  )
  if (typeof raw.linkId === 'string' && raw.linkId.trim().length > 0) {
    clip.linkId = raw.linkId
  }
  if (raw.audioOnly === true) clip.audioOnly = true
  // Caption flag (0.8.5): true stays true, anything else stays absent.
  if (raw.isCaption === true) clip.isCaption = true
  // Compound clip reference (0.8.1). Kept only when it names a hydrated
  // sequence; the caller drops a dangling one after the whole project is built.
  if (typeof raw.sequenceId === 'string' && raw.sequenceId) clip.sequenceId = raw.sequenceId
  const gain = sanitizeGain(raw.gain)
  if (gain !== undefined) clip.gain = gain
  if (typeof raw.muted === 'boolean') clip.muted = raw.muted
  if (typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)) {
    const opacity = Math.min(1, Math.max(0, raw.opacity))
    if (opacity !== 1) clip.opacity = opacity // 1 is the default, keep files clean
  }
  // Transform (0.24.0). Rotation clamps to ten turns each way; a non-finite
  // value is dropped. Flip is strict: a truthy string or number is not a flip.
  if (typeof raw.rotation === 'number' && Number.isFinite(raw.rotation)) {
    const rotation = clamp(raw.rotation, ROTATION_MIN, ROTATION_MAX)
    if (rotation !== 0) clip.rotation = rotation // 0 is the default, keep files clean
  }
  if (raw.flipX === true) clip.flipX = true
  if (raw.flipY === true) clip.flipY = true
  // Static non-uniform stretch (0.29.5). Finite values clamp to the scale
  // bounds; 1 is the default and stays absent so files remain clean. A
  // picture-less carrier (the audioOnly twin, or a clip resolving to an audio
  // asset) has nothing to stretch, and the command layer refuses it, so
  // hydration drops it here. A dangling mediaId keeps the fields: without the
  // asset kind there is no evidence the clip is picture-less. `hydrateTracks`
  // drops them again on an audio lane, where the track kind is known.
  const stretchX = clampFiniteStretch(raw.stretchX)
  const stretchY = clampFiniteStretch(raw.stretchY)
  if (clip.audioOnly !== true && asset?.kind !== 'audio') {
    if (stretchX !== undefined && stretchX !== 1) clip.stretchX = stretchX
    if (stretchY !== undefined && stretchY !== 1) clip.stretchY = stretchY
  }
  // 0.5.0 re-timing + audio shaping. Defaults are omitted so files stay clean.
  if (typeof raw.speed === 'number' && Number.isFinite(raw.speed)) {
    const speed = clamp(raw.speed, SPEED_MIN, SPEED_MAX)
    if (speed !== 1) clip.speed = speed
  }
  if (raw.reverse === true) clip.reverse = true
  if (typeof raw.pan === 'number' && Number.isFinite(raw.pan)) {
    const pan = clamp(raw.pan, -1, 1)
    if (pan !== 0) clip.pan = pan
  }
  if (raw.eq && typeof raw.eq === 'object') {
    const rawEq = raw.eq as Record<string, unknown>
    const band = (v: unknown) => clamp(numOr(v, 0), EQ_DB_MIN, EQ_DB_MAX)
    const eq = { low: band(rawEq.low), mid: band(rawEq.mid), high: band(rawEq.high) }
    if (eq.low !== 0 || eq.mid !== 0 || eq.high !== 0) clip.eq = eq
  }
  if (raw.compressor === true) clip.compressor = true
  if (raw.denoise === true) clip.denoise = true
  if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)) {
    const temperature = clamp(raw.temperature, TEMPERATURE_MIN, TEMPERATURE_MAX)
    if (temperature !== 0) clip.temperature = temperature
  }
  if (typeof raw.tint === 'number' && Number.isFinite(raw.tint)) {
    const tint = clamp(raw.tint, TINT_MIN, TINT_MAX)
    if (tint !== 0) clip.tint = tint
  }
  // Kept only when it names a hydrated library entry: the caller clears a
  // dangling reference once the whole project is built.
  if (typeof raw.lutId === 'string' && raw.lutId) clip.lutId = raw.lutId
  if (raw.animStatics && typeof raw.animStatics === 'object') {
    const statics: NonNullable<Clip['animStatics']> = {}
    for (const [property, value] of Object.entries(raw.animStatics as Record<string, unknown>)) {
      if (!isAnimStaticProperty(property)) continue
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      const clamped = clampPropertyValue(property, value)
      if (clamped !== KEYFRAME_PROPERTY_BOUNDS[property].default) statics[property] = clamped
    }
    if (Object.keys(statics).length > 0) clip.animStatics = statics
  }
  if (raw.keyframes && typeof raw.keyframes === 'object') {
    const map: KeyframeMap = {}
    for (const [property, value] of Object.entries(raw.keyframes as Record<string, unknown>)) {
      if (!isAnimatableProperty(property) || !Array.isArray(value)) continue
      const kfs = sanitizeKeyframes(
        property,
        value.map((k) => {
          const raw = (k ?? {}) as Record<string, unknown>
          const keyframe: Keyframe = {
            time: numOr(raw.time, Number.NaN),
            value: numOr(raw.value, Number.NaN),
          }
          // Eased segments survive a save/load round-trip; an unknown name from
          // a future build falls back to linear in sanitizeKeyframes.
          if (isKeyframeInterpolation(raw.interpolation)) keyframe.interpolation = raw.interpolation
          // Subdivided easing data (an exact bezier quad) rides along; a
          // malformed one is dropped here and sanitizeKeyframes re-derives
          // the shape from the name.
          if (
            Array.isArray(raw.easeOut) &&
            raw.easeOut.length === 4 &&
            raw.easeOut.every((n) => typeof n === 'number' && Number.isFinite(n))
          ) {
            keyframe.easeOut = raw.easeOut as [number, number, number, number]
          }
          return keyframe
        }),
      )
      if (kfs.length > 0) map[property] = kfs
    }
    if (Object.keys(map).length > 0) clip.keyframes = map
  }
  // A timeScale curve is picture-only: the Effect Controls rows that could
  // edit it hide on a clip without picture, while both render paths drop a
  // link group's audio when its rate changes (a ramp, or rates the halves
  // cannot agree on), and a solo clip's curve would retime its sound with no
  // row to edit or clear it. A hand-edited or foreign file could install such
  // a curve, so hydration drops it. Both signals count: the A/V
  // twin carries `audioOnly`, an audio-asset clip carries no flag but
  // resolves to an audio kind. A dangling mediaId keeps the curve: without
  // the asset kind there is nothing to say the clip is picture-less.
  if (clip.keyframes?.timeScale) {
    const asset = media.find((m) => m.id === clip.mediaId)
    if (clip.audioOnly === true || asset?.kind === 'audio') {
      delete clip.keyframes.timeScale
      if (Object.keys(clip.keyframes).length === 0) clip.keyframes = undefined
    }
  }
  if (typeof raw.text === 'string') {
    clip.text = raw.text
    clip.style = hydrateStyle(raw.style as Record<string, unknown> | undefined)
  }
  // Shape clips (0.25.0). The shape field declares the clip kind: a malformed
  // entry drops the clip instead of leaving a source-less ghost on the lane.
  // A well-formed shape that also carries media/text is refused later by the
  // exclusivity check.
  if (raw.shape !== undefined) {
    const shape = sanitizeShape(raw.shape)
    if (!shape) {
      stats.droppedInvalidClips += 1
      return undefined
    }
    clip.shape = shape
  }
  const transitionOut = sanitizeTransitionOut(raw.transitionOut)
  if (transitionOut) clip.transitionOut = transitionOut
  const markers = hydrateMarkers(raw.markers, stats)
  if (markers) clip.markers = markers
  if (Array.isArray(raw.effects)) {
    const seen = new Set<string>()
    const effects: EffectEntry[] = []
    for (const rawEntry of raw.effects) {
      const entry = hydrateEffectEntry(rawEntry)
      if (!entry) continue
      // Duplicate ids regenerate within the clip (per-clip scope); identity
      // refusal is for structural ids in assertUniqueIds, not effect slots.
      while (seen.has(entry.id)) entry.id = uid('fx')
      seen.add(entry.id)
      effects.push(entry)
    }
    if (effects.length > 0) clip.effects = effects
  }
  // Unknown blend modes drop to absent; 'normal' stays absent (it is the default).
  if (
    typeof raw.blendMode === 'string' &&
    isBlendMode(raw.blendMode) &&
    raw.blendMode !== 'normal'
  ) {
    clip.blendMode = raw.blendMode
  }
  if (clip.adjustment === true) clip.inPoint = 0
  return clip
}

/**
 * Shape-validates one serialized effect entry (0.8.6). Lenient like the rest
 * of hydration: unknown types drop, params clamp, unknown params drop,
 * unkeyframable curves drop. Matte REFERENCE validity (track exists, same
 * sequence, above) cannot be decided here and drops in the post-assembly
 * pass; a matte without a usable trackId string drops immediately. A chroma
 * entry without a parseable key color drops (there is nothing to key with).
 */
function hydrateEffectEntry(raw: unknown): EffectEntry | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  const type = rec.type
  if (type !== 'crop' && type !== 'chromaKey' && type !== 'trackMatte' && type !== 'motionBlur') {
    return undefined
  }
  const id = typeof rec.id === 'string' && rec.id !== '' ? rec.id : uid('fx')
  const enabled = rec.enabled === false ? false : undefined
  const num = (v: unknown, min: number, max: number, fallback: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
    return Math.min(max, Math.max(min, v))
  }
  let keyframes: EffectEntry['keyframes']
  if (rec.keyframes && typeof rec.keyframes === 'object') {
    const map: NonNullable<EffectEntry['keyframes']> = {}
    for (const [property, value] of Object.entries(rec.keyframes as Record<string, unknown>)) {
      if (!isEffectKeyframable(type, property) || !Array.isArray(value)) continue
      const clean = sanitizeEffectKeyframes(property, value as Keyframe[])
      if (clean.length > 0) map[property] = clean
    }
    if (Object.keys(map).length > 0) keyframes = map
  }
  const base = {
    id,
    ...(enabled === false ? { enabled } : {}),
    ...(keyframes ? { keyframes } : {}),
  }
  if (type === 'crop') {
    return {
      ...base,
      type: 'crop' as const,
      left: num(rec.left, CROP_MIN, CROP_MAX, 0),
      right: num(rec.right, CROP_MIN, CROP_MAX, 0),
      top: num(rec.top, CROP_MIN, CROP_MAX, 0),
      bottom: num(rec.bottom, CROP_MIN, CROP_MAX, 0),
      feather: num(rec.feather, CROP_FEATHER_MIN, CROP_FEATHER_MAX, 0),
      ...(rec.zoom === true ? { zoom: true } : {}),
    }
  }
  if (type === 'chromaKey') {
    if (typeof rec.key !== 'string' || !parseKeyColor(rec.key)) return undefined
    const clipBlack = num(rec.clipBlack, CHROMA_CLIP_MIN, CHROMA_CLIP_MAX, 0)
    const clipWhite = num(rec.clipWhite, CHROMA_CLIP_MIN, CHROMA_CLIP_MAX, 1)
    // Dispatch refuses inverted thresholds; hydration cannot throw, so the
    // entry drops like any other unresolvable effect (an inverted remap
    // gates pixels instead of keying them).
    if (clipBlack > clipWhite) return undefined
    return {
      ...base,
      type: 'chromaKey' as const,
      key: rec.key.trim(),
      similarity: num(rec.similarity, CHROMA_SIMILARITY_MIN, CHROMA_SIMILARITY_MAX, 0),
      blend: num(rec.blend, CHROMA_BLEND_MIN, CHROMA_BLEND_MAX, 0),
      clipBlack,
      clipWhite,
      despill: num(rec.despill, CHROMA_DESPILL_MIN, CHROMA_DESPILL_MAX, 0),
    }
  }
  if (type === 'trackMatte') {
    if (typeof rec.trackId !== 'string' || rec.trackId === '') return undefined
    return {
      ...base,
      type: 'trackMatte' as const,
      trackId: rec.trackId,
      ...(rec.mode === 'alpha' ? { mode: 'alpha' as const } : {}),
      ...(rec.reverse === true ? { reverse: true } : {}),
    }
  }
  return {
    ...base,
    type: 'motionBlur' as const,
    shutter: num(rec.shutter, BLUR_SHUTTER_MIN, BLUR_SHUTTER_MAX, 180),
  }
}

/**
 * Validates a serialized marker array. Malformed entries are dropped, as are
 * negative or non-finite times, unknown colors fall back to the default
 * (absent), duplicate ids in the same scope are dropped, and an empty result
 * stays undefined so hydrated docs (and the files saved from them) stay clean.
 */
function hydrateMarkers(raw: unknown, stats: HydrationStats): Marker[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const markers: Marker[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const rec = entry as Record<string, unknown>
    if (typeof rec.time !== 'number' || !Number.isFinite(rec.time) || rec.time < 0) continue
    if (rec.time > MAX_TIMELINE_SECONDS) {
      stats.droppedMarkers += 1
      continue
    }
    const id =
      typeof rec.id === 'string' && rec.id
        ? rec.id
        : `marker_${Math.random().toString(36).slice(2)}`
    if (seen.has(id)) continue
    seen.add(id)
    const marker: Marker = { id, time: rec.time }
    applyMarkerPatch(marker, {
      ...(typeof rec.name === 'string' ? { name: rec.name } : {}),
      ...(isMarkerColor(rec.color) ? { color: rec.color } : {}),
      ...(typeof rec.notes === 'string' ? { notes: rec.notes } : {}),
    })
    markers.push(marker)
  }
  if (markers.length === 0) return undefined
  markers.sort((a, b) => a.time - b.time)
  return markers
}

/**
 * The LUT library from a file, every entry gated: a non-object entry, a
 * duplicate or empty id, an unknown kind, a size outside the supported bounds,
 * a payload over the per-entry cap, a payload that is not base64 or does not
 * decode to the grid its kind and size promise, and any entry past the
 * library's total budget are all DROPPED rather than trusted. A hand-edited
 * file must not be able to inject a multi-megabyte string (or a thousand
 * entries) that every render pass then decodes. Throwing is never an option on
 * this path, so when at least one entry is dropped the load logs ONE warning
 * naming the count instead of shrinking the library silently.
 */
function hydrateLuts(raw: unknown): ProjectLut[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const luts: ProjectLut[] = []
  let total = 0
  let dropped = 0
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) {
      dropped += 1
      continue
    }
    const rec = entry as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id ? rec.id : undefined
    if (!id || seen.has(id)) {
      dropped += 1
      continue
    }
    const kind: LutKind | undefined = rec.kind === '1d' || rec.kind === '3d' ? rec.kind : undefined
    if (!kind) {
      dropped += 1
      continue
    }
    const size = rec.size
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 2) {
      dropped += 1
      continue
    }
    if (size > (kind === '1d' ? LUT_MAX_SIZE_1D : LUT_MAX_SIZE_3D)) {
      dropped += 1
      continue
    }
    const data = rec.data
    if (typeof data !== 'string' || data.length > LUT_LIBRARY_MAX_CHARS) {
      dropped += 1
      continue
    }
    const bytes = base64ToBytes(data)
    if (!bytes || bytes.length !== lutGridByteLength(kind, size)) {
      dropped += 1
      continue
    }
    if (total + data.length > LUT_LIBRARY_MAX_CHARS) {
      dropped += 1
      continue
    }
    total += data.length
    seen.add(id)
    luts.push({
      id,
      name: typeof rec.name === 'string' && rec.name ? rec.name : 'LUT',
      kind,
      size,
      data,
    })
  }
  if (dropped > 0) {
    console.warn(
      `[serialization] dropped ${dropped} LUT library ${dropped === 1 ? 'entry' : 'entries'} ` +
        'while loading (malformed, oversized or over budget)',
    )
  }
  return luts.length === 0 ? undefined : luts
}

/**
 * Per-property easing defaults from a file: unknown property keys and unknown
 * names are dropped (the same trust boundary every hydrated field uses), and a
 * map with nothing left is absent rather than empty.
 */
function hydrateKeyframeDefaults(raw: unknown): KeyframeDefaults | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const defaults: KeyframeDefaults = {}
  for (const [property, name] of Object.entries(raw as Record<string, unknown>)) {
    if (!isAnimatableProperty(property)) continue
    if (!isKeyframeInterpolation(name)) continue
    defaults[property] = name
  }
  return Object.keys(defaults).length === 0 ? undefined : defaults
}

/**
 * Animatable properties that keep a static field (opacity/rotation/volume have
 * their own fields, timeScale reads the clip's speed).
 */
function isAnimStaticProperty(p: string): p is AnimStaticProperty {
  return (
    isAnimatableProperty(p) &&
    p !== 'opacity' &&
    p !== 'rotation' &&
    p !== 'volume' &&
    p !== 'timeScale'
  )
}

function hydrateStyle(raw: Record<string, unknown> | undefined): Clip['style'] {
  const defaults = {
    fontSize: 64,
    color: '#ffffff',
    fontFamily: 'Arial, sans-serif',
    bold: true,
    italic: false,
    align: 'center' as const,
    x: 0.5,
    y: 0.5,
    shadow: true,
  }
  if (!raw) return defaults
  return {
    // Bounded exactly like the preset path: a finite-but-wild file value would
    // otherwise reach ctx.font and the shadow math.
    fontSize: clamp(
      numOr(raw.fontSize, defaults.fontSize),
      TEXT_PRESET_FONT_MIN,
      TEXT_PRESET_FONT_MAX,
    ),
    color: typeof raw.color === 'string' ? raw.color : defaults.color,
    // A family string reaches a canvas `font` shorthand; the same restricted
    // grammar every other trust boundary uses rejects control characters and
    // CSS-function syntax while keeping legacy system-family stacks.
    fontFamily: sanitizeFontFamily(raw.fontFamily) ?? defaults.fontFamily,
    bold: typeof raw.bold === 'boolean' ? raw.bold : defaults.bold,
    italic: typeof raw.italic === 'boolean' ? raw.italic : defaults.italic,
    align: raw.align === 'left' || raw.align === 'right' ? raw.align : 'center',
    x: clamp(numOr(raw.x, defaults.x), 0, 1),
    y: clamp(numOr(raw.y, defaults.y), 0, 1),
    shadow: typeof raw.shadow === 'boolean' ? raw.shadow : defaults.shadow,
  }
}

function numOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/**
 * Hydrates the project's user title presets (0.8.3), dropping broken
 * entries. Preset ids live in their own namespace (`preset_`), so dupes
 * are dropped here with one warning instead of refusing the file in
 * `assertUniqueIds`. A corrupt style field falls back per-field through
 * `hydrateStyle` and the entry is kept; only unusable entries are dropped.
 */
function hydrateTextPresets(raw: unknown): TextPreset[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const presets: TextPreset[] = []
  const seen = new Set<string>()
  // Built-in ids are reserved: a user entry reusing one would lose every
  // lookup to the built-in (the UI resolves built-ins first). Built-in
  // names are reserved the same way, so a loaded " Title " cannot sit
  // beside the built-in Title and bypass the save/rename guards.
  const builtins = createBuiltinTextPresets()
  const builtinIds = new Set(builtins.map((p) => p.id))
  const seenNames = new Set(builtins.map((p) => p.name.toLowerCase()))
  let dropped = false
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) {
      dropped = true
      continue
    }
    const p = entry as Record<string, unknown>
    // Names hydrate trimmed, so a loaded " Opener " can neither display
    // oddly nor slip past the save/rename duplicate guards.
    const name = typeof p.name === 'string' ? p.name.trim() : ''
    if (typeof p.id !== 'string' || !p.id || !name) {
      dropped = true
      continue
    }
    if (seen.has(p.id) || builtinIds.has(p.id)) {
      dropped = true
      continue
    }
    if (seenNames.has(name.toLowerCase())) {
      dropped = true
      continue
    }
    seen.add(p.id)
    seenNames.add(name.toLowerCase())
    // hydrateStyle types as Clip['style'] (optional); at runtime it always
    // returns the full defaulted object, and the fallback below only guards
    // the type, reusing the one default style both call sites share.
    const style = hydrateStyle(p.style as Record<string, unknown> | undefined)
    // One shared bounds helper with the save path (see factories.ts), so a
    // finite-but-wild file value collapses instead of reaching the canvas.
    const full = sanitizePresetStyle(style ?? createDefaultTextStyle())
    presets.push({ id: p.id, name, style: full })
  }
  if (dropped) {
    console.warn('[serialization] dropped a broken title preset entry')
  }
  return presets.length > 0 ? presets : undefined
}

/**
 * Hydrates the project's custom font library (0.25.0). A malformed entry is
 * dropped with one warning; duplicate ids or generated families are refused,
 * because the family string is the identity every text clip resolves and a
 * duplicate would silently retarget clips. Names are not unique: two weights of
 * one family are valid library entries.
 */
function hydrateProjectFonts(raw: unknown): ProjectFont[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const fonts: ProjectFont[] = []
  const ids = new Set<string>()
  const families = new Set<string>()
  let dropped = false
  for (const entry of raw) {
    const font = sanitizeProjectFont(entry)
    if (!font) {
      dropped = true
      continue
    }
    // CSS family names match ASCII case-insensitively: `font_A` and `font_a`
    // generate families that answer the same face, so the duplicate check
    // folds case the same way `addProjectFont` does.
    if (ids.has(font.id) || families.has(font.family.toLowerCase())) {
      throw new SerializationError(`Duplicate project font: ${font.id}`)
    }
    ids.add(font.id)
    families.add(font.family.toLowerCase())
    fonts.push(font)
  }
  if (dropped) {
    console.warn('[serialization] dropped a broken project font entry')
  }
  return fonts.length > 0 ? fonts : undefined
}

/**
 * Hydrates the project's track groups (0.26.0). A malformed entry is dropped
 * with one warning. A duplicate id is refused because the id is the identity a
 * track's `groupId` resolves through; a duplicate name is dropped because it is
 * only a label and the command layer already refuses new collisions.
 */
function hydrateTrackGroups(raw: unknown): TrackGroup[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const groups: TrackGroup[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  let dropped = false
  for (const entry of raw) {
    const group = sanitizeTrackGroup(entry)
    if (!group) {
      dropped = true
      continue
    }
    if (ids.has(group.id)) throw new SerializationError(`Duplicate track group id: ${group.id}`)
    ids.add(group.id)
    if (names.has(group.name.toLowerCase()) || groups.length >= TRACK_GROUPS_MAX) {
      dropped = true
      continue
    }
    names.add(group.name.toLowerCase())
    groups.push(group)
  }
  if (dropped) console.warn('[serialization] dropped a broken track group entry')
  return groups.length > 0 ? groups : undefined
}

/**
 * Hydrates the brand kit (0.26.0) leniently: invalid colors, duplicate ids or
 * values, oversized palettes, and malformed font references drop instead of
 * failing the project load. A missing project font reference is allowed; the
 * picker shows it as unavailable.
 */
function hydrateBrandKit(raw: unknown): BrandKit | undefined {
  const { kit, dropped } = sanitizeBrandKit(raw)
  if (dropped > 0) {
    console.warn(
      `[serialization] dropped ${dropped} brand kit ${dropped === 1 ? 'entry' : 'entries'} while loading`,
    )
  }
  return kit
}

/** Builds a downloadable filename from the project name. */
export function projectFileName(name: string): string {
  const safe =
    name
      .trim()
      .replace(/[^a-z0-9-_ ]/gi, '')
      .replace(/\s+/g, '-') || 'project'
  return `${safe}${PROJECT_FILE_EXTENSION}`
}
