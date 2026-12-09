import type { Track, TrackKind } from './types'
import { clamp } from './time'
import { sanitizeGain } from './project-validation'
import { EQ_DB_MAX, EQ_DB_MIN } from './constants'

/**
 * Track-mix helpers (0.35.0): the ONE normalization, path, key, and display
 * math shared by commands, hydration, preview, export, and the mixer UI.
 */

export const TRACK_PAN_MIN = -1
export const TRACK_PAN_MAX = 1
export const TRACK_MIX_KEY_SEPARATOR = ':'

/** Capability probe for a context constructor or a live context. */
export function supportsStereoPanner(
  value: { prototype?: object; createStereoPanner?: unknown } | undefined,
): boolean {
  if (!value) return false
  if ('createStereoPanner' in value) return typeof value.createStereoPanner === 'function'
  return value.prototype !== undefined && 'createStereoPanner' in value.prototype
}

/** Finite pan clamped to -1..1; anything else is neutral. */
export function sanitizeTrackPan(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return clamp(value, TRACK_PAN_MIN, TRACK_PAN_MAX)
}

/** The stored gain, with the absent default at unity. */
export function trackGain(track: Pick<Track, 'gain'>): number {
  return track.gain ?? 1
}

/** The stored pan, with the absent default at center. */
export function trackPan(track: Pick<Track, 'pan'>): number {
  return track.pan ?? 0
}

/** The stored EQ, with the absent default at flat (all bands 0 dB). */
export function trackEq(track: Pick<Track, 'eq'>): { low: number; mid: number; high: number } {
  return track.eq ?? { low: 0, mid: 0, high: 0 }
}

/**
 * Finite EQ bands clamped to the shared clip-EQ range, or undefined when any
 * band is invalid. All three bands travel together: a partial payload is
 * refused rather than silently defaulting a band.
 */
export function sanitizeTrackEq(
  value: unknown,
): { low: number; mid: number; high: number } | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const eq = value as Record<string, unknown>
  const band = (raw: unknown): number | undefined => {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
    return clamp(raw, EQ_DB_MIN, EQ_DB_MAX)
  }
  const low = band(eq.low)
  const mid = band(eq.mid)
  const high = band(eq.high)
  if (low === undefined || mid === undefined || high === undefined) return undefined
  return { low, mid, high }
}

/** True when every EQ band is neutral (0 dB), so the value can be omitted. */
export function eqIsNeutral(eq: { low: number; mid: number; high: number }): boolean {
  return eq.low === 0 && eq.mid === 0 && eq.high === 0
}

/**
 * Sanitizes a supplied track's mix fields in place. Audio-only, finite,
 * clamped, and neutral values omitted. Other track fields are untouched.
 */
export function sanitizeTrackMix(track: Track, kind: TrackKind = track.kind): void {
  if (kind !== 'audio') {
    delete track.gain
    delete track.pan
    delete track.eq
    delete track.compressor
    delete track.denoise
    return
  }
  const gain = sanitizeGain(track.gain)
  if (gain === undefined || gain === 1) delete track.gain
  else track.gain = gain
  const pan = sanitizeTrackPan(track.pan)
  if (pan === undefined || pan === 0) delete track.pan
  else track.pan = pan
  const eq = sanitizeTrackEq(track.eq)
  if (eq === undefined || eqIsNeutral(eq)) delete track.eq
  else track.eq = eq
  if (track.compressor === true) track.compressor = true
  else delete track.compressor
  if (track.denoise === true) track.denoise = true
  else delete track.denoise
}

/** Copies the sanitized mix fields from a source lane onto a fresh lane. */
export function copyTrackMix(source: Track, target: Track): void {
  if (source.kind !== 'audio') return
  const gain = sanitizeGain(source.gain)
  if (gain !== undefined && gain !== 1) target.gain = gain
  else delete target.gain
  const pan = sanitizeTrackPan(source.pan)
  if (pan !== undefined && pan !== 0) target.pan = pan
  else delete target.pan
  const eq = sanitizeTrackEq(source.eq)
  if (eq !== undefined && !eqIsNeutral(eq)) target.eq = eq
  else delete target.eq
  if (source.compressor === true) target.compressor = true
  else delete target.compressor
  if (source.denoise === true) target.denoise = true
  else delete target.denoise
}

/**
 * Canonical key fragment for one lane. `String` is the shortest round-trip
 * representation of the normalized double, so distinct stored values cannot
 * collide and the same value formats identically everywhere. `-0` is `0`.
 */
export function formatMixValue(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value
  return String(normalized)
}

/** Canonical gain/pan fragment used in the offline shared-window key. */
export function trackMixKey(track: Pick<Track, 'gain' | 'pan'>): string {
  return `${formatMixValue(trackGain(track))}${TRACK_MIX_KEY_SEPARATOR}${formatMixValue(trackPan(track))}`
}

/** Unambiguous path identity for cached chains; ids may contain any delimiter. */
export function trackPathKey(path: readonly Pick<Track, 'id' | 'kind'>[]): string {
  return JSON.stringify(path.map((track) => [track.id, track.kind]))
}

/** Product of every lane gain in a path; a zero anywhere is silence. */
export function trackPathGain(path: readonly Pick<Track, 'gain'>[]): number {
  let gain = 1
  for (const track of path) gain *= trackGain(track)
  return gain
}

/** True when a path can never produce sound. */
export function isSilentTrackPath(path: readonly Pick<Track, 'gain'>[]): boolean {
  return path.some((track) => trackGain(track) <= 0)
}

/** A pan value as the short accessible label the mixer shows. */
export function panValueText(pan: number): string {
  if (Math.abs(pan) < 0.005) return 'C'
  return pan < 0 ? `L${Math.round(Math.abs(pan) * 100)}` : `R${Math.round(pan * 100)}`
}

/** A normalized 0..1 peak as dBFS, with silence at the display floor. */
export function meterDb(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return -Infinity
  return 20 * Math.log10(clamp(level, 0, 1))
}

/** The meter text readout; silence reads `-inf` rather than a fake level. */
export function meterText(level: number): string {
  const db = meterDb(level)
  return Number.isFinite(db) ? `${db.toFixed(1)} dBFS` : '-inf dBFS'
}
