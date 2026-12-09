'use client'

import { useEffect, useId, useRef } from 'react'
import { Crosshair, Link2, Loader2 } from 'lucide-react'

import { NamedSlider } from '@/components/editor/NamedSlider'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { toast } from '@/hooks/use-toast'

import { EditorCommandError } from '@/lib/editor/commands'
import { FontPicker } from '@/components/editor/FontPicker'
import { TEXT_ANIMATION_PRESETS, getTextAnimationPreset } from '@/lib/editor/text-animations'
import { SHAPE_KINDS, shapeKindLabel } from '@/lib/editor/shapes'
import {
  SHAPE_POINTS_MAX,
  SHAPE_POINTS_MIN,
  SHAPE_RADIUS_MAX,
  SHAPE_STROKE_DEFAULT,
  SHAPE_STROKE_MAX,
  SHAPE_STROKE_WIDTH_DEFAULT,
} from '@/lib/editor/constants'
import {
  createBuiltinTextPresets,
  findClip,
  findMedia,
  hasVisualContent,
  nextClipOnTrack,
  uid,
} from '@/lib/editor/factories'
import {
  getTransitionSpan,
  isMutualTransitionNeighbor,
  maxTransitionDuration,
  transitionPairAt,
} from '@/lib/editor/transition'
import { linkedAudioTwin } from '@/lib/editor/links'
import { parseCubeLut } from '@/lib/editor/lut'
import { animatedValue, clampPropertyValue, keyframeDefaultEasing } from '@/lib/editor/keyframes'
import { withEasing } from '@/lib/editor/ease-segment'
import { formatTime } from '@/lib/editor/time'
import { clipCarriesSound, formatDb } from '@/lib/editor/volume-automation'
import {
  ROTATION_MAX,
  ROTATION_MIN,
  SCALE_MAX,
  SCALE_MIN,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  TINT_MAX,
  TINT_MIN,
  TRANSITION_MAX,
  TRANSITION_MIN,
} from '@/lib/editor/constants'
import { isTransientActive, useEditorStore } from '@/lib/editor/store'
import { useShortcutDisplay } from '@/lib/editor/shortcut-store'
import { useTransientOwner } from '@/hooks/editor/useTransientOwner'
import { BrandColorSwatches } from '@/components/editor/BrandColorSwatches'
import type {
  BlendMode,
  Clip,
  Doc,
  ShapeKind,
  TextPreset,
  TextStyle,
  Transition,
} from '@/lib/editor/types'
import { BLEND_MODES } from '@/lib/editor/effects'
import { useState } from 'react'
import {
  EffectControlsPanel,
  KeyframeGraph,
} from '@/components/editor/effect-controls/EffectControlsPanel'
import { cn } from '@/lib/utils'

/**
 * Right panel: properties of the selected clip (audio gain/mute, text styling,
 * crossfade transition) or project settings when nothing is selected. When a
 * clip is selected the panel gains an Effect Controls tab (keyframes + audio
 * shaping + speed/reverse).
 */
export function InspectorPanel({ className }: { className?: string }) {
  const doc = useEditorStore((s) => s.doc)
  const selection = useEditorStore((s) => s.selection)

  const selected = selection ? findClip(doc, selection)?.clip : undefined
  const selectedTrack = selected ? findClip(doc, selected.id)?.track : undefined
  return (
    <aside
      aria-label="Inspector"
      className={cn('flex min-h-0 min-w-0 flex-col bg-card', className)}
    >
      {selected && selectedTrack ? (
        <ClipPanel key={selected.id} clip={selected} trackKind={selectedTrack.kind} />
      ) : (
        <div className="editor-scroll min-h-0 flex-1 overflow-y-auto">
          <ProjectInspector />
        </div>
      )}
    </aside>
  )
}

/** Two-tab strip: Clip properties / Effect Controls (keyframes + audio + speed). */
function ClipPanel({ clip, trackKind }: { clip: Clip; trackKind: string }) {
  const [tab, setTab] = useState<'clip' | 'effects'>('clip')
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="tablist"
        aria-label="Inspector tabs"
        className="mx-4 mt-3 grid shrink-0 grid-cols-2 rounded-md bg-muted p-0.5 text-xs"
      >
        {(
          [
            ['clip', 'Clip'],
            ['effects', 'Effect Controls'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            role="tab"
            aria-selected={tab === value}
            data-testid={`inspector-tab-${value}`}
            className={cn(
              'rounded px-2 py-1 font-medium transition-colors',
              tab === value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground',
            )}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="editor-scroll min-h-0 flex-1 overflow-y-auto">
        {tab === 'clip' ? (
          <ClipInspector clip={clip} trackKind={trackKind} />
        ) : (
          <EffectControlsPanel clip={clip} trackKind={trackKind} />
        )}
      </div>
    </div>
  )
}

/** Radix Select cannot carry an empty value, so "no LUT" gets a sentinel. */
const LUT_NONE = '__none__'

/** The two static color-grade controls and their bounds (0 = neutral). */
const GRADE_CONTROLS = [
  { key: 'temperature', label: 'Temperature', min: TEMPERATURE_MIN, max: TEMPERATURE_MAX },
  { key: 'tint', label: 'Tint', min: TINT_MIN, max: TINT_MAX },
] as const

/** Display names for the canvas blend set (Premiere names). */
const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Normal',
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  softLight: 'Soft Light',
  hardLight: 'Hard Light',
  darken: 'Darken',
  lighten: 'Lighten',
  colorDodge: 'Color Dodge',
  colorBurn: 'Color Burn',
  linearDodge: 'Linear Dodge (Add)',
  difference: 'Difference',
  exclusion: 'Exclusion',
  hue: 'Hue',
  saturation: 'Saturation',
  color: 'Color',
  luminosity: 'Luminosity',
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 px-4 py-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      {children}
    </div>
  )
}

function ClipInspector({ clip, trackKind }: { clip: Clip; trackKind: string }) {
  const doc = useEditorStore((s) => s.doc)
  const apply = useEditorStore((s) => s.apply)
  const playhead = useEditorStore((s) => s.playhead)
  const snapEnabled = useEditorStore((s) => s.snapEnabled)
  const toggleSnap = useEditorStore((s) => s.toggleSnap)
  const asset = findMedia(doc, clip.mediaId)
  const isText = clip.text !== undefined && trackKind === 'text'
  // Linked A/V pair: volume/mute live on the AUDIO twin, whichever half is
  // selected (muting the video half would unmask its embedded audio and
  // double-play against the twin).
  const audibleTwin = linkedAudioTwin(doc, clip)
  const audioClip = audibleTwin ?? clip
  // The Volume summary follows the clip that actually carries the sound: the
  // twin for an A/V pair, otherwise the clip itself. `clipCarriesSound` is the
  // one carrier rule, so a silent video no longer gets a gain/mute section.
  const hasAudio = clipCarriesSound(doc, audioClip)
  // Opacity applies to every visually rendered clip (video/image/text/shape). A
  // compound clip renders its nested sequence, so it counts as visual too,
  // matching the monitor gizmo's own visual rule.
  const isVisual =
    clip.adjustment === true ||
    isText ||
    clip.shape !== undefined ||
    clip.sequenceId !== undefined ||
    (!!asset && asset.kind !== 'audio')
  // Rotation follows the Effect Controls contract: a clip carrying a rotation
  // curve edits the keyframe at the playhead, because the static field has no
  // visible effect while the curve exists. Without a curve the static wins.
  const rotationCurve = clip.keyframes?.rotation ?? []
  const rotationAnimated = rotationCurve.length > 0
  const rotationLocal = Math.min(Math.max(0, playhead - clip.start), clip.duration)
  const rotationValue = rotationAnimated
    ? animatedValue(clip, 'rotation', rotationLocal)
    : (clip.rotation ?? 0)

  const track = findClip(doc, clip.id)?.track
  const nextClip = track ? nextClipOnTrack(track, clip) : undefined
  const transitionVisualLane = track?.kind === 'video' || track?.kind === 'text'
  const transitionMutual =
    track && nextClip ? isMutualTransitionNeighbor(track, clip, nextClip) : false
  const transitionContent =
    !nextClip ||
    !transitionVisualLane ||
    (hasVisualContent(doc, clip) && hasVisualContent(doc, nextClip))
  const showTransitionControl =
    !!nextClip &&
    clip.adjustment !== true &&
    nextClip.adjustment !== true &&
    transitionMutual &&
    transitionContent &&
    maxTransitionDuration(clip, nextClip) >= TRANSITION_MIN
  const runtimeTransition = track
    ? transitionPairAt(
        track,
        playhead,
        (a, b) =>
          a.adjustment !== true &&
          b.adjustment !== true &&
          hasVisualContent(doc, a) &&
          hasVisualContent(doc, b),
        true,
      )
    : null
  // The shadowed note explains a STORED transition that is live right now but
  // loses the single-pair race. A stored transition whose span has already
  // ended is simply inactive at this playhead, not shadowed by another pair.
  const selectedTransitionSpan =
    nextClip && showTransitionControl ? getTransitionSpan(clip, nextClip) : null
  const selectedTransitionLive =
    selectedTransitionSpan !== null &&
    playhead >= selectedTransitionSpan.start &&
    playhead < selectedTransitionSpan.end
  const transitionShadowed =
    clip.transitionOut !== undefined &&
    selectedTransitionLive &&
    runtimeTransition !== null &&
    runtimeTransition.a.id !== clip.id
  const luts = doc.project.luts ?? []
  const lutFileRef = useRef<HTMLInputElement>(null)

  const showError = (error: unknown) =>
    toast({
      title: 'Update failed',
      description: error instanceof Error ? error.message : String(error),
      variant: 'destructive',
    })

  const tryApply = (fn: () => void) => {
    try {
      fn()
    } catch (error) {
      if (error instanceof EditorCommandError) showError(error)
      else throw error
    }
  }

  // Import and assignment ride ONE command batch, so a load is one undo step and
  // a refusal (an unreadable file, a full library) writes nothing at all.
  const onLutFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // re-picking the same file must fire again
    if (!file) return
    // The id is captured BEFORE the await. Reading a .cube is async, so the
    // clip can be deleted while it is in flight; dispatching then would fail on
    // a clip that is gone and toast a failure for a benign race, so the whole
    // batch (import + assign) is skipped instead.
    const clipId = clip.id
    try {
      const lut = parseCubeLut(await file.text(), {
        name: file.name.replace(/\.cube$/i, ''),
      })
      if (!findClip(useEditorStore.getState().doc, clipId)) return
      apply([
        { type: 'importProjectLut', lut },
        { type: 'setClipLut', clipId, lutId: lut.id },
      ])
    } catch (error) {
      showError(error)
    }
  }

  return (
    <div className="pb-6">
      <Section
        title={
          clip.adjustment === true
            ? 'Adjustment'
            : isText
              ? 'Text clip'
              : asset
                ? asset.name
                : 'Clip'
        }
      >
        <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
          {asset && (
            <>
              <span>Source: {formatTime(asset.duration)}</span>
              <span>
                {asset.width}×{asset.height}
              </span>
            </>
          )}
          <span>Track: {trackKind}</span>
          <span>Trim: {formatTime(clip.inPoint)} in</span>
        </div>
        {audioClip.id !== clip.id && (
          <p
            data-testid="linked-av-hint"
            className="flex items-center gap-1.5 text-[11px] leading-relaxed text-muted-foreground"
          >
            <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
            Linked with the audio clip. Volume and mute edits apply to the pair. Right-click the
            clip to unlink.
          </p>
        )}
      </Section>
      <Separator />

      <Section title="Timing">
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label="Start (s)"
            value={clip.start}
            step={0.1}
            onCommit={(v) =>
              tryApply(() =>
                apply({
                  type: 'moveClip',
                  clipId: clip.id,
                  trackId: track?.id ?? '',
                  start: v,
                }),
              )
            }
          />
          <NumberField
            label="Duration (s)"
            value={clip.duration}
            step={0.1}
            onCommit={(v) =>
              tryApply(() =>
                apply({
                  type: 'trimClip',
                  clipId: clip.id,
                  start: clip.start,
                  inPoint: clip.inPoint,
                  duration: v,
                  // The start stays put, so this is the tail edge gaining or
                  // giving back source (see TrimEdge).
                  edge: 'tail',
                }),
              )
            }
          />
        </div>
      </Section>
      <Separator />

      {isVisual && (
        <>
          <Section title="Opacity">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <Label htmlFor="opacity" className="text-xs">
                  Opacity
                </Label>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {Math.round((clip.opacity ?? 1) * 100)}%
                </span>
              </div>
              <NamedSlider
                id="opacity"
                aria-label="Clip opacity percent"
                value={[Math.round((clip.opacity ?? 1) * 100)]}
                min={0}
                max={100}
                step={5}
                onValueChange={([v]) => {
                  if (!isTransientActive()) useEditorStore.getState().beginTransient()
                  useEditorStore.getState().applyTransient({
                    type: 'setClipOpacity',
                    clipId: clip.id,
                    opacity: v / 100,
                  })
                }}
                onValueCommit={([v]) =>
                  apply({
                    type: 'setClipOpacity',
                    clipId: clip.id,
                    opacity: v / 100,
                  })
                }
              />
              <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                Lower it to see through to the tracks below — layering works like Photoshop: higher
                tracks render on top of lower ones.
              </p>
            </div>
            <div className="mt-3 space-y-1">
              <Label className="text-xs">Blend mode</Label>
              <Select
                value={clip.blendMode ?? 'normal'}
                onValueChange={(v: BlendMode) =>
                  apply({
                    type: 'setClipBlendMode',
                    clipId: clip.id,
                    blendMode: v === 'normal' ? null : v,
                  })
                }
              >
                <SelectTrigger aria-label="Clip blend mode" className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BLEND_MODES.map((mode: BlendMode) => (
                    <SelectItem key={mode} value={mode}>
                      {BLEND_LABELS[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </Section>
          <Separator />
          {clip.adjustment !== true && (
            <>
              <Section title="Transform">
                <div className="grid grid-cols-2 gap-2">
                  <NumberField
                    label="Rotation (°)"
                    value={rotationValue}
                    min={ROTATION_MIN}
                    max={ROTATION_MAX}
                    step={1}
                    onCommit={(v) => {
                      if (rotationAnimated) {
                        const at = rotationLocal
                        const next = rotationCurve.filter((k) => Math.abs(k.time - at) > 1e-6)
                        next.push(
                          withEasing(
                            { time: at, value: clampPropertyValue('rotation', v) },
                            keyframeDefaultEasing(doc.project.keyframeDefaults, 'rotation'),
                          ),
                        )
                        tryApply(() =>
                          apply({
                            type: 'setClipKeyframes',
                            clipId: clip.id,
                            property: 'rotation',
                            keyframes: next,
                          }),
                        )
                      } else {
                        tryApply(() =>
                          apply({ type: 'setClipRotation', clipId: clip.id, rotation: v }),
                        )
                      }
                    }}
                  />
                  <div className="space-y-1.5 pt-5">
                    <label className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        aria-label="Flip horizontally"
                        checked={clip.flipX === true}
                        onChange={(e) =>
                          tryApply(() =>
                            apply({
                              type: 'setClipFlip',
                              clipId: clip.id,
                              flipX: e.target.checked,
                              flipY: clip.flipY === true,
                            }),
                          )
                        }
                        className="accent-foreground"
                      />
                      Flip H
                    </label>
                    <label className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        aria-label="Flip vertically"
                        checked={clip.flipY === true}
                        onChange={(e) =>
                          tryApply(() =>
                            apply({
                              type: 'setClipFlip',
                              clipId: clip.id,
                              flipX: clip.flipX === true,
                              flipY: e.target.checked,
                            }),
                          )
                        }
                        className="accent-foreground"
                      />
                      Flip V
                    </label>
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <NumberField
                    label="Stretch X (×)"
                    value={clip.stretchX ?? 1}
                    min={SCALE_MIN}
                    max={SCALE_MAX}
                    step={0.01}
                    onCommit={(v) =>
                      tryApply(() =>
                        apply({
                          type: 'setClipStretch',
                          clipId: clip.id,
                          stretchX: v,
                          stretchY: clip.stretchY ?? 1,
                        }),
                      )
                    }
                  />
                  <NumberField
                    label="Stretch Y (×)"
                    value={clip.stretchY ?? 1}
                    min={SCALE_MIN}
                    max={SCALE_MAX}
                    step={0.01}
                    onCommit={(v) =>
                      tryApply(() =>
                        apply({
                          type: 'setClipStretch',
                          clipId: clip.id,
                          stretchX: clip.stretchX ?? 1,
                          stretchY: v,
                        }),
                      )
                    }
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2 h-7 w-full text-xs"
                  disabled={(clip.stretchX ?? 1) === 1 && (clip.stretchY ?? 1) === 1}
                  onClick={() =>
                    tryApply(() =>
                      apply({
                        type: 'setClipStretch',
                        clipId: clip.id,
                        stretchX: 1,
                        stretchY: 1,
                      }),
                    )
                  }
                >
                  Reset stretch
                </Button>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <Label htmlFor={`snapping-${clip.id}`} className="text-xs">
                      Snapping
                    </Label>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      <Kbd>S</Kbd> toggles timeline and monitor snapping.
                    </p>
                  </div>
                  <Switch
                    id={`snapping-${clip.id}`}
                    aria-label="Snapping"
                    checked={snapEnabled}
                    onCheckedChange={() => toggleSnap()}
                  />
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  Select a clip in the timeline or monitor, then drag it in the monitor to move it.
                  Use a corner handle to scale, the top handle to rotate, and hold Shift on a corner
                  to stretch one axis. Rotation is in degrees and keeps its authored turns.
                  {rotationAnimated &&
                    ' Rotation is animated: this edits the keyframe at the playhead.'}
                </p>
              </Section>
              <Separator />
            </>
          )}
        </>
      )}

      {hasAudio && (
        <>
          <VolumeSection clip={clip} audioClip={audioClip} doc={doc} />
          <Separator />
        </>
      )}

      {isVisual && (
        <>
          <Section title="Color grade">
            <div className="space-y-3">
              {GRADE_CONTROLS.map(({ key, label, min, max }) => {
                const value = clip[key] ?? 0
                const setGrade = (next: number, commit: boolean) => {
                  const values = {
                    temperature: clip.temperature ?? 0,
                    tint: clip.tint ?? 0,
                    [key]: next,
                  }
                  const command = {
                    type: 'setClipColorParams' as const,
                    clipId: clip.id,
                    ...values,
                  }
                  if (commit) apply(command)
                  else {
                    if (!isTransientActive()) useEditorStore.getState().beginTransient()
                    useEditorStore.getState().applyTransient(command)
                  }
                }
                return (
                  <div key={key}>
                    <div className="mb-1.5 flex items-center justify-between">
                      <Label htmlFor={`grade-${key}`} className="text-xs">
                        {label}
                      </Label>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {value > 0 ? `+${Math.round(value)}` : Math.round(value)}
                      </span>
                    </div>
                    <NamedSlider
                      id={`grade-${key}`}
                      aria-label={label}
                      value={[value]}
                      min={min}
                      max={max}
                      step={1}
                      onValueChange={([v]) => setGrade(v, false)}
                      onValueCommit={([v]) => setGrade(v, true)}
                    />
                  </div>
                )
              })}
              {!isText && !clip.shape && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <Label htmlFor="clip-lut" className="text-xs">
                      LUT (.cube)
                    </Label>
                    <span className="text-[11px] text-muted-foreground">
                      {clip.lutId
                        ? (luts.find((l) => l.id === clip.lutId)?.name ?? 'missing')
                        : 'None'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Select
                      value={clip.lutId ?? LUT_NONE}
                      onValueChange={(value) =>
                        tryApply(() =>
                          apply({
                            type: 'setClipLut',
                            clipId: clip.id,
                            lutId: value === LUT_NONE ? null : value,
                          }),
                        )
                      }
                    >
                      <SelectTrigger
                        id="clip-lut"
                        aria-label="Clip LUT"
                        data-testid="lut-select"
                        className="h-8 text-xs"
                      >
                        <SelectValue placeholder="None" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={LUT_NONE}>None</SelectItem>
                        {luts.map((lut) => (
                          <SelectItem key={lut.id} value={lut.id}>
                            {lut.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="lut-load"
                      className="h-8 shrink-0 text-xs"
                      onClick={() => lutFileRef.current?.click()}
                    >
                      Load .cube
                    </Button>
                    <input
                      ref={lutFileRef}
                      type="file"
                      accept=".cube"
                      aria-label="Load .cube file"
                      data-testid="lut-file"
                      className="hidden"
                      onChange={onLutFile}
                    />
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    Loading a cube adds it to the project library and assigns it to this clip. A 1D
                    cube applies as per-channel shapers through the shared filter; a 3D cube runs a
                    pixel pass in both the preview and the export.
                  </p>
                </div>
              )}
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Temperature warms (right) or cools (left) the picture; tint shifts it between green
                and magenta. Both grade the preview and the export through one shared SVG matrix, so
                what you see is what renders.
              </p>
            </div>
          </Section>
          <Separator />
        </>
      )}

      {isText && <TextFields clip={clip} />}
      {clip.shape && <ShapeFields clip={clip} />}

      {clip.adjustment !== true && (
        <Section title="Transition out">
          {showTransitionControl && nextClip ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="transition" className="text-xs">
                  Transition to next clip
                </Label>
                <Switch
                  id="transition"
                  aria-label="Enable transition"
                  checked={!!clip.transitionOut}
                  onCheckedChange={(checked) => {
                    tryApply(() => {
                      if (checked) {
                        apply({
                          type: 'addTransition',
                          clipId: clip.id,
                          duration: 0.5,
                        })
                      } else {
                        apply({ type: 'removeTransition', clipId: clip.id })
                      }
                    })
                  }}
                />
              </div>
              {clip.transitionOut && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <Label htmlFor="transition-type" className="text-xs">
                      Type
                    </Label>
                    <Select
                      value={clip.transitionOut.type}
                      onValueChange={(v) => {
                        const current = clip.transitionOut
                        if (!current) return
                        tryApply(() =>
                          apply({
                            type: 'addTransition',
                            clipId: clip.id,
                            duration: current.duration,
                            transitionType: v as Transition['type'],
                          }),
                        )
                      }}
                    >
                      <SelectTrigger
                        id="transition-type"
                        className="h-8 w-36"
                        aria-label="Transition type"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="crossfade">Cross dissolve</SelectItem>
                        <SelectItem value="dipToBlack">Dip to black</SelectItem>
                        <SelectItem value="wipe">Wipe</SelectItem>
                        <SelectItem value="slide">Slide</SelectItem>
                        <SelectItem value="push">Push</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {(clip.transitionOut.type === 'wipe' ||
                    clip.transitionOut.type === 'slide' ||
                    clip.transitionOut.type === 'push') && (
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <Label htmlFor="transition-direction" className="text-xs">
                        Direction
                      </Label>
                      <Select
                        value={clip.transitionOut.direction ?? 'left'}
                        onValueChange={(v) => {
                          const current = clip.transitionOut
                          if (!current) return
                          tryApply(() =>
                            apply({
                              type: 'addTransition',
                              clipId: clip.id,
                              duration: current.duration,
                              transitionType: current.type,
                              direction: v as Transition['direction'],
                            }),
                          )
                        }}
                      >
                        <SelectTrigger
                          id="transition-direction"
                          className="h-8 w-36"
                          aria-label="Transition direction"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="left">From left</SelectItem>
                          <SelectItem value="right">From right</SelectItem>
                          <SelectItem value="up">From top</SelectItem>
                          <SelectItem value="down">From bottom</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {clip.transitionOut.type === 'wipe' && (
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <Label htmlFor="transition-edge" className="text-xs">
                        Edge
                      </Label>
                      <Select
                        value={clip.transitionOut.edge ?? 'hard'}
                        onValueChange={(v) => {
                          const current = clip.transitionOut
                          if (!current) return
                          tryApply(() =>
                            apply({
                              type: 'addTransition',
                              clipId: clip.id,
                              duration: current.duration,
                              transitionType: current.type,
                              direction: current.direction ?? 'left',
                              edge: v as Transition['edge'],
                            }),
                          )
                        }}
                      >
                        <SelectTrigger
                          id="transition-edge"
                          className="h-8 w-36"
                          aria-label="Wipe edge"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="hard">Hard</SelectItem>
                          <SelectItem value="feathered">Feathered</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {clip.transitionOut.type === 'wipe' &&
                    (clip.transitionOut.edge ?? 'hard') === 'feathered' && (
                      <div>
                        <div className="mb-1.5 flex items-center justify-between">
                          <Label htmlFor="transition-feather" className="text-xs">
                            Feather
                          </Label>
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {((clip.transitionOut.feather ?? 0.1) * 100).toFixed(0)}%
                          </span>
                        </div>
                        <NamedSlider
                          id="transition-feather"
                          aria-label="Wipe feather width"
                          value={[clip.transitionOut.feather ?? 0.1]}
                          min={0}
                          max={0.5}
                          step={0.01}
                          onValueChange={([v]) => {
                            if (!isTransientActive()) useEditorStore.getState().beginTransient()
                            useEditorStore.getState().applyTransient({
                              type: 'addTransition',
                              clipId: clip.id,
                              duration: clip.transitionOut?.duration ?? 0.5,
                              transitionType: clip.transitionOut?.type ?? 'wipe',
                              direction: clip.transitionOut?.direction ?? 'left',
                              edge: 'feathered',
                              feather: v,
                            })
                          }}
                          onValueCommit={([v]) =>
                            tryApply(() =>
                              apply({
                                type: 'addTransition',
                                clipId: clip.id,
                                duration: clip.transitionOut?.duration ?? 0.5,
                                transitionType: clip.transitionOut?.type ?? 'wipe',
                                direction: clip.transitionOut?.direction ?? 'left',
                                edge: 'feathered',
                                feather: v,
                              }),
                            )
                          }
                        />
                      </div>
                    )}
                  <div className="mb-1.5 flex items-center justify-between">
                    <Label htmlFor="transition-duration" className="text-xs">
                      Duration
                    </Label>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {clip.transitionOut.duration.toFixed(2)}s
                    </span>
                  </div>
                  <NamedSlider
                    id="transition-duration"
                    aria-label="Transition duration seconds"
                    value={[clip.transitionOut.duration]}
                    min={TRANSITION_MIN}
                    max={Math.min(TRANSITION_MAX, maxTransitionDuration(clip, nextClip))}
                    step={0.05}
                    onValueChange={([v]) => {
                      if (!isTransientActive()) useEditorStore.getState().beginTransient()
                      useEditorStore.getState().applyTransient({
                        type: 'addTransition',
                        clipId: clip.id,
                        duration: v,
                      })
                    }}
                    onValueCommit={([v]) =>
                      tryApply(() =>
                        apply({
                          type: 'addTransition',
                          clipId: clip.id,
                          duration: v,
                        }),
                      )
                    }
                  />
                  {transitionShadowed && (
                    <p
                      data-testid="transition-shadowed-note"
                      className="mt-2 text-[11px] leading-relaxed text-muted-foreground"
                    >
                      This transition is stored but another eligible pair wins at the playhead, so
                      it does not drive the current frame. It stays available and can still be
                      edited.
                    </p>
                  )}
                  <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                    The next clip is pulled left to create the transition overlap. Cross dissolve
                    blends the pictures; dip to black fades the pair through black while lower
                    tracks stay visible. A wipe reveals the next picture from one edge, a slide
                    moves it over the current one, and a push moves both pictures together.
                    Video/audio ramp automatically during the fade.
                  </p>
                </div>
              )}
            </div>
          ) : clip.transitionOut ? (
            <div className="space-y-2">
              <p
                data-testid="transition-inactive-note"
                className="text-[11px] leading-relaxed text-muted-foreground"
              >
                This stored transition is inactive because the following clip is missing, is an
                adjustment, is not the mutual neighbor (including equal starts), has no picture
                content, or leaves too little overlap.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                data-testid="transition-remove-inactive"
                onClick={() => tryApply(() => apply({ type: 'removeTransition', clipId: clip.id }))}
              >
                Remove transition
              </Button>
            </div>
          ) : null}
        </Section>
      )}
    </div>
  )
}

/**
 * The Clip tab's Volume summary (0.13.0): the current level in dB, mute, the
 * static gain slider and the shared keyframe graph on the dB scale. It is a
 * summary of the same `clip.keyframes.volume` curve Effect Controls edits, not
 * a second mixer; there is no pan/EQ here. For a linked A/V pair the target is
 * the audio twin, whichever half is selected.
 */
function VolumeSection({ clip, audioClip, doc }: { clip: Clip; audioClip: Clip; doc: Doc }) {
  const apply = useEditorStore((s) => s.apply)
  const playhead = useEditorStore((s) => s.playhead)
  const local = Math.min(Math.max(0, playhead - audioClip.start), audioClip.duration)
  const current = animatedValue(audioClip, 'volume', local)
  const animated = (audioClip.keyframes?.volume?.length ?? 0) > 0
  const linked = audioClip.id !== clip.id
  const targetName = findMedia(doc, audioClip.mediaId)?.name ?? 'audio clip'

  return (
    <Section title="Volume">
      <div data-testid="clip-volume-section" className="space-y-3">
        {linked && (
          <p
            data-testid="volume-twin-target"
            className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground"
          >
            <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              Editing the linked audio clip{' '}
              <span className="font-medium text-foreground">{targetName}</span>.
            </span>
          </p>
        )}

        <div className="flex items-center justify-between">
          <Label className="text-xs">Current level</Label>
          <span data-testid="clip-volume-db" className="text-xs tabular-nums text-muted-foreground">
            {formatDb(current)}
          </span>
        </div>

        <div className="flex items-center justify-between">
          <Label htmlFor="mute" className="text-xs">
            Mute clip
          </Label>
          <Switch
            id="mute"
            aria-label="Mute clip"
            checked={!!audioClip.muted}
            onCheckedChange={(checked) =>
              apply({
                type: 'setClipMuted',
                clipId: audioClip.id,
                muted: checked,
              })
            }
          />
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <Label htmlFor="gain" className="text-xs">
              Gain
            </Label>
            <span data-testid="clip-gain-db" className="text-xs tabular-nums text-muted-foreground">
              {formatDb(audioClip.gain ?? 1)}
            </span>
          </div>
          <NamedSlider
            id="gain"
            // Keep the stable accessible name: the visible readout is dB, the
            // thumb still moves through the linear 0..200% gain stops.
            aria-label="Clip gain percent"
            value={[Math.round((audioClip.gain ?? 1) * 100)]}
            min={0}
            max={200}
            step={5}
            onValueChange={([v]) => {
              if (!isTransientActive()) useEditorStore.getState().beginTransient()
              useEditorStore.getState().applyTransient({
                type: 'setClipGain',
                clipId: audioClip.id,
                gain: v / 100,
              })
            }}
            onValueCommit={([v]) =>
              apply({
                type: 'setClipGain',
                clipId: audioClip.id,
                gain: v / 100,
              })
            }
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            {animated
              ? 'A volume keyframe curve is active. The slider sets the fallback gain; drag the clip dots or edit Effect Controls to shape the curve.'
              : 'Static gain. Double-click the volume line on the clip to add the first keyframe.'}
          </p>
        </div>

        {animated ? (
          <KeyframeGraph
            clip={audioClip}
            property="volume"
            playheadLocal={local}
            mirrored={false}
            scale="db"
          />
        ) : (
          <p
            data-testid="volume-graph-empty"
            className="rounded border border-dashed border-border px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground"
          >
            No volume keyframes yet. Add them in Effect Controls or double-click the volume line on
            the timeline.
          </p>
        )}
      </div>
    </Section>
  )
}

/**
 * Shape controls (0.25.0): kind, fill, optional stroke, rectangle radius, and
 * star/polygon point count. Every edit goes through `setClipShape`, which
 * re-sanitizes the whole shape, so switching kind cannot leave a stale field
 * the renderer would ignore.
 */
function ShapeFields({ clip }: { clip: Clip }) {
  const apply = useEditorStore((s) => s.apply)
  const applyTransient = useEditorStore((s) => s.applyTransient)
  const session = useTransientOwner()
  const shape = clip.shape!
  const setShape = (patch: Partial<typeof shape>) =>
    apply({
      type: 'setClipShape',
      clipId: clip.id,
      shape: { ...shape, ...patch },
    })
  // Live color picking previews through the section's gesture session, which
  // opens on focus and commits one history entry on blur or unmount. A foreign
  // gesture is never joined: a refused session retries on the next change.
  const setShapeTransient = (patch: Partial<typeof shape>) =>
    session.preview(() =>
      applyTransient({
        type: 'setClipShape',
        clipId: clip.id,
        shape: { ...shape, ...patch },
      }),
    )
  return (
    <>
      <Separator />
      <Section title="Shape">
        <div data-testid="clip-shape-section" className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="shape-kind" className="text-xs">
                Kind
              </Label>
              <Select
                value={shape.kind}
                onValueChange={(value) => setShape({ kind: value as ShapeKind })}
              >
                <SelectTrigger id="shape-kind" className="mt-1 h-8" aria-label="Shape kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SHAPE_KINDS.map((kind) => (
                    <SelectItem key={kind} value={kind}>
                      {shapeKindLabel(kind)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="shape-fill" className="text-xs">
                Fill
              </Label>
              <Input
                id="shape-fill"
                type="color"
                aria-label="Shape fill"
                value={shape.fill}
                onFocus={() => session.begin()}
                onChange={(e) => setShapeTransient({ fill: e.target.value })}
                onBlur={() => session.commit()}
                className="mt-1 h-8 w-full cursor-pointer p-0.5"
              />
              <BrandColorSwatches
                label="shape fill"
                value={shape.fill}
                onPick={(hex) => setShape({ fill: hex })}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Stroke</Label>
              <label className="mt-1 flex h-8 items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  aria-label="Enable shape stroke"
                  checked={shape.stroke !== undefined}
                  onChange={(e) =>
                    setShape(
                      e.target.checked
                        ? {
                            stroke: SHAPE_STROKE_DEFAULT,
                            strokeWidth: SHAPE_STROKE_WIDTH_DEFAULT,
                          }
                        : { stroke: undefined, strokeWidth: undefined },
                    )
                  }
                  className="accent-foreground"
                />
                Draw outline
              </label>
            </div>
            {shape.stroke !== undefined && (
              <div>
                <Label htmlFor="shape-stroke" className="text-xs">
                  Stroke color
                </Label>
                <Input
                  id="shape-stroke"
                  type="color"
                  aria-label="Shape stroke color"
                  value={shape.stroke}
                  onFocus={() => session.begin()}
                  onChange={(e) => setShapeTransient({ stroke: e.target.value })}
                  onBlur={() => session.commit()}
                  className="mt-1 h-8 w-full cursor-pointer p-0.5"
                />
                <BrandColorSwatches
                  label="shape stroke"
                  value={shape.stroke}
                  onPick={(hex) => setShape({ stroke: hex })}
                />
              </div>
            )}
          </div>

          {shape.stroke !== undefined && (
            <NumberField
              label="Stroke width (px)"
              value={shape.strokeWidth ?? SHAPE_STROKE_WIDTH_DEFAULT}
              min={1}
              max={SHAPE_STROKE_MAX}
              step={1}
              onCommit={(value) => setShape({ strokeWidth: value })}
            />
          )}

          {shape.kind === 'rectangle' && (
            <NumberField
              label="Corner radius (px)"
              value={shape.radius ?? 0}
              min={0}
              max={SHAPE_RADIUS_MAX}
              step={2}
              onCommit={(value) => setShape({ radius: value })}
            />
          )}

          {(shape.kind === 'star' || shape.kind === 'polygon') && (
            <NumberField
              label="Points"
              value={shape.points ?? 5}
              min={SHAPE_POINTS_MIN}
              max={SHAPE_POINTS_MAX}
              step={1}
              onCommit={(value) => setShape({ points: value })}
            />
          )}

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Shapes use the same position, scale, rotation, flip, opacity, blend, and keyframes as
            other visual clips. Select one in the timeline or monitor to use the transform gizmo.
          </p>
        </div>
      </Section>
    </>
  )
}

function TextFields({ clip }: { clip: Clip }) {
  const apply = useEditorStore((s) => s.apply)
  const applyTransient = useEditorStore((s) => s.applyTransient)
  const session = useTransientOwner()
  const style = clip.style!

  // Typing opens the section's gesture session on focus and commits it on blur,
  // so a whole edit session is one undo entry that restores the pre-edit text.
  // The session hook also commits an owned session on unmount: otherwise the
  // next edit would roll the uncommitted text back to the focus snapshot. It
  // leaves a foreign gesture alone.

  const setStyle = (patch: Partial<TextStyle>) =>
    apply({ type: 'setTextStyle', clipId: clip.id, style: patch })
  // Slider frames preview through the session, which begins on the FIRST frame
  // (or retries after a refused focus), so the commit's rollback restores the
  // pre-drag value: undo after a drag returns to where the slider started, not
  // to its last preview frame. The commit below uses `apply`, which rolls the
  // open gesture back to its base first.
  const setStyleTransient = (patch: Partial<TextStyle>) =>
    session.preview(() => applyTransient({ type: 'setTextStyle', clipId: clip.id, style: patch }))

  return (
    <>
      <Section title="Text content">
        <Textarea
          aria-label="Text content"
          value={clip.text ?? ''}
          rows={3}
          onFocus={() => session.begin()}
          onChange={(e) =>
            session.preview(() =>
              applyTransient({
                type: 'setTextContent',
                clipId: clip.id,
                text: e.target.value,
              }),
            )
          }
          onBlur={() => session.commit()}
        />
      </Section>
      <Separator />
      <Section title="Text style">
        <div className="space-y-3">
          <FontPicker
            clipId={clip.id}
            value={style.fontFamily}
            onSelect={(family) => setStyle({ fontFamily: family })}
          />
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label="Size (px)"
              value={style.fontSize}
              min={8}
              max={400}
              step={2}
              onCommit={(v) => setStyle({ fontSize: v })}
            />
            <div>
              <Label htmlFor="text-color" className="text-xs">
                Color
              </Label>
              <Input
                id="text-color"
                type="color"
                value={style.color}
                onFocus={() => session.begin()}
                onChange={(e) => setStyleTransient({ color: e.target.value })}
                onBlur={() => session.commit()}
                className="mt-1 h-8 w-full cursor-pointer p-0.5"
              />
              <BrandColorSwatches
                label="text"
                value={style.color}
                onPick={(hex) => setStyle({ color: hex })}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Align</Label>
              <Select
                value={style.align}
                onValueChange={(v) => setStyle({ align: v as TextStyle['align'] })}
              >
                <SelectTrigger className="mt-1 h-8" aria-label="Text align">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="left">Left</SelectItem>
                  <SelectItem value="center">Center</SelectItem>
                  <SelectItem value="right">Right</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 pt-4">
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={style.bold}
                  onChange={(e) => setStyle({ bold: e.target.checked })}
                  className="accent-foreground"
                />
                Bold
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={style.italic}
                  onChange={(e) => setStyle({ italic: e.target.checked })}
                  className="accent-foreground"
                />
                Italic
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={style.shadow}
                  onChange={(e) => setStyle({ shadow: e.target.checked })}
                  className="accent-foreground"
                />
                Shadow
              </label>
            </div>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <Label className="text-xs">Position X</Label>
              <span className="text-xs text-muted-foreground">{Math.round(style.x * 100)}%</span>
            </div>
            <NamedSlider
              aria-label="Text position X percent"
              value={[style.x]}
              min={0}
              max={1}
              step={0.01}
              onValueChange={([v]) => setStyleTransient({ x: v })}
              onValueCommit={([v]) => setStyle({ x: v })}
              onBlur={() => session.commit()}
            />
            <div className="mb-1 mt-2 flex items-center justify-between">
              <Label className="text-xs">Position Y</Label>
              <span className="text-xs text-muted-foreground">{Math.round(style.y * 100)}%</span>
            </div>
            <NamedSlider
              aria-label="Text position Y percent"
              value={[style.y]}
              min={0}
              max={1}
              step={0.01}
              onValueChange={([v]) => setStyleTransient({ y: v })}
              onValueCommit={([v]) => setStyle({ y: v })}
              onBlur={() => session.commit()}
            />
          </div>
        </div>
      </Section>
      <Separator />
      <TextPresetFields clip={clip} />
      <Separator />
      <TextAnimationFields clip={clip} />
      <Separator />
    </>
  )
}

/**
 * Built-in animated text presets (0.25.0): a command batch of ordinary
 * keyframes, applied to this text clip. The command refuses when the target
 * property already has a curve, and the refusal names it here.
 */
function TextAnimationFields({ clip }: { clip: Clip }) {
  const apply = useEditorStore((s) => s.apply)
  const [presetId, setPresetId] = useState(TEXT_ANIMATION_PRESETS[0].id)
  const [error, setError] = useState<string | null>(null)
  const preset = getTextAnimationPreset(presetId) ?? TEXT_ANIMATION_PRESETS[0]
  const run = () => {
    setError(null)
    try {
      apply({ type: 'applyTextAnimation', clipId: clip.id, presetId: preset.id })
    } catch (reason) {
      if (reason instanceof EditorCommandError) setError(reason.message)
      else throw reason
    }
  }
  return (
    <Section title="Text animation">
      <div className="space-y-2">
        <Select
          value={preset.id}
          onValueChange={(value) => {
            setPresetId(value)
            setError(null)
          }}
        >
          <SelectTrigger className="h-8" aria-label="Text animation preset">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TEXT_ANIMATION_PRESETS.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[11px] leading-relaxed text-muted-foreground">{preset.description}</p>
        <Button
          type="button"
          size="sm"
          className="h-8 w-full"
          data-testid="apply-text-animation"
          onClick={run}
        >
          Apply animation
        </Button>
        {error && (
          <p
            role="alert"
            data-testid="text-animation-error"
            className="text-[11px] text-destructive"
          >
            {error}
          </p>
        )}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Presets never replace an existing curve. Remove that property's keyframes first.
        </p>
      </div>
    </Section>
  )
}

/**
 * Title preset library (0.8.3): apply a built-in or user preset to this
 * clip, save this clip's style under a new name, rename or delete a user
 * preset. The only management surface: it renders only
 * with a text clip selected, so no selection means no preset UI.
 */
function TextPresetFields({ clip }: { clip: Clip }) {
  const doc = useEditorStore((s) => s.doc)
  const apply = useEditorStore((s) => s.apply)
  const builtins = createBuiltinTextPresets()
  const user = doc.project.textPresets ?? []
  const [selectedId, setSelectedId] = useState<TextPreset['id']>(builtins[0].id)
  const [saveName, setSaveName] = useState('')
  const [renameName, setRenameName] = useState('')
  const selected = [...builtins, ...user].find((p) => p.id === selectedId) ?? builtins[0]
  const isUserPreset = user.some((p) => p.id === selected.id)

  const showError = (error: unknown) =>
    toast({
      title: 'Preset failed',
      description: error instanceof Error ? error.message : String(error),
      variant: 'destructive',
    })

  const tryApply = (fn: () => void) => {
    try {
      fn()
    } catch (error) {
      if (error instanceof EditorCommandError) showError(error)
      else throw error
    }
  }

  return (
    <Section title="Presets">
      <div className="space-y-3">
        <div>
          <Label className="text-xs">Title preset</Label>
          <Select
            value={selected.id}
            onValueChange={(id) => {
              // A typed rename belongs to the preset it was typed for:
              // switching presets with stale text would rename the wrong one.
              setSelectedId(id)
              setRenameName('')
            }}
          >
            <SelectTrigger className="mt-1 h-8" aria-label="Title preset">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>Built-in</SelectLabel>
                {builtins.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectGroup>
              {user.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Saved</SelectLabel>
                  {user.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </SelectContent>
          </Select>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          onClick={() =>
            tryApply(() => apply({ type: 'setTextStyle', clipId: clip.id, style: selected.style }))
          }
        >
          Apply preset
        </Button>
        <div>
          <Label htmlFor="preset-save-name" className="text-xs">
            Save current style
          </Label>
          <div className="mt-1 flex gap-2">
            <Input
              id="preset-save-name"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="Preset name"
              className="h-8"
            />
            <Button
              size="sm"
              onClick={() =>
                tryApply(() => {
                  if (!clip.style) throw new EditorCommandError('Not a text clip')
                  apply({
                    type: 'saveTextPreset',
                    preset: { id: uid('preset'), name: saveName, style: clip.style },
                  })
                  setSaveName('')
                })
              }
            >
              Save
            </Button>
          </div>
        </div>
        {isUserPreset && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <Input
                aria-label="Preset name"
                value={renameName}
                onChange={(e) => setRenameName(e.target.value)}
                placeholder={selected.name}
                className="h-8"
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  tryApply(() => {
                    apply({ type: 'renameTextPreset', presetId: selected.id, name: renameName })
                    setRenameName('')
                  })
                }
              >
                Rename
              </Button>
            </div>
            <Button
              size="sm"
              variant="destructive"
              className="w-full"
              onClick={() =>
                tryApply(() => {
                  apply({ type: 'deleteTextPreset', presetId: selected.id })
                  setSelectedId(builtins[0].id)
                  setRenameName('')
                })
              }
            >
              Delete preset
            </Button>
          </div>
        )}
      </div>
    </Section>
  )
}

function ProjectInspector() {
  const doc = useEditorStore((s) => s.doc)
  const apply = useEditorStore((s) => s.apply)
  const shortcut = useShortcutDisplay()
  const missing = doc.media.filter((m) => m.missing)

  return (
    <div className="pb-6">
      <Section title="Project settings">
        <div className="space-y-3">
          <NumberField
            label="Width (px)"
            value={doc.project.width}
            min={64}
            max={3840}
            step={2}
            onCommit={(v) => apply({ type: 'setProjectSettings', patch: { width: v } })}
          />
          <NumberField
            label="Height (px)"
            value={doc.project.height}
            min={64}
            max={2160}
            step={2}
            onCommit={(v) => apply({ type: 'setProjectSettings', patch: { height: v } })}
          />
          <NumberField
            label="Frame rate (fps)"
            value={doc.project.fps}
            min={1}
            max={60}
            step={1}
            onCommit={(v) => apply({ type: 'setProjectSettings', patch: { fps: v } })}
          />
        </div>
      </Section>
      <Separator />
      {missing.length > 0 && (
        <>
          <Section title="Offline media">
            <ul className="space-y-2">
              {missing.map((m) => (
                <li key={m.id} className="flex items-center gap-2 text-xs">
                  <Link2 className="size-3.5 shrink-0 text-amber-500" />
                  <span className="min-w-0 flex-1 truncate">{m.name}</span>
                  <span className="text-[10px] text-muted-foreground">relink in Media bin</span>
                </li>
              ))}
            </ul>
          </Section>
          <Separator />
        </>
      )}
      <Section title="Shortcuts">
        <ul className="space-y-1 text-[11px] leading-relaxed text-muted-foreground">
          <li>
            <Kbd>{shortcut('transport.toggle')}</Kbd> play / pause
          </li>
          <li>
            <Kbd>{shortcut('view.toggleSnap')}</Kbd> snapping ·{' '}
            <Kbd>{shortcut('clip.duplicate')}</Kbd> duplicate
          </li>
          <li>
            <Kbd>{shortcut('clip.split')}</Kbd> split at playhead ·{' '}
            <Kbd>{shortcut('marker.add')}</Kbd> add marker
          </li>
          <li>
            <Kbd>{shortcut('clip.delete')}</Kbd> delete clip ·{' '}
            <Kbd>{shortcut('clip.toggleMute')}</Kbd> mute
          </li>
          <li>
            <Kbd>{shortcut('graphics.newText')}</Kbd> add text ·{' '}
            <Kbd>{shortcut('timeline.stepBack')}</Kbd>
            <Kbd>{shortcut('timeline.stepForward')}</Kbd> step frame
          </li>
          <li>
            <Kbd>{shortcut('edit.undo')}</Kbd> undo · <Kbd>{shortcut('edit.redo')}</Kbd> redo
          </li>
          <li>
            <Kbd>{shortcut('file.saveProject')}</Kbd> save project · <Kbd>Ctrl+Wheel</Kbd> zoom
          </li>
        </ul>
      </Section>
    </div>
  )
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">{children}</kbd>
}

function NumberField({
  label,
  value,
  onCommit,
  min,
  max,
  step = 1,
}: {
  label: string
  value: number
  onCommit: (v: number) => void
  min?: number
  max?: number
  step?: number
}) {
  const ref = useRef<HTMLInputElement>(null)
  const fieldId = useId()
  const [focused, setFocused] = useState(false)
  const [dirty, setDirty] = useState(false)
  const shown = Number(value.toFixed(2))
  // Mirror external value changes while the user is not editing. There is
  // deliberately no key remount: an animated value (rotation during playback)
  // would otherwise remount the input every frame and destroy a focused draft.
  useEffect(() => {
    const el = ref.current
    if (el && !focused) el.value = String(shown)
  }, [shown, focused])
  return (
    <div>
      <Label htmlFor={fieldId} className="text-xs">
        {label}
      </Label>
      <Input
        ref={ref}
        id={fieldId}
        type="number"
        defaultValue={shown}
        min={min}
        max={max}
        step={step}
        className="mt-1 h-8 text-xs"
        onFocus={() => {
          setFocused(true)
          setDirty(false)
        }}
        onChange={() => setDirty(true)}
        onBlur={(e) => {
          setFocused(false)
          const v = Number(e.target.value)
          // Commit only an actual user change against the displayed value:
          // focusing and blurring the rounded display commits nothing, so a
          // pass over an animated field cannot seed a keyframe by itself.
          if (dirty && Number.isFinite(v) && v !== shown) onCommit(v)
          setDirty(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
      />
    </div>
  )
}
