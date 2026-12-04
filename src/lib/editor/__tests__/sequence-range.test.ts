import { describe, expect, it } from 'vitest'

import {
  SEQUENCE_RANGE_MIN_FRAMES,
  sanitizeSequenceRangeField,
  sequenceRangeActive,
  sequenceRangeError,
  sequenceRangeFor,
  sequenceRangeMin,
} from '../sequence-range'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'

function docWithClip(duration = 10, fps = 30) {
  const doc = createDoc()
  const asset = createMediaAsset({ id: 'ma', kind: 'video', name: 'a.mp4', duration })
  doc.media = [asset]
  doc.project.fps = fps
  doc.project.tracks = [
    createTrack('video', 1, {
      id: 'v1',
      clips: [createClip({ id: 'c1', mediaId: 'ma', start: 0, duration, inPoint: 0 })],
    }),
  ]
  return doc
}

describe('sequence range model', () => {
  it('resolves an absent range to the full sequence', () => {
    const doc = docWithClip()
    expect(sequenceRangeFor(doc)).toEqual({ start: 0, end: 10 })
    expect(sequenceRangeActive(doc)).toBe(false)
    expect(sequenceRangeError(doc)).toBeNull()
  })

  it('resolves one-sided marks against the other default', () => {
    const doc = docWithClip()
    doc.project.sequenceIn = 2
    expect(sequenceRangeFor(doc)).toEqual({ start: 2, end: 10 })
    expect(sequenceRangeActive(doc)).toBe(true)

    doc.project.sequenceIn = undefined
    doc.project.sequenceOut = 8
    expect(sequenceRangeFor(doc)).toEqual({ start: 0, end: 8 })
  })

  it('uses the project frame rate for the one-frame floor', () => {
    const doc = docWithClip(10, 60)
    expect(sequenceRangeMin(doc)).toBe(SEQUENCE_RANGE_MIN_FRAMES / 60)
    expect(sequenceRangeError(doc)).toBeNull()
  })

  it('rejects an empty, inverted, or sub-frame range', () => {
    const doc = docWithClip()
    doc.project.sequenceIn = 5
    doc.project.sequenceOut = 5
    expect(sequenceRangeError(doc)).toMatch(/one frame|after/i)

    doc.project.sequenceOut = 4
    expect(sequenceRangeError(doc)).toMatch(/one frame|after/i)

    doc.project.sequenceOut = 5 + 1 / 120
    expect(sequenceRangeError(doc)).toMatch(/one frame/i)

    doc.project.sequenceIn = Number.NaN
    expect(sequenceRangeError(doc)).toMatch(/finite/i)
    doc.project.sequenceIn = -1
    expect(sequenceRangeError(doc)).toMatch(/finite/i)
  })

  it('rejects an out mark past the live sequence', () => {
    const doc = docWithClip()
    doc.project.sequenceOut = 11
    expect(sequenceRangeError(doc)).toMatch(/inside|past|end/i)
  })

  it('rejects a range on an empty sequence', () => {
    const doc = createDoc()
    expect(sequenceRangeError(doc)).toMatch(/empty/i)
  })

  it('sanitizes finite, bounded seconds and rejects hostile values', () => {
    expect(sanitizeSequenceRangeField(3.5)).toBe(3.5)
    expect(sanitizeSequenceRangeField(0)).toBe(0)
    expect(sanitizeSequenceRangeField(null)).toBeNull()
    expect(sanitizeSequenceRangeField(undefined)).toBeUndefined()
    expect(sanitizeSequenceRangeField(Number.NaN)).toBeUndefined()
    expect(sanitizeSequenceRangeField(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(sanitizeSequenceRangeField(-1)).toBeUndefined()
    expect(sanitizeSequenceRangeField(86_401)).toBeUndefined()
    expect(sanitizeSequenceRangeField('3')).toBeUndefined()
  })
})
