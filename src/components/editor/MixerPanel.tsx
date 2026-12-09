'use client'

import * as React from 'react'

import { NamedSlider } from '@/components/editor/NamedSlider'
import { activeTracks } from '@/lib/editor/factories'
import {
  meterText,
  panValueText,
  supportsStereoPanner,
  trackGain,
  trackPan,
} from '@/lib/editor/audio-mixer'
import {
  DB_CEIL,
  DB_FLOOR,
  dbToUnit,
  formatDb,
  gainToUnit,
  unitToGain,
} from '@/lib/editor/volume-automation'
import { playbackRef } from '@/lib/editor/playback/engine-ref'
import type { MixerLevels, StereoPeak } from '@/lib/editor/playback/core'
import { isTransientActive, useEditorStore } from '@/lib/editor/store'
import type { Track } from '@/lib/editor/types'

const DETACHED_LEVELS: MixerLevels = {
  status: 'detached',
  panAvailable: false,
  metersAvailable: false,
  master: { left: 0, right: 0 },
  tracks: {},
}

function platformPanAvailable(): boolean {
  return (
    supportsStereoPanner(typeof AudioContext !== 'undefined' ? AudioContext : undefined) &&
    supportsStereoPanner(
      typeof OfflineAudioContext !== 'undefined' ? OfflineAudioContext : undefined,
    )
  )
}

function detachedLevels(): MixerLevels {
  return { ...DETACHED_LEVELS, panAvailable: platformPanAvailable() }
}

function statusText(levels: MixerLevels): string | null {
  if (levels.status === 'ready') return null
  if (levels.status === 'starting') return 'Meters start with playback'
  if (levels.status === 'detached') return 'Open Preview to use meters'
  return 'Audio meters unavailable'
}

function peakText(peak: StereoPeak): string {
  return `L ${meterText(peak.left).replace(' dBFS', '')}\nR ${meterText(peak.right).replace(' dBFS', '')}`
}

function paintMeter(element: HTMLDivElement | undefined, peak: number): void {
  if (!element) return
  const clamped = Math.min(1, Math.max(0, peak))
  element.style.transform = `scaleY(${clamped})`
  element.style.backgroundColor =
    clamped > 0.708 ? 'var(--destructive)' : clamped > 0.5 ? 'var(--chart-4)' : 'var(--chart-2)'
}

/** A two-channel post-fader peak meter; the bars are decorative, the text is read. */
function Meter({
  testId,
  valueTestId,
  label,
  setBar,
  setValue,
}: {
  testId: string
  valueTestId: string
  label: string
  setBar: (side: 'left' | 'right', node: HTMLDivElement | null) => void
  setValue: (node: HTMLSpanElement | null) => void
}) {
  return (
    <div className="flex min-h-0 w-10 shrink-0 flex-col items-center gap-1 self-stretch">
      <div
        className="flex min-h-0 w-full flex-1 items-end justify-center gap-0.5 overflow-hidden"
        data-testid={testId}
        aria-hidden="true"
      >
        <div className="bg-muted relative h-full w-1.5 overflow-hidden rounded-full">
          <div
            ref={(node) => setBar('left', node)}
            className="bg-chart-2 absolute inset-x-0 bottom-0 h-full origin-bottom rounded-full"
            style={{ transform: 'scaleY(0)' }}
          />
        </div>
        <div className="bg-muted relative h-full w-1.5 overflow-hidden rounded-full">
          <div
            ref={(node) => setBar('right', node)}
            className="bg-chart-2 absolute inset-x-0 bottom-0 h-full origin-bottom rounded-full"
            style={{ transform: 'scaleY(0)' }}
          />
        </div>
      </div>
      <span
        ref={setValue}
        data-testid={valueTestId}
        aria-label={label}
        className="w-full shrink-0 whitespace-pre-line text-center text-[7px] leading-[1.15] tabular-nums text-muted-foreground"
      >
        L -inf
        <br />R -inf
      </span>
    </div>
  )
}

/**
 * A fader ruler. Channel faders are dB-mapped; the master fader is linear
 * 0..1, so its percentage ruler must not reuse the channel dB positions.
 */
function FaderScale({ mode = 'db' }: { mode?: 'db' | 'percent' }) {
  const marks =
    mode === 'percent'
      ? [100, 75, 50, 25, 0].map((value) => ({ position: 1 - value / 100, label: `${value}` }))
      : [
          { db: DB_CEIL, label: '+6' },
          { db: 0, label: '0' },
          { db: -12, label: '-12' },
          { db: -24, label: '-24' },
          { db: -48, label: '-48' },
          { db: DB_FLOOR, label: '-inf' },
        ].map((mark) => ({ position: 1 - dbToUnit(mark.db), label: mark.label }))
  return (
    <div
      className="relative h-full w-4 shrink-0 text-[7px] leading-none text-muted-foreground"
      data-testid={`mixer-scale-${mode}`}
    >
      {marks.map((mark) => (
        <span
          key={mark.label}
          className="absolute right-0 -translate-y-1/2 tabular-nums"
          style={{ top: `${mark.position * 100}%` }}
        >
          {mark.label}
        </span>
      ))}
    </div>
  )
}

function MixerChannel({
  track,
  panAvailable,
  setBar,
  setValue,
}: {
  track: Track
  panAvailable: boolean
  setBar: (id: string, side: 'left' | 'right', node: HTMLDivElement | null) => void
  setValue: (id: string, node: HTMLSpanElement | null) => void
}) {
  const apply = useEditorStore((s) => s.apply)
  const gain = trackGain(track)
  const pan = trackPan(track)
  const [fxOpen, setFxOpen] = React.useState(false)
  const trackEq = track.eq ?? { low: 0, mid: 0, high: 0 }
  const eqKey = `${trackEq.low}|${trackEq.mid}|${trackEq.high}`
  const [eqDraft, setEqDraft] = React.useState<{
    key: string
    eq: { low: number; mid: number; high: number }
  } | null>(null)
  // A local draft wins only while it matches the installed track values; an
  // external clear or undo falls back to the track's state without an effect.
  const eq = eqDraft?.key === eqKey ? eqDraft.eq : trackEq
  const changeGain = (next: number) => {
    const store = useEditorStore.getState()
    if (!isTransientActive()) store.beginTransient()
    store.applyTransient({ type: 'setTrackGain', trackId: track.id, gain: next })
  }
  const changePan = (next: number) => {
    const store = useEditorStore.getState()
    if (!isTransientActive()) store.beginTransient()
    store.applyTransient({ type: 'setTrackPan', trackId: track.id, pan: next })
  }
  const changeEq = (band: 'low' | 'mid' | 'high', value: number) => {
    const next = { ...eq, [band]: value }
    setEqDraft({ key: `${next.low}|${next.mid}|${next.high}`, eq: next })
    const store = useEditorStore.getState()
    if (!isTransientActive()) store.beginTransient()
    // Every transient frame carries all three bands: the release apply rolls
    // the gesture back to its base first, so a partial patch would revert the
    // bands this drag did not touch.
    store.applyTransient({
      type: 'setTrackAudioEffects',
      trackId: track.id,
      patch: { eq: next },
    })
  }
  const commitEq = (band: 'low' | 'mid' | 'high', value: number) => {
    // Radix runs onValueCommit BEFORE the controlled onValueChange for a
    // keyboard step, so a local ref can still hold the previous frame (or a
    // band an undo just removed). Take the committed band from the callback
    // and read the other bands from the live installed track, which already
    // has every pending pointer frame. The release patch must be complete
    // because apply() rolls the gesture back to its base.
    // The strip can belong to a nested sequence, so look it up in the active
    // track list, not only the root project.
    const state = useEditorStore.getState()
    const installed = activeTracks(state.doc, state.activeSequencePath).find(
      (candidate) => candidate.id === track.id,
    )?.eq ?? {
      low: 0,
      mid: 0,
      high: 0,
    }
    const next = { ...installed, [band]: value }
    apply({
      type: 'setTrackAudioEffects',
      trackId: track.id,
      patch: {
        eq: next,
        compressor: track.compressor === true,
        denoise: track.denoise === true,
      },
    })
  }
  const effectsActive =
    eq.low !== 0 ||
    eq.mid !== 0 ||
    eq.high !== 0 ||
    track.compressor === true ||
    track.denoise === true

  return (
    <section
      className="flex h-full min-h-0 w-[92px] shrink-0 flex-col gap-1.5 rounded-md border border-border bg-background/40 p-1.5"
      aria-label={`${track.name} channel`}
      data-testid={`mixer-strip-${track.id}`}
    >
      <h3 className="w-full truncate text-center text-[10px] font-medium" title={track.name}>
        {track.name}
      </h3>
      <div className="flex min-h-0 flex-1 items-stretch gap-0.5">
        <FaderScale />
        <NamedSlider
          orientation="vertical"
          aria-label={`${track.name} gain`}
          aria-valuetext={formatDb(gain)}
          value={[gainToUnit(gain)]}
          min={0}
          max={1}
          step={0.01}
          className="min-h-0 min-w-0 flex-1 data-[orientation=vertical]:min-h-0"
          data-testid={`mixer-fader-${track.id}`}
          onValueChange={([v]) => changeGain(unitToGain(v))}
          onValueCommit={([v]) =>
            apply({ type: 'setTrackGain', trackId: track.id, gain: unitToGain(v) })
          }
        />
        <Meter
          testId={`mixer-meter-${track.id}`}
          valueTestId={`mixer-meter-value-${track.id}`}
          label={`${track.name} level`}
          setBar={(side, node) => setBar(track.id, side, node)}
          setValue={(node) => setValue(track.id, node)}
        />
      </div>
      <NamedSlider
        aria-label={`${track.name} pan`}
        aria-valuetext={panValueText(pan)}
        value={[pan]}
        min={-1}
        max={1}
        step={0.01}
        disabled={!panAvailable}
        className="mt-1"
        data-testid={`mixer-pan-${track.id}`}
        onValueChange={([v]) => changePan(v)}
        onValueCommit={([v]) => apply({ type: 'setTrackPan', trackId: track.id, pan: v })}
      />
      <button
        type="button"
        aria-label={`${track.name} effects`}
        aria-expanded={fxOpen}
        aria-controls={`mixer-fx-${track.id}`}
        data-testid={`mixer-fx-toggle-${track.id}`}
        className="flex items-center justify-between gap-1 rounded border border-border px-1 py-0.5 text-[9px] font-semibold text-muted-foreground"
        onClick={() => setFxOpen((open) => !open)}
      >
        <span>FX</span>
        <span className="flex items-center gap-1">
          {effectsActive ? (
            <span
              aria-label="Track effects active"
              data-testid={`mixer-fx-active-${track.id}`}
              className="bg-chart-2 inline-block size-1.5 rounded-full"
            />
          ) : null}
          <span aria-hidden="true">{fxOpen ? '−' : '+'}</span>
        </span>
      </button>
      {fxOpen ? (
        <div
          id={`mixer-fx-${track.id}`}
          className="flex flex-col gap-1"
          data-testid={`mixer-fx-${track.id}`}
        >
          {(['low', 'mid', 'high'] as const).map((band) => (
            <div key={band} className="flex items-center gap-1">
              <span className="w-3 shrink-0 text-[8px] uppercase text-muted-foreground">
                {band[0]}
              </span>
              <NamedSlider
                aria-label={`${track.name} ${band} EQ`}
                aria-valuetext={`${eq[band].toFixed(1)} dB`}
                value={[eq[band]]}
                min={-24}
                max={24}
                step={0.5}
                className="min-w-0 flex-1"
                data-testid={`mixer-eq-${band}-${track.id}`}
                onValueChange={([v]) => changeEq(band, v)}
                onValueCommit={([v]) => commitEq(band, v)}
              />
            </div>
          ))}
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              aria-label={`${track.name} compressor`}
              aria-pressed={track.compressor === true}
              data-testid={`mixer-compressor-${track.id}`}
              className={`h-5 min-w-7 rounded border px-1 text-[8px] font-semibold ${
                track.compressor
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-muted-foreground'
              }`}
              onClick={() =>
                apply({
                  type: 'setTrackAudioEffects',
                  trackId: track.id,
                  patch: { compressor: track.compressor !== true },
                })
              }
            >
              CMP
            </button>
            <button
              type="button"
              aria-label={`${track.name} denoise`}
              aria-pressed={track.denoise === true}
              data-testid={`mixer-denoise-${track.id}`}
              className={`h-5 min-w-7 rounded border px-1 text-[8px] font-semibold ${
                track.denoise
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-muted-foreground'
              }`}
              onClick={() =>
                apply({
                  type: 'setTrackAudioEffects',
                  trackId: track.id,
                  patch: { denoise: track.denoise !== true },
                })
              }
            >
              DN
            </button>
          </div>
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          aria-label={`Mixer mute ${track.name}`}
          aria-pressed={track.muted === true}
          data-testid={`mixer-mute-${track.id}`}
          className={`h-5 min-w-7 rounded border px-1 text-[9px] font-semibold ${
            track.muted
              ? 'border-destructive bg-destructive text-destructive-foreground'
              : 'border-border text-muted-foreground'
          }`}
          onClick={() => apply({ type: 'toggleTrackMute', trackId: track.id })}
        >
          M
        </button>
        <button
          type="button"
          aria-label={`Mixer solo ${track.name}`}
          aria-pressed={track.solo === true}
          data-testid={`mixer-solo-${track.id}`}
          className={`h-5 min-w-7 rounded border px-1 text-[9px] font-semibold ${
            track.solo
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border text-muted-foreground'
          }`}
          onClick={() => apply({ type: 'setTrackSolo', trackId: track.id, solo: !track.solo })}
        >
          S
        </button>
        <span className="text-[8px] tabular-nums text-muted-foreground">{panValueText(pan)}</span>
      </div>
      {!panAvailable ? (
        <span
          role="note"
          aria-label="Pan unavailable"
          data-testid={`mixer-pan-unavailable-${track.id}`}
          className="text-center text-[8px] leading-tight text-muted-foreground"
        >
          Pan unavailable
        </span>
      ) : null}
    </section>
  )
}

function MasterStrip({
  masterVolume,
  setMasterVolume,
  setBar,
  setValue,
}: {
  masterVolume: number
  setMasterVolume: (value: number) => void
  setBar: (side: 'left' | 'right', node: HTMLDivElement | null) => void
  setValue: (node: HTMLSpanElement | null) => void
}) {
  return (
    <section
      className="flex h-full w-[92px] shrink-0 flex-col gap-1.5 border-l border-border px-2 py-3"
      aria-label="Master channel"
    >
      <h3 className="text-center text-[10px] font-semibold tracking-wide">MASTER</h3>
      <div className="flex min-h-0 flex-1 items-stretch gap-0.5">
        <FaderScale mode="percent" />
        <NamedSlider
          orientation="vertical"
          aria-label="Mixer master volume"
          aria-valuetext={`${Math.round(masterVolume * 100)}%`}
          value={[masterVolume]}
          min={0}
          max={1}
          step={0.01}
          className="min-h-0 min-w-0 flex-1 data-[orientation=vertical]:min-h-0"
          data-testid="mixer-master-fader"
          onValueChange={([v]) => setMasterVolume(v)}
        />
        <Meter
          testId="mixer-master-meter"
          valueTestId="mixer-master-meter-value"
          label="Master level"
          setBar={setBar}
          setValue={setValue}
        />
      </div>
      <span className="text-center text-[8px] tabular-nums text-muted-foreground">
        {Math.round(masterVolume * 100)}%
      </span>
    </section>
  )
}

/**
 * The Media panel's Mixer tab. It owns no durable state: track mix lives in
 * the Doc and master volume in the store. The meter loop writes DOM styles
 * directly so a 60 Hz meter does not re-render the panel or touch the store.
 */
export function MixerPanel() {
  const doc = useEditorStore((s) => s.doc)
  const activeSequencePath = useEditorStore((s) => s.activeSequencePath)
  const masterVolume = useEditorStore((s) => s.masterVolume)
  const setMasterVolume = useEditorStore((s) => s.setMasterVolume)
  const audioTracks = activeTracks(doc, activeSequencePath).filter(
    (track) => track.kind === 'audio',
  )
  const tracksRef = React.useRef(audioTracks)
  const [levels, setLevels] = React.useState<MixerLevels>(
    () => playbackRef.current?.getMixerLevels() ?? detachedLevels(),
  )
  const levelsRef = React.useRef(levels)
  const barsRef = React.useRef(
    new Map<string, { left: HTMLDivElement | null; right: HTMLDivElement | null }>(),
  )
  const valuesRef = React.useRef(new Map<string, HTMLSpanElement>())
  const masterBarRef = React.useRef<{ left: HTMLDivElement | null; right: HTMLDivElement | null }>({
    left: null,
    right: null,
  })
  const masterValueRef = React.useRef<HTMLSpanElement | null>(null)
  const smoothedRef = React.useRef(new Map<string, StereoPeak>())
  const trackIdsKey = audioTracks.map((track) => track.id).join('\u0000')

  React.useEffect(() => {
    tracksRef.current = audioTracks
  }, [audioTracks])
  React.useEffect(() => {
    // Drop smoothing state for lanes that left this sequence or project. Keep
    // the master entry, which is independent of the strip list.
    const active = new Set(trackIdsKey ? trackIdsKey.split('\u0000') : [])
    for (const id of smoothedRef.current.keys()) {
      if (id !== '__master__' && !active.has(id)) smoothedRef.current.delete(id)
    }
  }, [trackIdsKey])
  React.useEffect(() => {
    levelsRef.current = levels
  }, [levels])

  React.useEffect(() => {
    let frame = 0
    const tick = () => {
      const next = playbackRef.current?.getMixerLevels() ?? detachedLevels()
      const previous = levelsRef.current
      if (
        next.status !== previous.status ||
        next.panAvailable !== previous.panAvailable ||
        next.metersAvailable !== previous.metersAvailable
      ) {
        setLevels(next)
      }
      readMeters(
        next,
        tracksRef.current,
        barsRef.current,
        valuesRef.current,
        masterBarRef.current,
        masterValueRef.current,
        smoothedRef.current,
      )
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])

  const setBar = React.useCallback(
    (id: string, side: 'left' | 'right', node: HTMLDivElement | null) => {
      const entry = barsRef.current.get(id) ?? { left: null, right: null }
      entry[side] = node
      barsRef.current.set(id, entry)
    },
    [],
  )
  const setValue = React.useCallback((id: string, node: HTMLSpanElement | null) => {
    if (node) valuesRef.current.set(id, node)
    else valuesRef.current.delete(id)
  }, [])

  const note = statusText(levels)
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="mixer-panel">
      {audioTracks.length === 0 ? (
        <p className="px-3 py-4 text-xs text-muted-foreground" data-testid="mixer-empty">
          No audio tracks in this sequence.
        </p>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 gap-2 overflow-hidden px-2 pt-2">
          <div className="editor-scroll flex min-h-0 flex-1 gap-2 overflow-x-auto">
            {audioTracks.map((track) => (
              <MixerChannel
                key={track.id}
                track={track}
                panAvailable={levels.panAvailable}
                setBar={setBar}
                setValue={setValue}
              />
            ))}
          </div>
          <MasterStrip
            masterVolume={masterVolume}
            setMasterVolume={setMasterVolume}
            setBar={(side, node) => {
              masterBarRef.current[side] = node
            }}
            setValue={(node) => {
              masterValueRef.current = node
            }}
          />
        </div>
      )}
      {note && audioTracks.length > 0 ? (
        <p className="px-3 py-1 text-[10px] text-muted-foreground" data-testid="mixer-status">
          {note}
        </p>
      ) : null}
    </div>
  )
}

function readMeters(
  levels: MixerLevels,
  tracks: readonly Track[],
  bars: Map<string, { left: HTMLDivElement | null; right: HTMLDivElement | null }>,
  values: Map<string, HTMLSpanElement>,
  masterBar: { left: HTMLDivElement | null; right: HTMLDivElement | null },
  masterValue: HTMLSpanElement | null,
  smoothed: Map<string, StereoPeak>,
): void {
  for (const track of tracks) {
    const peak = levels.tracks[track.id] ?? { left: 0, right: 0 }
    const previous = smoothed.get(track.id) ?? { left: 0, right: 0 }
    const next = {
      left: Math.max(peak.left, previous.left * 0.86),
      right: Math.max(peak.right, previous.right * 0.86),
    }
    smoothed.set(track.id, next)
    const entry = bars.get(track.id)
    paintMeter(entry?.left ?? undefined, next.left)
    paintMeter(entry?.right ?? undefined, next.right)
    const value = values.get(track.id)
    if (value) value.textContent = peakText(next)
  }
  const previous = smoothed.get('__master__') ?? { left: 0, right: 0 }
  const next = {
    left: Math.max(levels.master.left, previous.left * 0.86),
    right: Math.max(levels.master.right, previous.right * 0.86),
  }
  smoothed.set('__master__', next)
  paintMeter(masterBar.left ?? undefined, next.left)
  paintMeter(masterBar.right ?? undefined, next.right)
  if (masterValue) masterValue.textContent = peakText(next)
}
