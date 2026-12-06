import { describe, expect, it } from 'vitest'

import {
  copyTrackMix,
  formatMixValue,
  isSilentTrackPath,
  meterDb,
  meterText,
  panValueText,
  sanitizeTrackMix,
  sanitizeTrackPan,
  supportsStereoPanner,
  trackGain,
  trackMixKey,
  trackPan,
  trackPathKey,
  trackPathGain,
} from '../audio-mixer'
import { createTrack } from '../factories'

describe('audio-mixer helpers (0.35.0)', () => {
  it('normalizes gain and pan at the trust boundary', () => {
    const audio = createTrack('audio', 1, { id: 'a', gain: 9, pan: -9 })
    sanitizeTrackMix(audio)
    expect(audio).toMatchObject({ gain: 2, pan: -1 })
    audio.gain = 1
    audio.pan = 0
    sanitizeTrackMix(audio)
    expect(audio.gain).toBeUndefined()
    expect(audio.pan).toBeUndefined()
    audio.gain = Number.NaN
    audio.pan = Number.POSITIVE_INFINITY
    sanitizeTrackMix(audio)
    expect(audio.gain).toBeUndefined()
    expect(audio.pan).toBeUndefined()

    const video = createTrack('video', 1, { id: 'v', gain: 0.5, pan: 0.5 })
    sanitizeTrackMix(video)
    expect(video.gain).toBeUndefined()
    expect(video.pan).toBeUndefined()
    expect(sanitizeTrackPan('0.5')).toBeUndefined()
  })

  it('keeps absent defaults neutral and copies only sanitized mix fields', () => {
    const source = createTrack('audio', 1, { id: 'src', gain: 0.5, pan: -0.25 })
    const target = createTrack('audio', 2, { id: 'dst' })
    copyTrackMix(source, target)
    expect(target).toMatchObject({ gain: 0.5, pan: -0.25 })
    expect(trackGain(createTrack('audio', 3))).toBe(1)
    expect(trackPan(createTrack('audio', 3))).toBe(0)
  })

  it('formats a deterministic key and keeps distinct doubles distinct', () => {
    const a = createTrack('audio', 1, { id: 'a', gain: 0.1 + 0.2, pan: 0 })
    const b = createTrack('audio', 1, { id: 'b', gain: 0.3, pan: 0 })
    expect(trackMixKey(a)).not.toBe(trackMixKey(b))
    expect(trackMixKey(createTrack('audio', 1))).toBe('1:0')
    expect(formatMixValue(-0)).toBe('0')
    expect(trackPathKey([a, b])).not.toBe(
      trackPathKey([createTrack('audio', 1, { id: 'a:audio/b' })]),
    )
  })

  it('composes path gain, silence, labels, and meter text', () => {
    const a = createTrack('audio', 1, { gain: 0.5 })
    const b = createTrack('audio', 2, { gain: 0.5 })
    expect(trackPathGain([a, b])).toBe(0.25)
    expect(isSilentTrackPath([a, b])).toBe(false)
    expect(isSilentTrackPath([a, createTrack('audio', 3, { gain: 0 })])).toBe(true)
    expect(panValueText(0)).toBe('C')
    expect(panValueText(-0.5)).toBe('L50')
    expect(panValueText(0.25)).toBe('R25')
    expect(meterDb(0)).toBe(-Infinity)
    expect(meterText(0)).toBe('-inf dBFS')
    expect(meterText(1)).toBe('0.0 dBFS')
  })

  it('probes panner support on a constructor or live context', () => {
    expect(
      supportsStereoPanner({ prototype: { createStereoPanner: () => undefined } } as never),
    ).toBe(true)
    expect(supportsStereoPanner({ prototype: {} } as never)).toBe(false)
    expect(supportsStereoPanner(undefined)).toBe(false)
  })
})
