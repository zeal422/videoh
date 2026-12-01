import { describe, expect, it } from 'vitest'

import { applyCommand } from '../commands'
import { createEffectEntry } from '../effects'
import {
  createClip,
  createDefaultTextStyle,
  createDoc,
  createMediaAsset,
  createTrack,
} from '../factories'
import type { Clip, Doc, Track } from '../types'

function mediaDoc(clipOver: Partial<Clip> = {}): { doc: Doc; clip: Clip; track: Track } {
  const doc = createDoc()
  const asset = createMediaAsset({ kind: 'video', name: 'v.mp4', duration: 20 })
  doc.media = [asset]
  const clip = createClip({
    id: 'clip1',
    mediaId: asset.id,
    start: 0,
    duration: 10,
    ...clipOver,
  })
  const track = createTrack('video', 1, { id: 'track1', clips: [clip] })
  doc.project.tracks = [track]
  return { doc, clip, track }
}

describe('coverage 0.31.3 outside arms', () => {
  it('drops an empty effects array on the left half when splitting a clip', () => {
    const { doc, clip } = mediaDoc({ effects: [] })
    const next = applyCommand(doc, { type: 'splitClip', clipId: clip.id, atTime: 5 })
    const clips = next.project.tracks[0].clips
    expect(clips).toHaveLength(2)
    expect(clips[0].effects).toBeUndefined()
    expect(clips[1].effects).toEqual([])
  })

  it('resets a motionBlur shutter to the fresh default', () => {
    const { doc, clip } = mediaDoc()
    const fx = createEffectEntry('motionBlur')
    if (fx.type !== 'motionBlur') throw new Error('expected a motionBlur effect')
    fx.shutter = 0.9
    clip.effects = [fx]
    const next = applyCommand(doc, { type: 'resetEffect', clipId: clip.id, effectId: fx.id })
    const entry = next.project.tracks[0].clips[0].effects?.[0]
    expect(entry?.type).toBe('motionBlur')
    if (entry?.type !== 'motionBlur') return
    const fresh = createEffectEntry('motionBlur')
    if (fresh.type !== 'motionBlur') return
    expect(entry.shutter).toBe(fresh.shutter)
  })

  it('saves a text preset when the project has no preset array', () => {
    const doc = createDoc()
    const preset = { id: 'p1', name: 'P', style: createDefaultTextStyle() }
    const next = applyCommand(doc, { type: 'saveTextPreset', preset })
    expect(next.project.textPresets).toEqual([
      { id: 'p1', name: 'P', style: createDefaultTextStyle() },
    ])
  })
})

describe('coverage 0.31.3 empty effect curves', () => {
  it('drops an empty effect curve map when splitting', () => {
    const { doc, clip } = mediaDoc({ duration: 10 })
    const fx = createEffectEntry('crop')
    fx.keyframes = { left: [] }
    clip.effects = [fx]
    const split = applyCommand(doc, { type: 'splitClip', clipId: clip.id, atTime: 5 })
    const [left, right] = split.project.tracks[0].clips
    expect(left.effects).toHaveLength(1)
    expect(right.effects).toHaveLength(1)
    const leftEffect = left.effects?.[0]
    const rightEffect = right.effects?.[0]
    expect(leftEffect?.type).toBe('crop')
    expect(rightEffect?.type).toBe('crop')
    expect(leftEffect?.keyframes).toBeUndefined()
    expect(rightEffect?.keyframes).toBeUndefined()
  })
})
