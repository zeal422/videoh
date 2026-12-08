/**
 * Effect-stack helpers (0.8.6): the ordered per-clip stack of crop, chroma
 * key, track matte and motion blur entries. Blend mode is NOT here (it is a
 * fixed `Clip.blendMode` field). Pure TypeScript, no browser APIs.
 *
 * Order rule: entries apply top-first in stored order, except motion blur,
 * which always evaluates last regardless of list position. Duplicates are
 * allowed; each entry has its own id and its own curves.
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
  MAX_BLUR_SAMPLES,
} from './constants'
import { findClip, sequenceTracks, uid } from './factories'
import {
  animatedValue,
  evaluateKeyframes,
  isKeyframeInterpolation,
  splitKeyframeMap,
} from './keyframes'
import type {
  BlendMode,
  Clip,
  Doc,
  EffectEntry,
  EffectKeyframeMap,
  EffectKeyframeProperty,
  Keyframe,
  KeyframeMap,
  Track,
} from './types'

/** The canvas-supported blend set, in UI order. Absent on a clip means 'normal'. */
export const BLEND_MODES: readonly BlendMode[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'softLight',
  'hardLight',
  'darken',
  'lighten',
  'colorDodge',
  'colorBurn',
  'linearDodge',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const

/** Whether a value names a supported blend mode. */
export function isBlendMode(v: unknown): v is BlendMode {
  return typeof v === 'string' && (BLEND_MODES as readonly string[]).includes(v)
}

/**
 * Canvas composite operation for a blend mode. Both render paths are canvas,
 * so the same strings drive the preview and the export. Returns a plain
 * string union (not the DOM's GlobalCompositeOperation): this module stays
 * browser-free per the state-core rule, and the union assigns cleanly where
 * a canvas context expects the DOM type.
 */
export type BlendCompositeOperation =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'soft-light'
  | 'hard-light'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'lighter'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'

/** Canvas operation per non-normal blend mode (exhaustive: the compiler rejects a missing mode). */
const BLEND_TO_OPERATION: Record<Exclude<BlendMode, 'normal'>, BlendCompositeOperation> = {
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  softLight: 'soft-light',
  hardLight: 'hard-light',
  darken: 'darken',
  lighten: 'lighten',
  colorDodge: 'color-dodge',
  colorBurn: 'color-burn',
  linearDodge: 'lighter',
  difference: 'difference',
  exclusion: 'exclusion',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
}

export function blendCompositeOperation(mode: BlendMode | undefined): BlendCompositeOperation {
  if (mode === undefined || mode === 'normal') return 'source-over'
  return BLEND_TO_OPERATION[mode]
}

/** Legal value bounds + defaults per effect-keyframable property. */
export const EFFECT_KEYFRAME_BOUNDS: Record<
  EffectKeyframeProperty,
  { min: number; max: number; default: number }
> = {
  left: { min: CROP_MIN, max: CROP_MAX, default: 0 },
  right: { min: CROP_MIN, max: CROP_MAX, default: 0 },
  top: { min: CROP_MIN, max: CROP_MAX, default: 0 },
  bottom: { min: CROP_MIN, max: CROP_MAX, default: 0 },
  feather: { min: CROP_FEATHER_MIN, max: CROP_FEATHER_MAX, default: 0 },
  shutter: { min: BLUR_SHUTTER_MIN, max: BLUR_SHUTTER_MAX, default: 180 },
}

/** Properties each effect type may animate. Everything else is static. */
const KEYFRAMABLE_BY_TYPE: Record<EffectEntry['type'], EffectKeyframeProperty[]> = {
  crop: ['left', 'right', 'top', 'bottom', 'feather'],
  chromaKey: [],
  trackMatte: [],
  motionBlur: ['shutter'],
}

/** Enabled entries in stored order (absent stack reads as empty). */
export function enabledEffects(clip: Clip): EffectEntry[] {
  return (clip.effects ?? []).filter((e) => e.enabled !== false)
}

/** Stack entry by id, or undefined. */
export function findEffect(clip: Clip, effectId: string): EffectEntry | undefined {
  return (clip.effects ?? []).find((e) => e.id === effectId)
}

/** Whether a property of an entry type may carry a curve. */
export function isEffectKeyframable(
  type: EffectEntry['type'],
  property: string,
): property is EffectKeyframeProperty {
  return (KEYFRAMABLE_BY_TYPE[type] as string[]).includes(property)
}

/** Default value of an effect-keyframable property. */
export function effectPropertyDefault(property: EffectKeyframeProperty): number {
  return EFFECT_KEYFRAME_BOUNDS[property].default
}

/**
 * Clamp an effect-keyframable value into bounds. Non-finite reads as the
 * default (same posture as the flat clamp path: hostile input becomes
 * neutral, never NaN).
 */
export function clampEffectPropertyValue(property: EffectKeyframeProperty, value: number): number {
  const { min, max, default: fallback } = EFFECT_KEYFRAME_BOUNDS[property]
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

/**
 * Validate + sort an effect keyframe array. Mirrors `sanitizeKeyframes`
 * (which cannot be reused: it takes a flat `KeyframeProperty`), with the
 * effect bounds above. Untrusted input safe: a non-array reads as empty,
 * and nulls, primitives, or entries without finite numeric time/value drop
 * instead of throwing mid-map.
 */
export function sanitizeEffectKeyframes(
  property: EffectKeyframeProperty,
  keyframes: Keyframe[],
): Keyframe[] {
  if (!Array.isArray(keyframes)) return []
  return keyframes
    .filter(
      (k): k is Keyframe =>
        typeof k === 'object' &&
        k !== null &&
        Number.isFinite((k as Keyframe).time) &&
        (k as Keyframe).time >= 0 &&
        Number.isFinite((k as Keyframe).value),
    )
    .map((k) => ({
      time: k.time,
      value: clampEffectPropertyValue(property, k.value),
      interpolation: isKeyframeInterpolation(k.interpolation) ? k.interpolation : 'linear',
      ...(k.easeOut &&
      Array.isArray(k.easeOut) &&
      k.easeOut.length === 4 &&
      k.easeOut.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
        ? { easeOut: k.easeOut as [number, number, number, number] }
        : {}),
    }))
    .sort((a, b) => a.time - b.time)
}

/** Evaluate an effect property at clip-local time (curve wins, else static param, else default). */
export function effectKeyframeValue(
  entry: EffectEntry,
  property: EffectKeyframeProperty,
  t: number,
): number {
  const kfs = entry.keyframes?.[property]
  // The static source lives on the entry itself; a non-number there (or a
  // property this entry type does not carry) reads as the default.
  const raw = (entry as unknown as Record<string, unknown>)[property]
  const fallback =
    typeof raw === 'number'
      ? clampEffectPropertyValue(property, raw)
      : effectPropertyDefault(property)
  if (!kfs || kfs.length === 0) return fallback
  return evaluateKeyframes(kfs, t, fallback)
}

/**
 * Split an effect keyframe map at a cut. Delegates to `splitKeyframeMap`,
 * whose generic path handles any key set; the mirror branch can never fire
 * (it requires property 'timeScale', which effect maps never contain), so
 * effect curves always split front-to-back with no reverse mirroring.
 */
export function splitEffectKeyframes(
  map: EffectKeyframeMap | undefined,
  at: number,
): [EffectKeyframeMap | undefined, EffectKeyframeMap | undefined] {
  const [left, right] = splitKeyframeMap(map as unknown as KeyframeMap | undefined, at)
  return [
    left as unknown as EffectKeyframeMap | undefined,
    right as unknown as EffectKeyframeMap | undefined,
  ]
}

/**
 * Whether every sub-render a blur level can produce over its nested
 * footprint is identical, so the level may collapse to the level below.
 * Compares the Motion transform (positionX/Y/scale/rotation) and every crop entry's
 * params at each footprint point; finite-point comparison is exact because
 * the renderer evaluates inputs only at sample points. Fail-closed: an
 * unknown level reads as not identical.
 */
export function areBlurSamplesIdentical(
  clip: Clip,
  entries: EffectEntry[],
  blurs: EffectEntry[],
  level: number,
  tInvocation: number,
  frameLocal: number,
  fps: number,
): boolean {
  if (!blurs[level]) return false
  // Footprint times are timeline times; keyframe evaluation is clip-local,
  // so convert exactly as the renderer does (motionLocal, clipTransform).
  // Every fixture with clip start 0 passes either way, which is why the
  // A-suite never caught the missing subtraction.
  const points = footprintTimes(blurs, level, tInvocation, frameLocal, fps).map(
    (t) => t - clip.start,
  )
  const first = points[0]
  if (first === undefined) return false
  const reference = sampleInputs(clip, entries, first)
  return points.every((local) => inputsEqual(reference, sampleInputs(clip, entries, local)))
}

/**
 * The clip-local times a blur level's subtree can read: the union, over
 * each of the level's sample times, of the level below's footprint. A level
 * with at most one sample contributes its invocation time, matching the
 * renderer's fall-through to the level below at the current time.
 */
function footprintTimes(
  blurs: EffectEntry[],
  level: number,
  tInvocation: number,
  frameLocal: number,
  fps: number,
): number[] {
  if (level < 0) return [tInvocation]
  const entry = blurs[level]
  if (!entry) return [tInvocation]
  const shutter = effectKeyframeValue(entry, 'shutter', frameLocal)
  const times = blurSampleTimes(tInvocation, shutter, fps)
  if (times.length <= 1) return [tInvocation]
  const out: number[] = []
  for (const tau of times) out.push(...footprintTimes(blurs, level - 1, tau, frameLocal, fps))
  return out
}

/** Crop params evaluated per sample (the only stack curves with a time input). */
const CROP_SAMPLE_PROPS: EffectKeyframeProperty[] = ['left', 'right', 'top', 'bottom', 'feather']

/** The per-sample inputs at one clip-local time: Motion channels plus crop params. */
function sampleInputs(clip: Clip, entries: EffectEntry[], local: number): number[] {
  const out = [
    animatedValue(clip, 'positionX', local),
    animatedValue(clip, 'positionY', local),
    animatedValue(clip, 'scale', local),
    // Rotation is keyframeable Motion too (0.24.0): without it a
    // rotation-only ramp reads as identical and the blur wrongly collapses.
    // Flip is static, so it cannot differ across the window.
    animatedValue(clip, 'rotation', local),
  ]
  for (const entry of entries) {
    if (entry.type !== 'crop') continue
    for (const property of CROP_SAMPLE_PROPS) out.push(effectKeyframeValue(entry, property, local))
  }
  return out
}

/** Exact float equality: same inputs through the same pure evaluation are bit-identical. */
function inputsEqual(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/**
 * Samples for a shutter angle: none at zero (zero-cost bypass), otherwise at
 * least one, capped at MAX_BLUR_SAMPLES. Non-finite reads as zero.
 */
export function effectSamples(shutter: number): number {
  if (!Number.isFinite(shutter) || shutter <= 0) return 0
  return Math.min(MAX_BLUR_SAMPLES, Math.max(1, Math.ceil(shutter / 45)))
}

/**
 * Shutter window in seconds: the angle as a fraction of one frame interval.
 * Non-finite or non-positive shutters (and non-finite fps) yield zero.
 */
export function blurWindowSeconds(shutter: number, fps: number): number {
  if (!Number.isFinite(shutter) || shutter <= 0) return 0
  if (!Number.isFinite(fps) || fps <= 0) return 0
  return shutter / 360 / fps
}

/**
 * Sub-frame sample times for a frame at `t`: trailing, inclusive of frame
 * time, evenly spaced across the window, uniform weights (Premiere Transform
 * sampling is uniform, not gaussian). Empty when the window is zero.
 */
export function blurSampleTimes(t: number, shutter: number, fps: number): number[] {
  const window = blurWindowSeconds(shutter, fps)
  const n = effectSamples(shutter)
  if (window <= 0 || n === 0) return []
  const times: number[] = []
  for (let i = 0; i < n; i++) times.push(t - window + ((i + 1) * window) / n)
  return times
}

/** Crop rect in frame pixels from params at clip-local time `t`. */
export function cropRect(
  entry: Extract<EffectEntry, { type: 'crop' }>,
  t: number,
  frameW: number,
  frameH: number,
): { x: number; y: number; w: number; h: number } {
  const left = (effectKeyframeValue(entry, 'left', t) / 100) * frameW
  const right = (effectKeyframeValue(entry, 'right', t) / 100) * frameW
  const top = (effectKeyframeValue(entry, 'top', t) / 100) * frameH
  const bottom = (effectKeyframeValue(entry, 'bottom', t) / 100) * frameH
  return {
    x: left,
    y: top,
    w: Math.max(0, frameW - left - right),
    h: Math.max(0, frameH - top - bottom),
  }
}

/** Whether a crop consumes the whole frame (the clip draw is skipped). */
export function isCropConsumed(entry: Extract<EffectEntry, { type: 'crop' }>, t: number): boolean {
  const left = effectKeyframeValue(entry, 'left', t)
  const right = effectKeyframeValue(entry, 'right', t)
  const top = effectKeyframeValue(entry, 'top', t)
  const bottom = effectKeyframeValue(entry, 'bottom', t)
  return left + right >= 100 || top + bottom >= 100
}

/**
 * Feather band width in pixels: percent of the smaller frame dimension,
 * clamped per side so the band never inverts the cropped rect.
 */
export function cropFeatherPx(
  entry: Extract<EffectEntry, { type: 'crop' }>,
  t: number,
  frameW: number,
  frameH: number,
): number {
  const feather = effectKeyframeValue(entry, 'feather', t)
  const rect = cropRect(entry, t, frameW, frameH)
  const px = (feather / 100) * Math.min(frameW, frameH)
  return Math.max(0, Math.min(px, rect.w / 2, rect.h / 2))
}

export type EffectType = EffectEntry['type']

/** Fresh stack entry with defaults. Matte callers fill `trackId` after (validated by commands). */
export function createEffectEntry(type: EffectType): EffectEntry {
  const id = uid('fx')
  switch (type) {
    case 'crop':
      return { id, type, enabled: true }
    case 'chromaKey':
      return { id, type, enabled: true, key: '#00ff00' }
    case 'trackMatte':
      return { id, type, enabled: true }
    case 'motionBlur':
      return { id, type, enabled: true }
  }
}

/**
 * Resolve a matte entry against an explicit track list (the owning sequence's
 * lanes). Split out from `resolveMatteTrack` so an incoming sequence can be
 * validated before it is installed in the doc.
 */
export function resolveMatteTrackIn(
  tracks: readonly Track[],
  clipId: string,
  entry: Extract<EffectEntry, { type: 'trackMatte' }>,
): Track | undefined {
  if (typeof entry.trackId !== 'string' || entry.trackId === '') return undefined
  const clipIndex = tracks.findIndex((t) => t.clips.some((c) => c.id === clipId))
  const sourceIndex = tracks.findIndex((t) => t.id === entry.trackId)
  if (clipIndex === -1 || sourceIndex === -1 || sourceIndex >= clipIndex) return undefined
  const source = tracks[sourceIndex]
  // Audio lanes carry no picture: a matte pointing at one would mask
  // everything with an empty surface (the UI offers video/text only, and the
  // trust boundary re-validates that here for command/file input).
  if (source.kind !== 'video' && source.kind !== 'text') return undefined
  return source
}

/**
 * Resolve a matte entry to its source track: the `trackId` must name a track
 * in the clip's OWNING sequence (found via `findClip`) that sits ABOVE the
 * clip's track (lower index; `tracks[0]` is topmost). Anything else is
 * unresolvable; renderers skip the effect, never crash.
 */
export function resolveMatteTrack(
  doc: Doc,
  clipId: string,
  entry: Extract<EffectEntry, { type: 'trackMatte' }>,
): Track | undefined {
  const owner = findClip(doc, clipId)
  if (!owner) return undefined
  return resolveMatteTrackIn(sequenceTracks(doc, owner.sequenceId), clipId, entry)
}

/** Chroma similarity bounds (re-exported for the keyer UI; bounds live in constants). */ export const CHROMA_BOUNDS =
  {
    similarity: { min: CHROMA_SIMILARITY_MIN, max: CHROMA_SIMILARITY_MAX },
    blend: { min: CHROMA_BLEND_MIN, max: CHROMA_BLEND_MAX },
    clip: { min: CHROMA_CLIP_MIN, max: CHROMA_CLIP_MAX },
    despill: { min: CHROMA_DESPILL_MIN, max: CHROMA_DESPILL_MAX },
  } as const

/** Straight RGB channels in 0..1. */
export type Rgb = readonly [number, number, number]
/** Premultiplied RGBA channels in 0..1. */
export type Rgba = readonly [number, number, number, number]

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

function multiplyChannel(b: number, s: number): number {
  return b * s
}

function screenChannel(b: number, s: number): number {
  return b + s - b * s
}

function hardLightChannel(b: number, s: number): number {
  return s <= 0.5 ? multiplyChannel(b, 2 * s) : screenChannel(b, 2 * s - 1)
}

function softLightChannel(b: number, s: number): number {
  if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b)
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)
  return b + (2 * s - 1) * (d - b)
}

function colorDodgeChannel(b: number, s: number): number {
  if (b <= 0) return 0
  if (s >= 1) return 1
  return Math.min(1, b / (1 - s))
}

function colorBurnChannel(b: number, s: number): number {
  if (b >= 1) return 1
  if (s <= 0) return 0
  return 1 - Math.min(1, (1 - b) / s)
}

const LUM = [0.3, 0.59, 0.11] as const

function lum(c: Rgb): number {
  return LUM[0] * c[0] + LUM[1] * c[1] + LUM[2] * c[2]
}

function clipColor(c: Rgb): Rgb {
  const l = lum(c)
  const n = Math.min(c[0], c[1], c[2])
  const x = Math.max(c[0], c[1], c[2])
  let r = c[0]
  let g = c[1]
  let b = c[2]
  if (n < 0 && l - n > 0) {
    r = l + ((r - l) * l) / (l - n)
    g = l + ((g - l) * l) / (l - n)
    b = l + ((b - l) * l) / (l - n)
  }
  if (x > 1 && x - l > 0) {
    r = l + ((r - l) * (1 - l)) / (x - l)
    g = l + ((g - l) * (1 - l)) / (x - l)
    b = l + ((b - l) * (1 - l)) / (x - l)
  }
  return [clamp01(r), clamp01(g), clamp01(b)]
}

function setLum(c: Rgb, l: number): Rgb {
  const d = l - lum(c)
  return clipColor([c[0] + d, c[1] + d, c[2] + d])
}

function sat(c: Rgb): number {
  return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])
}

function setSat(c: Rgb, s: number): Rgb {
  // Order the three channels without allocating an array or sorting per pixel.
  // Strict comparisons keep the stable order the old sort produced for ties.
  let minChannel = 0
  let midChannel = 1
  let maxChannel = 2
  if (c[minChannel] > c[midChannel]) {
    const swap = minChannel
    minChannel = midChannel
    midChannel = swap
  }
  if (c[midChannel] > c[maxChannel]) {
    const swap = midChannel
    midChannel = maxChannel
    maxChannel = swap
  }
  if (c[minChannel] > c[midChannel]) {
    const swap = minChannel
    minChannel = midChannel
    midChannel = swap
  }
  const min = c[minChannel]
  const mid = c[midChannel]
  const max = c[maxChannel]
  const out: [number, number, number] = [0, 0, 0]
  if (max > min) {
    out[midChannel] = ((mid - min) * s) / (max - min)
    out[maxChannel] = s
  }
  return out
}

/**
 * W3C Compositing and Blending Level 1 blend function on straight colors.
 * `linearDodge` is the one extension outside the spec and uses the additive
 * formula. Backdrop is the first argument, source the second.
 */
export function blendStraightColor(backdrop: Rgb, source: Rgb, mode: BlendMode): Rgb {
  if (mode === 'normal') return [clamp01(source[0]), clamp01(source[1]), clamp01(source[2])]
  if (mode === 'hue') return setLum(setSat(source, sat(backdrop)), lum(backdrop))
  if (mode === 'saturation') return setLum(setSat(backdrop, sat(source)), lum(backdrop))
  if (mode === 'color') return setLum(source, lum(backdrop))
  if (mode === 'luminosity') return setLum(backdrop, lum(source))
  const channel = (b: number, s: number): number => {
    switch (mode) {
      case 'multiply':
        return multiplyChannel(b, s)
      case 'screen':
        return screenChannel(b, s)
      case 'overlay':
        return hardLightChannel(s, b)
      case 'darken':
        return Math.min(b, s)
      case 'lighten':
        return Math.max(b, s)
      case 'colorDodge':
        return colorDodgeChannel(b, s)
      case 'colorBurn':
        return colorBurnChannel(b, s)
      case 'hardLight':
        return hardLightChannel(b, s)
      case 'softLight':
        return softLightChannel(b, s)
      case 'difference':
        return Math.abs(b - s)
      case 'exclusion':
        return b + s - 2 * b * s
      case 'linearDodge':
        return Math.min(1, b + s)
      default:
        return s
    }
  }
  return [
    clamp01(channel(backdrop[0], source[0])),
    clamp01(channel(backdrop[1], source[1])),
    clamp01(channel(backdrop[2], source[2])),
  ]
}

/**
 * The canonical adjustment blend. O is the lower composite, P the processed
 * snapshot, both premultiplied. The layer keeps P's alpha; opacity blends the
 * whole result against O. Replace semantics: a consumed crop sets P to
 * transparent, so at opacity 1 the lower composite is erased, not masked.
 */
export function adjustmentPixel(O: Rgba, P: Rgba, opacity: number, mode: BlendMode): Rgba {
  const a = clamp01(Number.isFinite(opacity) ? opacity : 0)
  const oa = clamp01(O[3])
  const pa = clamp01(P[3])
  const Oc: Rgb = oa > 0 ? [O[0] / oa, O[1] / oa, O[2] / oa] : [0, 0, 0]
  const Pc: Rgb = pa > 0 ? [P[0] / pa, P[1] / pa, P[2] / pa] : [0, 0, 0]
  let B: Rgba
  if (mode === 'normal') {
    B = P
  } else if (pa === 0) {
    B = [0, 0, 0, 0]
  } else if (oa === 0) {
    B = P
  } else {
    const blended = blendStraightColor(Oc, Pc, mode)
    B = [pa * blended[0], pa * blended[1], pa * blended[2], pa]
  }
  const result: Rgba = [
    clamp01((1 - a) * O[0] + a * B[0]),
    clamp01((1 - a) * O[1] + a * B[1]),
    clamp01((1 - a) * O[2] + a * B[2]),
    clamp01((1 - a) * oa + a * B[3]),
  ]
  if (result[0] === 0 && result[1] === 0 && result[2] === 0 && result[3] === 0) {
    return [0, 0, 0, 0]
  }
  return result
}

/** Straight 8-bit RGBA to premultiplied 0..1 (the canvas read bridge). */
export function rgba8ToPremultiplied(r: number, g: number, b: number, a: number): Rgba {
  const alpha = clamp01(a / 255)
  return [clamp01(r / 255) * alpha, clamp01(g / 255) * alpha, clamp01(b / 255) * alpha, alpha]
}

/** Premultiplied 0..1 to straight 8-bit RGBA (the canvas write bridge). */
export function premultipliedToRgba8(p: Rgba): [number, number, number, number] {
  const alpha = clamp01(p[3])
  if (alpha === 0) return [0, 0, 0, 0]
  const straight = (v: number) => Math.round(clamp01(v / alpha) * 255)
  return [straight(p[0]), straight(p[1]), straight(p[2]), Math.round(alpha * 255)]
}
