/**
 * clip-invariants.ts: the shared shape/compound field invariants (0.28.2).
 *
 * A shape clip is a generated picture source, and a compound clip is a nested
 * sequence reference: neither may also carry media, text, or retiming fields.
 * The command layer and hydration enforce the same list, so the rules live here
 * once instead of drifting between the two trust boundaries.
 */

import {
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
  OPACITY_MAX,
  OPACITY_MIN,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  TINT_MAX,
  TINT_MIN,
} from './constants'
import { parseKeyColor } from './chroma-key'
import { EFFECT_KEYFRAME_BOUNDS, enabledEffects, isBlendMode } from './effects'
import { animatedValue, isKeyframeInterpolation } from './keyframes'
import type { Clip, EffectEntry } from './types'

/** Incompatible field names on a shape clip, or null when the clip is valid. */
export function shapeClipViolations(clip: Clip): string[] | null {
  if (!clip.shape) return null
  const violations: string[] = []
  if (clip.mediaId !== undefined) violations.push('mediaId')
  if (clip.text !== undefined) violations.push('text')
  if (clip.style !== undefined) violations.push('style')
  if (clip.isCaption === true) violations.push('isCaption')
  if (clip.sequenceId !== undefined) violations.push('sequenceId')
  if (clip.audioOnly === true) violations.push('audioOnly')
  if (clip.linkId !== undefined) violations.push('linkId')
  if (clip.speed !== undefined) violations.push('speed')
  if (clip.reverse) violations.push('reverse')
  if (clip.lutId !== undefined) violations.push('lutId')
  if (clip.keyframes?.timeScale !== undefined) violations.push('keyframes.timeScale')
  return violations.length > 0 ? violations : null
}

/** Incompatible field names on a compound clip, or null when the clip is valid. */
export function compoundClipViolations(clip: Clip): string[] | null {
  if (!clip.sequenceId) return null
  const violations: string[] = []
  if (clip.mediaId !== undefined) violations.push('mediaId')
  if (clip.text !== undefined) violations.push('text')
  if (clip.audioOnly === true) violations.push('audioOnly')
  if (clip.speed !== undefined) violations.push('speed')
  if (clip.reverse) violations.push('reverse')
  if (clip.keyframes?.timeScale !== undefined) violations.push('keyframes.timeScale')
  return violations.length > 0 ? violations : null
}

/** Crop and chroma bounds, mirrored here so the invariant does not depend on UI. */
const ADJUSTMENT_NUMBER_BOUNDS = {
  temperature: { min: TEMPERATURE_MIN, max: TEMPERATURE_MAX },
  tint: { min: TINT_MIN, max: TINT_MAX },
} as const

const CROP_BOUNDS = {
  left: { min: CROP_MIN, max: CROP_MAX },
  right: { min: CROP_MIN, max: CROP_MAX },
  top: { min: CROP_MIN, max: CROP_MAX },
  bottom: { min: CROP_MIN, max: CROP_MAX },
  feather: { min: CROP_FEATHER_MIN, max: CROP_FEATHER_MAX },
} as const

const CHROMA_NUMERIC_BOUNDS = {
  similarity: { min: CHROMA_SIMILARITY_MIN, max: CHROMA_SIMILARITY_MAX },
  blend: { min: CHROMA_BLEND_MIN, max: CHROMA_BLEND_MAX },
  clipBlack: { min: CHROMA_CLIP_MIN, max: CHROMA_CLIP_MAX },
  clipWhite: { min: CHROMA_CLIP_MIN, max: CHROMA_CLIP_MAX },
  despill: { min: CHROMA_DESPILL_MIN, max: CHROMA_DESPILL_MAX },
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function inBounds(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

/**
 * Easing metadata that hydration can install without rewriting. A malformed
 * `easeOut` quad is dropped on reload, so a command that would store one is
 * not canonical; a valid four-number tuple must survive a trim and reopen.
 */
function validSegmentMetadata(keyframe: Record<string, unknown>): boolean {
  if (keyframe.interpolation !== undefined && !isKeyframeInterpolation(keyframe.interpolation)) {
    return false
  }
  const easeOut = keyframe.easeOut
  if (easeOut === undefined) return true
  if (!Array.isArray(easeOut) || easeOut.length !== 4) return false
  // Index every position: Array.prototype.every skips holes, so a sparse
  // four-slot tuple would otherwise pass and hydration would drop it.
  for (let index = 0; index < 4; index += 1) {
    if (!inBounds(easeOut[index], 0, 1)) return false
  }
  return true
}

/**
 * Validates the adjustment-clip allowlist and every installed value. Returns
 * null when valid; a nonempty list otherwise. Pure: used by the command layer
 * and by hydration's post-assembly walk.
 */
export function adjustmentClipViolations(clip: Clip): string[] | null {
  if (clip.adjustment === undefined) return null
  const violations: string[] = []
  if (clip.adjustment !== true) violations.push('adjustment')
  const forbidden = [
    'mediaId',
    'linkId',
    'audioOnly',
    'text',
    'style',
    'isCaption',
    'shape',
    'sequenceId',
    'speed',
    'reverse',
    'gain',
    'pan',
    'eq',
    'compressor',
    'denoise',
    'muted',
    'rotation',
    'flipX',
    'flipY',
    'stretchX',
    'stretchY',
    'animStatics',
    'markers',
    'transitionOut',
  ] as const
  for (const field of forbidden) {
    if (clip[field] !== undefined) violations.push(field)
  }
  if (clip.lutId !== undefined && (typeof clip.lutId !== 'string' || clip.lutId.length === 0)) {
    violations.push('lutId')
  }
  if (clip.opacity !== undefined && !inBounds(clip.opacity, OPACITY_MIN, OPACITY_MAX)) {
    violations.push('opacity')
  }
  for (const [field, bounds] of Object.entries(ADJUSTMENT_NUMBER_BOUNDS)) {
    const value = clip[field as 'temperature' | 'tint']
    if (value !== undefined && !inBounds(value, bounds.min, bounds.max)) violations.push(field)
  }
  if (clip.blendMode !== undefined && !isBlendMode(clip.blendMode)) violations.push('blendMode')
  if (clip.keyframes !== undefined) {
    if (!isRecord(clip.keyframes)) {
      violations.push('keyframes')
    } else {
      for (const property of Object.keys(clip.keyframes)) {
        if (property !== 'opacity') violations.push(`keyframes.${property}`)
      }
      const opacity = clip.keyframes.opacity
      if (opacity !== undefined) {
        if (!Array.isArray(opacity)) {
          violations.push('keyframes.opacity')
        } else {
          let previousTime = Number.NEGATIVE_INFINITY
          for (const keyframe of opacity) {
            if (
              !isRecord(keyframe) ||
              typeof keyframe.time !== 'number' ||
              !Number.isFinite(keyframe.time) ||
              keyframe.time < 0 ||
              keyframe.time < previousTime ||
              typeof keyframe.value !== 'number' ||
              !Number.isFinite(keyframe.value) ||
              keyframe.value < OPACITY_MIN ||
              keyframe.value > OPACITY_MAX ||
              !validSegmentMetadata(keyframe)
            ) {
              violations.push('keyframes.opacity')
              break
            }
            previousTime = keyframe.time
          }
        }
      }
    }
  }
  if (clip.effects !== undefined) {
    if (!Array.isArray(clip.effects)) {
      violations.push('effects')
    } else {
      const ids = new Set<string>()
      for (const entry of clip.effects) {
        if (!isRecord(entry)) {
          violations.push('effects')
          continue
        }
        if (typeof entry.id !== 'string' || entry.id.trim().length === 0) {
          violations.push('effects.id')
        } else if (ids.has(entry.id)) {
          violations.push('effects.id')
        } else {
          ids.add(entry.id)
        }
        if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
          violations.push('effects.enabled')
        }
        if (entry.keyframes !== undefined && !isRecord(entry.keyframes)) {
          violations.push('effects.keyframes')
        }
        if (entry.type === 'crop') {
          for (const [field, bounds] of Object.entries(CROP_BOUNDS)) {
            const value = entry[field]
            if (value !== undefined && !inBounds(value, bounds.min, bounds.max)) {
              violations.push(`effects.${field}`)
            }
          }
          if (entry.zoom !== undefined && typeof entry.zoom !== 'boolean') {
            violations.push('effects.zoom')
          }
          if (isRecord(entry.keyframes)) {
            for (const [property, value] of Object.entries(entry.keyframes)) {
              if (
                property !== 'left' &&
                property !== 'right' &&
                property !== 'top' &&
                property !== 'bottom' &&
                property !== 'feather'
              ) {
                violations.push(`effects.keyframes.${property}`)
                continue
              }
              const bounds = EFFECT_KEYFRAME_BOUNDS[property]
              if (!Array.isArray(value)) {
                violations.push(`effects.keyframes.${property}`)
                continue
              }
              let previousTime = Number.NEGATIVE_INFINITY
              for (const keyframe of value) {
                if (
                  !isRecord(keyframe) ||
                  typeof keyframe.time !== 'number' ||
                  !Number.isFinite(keyframe.time) ||
                  keyframe.time < 0 ||
                  keyframe.time < previousTime ||
                  !inBounds(keyframe.value, bounds.min, bounds.max)
                ) {
                  violations.push(`effects.keyframes.${property}`)
                  break
                }
                previousTime = keyframe.time
              }
            }
          }
        } else if (entry.type === 'chromaKey') {
          if (typeof entry.key !== 'string' || !parseKeyColor(entry.key)) {
            violations.push('effects.key')
          }
          for (const [field, bounds] of Object.entries(CHROMA_NUMERIC_BOUNDS)) {
            const value = entry[field]
            if (value !== undefined && !inBounds(value, bounds.min, bounds.max)) {
              violations.push(`effects.${field}`)
            }
          }
          if (
            typeof entry.clipBlack === 'number' &&
            typeof entry.clipWhite === 'number' &&
            entry.clipBlack > entry.clipWhite
          ) {
            violations.push('effects.clipBlack')
          }
          if (isRecord(entry.keyframes) && Object.keys(entry.keyframes).length > 0) {
            violations.push('effects.keyframes.chromaKey')
          }
        } else {
          violations.push('effects.type')
        }
      }
    }
  }
  return violations.length > 0 ? violations : null
}

/** Enabled crop and chroma entries, in stored order. */
export function adjustmentStackEntries(clip: Clip): EffectEntry[] {
  return enabledEffects(clip).filter((e) => e.type === 'crop' || e.type === 'chromaKey')
}

/**
 * True when the adjustment changes nothing at `localTime`: opacity at or below
 * 0, or full opacity with no enabled permitted effect, no grade, no LUT and
 * normal blend. A dangling LUT still counts as non-neutral (it can only reach
 * an in-memory doc; the extra replacement pass is a pixel no-op).
 */
export function adjustmentIsNeutral(clip: Clip, localTime: number): boolean {
  if (clip.adjustment !== true) return false
  const opacity = animatedValue(clip, 'opacity', localTime)
  if (opacity <= 0) return true
  if (Math.abs(opacity - 1) > 1e-9) return false
  return (
    adjustmentStackEntries(clip).length === 0 &&
    (clip.temperature ?? 0) === 0 &&
    (clip.tint ?? 0) === 0 &&
    clip.lutId === undefined &&
    (clip.blendMode ?? 'normal') === 'normal'
  )
}
