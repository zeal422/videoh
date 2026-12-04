import { MAX_TIMELINE_SECONDS } from './constants'
import { docDuration } from './factories'
import type { Doc } from './types'

/**
 * Root sequence In/Out range (v0.33.0): a persisted export window. Absent
 * fields resolve to the sequence bounds, so a project without marks exports
 * the whole timeline exactly as before.
 */
export const SEQUENCE_RANGE_MIN_FRAMES = 1

/** Float comparison slack for marks written from the UI. */
export const SEQUENCE_RANGE_EPSILON = 1e-9

const INVALID_RANGE_MESSAGE = 'The In and Out marks must be finite seconds.'
const EMPTY_SEQUENCE_MESSAGE = 'The sequence is empty.'
const SHORT_RANGE_MESSAGE = 'The Out mark must be at least one frame after the In mark.'
const OUT_OF_BOUNDS_MESSAGE = 'The In and Out marks must stay inside the sequence.'

/** The resolved window, with absent marks expanded to the sequence bounds. */
export function sequenceRangeFor(doc: Doc): { start: number; end: number } {
  return {
    start: doc.project.sequenceIn ?? 0,
    end: doc.project.sequenceOut ?? docDuration(doc),
  }
}

/** One output frame at the project rate, the shortest representable range. */
export function sequenceRangeMin(doc: Doc): number {
  return SEQUENCE_RANGE_MIN_FRAMES / doc.project.fps
}

/** True when the user has set at least one mark, even if the range is invalid. */
export function sequenceRangeActive(doc: Doc): boolean {
  return doc.project.sequenceIn !== undefined || doc.project.sequenceOut !== undefined
}

/**
 * The reason the resolved window cannot be exported, or null. This is the one
 * rule shared by the command layer, hydration, the dialog, and the exporter.
 */
export function sequenceRangeError(doc: Doc): string | null {
  const { start, end } = sequenceRangeFor(doc)
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end < 0 ||
    start > MAX_TIMELINE_SECONDS ||
    end > MAX_TIMELINE_SECONDS
  ) {
    return INVALID_RANGE_MESSAGE
  }
  const duration = docDuration(doc)
  if (!(duration > 0)) return EMPTY_SEQUENCE_MESSAGE
  if (end > duration + SEQUENCE_RANGE_EPSILON || start > duration + SEQUENCE_RANGE_EPSILON) {
    return OUT_OF_BOUNDS_MESSAGE
  }
  if (end <= start || end - start < sequenceRangeMin(doc) - SEQUENCE_RANGE_EPSILON) {
    return SHORT_RANGE_MESSAGE
  }
  return null
}

/**
 * Validates one persisted or command-supplied mark. `null` is an explicit
 * clear, a finite second is a mark, and `undefined` is invalid so callers can
 * distinguish a refused value from an omitted field.
 */
export function sanitizeSequenceRangeField(value: unknown): number | null | undefined {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  if (value < 0 || value > MAX_TIMELINE_SECONDS) return undefined
  return value
}
