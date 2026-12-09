import { describe, expect, it } from 'vitest'

import { applyCommand, EditorCommandError, TrackLockedError } from '../commands'
import { copyTrackMix, sanitizeTrackMix, trackMixKey } from '../audio-mixer'
import { createDoc, createTrack } from '../factories'
import { applyTrackBus, buildTrackBus } from '../playback/audio-chain'
import { parseSerializedDoc, serializeDoc } from '../serialization'
import type { Track } from '../types'
import { FakeAudioContext, FakeAudioNode, FakeChannelSplitterNode } from './mocks/browser-mocks'

function audioDoc(overrides: Partial<Track> = {}) {
  const doc = createDoc()
  const track = createTrack('audio', 1, { id: 'a1', ...overrides })
  doc.project.tracks = [track]
  return { doc, track }
}

describe('track audio-effect fields (0.37.0)', () => {
  it('sanitizes audio fields and strips them from non-audio lanes', () => {
    const track = createTrack('audio', 1, {
      eq: { low: 99, mid: -99, high: 0 },
      compressor: true,
      denoise: false,
    })
    sanitizeTrackMix(track)
    expect(track.eq).toEqual({ low: 24, mid: -24, high: 0 })
    expect(track.compressor).toBe(true)
    expect(track.denoise).toBeUndefined()

    const video = createTrack('video', 1, {
      eq: { low: 1, mid: 2, high: 3 },
      compressor: true,
      denoise: true,
    })
    sanitizeTrackMix(video)
    expect(video.eq).toBeUndefined()
    expect(video.compressor).toBeUndefined()
    expect(video.denoise).toBeUndefined()
  })

  it('omits a neutral EQ and copies every sanitized field', () => {
    const source = createTrack('audio', 1, {
      eq: { low: 0, mid: 0, high: 0 },
      compressor: true,
      denoise: true,
      gain: 0.5,
      pan: 0.25,
    })
    sanitizeTrackMix(source)
    expect(source.eq).toBeUndefined()
    const target = createTrack('audio', 1)
    copyTrackMix(source, target)
    expect(target).toMatchObject({
      gain: 0.5,
      pan: 0.25,
      compressor: true,
      denoise: true,
    })
    expect(target.eq).toBeUndefined()
  })

  it('keeps trackMixKey audibility-only', () => {
    const track = createTrack('audio', 1, {
      gain: 0.5,
      pan: 0.25,
      eq: { low: 12, mid: -6, high: 3 },
      compressor: true,
      denoise: true,
    })
    expect(trackMixKey(track)).toBe('0.5:0.25')
  })

  it('round-trips at v14 and loads neutral effects from v13', () => {
    const { doc, track } = audioDoc()
    track.eq = { low: 6, mid: -3, high: 12 }
    track.compressor = true
    track.denoise = true
    const json = serializeDoc(doc)
    expect(json.version).toBe(14)
    const back = parseSerializedDoc(JSON.stringify(json)).doc
    expect(back.project.tracks[0]).toMatchObject({
      eq: { low: 6, mid: -3, high: 12 },
      compressor: true,
      denoise: true,
    })

    const legacy = JSON.parse(JSON.stringify(json)) as Record<string, unknown>
    legacy.version = 13
    const oldTrack = (legacy.project as { tracks: Record<string, unknown>[] }).tracks[0]!
    oldTrack.eq = { low: 1, mid: 2, high: 3 }
    oldTrack.compressor = true
    oldTrack.denoise = true
    const old = parseSerializedDoc(JSON.stringify(legacy)).doc
    expect(old.project.tracks[0]?.eq).toBeUndefined()
    expect(old.project.tracks[0]?.compressor).toBeUndefined()
    expect(old.project.tracks[0]?.denoise).toBeUndefined()
  })

  it('clamps a v14 EQ and drops non-boolean FX flags at the file boundary', () => {
    const { doc, track } = audioDoc()
    track.eq = { low: 6, mid: 0, high: 0 }
    track.compressor = true
    track.denoise = true
    const json = JSON.parse(JSON.stringify(serializeDoc(doc))) as Record<string, unknown>
    const rawTrack = (json.project as { tracks: Record<string, unknown>[] }).tracks[0]!
    rawTrack.eq = { low: 99, mid: -99, high: 3 }
    rawTrack.compressor = 'yes'
    rawTrack.denoise = 1
    const parsed = parseSerializedDoc(JSON.stringify(json)).doc.project.tracks[0]!
    expect(parsed.eq).toEqual({ low: 24, mid: -24, high: 3 })
    expect(parsed.compressor).toBeUndefined()
    expect(parsed.denoise).toBeUndefined()
  })
})

describe('setTrackAudioEffects', () => {
  it('replaces the whole EQ, clears with null, and leaves absent fields alone', () => {
    const { doc, track } = audioDoc({ eq: { low: 1, mid: 2, high: 3 }, compressor: true })
    const next = applyCommand(doc, {
      type: 'setTrackAudioEffects',
      trackId: track.id,
      patch: { eq: { low: 4, mid: 5, high: 6 }, denoise: true },
    })
    expect(next.project.tracks[0]).toMatchObject({
      eq: { low: 4, mid: 5, high: 6 },
      compressor: true,
      denoise: true,
    })
    const cleared = applyCommand(next, {
      type: 'setTrackAudioEffects',
      trackId: track.id,
      patch: { eq: null, compressor: false },
    })
    expect(cleared.project.tracks[0]?.eq).toBeUndefined()
    expect(cleared.project.tracks[0]?.compressor).toBeUndefined()
    expect(cleared.project.tracks[0]?.denoise).toBe(true)
  })

  it('omits a neutral EQ and clamps supplied bands', () => {
    const { doc, track } = audioDoc()
    const neutral = applyCommand(doc, {
      type: 'setTrackAudioEffects',
      trackId: track.id,
      patch: { eq: { low: 0, mid: 0, high: 0 } },
    })
    expect(neutral.project.tracks[0]?.eq).toBeUndefined()
    const clamped = applyCommand(doc, {
      type: 'setTrackAudioEffects',
      trackId: track.id,
      patch: { eq: { low: 999, mid: -999, high: 0 } },
    })
    expect(clamped.project.tracks[0]?.eq).toEqual({ low: 24, mid: -24, high: 0 })
  })

  it('refuses hostile payloads and non-audio lanes', () => {
    const { doc, track } = audioDoc()
    expect(() =>
      applyCommand(doc, {
        type: 'setTrackAudioEffects',
        trackId: track.id,
        patch: { eq: { low: 1 } as never },
      }),
    ).toThrow(EditorCommandError)
    expect(() =>
      applyCommand(doc, {
        type: 'setTrackAudioEffects',
        trackId: track.id,
        patch: { compressor: 'yes' as never },
      }),
    ).toThrow(EditorCommandError)
    const video = createTrack('video', 1)
    doc.project.tracks.push(video)
    expect(() =>
      applyCommand(doc, {
        type: 'setTrackAudioEffects',
        trackId: video.id,
        patch: { compressor: true },
      }),
    ).toThrow(EditorCommandError)
  })

  it('stays exempt from track locks like the fader and pan', () => {
    const { doc, track } = audioDoc({ locked: true })
    const next = applyCommand(doc, {
      type: 'setTrackAudioEffects',
      trackId: track.id,
      patch: { denoise: true },
    })
    // Exempt must also mean applied: the lock gate may not swallow the edit.
    expect(next.project.tracks[0]?.denoise).toBe(true)
    expect(() =>
      applyCommand(doc, {
        type: 'setTrackAudioEffects',
        trackId: track.id,
        patch: { denoise: true },
      }),
    ).not.toThrow(TrackLockedError)
  })
})

describe('track bus effects', () => {
  it('keeps input, EQ, panner, and output stable across a topology rebuild', () => {
    const ctx = new FakeAudioContext()
    const destination = new FakeAudioNode()
    const track = createTrack('audio', 1, { id: 'a1', gain: 0.5, pan: 0.25 })
    const bus = buildTrackBus(
      ctx as unknown as BaseAudioContext,
      track,
      destination as unknown as AudioNode,
    )
    expect(bus.eqNodes).toHaveLength(3)
    expect(bus.output).toBe(bus.head)
    expect((bus.output as unknown as FakeAudioNode).connections).toContain(destination)
    // A live clip chain and a meter attach before the toggle.
    const clip = new FakeAudioNode()
    clip.connect(bus.input as unknown as FakeAudioNode)
    const splitter = new FakeChannelSplitterNode()
    bus.output.connect(splitter as unknown as AudioNode)

    const identity = {
      input: bus.input,
      output: bus.output,
      panner: bus.panner,
      eq: [...bus.eqNodes],
    }
    applyTrackBus(
      ctx as unknown as BaseAudioContext,
      bus,
      createTrack('audio', 1, {
        id: 'a1',
        gain: 0.5,
        pan: 0.25,
        denoise: true,
        compressor: true,
        eq: { low: 6, mid: 0, high: -6 },
      }),
    )
    expect(bus.input).toBe(identity.input)
    expect(bus.output).toBe(identity.output)
    expect(bus.panner).toBe(identity.panner)
    expect(bus.eqNodes).toEqual(identity.eq)
    expect(bus.effectNodes.length).toBeGreaterThan(0)
    expect(bus.nodes).toEqual(expect.arrayContaining([...bus.effectNodes]))
    expect(clip.connections).toEqual([bus.input])
    expect(splitter.inputs).toContain(bus.output)
    expect(bus.input.gain.value).toBe(0.5)
    expect(bus.panner?.pan.value).toBe(0.25)
  })

  it('writes EQ gains in place without rebuilding topology', () => {
    const ctx = new FakeAudioContext()
    const destination = new FakeAudioNode()
    const bus = buildTrackBus(
      ctx as unknown as BaseAudioContext,
      createTrack('audio', 1, { id: 'a1' }),
      destination as unknown as AudioNode,
    )
    const effects = [...bus.effectNodes]
    const topology = bus.topology
    const eqNodes = [...bus.eqNodes]
    applyTrackBus(
      ctx as unknown as BaseAudioContext,
      bus,
      createTrack('audio', 1, {
        id: 'a1',
        eq: { low: 9, mid: -9, high: 3 },
      }),
    )
    expect(bus.effectNodes).toEqual(effects)
    expect(bus.topology).toBe(topology)
    expect(bus.eqNodes).toEqual(eqNodes)
    expect(bus.eqNodes.map((node) => node.gain.value)).toEqual([9, -9, 3])
  })
})

describe('copyTrackMix positive EQ', () => {
  it('copies a non-neutral EQ', () => {
    const source = createTrack('audio', 1, { eq: { low: 6, mid: -3, high: 2 } })
    const target = createTrack('audio', 1)
    copyTrackMix(source, target)
    expect(target.eq).toEqual({ low: 6, mid: -3, high: 2 })
  })
})
