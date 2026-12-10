/**
 * Effect presets (0.37.0): a portable, global snapshot of a clip's effect
 * stack. Presets live in IndexedDB, never in the Doc.
 *
 * Track mattes are the one non-portable parameter: `trackId` names a lane in
 * one sequence. The preset stores the source track's relative offset plus its
 * id/name as hints, and the apply path resolves a real lane in the target
 * sequence. The raw id is deliberately absent from the stored entry.
 */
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
} from './constants'
import { parseKeyColor } from './chroma-key'
import { EFFECT_KEYFRAME_BOUNDS, isEffectKeyframable, type EffectType } from './effects'
import { findClip, sequenceTracks, uid } from './factories'
import type { Clip, Doc, EffectEntry, Keyframe, KeyframeInterpolation, Track } from './types'

export interface EffectPresetMatteSource {
  /** Distance of the source track ABOVE the clip's track at save time. */
  offset: number
  /** Same-sequence fast path: the original track id, when it still exists. */
  trackId?: string
  /** Display hint for another sequence. */
  name?: string
}

/**
 * Newest-first ordering for the preset list and its retention plan. Parse the
 * instant instead of comparing ISO text: an offset value, or an expanded year
 * such as +010000, does not sort chronologically by its string.
 */
export function comparePresetUpdatedAtDesc(
  a: Pick<EffectPreset, 'updatedAt'>,
  b: Pick<EffectPreset, 'updatedAt'>,
): number {
  const at = Date.parse(a.updatedAt)
  const bt = Date.parse(b.updatedAt)
  if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at
  if (Number.isFinite(at) !== Number.isFinite(bt)) return Number.isFinite(at) ? -1 : 1
  return b.updatedAt.localeCompare(a.updatedAt)
}

export interface EffectPreset {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  favorite: boolean
  entries: EffectEntry[]
  matteSources: Record<string, EffectPresetMatteSource>
}

const PRESET_NAME_MAX = 80
const PRESET_ID_MAX = 160
const PRESET_ENTRIES_MAX = 32
const PRESET_KEY = /^[A-Za-z0-9_-]+$/

const ENTRY_KEYS: Record<EffectType, readonly string[]> = {
  crop: ['id', 'type', 'enabled', 'keyframes', 'left', 'right', 'top', 'bottom', 'feather', 'zoom'],
  chromaKey: [
    'id',
    'type',
    'enabled',
    'keyframes',
    'key',
    'similarity',
    'blend',
    'clipBlack',
    'clipWhite',
    'despill',
  ],
  trackMatte: ['id', 'type', 'enabled', 'keyframes', 'mode', 'reverse'],
  motionBlur: ['id', 'type', 'enabled', 'keyframes', 'shutter'],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  what: string,
) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${what} has an unknown field: ${key}`)
  }
}

function finiteIn(value: unknown, min: number, max: number, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${what} is out of range`)
  }
  return value
}

function assertIsoDate(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${what} is invalid`)
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) throw new Error(`${what} is invalid`)
  // Store one orderable form: timestamps with an offset must not sort by
  // their lexical string, and the UI/eviction paths compare these values.
  return date.toISOString()
}

function parseInterpolation(value: unknown): KeyframeInterpolation | undefined {
  if (value === undefined) return undefined
  if (value === 'linear' || value === 'easeIn' || value === 'easeOut' || value === 'easeInOut') {
    return value
  }
  throw new Error('Effect keyframe easing is invalid')
}

function parseEaseOut(value: unknown): [number, number, number, number] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length !== 4) {
    throw new Error('Effect keyframe easing is invalid')
  }
  // Array.prototype.some skips holes, so a sparse Array(4) would pass a plain
  // predicate and return undefined coordinates. Fill the holes first.
  const [a, b, c, d] = Array.from(value) as unknown[]
  if ([a, b, c, d].some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1)) {
    throw new Error('Effect keyframe easing is invalid')
  }
  return [a as number, b as number, c as number, d as number]
}

function parseEffectKeyframes(
  raw: unknown,
  type: EffectType,
): EffectEntry['keyframes'] | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) throw new Error('Effect keyframes are invalid')
  const out: NonNullable<EffectEntry['keyframes']> = {}
  for (const [property, value] of Object.entries(raw)) {
    if (!isEffectKeyframable(type, property)) {
      throw new Error(`Effect keyframe property is not animatable: ${property}`)
    }
    if (!Array.isArray(value)) throw new Error('Effect keyframes are invalid')
    const bounds = EFFECT_KEYFRAME_BOUNDS[property]
    const keyframes: Keyframe[] = []
    // A sparse keyframe list (Array(3), delete list[1]) must be refused, not
    // preserved as holes: map/sort skip holes and the curve would fail later.
    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) throw new Error('Effect keyframes are invalid')
      const entry = value[index]
      if (!isRecord(entry)) throw new Error('Effect keyframes are invalid')
      const time = finiteIn(entry.time, 0, Number.MAX_SAFE_INTEGER, 'Effect keyframe time')
      const keyframeValue = finiteIn(entry.value, bounds.min, bounds.max, 'Effect keyframe value')
      const interpolation = parseInterpolation(entry.interpolation)
      const easeOut = parseEaseOut(entry.easeOut)
      keyframes.push({
        time,
        value: keyframeValue,
        ...(interpolation ? { interpolation } : {}),
        ...(easeOut ? { easeOut } : {}),
      })
    }
    keyframes.sort((a, b) => a.time - b.time)
    out[property] = keyframes
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Validate a preset-form effect entry (no raw matte track id) and return a
 * clone. Preset entries are the untrusted side of a global library, so every
 * parameter is range-checked and unknown fields are refused instead of
 * silently persisted.
 */
export function parsePresetEntry(raw: unknown): EffectEntry {
  if (!isRecord(raw)) throw new Error('Effect entry is invalid')
  const type = raw.type
  if (type !== 'crop' && type !== 'chromaKey' && type !== 'trackMatte' && type !== 'motionBlur') {
    throw new Error('Unknown effect type')
  }
  rejectUnknownKeys(raw, ENTRY_KEYS[type], 'Effect entry')
  if (typeof raw.id !== 'string' || !PRESET_KEY.test(raw.id) || raw.id.length > PRESET_KEY_MAX) {
    throw new Error('Effect entry id is invalid')
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    throw new Error('Effect enabled flag is invalid')
  }
  const keyframes = parseEffectKeyframes(raw.keyframes, type)
  const base: Pick<EffectEntry, 'id' | 'enabled' | 'keyframes'> = {
    id: raw.id,
    ...(raw.enabled !== undefined ? { enabled: raw.enabled } : {}),
    ...(keyframes ? { keyframes } : {}),
  }
  switch (type) {
    case 'crop': {
      const entry: EffectEntry = { ...base, type }
      for (const side of ['left', 'right', 'top', 'bottom'] as const) {
        if (raw[side] === undefined) continue
        entry[side] = finiteIn(raw[side], CROP_MIN, CROP_MAX, `Crop ${side}`)
      }
      if (raw.feather !== undefined) {
        entry.feather = finiteIn(raw.feather, CROP_FEATHER_MIN, CROP_FEATHER_MAX, 'Crop feather')
      }
      if (raw.zoom !== undefined) {
        if (typeof raw.zoom !== 'boolean') throw new Error('Crop zoom is invalid')
        entry.zoom = raw.zoom
      }
      return entry
    }
    case 'chromaKey': {
      const entry: EffectEntry = { ...base, type }
      if (raw.key !== undefined) {
        if (typeof raw.key !== 'string' || !parseKeyColor(raw.key)) {
          throw new Error('Chroma key color is invalid')
        }
        entry.key = raw.key
      }
      const ranges = {
        similarity: [CHROMA_SIMILARITY_MIN, CHROMA_SIMILARITY_MAX],
        blend: [CHROMA_BLEND_MIN, CHROMA_BLEND_MAX],
        clipBlack: [CHROMA_CLIP_MIN, CHROMA_CLIP_MAX],
        clipWhite: [CHROMA_CLIP_MIN, CHROMA_CLIP_MAX],
        despill: [CHROMA_DESPILL_MIN, CHROMA_DESPILL_MAX],
      } as const
      for (const [field, [min, max]] of Object.entries(ranges)) {
        const value = raw[field]
        if (value === undefined) continue
        ;(entry as unknown as Record<string, unknown>)[field] = finiteIn(
          value,
          min,
          max,
          `Chroma ${field}`,
        )
      }
      // Match setEffectParams: absent thresholds use its defaults, and an
      // inverted pair is refused at the preset boundary too.
      if ((entry.clipBlack ?? 0) > (entry.clipWhite ?? 1)) {
        throw new Error('Chroma clip black cannot exceed clip white')
      }
      return entry
    }
    case 'trackMatte': {
      const entry: EffectEntry = { ...base, type }
      if (raw.mode !== undefined) {
        if (raw.mode !== 'luma' && raw.mode !== 'alpha') throw new Error('Matte mode is invalid')
        entry.mode = raw.mode
      }
      if (raw.reverse !== undefined) {
        if (typeof raw.reverse !== 'boolean') throw new Error('Matte reverse is invalid')
        entry.reverse = raw.reverse
      }
      return entry
    }
    case 'motionBlur': {
      const entry: EffectEntry = { ...base, type }
      if (raw.shutter !== undefined) {
        entry.shutter = finiteIn(raw.shutter, BLUR_SHUTTER_MIN, BLUR_SHUTTER_MAX, 'Shutter')
      }
      return entry
    }
  }
}

const PRESET_KEY_MAX = 200

/** Validate a preset-form entry list and return fresh clones. */
export function parsePresetEntries(raw: unknown): EffectEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('A preset needs at least one effect')
  if (raw.length > PRESET_ENTRIES_MAX) throw new Error('The preset has too many effects')
  // Array.from visits holes as undefined, so a sparse command payload gets the
  // controlled entry error instead of dereferencing a hole in the id loop.
  const entries = Array.from(raw, parsePresetEntry)
  const ids = new Set<string>()
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error('The preset has duplicate effect ids')
    ids.add(entry.id)
  }
  return entries
}

/**
 * Parse an untrusted preset record. Throws on any invalid field; the store
 * skips a corrupt record rather than rendering it.
 */
export function parseEffectPreset(raw: unknown): EffectPreset {
  if (!isRecord(raw)) throw new Error('Preset is invalid')
  rejectUnknownKeys(
    raw,
    ['id', 'name', 'createdAt', 'updatedAt', 'favorite', 'entries', 'matteSources'],
    'Preset',
  )
  if (
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    raw.id.length > PRESET_ID_MAX ||
    !PRESET_KEY.test(raw.id)
  ) {
    throw new Error('Preset id is invalid')
  }
  if (typeof raw.name !== 'string') throw new Error('Preset name is invalid')
  const name = raw.name.trim()
  if (!name || name.length > PRESET_NAME_MAX) throw new Error('Preset name is invalid')
  const createdAt = assertIsoDate(raw.createdAt, 'Preset created time')
  const updatedAt = assertIsoDate(raw.updatedAt, 'Preset updated time')
  if (typeof raw.favorite !== 'boolean') throw new Error('Preset favorite is invalid')
  const entries = parsePresetEntries(raw.entries)
  if (!isRecord(raw.matteSources)) throw new Error('Preset matte sources are invalid')
  const matteSources: Record<string, EffectPresetMatteSource> = Object.create(null)
  const matteEntries = entries.filter((entry) => entry.type === 'trackMatte')
  const matteIds = new Set(matteEntries.map((entry) => entry.id))
  for (const [key, value] of Object.entries(raw.matteSources)) {
    if (!matteIds.has(key)) throw new Error('Preset has a matte source with no entry')
    if (!isRecord(value)) throw new Error('Preset matte source is invalid')
    rejectUnknownKeys(value, ['offset', 'trackId', 'name'], 'Matte source')
    const offset = value.offset
    if (
      typeof offset !== 'number' ||
      !Number.isInteger(offset) ||
      !Number.isFinite(offset) ||
      offset <= 0
    ) {
      throw new Error('Preset matte offset is invalid')
    }
    if (value.trackId !== undefined) {
      if (typeof value.trackId !== 'string' || value.trackId.trim() === '') {
        throw new Error('Preset matte track id is invalid')
      }
    }
    if (value.name !== undefined) {
      if (typeof value.name !== 'string' || value.name.length > PRESET_KEY_MAX) {
        throw new Error('Preset matte name is invalid')
      }
    }
    matteSources[key] = {
      offset,
      ...(typeof value.trackId === 'string' ? { trackId: value.trackId } : {}),
      ...(typeof value.name === 'string' ? { name: value.name } : {}),
    }
  }
  // Exactly one source per matte entry. An entry without a source could never
  // become a real effect, so the record is refused rather than silently inert.
  for (const entry of matteEntries) {
    if (!Object.hasOwn(matteSources, entry.id)) {
      throw new Error('Preset matte entry has no source')
    }
  }
  return { id: raw.id, name, createdAt, updatedAt, favorite: raw.favorite, entries, matteSources }
}

/**
 * Build a portable preset from a clip's current stack. The raw matte track id
 * is cleared; the relative offset, original id, and track name travel instead.
 * A matte whose source cannot be resolved refuses the save.
 */
export function presetFromClip(
  doc: Doc,
  clip: Clip,
  sequenceId: string | undefined,
  name = 'Effect preset',
): EffectPreset {
  const entries = clip.effects ?? []
  if (entries.length === 0) throw new Error('This clip has no effects to save')
  // The store re-parses every preset and refuses more than 32 entries. Refuse
  // at build time so a legitimate large stack fails with the same message
  // before any portable matte work runs.
  if (entries.length > PRESET_ENTRIES_MAX) throw new Error('The preset has too many effects')
  const tracks = sequenceTracks(doc, sequenceId)
  const clipIndex = tracks.findIndex((track) => track.clips.some((entry) => entry.id === clip.id))
  if (clipIndex === -1) throw new Error('The clip is not in this sequence')
  const matteSources: Record<string, EffectPresetMatteSource> = Object.create(null)
  const usedIds = new Set<string>()
  const portable: EffectEntry[] = entries.map((entry) => {
    const clone = structuredClone(entry)
    // The portable format only accepts PRESET_KEY ids. A legacy or imported
    // effect id with a space would otherwise save a preset that parse refuses
    // on the next read, so remap it and keep the clip's own id untouched.
    let portableId = clone.id
    if (
      typeof portableId !== 'string' ||
      !PRESET_KEY.test(portableId) ||
      portableId.length > PRESET_KEY_MAX ||
      usedIds.has(portableId)
    ) {
      portableId = uid('fx')
      while (usedIds.has(portableId)) portableId = uid('fx')
    }
    usedIds.add(portableId)
    clone.id = portableId
    if (clone.type !== 'trackMatte') return clone
    const sourceIndex = clone.trackId ? tracks.findIndex((track) => track.id === clone.trackId) : -1
    if (sourceIndex === -1 || sourceIndex >= clipIndex) {
      throw new Error('A track matte has no valid source track above the clip')
    }
    const source = tracks[sourceIndex]!
    matteSources[clone.id] = {
      offset: clipIndex - sourceIndex,
      trackId: clone.trackId,
      name: source.name.slice(0, PRESET_KEY_MAX),
    }
    delete clone.trackId
    return clone
  })
  const now = new Date().toISOString()
  return {
    id: uid('preset'),
    name: name.trim().slice(0, PRESET_NAME_MAX) || 'Effect preset',
    createdAt: now,
    updatedAt: now,
    favorite: false,
    entries: portable,
    matteSources,
  }
}

export interface MatteResolution {
  entryId: string
  /** Best guess: the original id, else the relative-offset track, else null. */
  defaultTrackId: string | null
  /** Every lane above the target clip that can act as a matte source. */
  candidates: Track[]
}

/**
 * Resolve each preset matte against a target clip: original id first (same
 * sequence), then the relative offset track. The apply dialog starts from
 * `defaultTrackId` and lets the user override; no valid candidate disables
 * apply.
 */
export function resolvePresetMattes(doc: Doc, clip: Clip, preset: EffectPreset): MatteResolution[] {
  const owner = findClip(doc, clip.id)
  if (!owner) return []
  const tracks = sequenceTracks(doc, owner.sequenceId)
  const clipIndex = tracks.findIndex((track) => track.id === owner.track.id)
  const candidates = tracks.filter(
    (track, index) => index < clipIndex && (track.kind === 'video' || track.kind === 'text'),
  )
  return preset.entries
    .filter((entry) => entry.type === 'trackMatte')
    .map((entry) => {
      const source = Object.hasOwn(preset.matteSources, entry.id)
        ? preset.matteSources[entry.id]
        : undefined
      let defaultTrackId: string | null = null
      if (source?.trackId) {
        const index = tracks.findIndex((track) => track.id === source.trackId)
        const track = index !== -1 ? tracks[index] : undefined
        if (track && candidates.includes(track)) defaultTrackId = track.id
      }
      if (!defaultTrackId && source) {
        const index = clipIndex - source.offset
        const track = index >= 0 ? tracks[index] : undefined
        if (track && candidates.includes(track)) defaultTrackId = track.id
      }
      return { entryId: entry.id, defaultTrackId, candidates }
    })
}
