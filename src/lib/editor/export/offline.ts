import { clipFilter } from '../color'
import {
  docDuration,
  findMedia,
  findSequence,
  hasVisualContent,
  nextClipOnTrack,
  previousClipOnTrack,
  rootReachableSequences,
  sourceTimeAt,
} from '../factories'
import { sequenceRangeActive, sequenceRangeError, sequenceRangeFor } from '../sequence-range'
import { blendPartnerTime } from '../frame-blend'
import { findLut } from '../lut'
import {
  crossfadeFactor,
  getTransitionSpan,
  isMutualTransitionNeighbor,
  transitionAlphas,
  transitionGeometry,
  transitionPairAt,
  transitionSuppressedIds,
} from '../transition'
import type { TransitionGeometry } from '../transition'
import { animatedValue } from '../keyframes'
import { enabledEffects } from '../effects'
import { segmentControls } from '../ease-segment'
import { clipRendersAudio, linkGroupChangesRate } from '../links'
import { clamp } from '../time'
import { audibleTrackIds } from '../tracks'
import type { BlendMode, Clip, Doc, EffectEntry, MediaAsset, Track } from '../types'
import type { ClipTransform } from '../transform'

/**
 * Offline render plan, pure timeline math for the WebCodecs export pipeline.
 *
 * Given a doc, produces the frame-by-frame draw plan (which clips are visible
 * with which opacity/filter/transform) and the audio mix plan (which audible
 * clips contribute at which gain). The browser-side exporter (mp4.ts) executes
 * this plan against decoded frames; tests verify it in Node.
 *
 * The sub-frame-rate blend pair it plans is shared math, not export-only: the
 * preview engine parks its second element from the same function, so a slow
 * clip cannot be stepped in the monitor and blended in the file. That math
 * lives in frame-blend.ts; `blendWeight` is re-exported here because the plan
 * carries the pair.
 */

export { blendWeight } from '../frame-blend'

export interface ClipDraw {
  clip: Clip
  asset: MediaAsset | undefined
  /** Source timestamp (seconds in the asset) this frame should show. */
  sourceTime: number
  /**
   * The source timestamp one OUTPUT frame later, when the clip plays below the
   * frame rate (0.7.0). It is the partner the exporter blends the decoded frame
   * with, so a slow clip reads a weighted pair instead of a held frame.
   *
   * Set for VIDEO draws only, and only when that read is strictly ahead (see
   * blendPartnerTime in frame-blend.ts): a still image, a text clip, a clip
   * playing at or above realtime and a reversed clip (whose read walks
   * backwards) all keep their single sample.
   */
  blendTime?: number
  alpha: number
  filter: string
  transform: ClipTransform | null
  /**
   * For a compound clip (0.8.1): the nested plan of its referenced sequence at
   * container-local time. The exporter renders this into a transparent scratch
   * surface and composites that single surface with the container's alpha,
   * filter and transform (a GROUP composite, not a per-child fan-out).
   */
  nested?: FramePlan
  /**
   * For a wipe/slide/push span (0.8.4): the shared spatial geometry and this
   * draw's role in the pair. The planner forces both clips' alpha to 1 when
   * this is present (the alpha lerp would ghost-blend under the geometry).
   * `compositeFrame` places the draw by role at the container level, the
   * same level alpha applies, including for compound containers.
   */
  spatial?: { role: 'outgoing' | 'incoming'; geometry: TransitionGeometry }
  /**
   * Enabled effect-stack entries in stored order (0.8.6; empty when none).
   * The executor evaluates them like the preview compositor: stack order
   * with motion blur forced last, blend mode at composite time.
   */
  effects: EffectEntry[]
  /** Blend mode with the backdrop (absent means normal). */
  blendMode?: BlendMode
}

export interface FramePlan {
  time: number
  /** Clips to draw, bottom track first (compositor order). */
  draws: ClipDraw[]
}

export interface AudioContribution {
  clip: Clip
  asset: MediaAsset | undefined
  /** Source time window [start, end) this clip covers at frame time t. */
  sourceTime: number
  gain: number
  pan: number
}

export interface AudioFramePlan {
  time: number
  audible: AudioContribution[]
}

// The filter string comes from the ONE shared builder in color.ts, so the plan
// and the preview compositor cannot drift apart (see the static lock and the
// cross-path agreement test in color.test.ts).

/** Clip Motion transform at a clip-local time (exported for the executor's blur sub-samples). */
export function clipTransform(clip: Clip, local: number): ClipTransform | null {
  const posX = animatedValue(clip, 'positionX', local)
  const posY = animatedValue(clip, 'positionY', local)
  const scale = animatedValue(clip, 'scale', local)
  const stretchX = clip.stretchX ?? 1
  const stretchY = clip.stretchY ?? 1
  const rotation = animatedValue(clip, 'rotation', local)
  const flipX = clip.flipX === true
  const flipY = clip.flipY === true
  const transformed =
    posX !== 0 ||
    posY !== 0 ||
    scale !== 1 ||
    stretchX !== 1 ||
    stretchY !== 1 ||
    rotation !== 0 ||
    flipX ||
    flipY
  return transformed
    ? { posX, posY, scaleX: scale * stretchX, scaleY: scale * stretchY, rotation, flipX, flipY }
    : null
}

/** True when the clip shows a frame at timeline time `t` (text tracks excluded). */
function isActive(clip: Clip, t: number): boolean {
  return t >= clip.start && t < clip.start + clip.duration
}

/**
 * Video/image clips visible at `t`, one draw per active clip (transition-aware).
 * Recurses through compound clips (0.8.1): a compound draw carries the nested
 * plan of its referenced sequence at container-local time, rendered as a group
 * by the exporter. The export ALWAYS starts from the project root tracks; the
 * `tracks` parameter is the recursion's own child-track list, never the active
 * sequence path.
 */
export function planVideoFrame(
  doc: Doc,
  t: number,
  tracks: readonly Track[] = doc.project.tracks,
  opts: { includeHidden?: boolean } = {},
): FramePlan {
  const draws: ClipDraw[] = []
  // Tracks composite bottom→top: last track first.
  for (let i = tracks.length - 1; i >= 0; i--) {
    const track: Track = tracks[i]
    if (track.kind === 'audio') continue
    // Hidden tracks skip export video — except when planned AS a matte mask:
    // visibility affects the main composite only, never the mask.
    if (track.visible === false && !opts.includeHidden) continue
    const clips = [...track.clips].sort((a, b) => a.start - b.start)
    const active = clips.filter((c) => isActive(c, t))
    if (active.length === 0) continue

    const adjustments = active.filter((clip) => clip.adjustment === true)
    const pictures = active.filter((clip) => clip.adjustment !== true && clip.audioOnly !== true)
    // Adjustments draw first on their own lane, at transition alpha 1. Their
    // draw.alpha is the evaluated clip opacity, because the export branch
    // consumes it exactly once as the adjustment blend opacity.
    for (const clip of adjustments) {
      const local = t - clip.start
      draws.push({
        clip,
        asset: undefined,
        sourceTime: 0,
        alpha: animatedValue(clip, 'opacity', local),
        filter: clipFilter(clip, local, findLut(doc.project.luts, clip.lutId)),
        transform: null,
        effects: enabledEffects(clip),
        blendMode: clip.blendMode,
      })
    }
    if (pictures.length === 0) continue
    const eligible = (a: Clip, b: Clip) =>
      a.adjustment !== true &&
      b.adjustment !== true &&
      hasVisualContent(doc, a) &&
      hasVisualContent(doc, b)
    const pair = transitionPairAt(track, t, eligible, true)
    const suppressed = transitionSuppressedIds(track, t, eligible)
    const alphas = new Map<string, number>()
    let spatialPair: { aId: string; bId: string; geometry: TransitionGeometry } | null = null
    if (pair) {
      const { width, height } = doc.project
      const geometry = transitionGeometry(pair.span, t, width, height)
      if (geometry) {
        // Full opacity for the pair: the alpha lerp falls through to the
        // crossfade ramp for spatial types, which would ghost-blend the
        // pictures under the geometry.
        alphas.set(pair.a.id, 1)
        alphas.set(pair.b.id, 1)
        spatialPair = { aId: pair.a.id, bId: pair.b.id, geometry }
      } else {
        const { aAlpha, bAlpha } = transitionAlphas(pair.span, t)
        alphas.set(pair.a.id, aAlpha)
        alphas.set(pair.b.id, bAlpha)
      }
    }
    for (const clip of pictures) {
      if (!alphas.has(clip.id) && !suppressed.has(clip.id)) alphas.set(clip.id, 1)
    }

    const spatialFor = (clipId: string): ClipDraw['spatial'] => {
      if (!spatialPair) return undefined
      if (clipId === spatialPair.aId) return { role: 'outgoing', geometry: spatialPair.geometry }
      if (clipId === spatialPair.bId) return { role: 'incoming', geometry: spatialPair.geometry }
      return undefined
    }

    for (const clip of pictures) {
      const alpha = alphas.get(clip.id)
      if (alpha === undefined || alpha <= 0) continue
      const local = t - clip.start
      const filter = clipFilter(clip, local, findLut(doc.project.luts, clip.lutId))
      const transform = clipTransform(clip, local)
      const effects = enabledEffects(clip)
      const blendMode = clip.blendMode
      if (clip.sequenceId) {
        const sequence = findSequence(doc, clip.sequenceId)
        if (!sequence) continue
        draws.push({
          clip,
          asset: undefined,
          sourceTime: 0,
          alpha: alpha * animatedValue(clip, 'opacity', local),
          filter,
          transform,
          nested: planVideoFrame(doc, local, sequence.tracks),
          spatial: spatialFor(clip.id),
          effects,
          blendMode,
        })
        continue
      }
      const drawAsset = findMedia(doc, clip.mediaId)
      draws.push({
        clip,
        asset: drawAsset,
        sourceTime: sourceTimeAt(clip, local),
        blendTime: blendPartnerTime(clip, local, drawAsset, doc.project.fps),
        alpha: alpha * animatedValue(clip, 'opacity', local),
        // The clip's LUT is resolved here so both render paths hand `clipFilter`
        // the same entry: a 1D shaper lands in this string, a 3D cube is applied
        // to the decoded frames by the renderer instead.
        filter,
        transform,
        spatial: spatialFor(clip.id),
        effects,
        blendMode,
      })
    }
  }
  return { time: t, draws }
}

/** Every draw in a plan tree, nested compound draws included (for decoding). */
export function flattenDraws(plan: FramePlan, out: ClipDraw[] = []): ClipDraw[] {
  for (const draw of plan.draws) {
    out.push(draw)
    if (draw.nested) flattenDraws(draw.nested, out)
  }
  return out
}

/**
 * Audible audio contributions at `t`, gain/pan resolved. Recurses through
 * compound clips (0.8.1): a compound's children contribute at their
 * container-local time, and every enclosing container's gain multiplies in
 * once (`ancestorGain`). The live mix uses `renderAudioMix`; this plan mirrors
 * it for tests and the offline plan.
 */
export function planAudioFrame(
  doc: Doc,
  t: number,
  tracks: readonly Track[] = doc.project.tracks,
  offset = 0,
  ancestorGain = 1,
): AudioFramePlan {
  const audible: AudioContribution[] = []
  const seqT = t - offset
  // Solo + mute are evaluated per sequence: this list is the sequence being
  // rendered, and a nested call computes the child's own set. One shared rule
  // with the preview mixer and the MP4 mix (tracks.ts).
  const audibleTracks = audibleTrackIds(tracks)
  for (const track of tracks) {
    if (track.kind === 'text') continue
    for (const clip of track.clips) {
      if (clip.sequenceId) {
        const sequence = findSequence(doc, clip.sequenceId)
        if (!sequence) continue
        // The container's own mute, its owning track's mute, or a solo set
        // that excludes that track silences the whole nested mix.
        if (!isActive(clip, seqT) || clip.muted || !audibleTracks.has(track.id)) continue
        const containerGain =
          animatedValue(clip, 'volume', seqT - clip.start) * crossfadeFactor(track, clip, seqT)
        audible.push(
          ...planAudioFrame(
            doc,
            t,
            sequence.tracks,
            offset + clip.start,
            ancestorGain * containerGain,
          ).audible,
        )
        continue
      }
      if (!isActive(clip, seqT)) continue
      const asset = findMedia(doc, clip.mediaId)
      if (!asset) continue
      if (!clipRendersAudio(doc, clip)) continue
      // The skip is DERIVED from the rates (linkGroupChangesRate): both halves
      // of an A/V pair go silent together, while a manual link with no carrier
      // keeps its own audio; the reverse skip it mirrors is a plain stored flag.
      if (
        clip.muted ||
        !audibleTracks.has(track.id) ||
        clip.reverse ||
        linkGroupChangesRate(doc, clip)
      )
        continue

      const local = seqT - clip.start
      const gain = animatedValue(clip, 'volume', local) * crossfadeFactor(track, clip, seqT)
      audible.push({
        clip,
        asset,
        sourceTime: sourceTimeAt(clip, local),
        gain: clamp(gain * ancestorGain, 0, 2),
        pan: clamp(clip.pan ?? 0, -1, 1),
      })
    }
  }
  return { time: t, audible }
}

/** One scheduled AudioParam event for a clip's gain (timeline seconds). */
export interface GainEvent {
  time: number
  value: number
  kind: 'set' | 'ramp'
}

/**
 * The scheduled value at `time` for a piecewise-linear Web Audio envelope.
 * Used when an export window starts inside a clip: setting the boundary to
 * this value and then scheduling the later events preserves the exact slope
 * of the full mix, including the sampled ramps of an eased volume curve.
 */
export function scheduleValueAt(events: readonly GainEvent[], time: number): number {
  if (events.length === 0) return 1
  const first = events[0]
  if (time < first.time) return 1
  if (time === first.time) {
    let value = first.value
    for (let j = 1; j < events.length && events[j].time === time; j++) {
      value = events[j].value
    }
    return value
  }
  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1]
    const next = events[i]
    if (time < next.time) {
      // A set holds its previous value until its own instant; a ramp
      // interpolates from the previous point to this one.
      if (next.kind === 'set') return prev.value
      const span = next.time - prev.time
      if (!(span > 0)) return next.value
      return prev.value + ((next.value - prev.value) * (time - prev.time)) / span
    }
    if (time === next.time) {
      let value = next.value
      for (let j = i + 1; j < events.length && events[j].time === time; j++) {
        value = events[j].value
      }
      return value
    }
  }
  return events[events.length - 1].value
}

/** Samples per eased segment: enough to follow the curve, cheap to schedule. */
const GAIN_EASE_SAMPLES = 16

/**
 * The gain automation a clip's volume needs in the offline mix, in timeline
 * seconds. Keyframed clips ramp through the curve and constant-extend at the
 * clip edges; static clips hold one value. A clip that starts at 0:00 gets no
 * pre-start zero event: the event would land on the same instant as the clip's
 * own gain and silence the whole clip. A segment whose outgoing keyframe eases
 * is sampled into short linear ramps, because the Web Audio automation the
 * exporter schedules has no easing primitive: without the samples the export
 * would flatten every eased volume curve the preview plays.
 *
 * Returned in chronological order. The Web Audio spec keeps a time-ordered
 * event list, so browsers normalize insertion order, but the contract is
 * explicit here rather than assumed of every engine.
 */
export function clipGainSchedule(clip: Clip): GainEvent[] {
  const events: GainEvent[] = []
  const kfs = clip.keyframes?.volume
  if (kfs && kfs.length > 0) {
    for (let i = 0; i < kfs.length; i++) {
      const k = kfs[i]
      events.push({ time: clip.start + k.time, value: k.value, kind: 'ramp' })
      const next = kfs[i + 1]
      // `linearRampToValueAtTime` cannot express a preset easing, so an eased
      // segment is sampled into short linear ramps: the export then follows the
      // same `animatedValue` curve the preview plays instead of flattening it.
      // The gate is the SEGMENT SHAPE (segmentControls), not the keyframe's
      // display name: sanitizeKeyframes normalizes an absent name to linear
      // while KEEPING a valid easeOut quad, so a project file can carry real
      // easing under the linear name, and the preview evaluates that shape.
      if (next && segmentControls(k) !== undefined) {
        const span = next.time - k.time
        for (let s = 1; s < GAIN_EASE_SAMPLES; s++) {
          const local = k.time + (span * s) / GAIN_EASE_SAMPLES
          events.push({
            time: clip.start + local,
            value: animatedValue(clip, 'volume', local),
            kind: 'ramp',
          })
        }
      }
    }
    const last = kfs[kfs.length - 1]
    events.push({ time: clip.start + clip.duration, value: last.value, kind: 'ramp' })
    events.push({ time: clip.start, value: kfs[0].value, kind: 'set' })
  } else {
    events.push({ time: clip.start, value: clip.gain ?? 1, kind: 'set' })
  }
  if (clip.start > 0) events.push({ time: clip.start - 0.001, value: 0, kind: 'set' })
  return events.sort((a, b) => a.time - b.time)
}

/**
 * The crossfade automation for one clip on its track: the preview mixer
 * multiplies crossfade alphas into the clip gain, so the offline mix has to
 * ramp the same way or an exported dissolve would cut instead of blend. The
 * outgoing clip ramps 1 → 0 across the span, the incoming one 0 → 1. Both ride
 * a separate gain node, so they stay multiplicative with the volume curve.
 */
export function clipCrossfadeSchedule(clip: Clip, track: Track): GainEvent[] {
  const clips = [...track.clips].sort((a, b) => a.start - b.start)
  if (!clips.some((c) => c.id === clip.id)) return []
  const eligible = (a: Clip, b: Clip) => a.adjustment !== true && b.adjustment !== true
  const pairs: Array<{ start: number; end: number }> = []
  for (const a of clips) {
    if (!a.transitionOut) continue
    const b = nextClipOnTrack(track, a)
    if (!b || !isMutualTransitionNeighbor(track, a, b) || !eligible(a, b)) continue
    const span = getTransitionSpan(a, b)
    if (span) pairs.push({ start: span.start, end: span.end })
  }
  const times = new Set<number>([clip.start, clip.start + clip.duration])
  for (const pair of pairs) {
    if (pair.start > clip.start && pair.start < clip.start + clip.duration) {
      times.add(pair.start)
    }
    if (pair.end > clip.start && pair.end < clip.start + clip.duration) times.add(pair.end)
  }
  const breakpoints = [...times].sort((a, b) => a - b)
  const events: GainEvent[] = []
  const push = (event: GainEvent) => {
    const last = events[events.length - 1]
    if (last && last.time === event.time && last.kind === 'set' && event.kind === 'set') {
      events[events.length - 1] = event
      return
    }
    if (
      last &&
      last.time === event.time &&
      last.kind === event.kind &&
      last.value === event.value
    ) {
      return
    }
    events.push(event)
  }
  for (let i = 0; i < breakpoints.length - 1; i++) {
    const t0 = breakpoints[i]
    const t1 = breakpoints[i + 1]
    const value0 = crossfadeFactor(track, clip, t0)
    const winner = transitionPairAt(track, t0, eligible, false)
    const anchor =
      winner !== null &&
      winner.span.start === t0 &&
      (winner.a.id === clip.id || winner.b.id === clip.id)
    if (i === 0 && t0 === clip.start && value0 !== 1) {
      push({ time: t0, value: value0, kind: 'set' })
    } else if (anchor) {
      push({ time: t0, value: value0, kind: 'set' })
    }
    // The winning pair cannot change between breakpoints. Evaluate this
    // interval's left-hand limit from the pair live at t0 instead of sampling
    // t1 - epsilon: a span shorter than epsilon would otherwise read outside
    // the span and lose its ramp.
    const live = winner !== null && (winner.a.id === clip.id || winner.b.id === clip.id)
    const beforeEnd = live
      ? winner.a.id === clip.id
        ? transitionAlphas(winner.span, t1).aAlpha
        : transitionAlphas(winner.span, t1).bAlpha
      : 1
    if (Math.abs(beforeEnd - value0) > 1e-9) {
      push({ time: t1, value: beforeEnd, kind: 'ramp' })
    }
    const afterEnd = crossfadeFactor(track, clip, t1)
    if (t1 < clip.start + clip.duration && Math.abs(afterEnd - beforeEnd) > 1e-9) {
      push({ time: t1, value: afterEnd, kind: 'set' })
    }
  }
  return events
}

/**
 * Frames an export renders. A finite duration is not enough: a hand-edited
 * project can carry an enormous value, and `duration * fps` can overflow to
 * Infinity, which would make the render loop never finish. Cap the count so a
 * bad file fails with a clear error instead of hanging the tab.
 */
export const EXPORT_MAX_FRAMES = 1_000_000

export function exportFrameCount(duration: number, fps: number): number {
  const total = Math.max(0, Math.round(duration * fps))
  if (!Number.isFinite(total) || total > EXPORT_MAX_FRAMES) {
    throw new Error(`Timeline is too long to export (over ${EXPORT_MAX_FRAMES} frames)`)
  }
  return total
}

/**
 * Audio sample frames an export may mix per channel. The mix is stereo
 * Float32, so 30 minutes at 48 kHz is about 691 MB. The frame cap alone would
 * allow a 9-hour 30fps timeline, whose mix buffer would be several GB; reject
 * before `OfflineAudioContext` allocates it.
 */
export const EXPORT_MAX_AUDIO_SAMPLES = 48_000 * 60 * 30

export function exportAudioSampleCount(duration: number, sampleRate: number): number {
  const total = Math.max(0, Math.ceil(duration * sampleRate))
  if (!Number.isFinite(total) || total > EXPORT_MAX_AUDIO_SAMPLES) {
    throw new Error(
      `Timeline audio is too long to export (over ${EXPORT_MAX_AUDIO_SAMPLES} samples per channel)`,
    )
  }
  return total
}

/** All frame times the export renders (frame-quantized, in timeline seconds). */
export function exportFrameTimes(doc: Doc): number[] {
  const duration = docDuration(doc)
  if (!(duration > 0)) {
    if (sequenceRangeActive(doc)) {
      throw new Error(sequenceRangeError(doc) ?? 'Sequence range is empty')
    }
    return []
  }
  let start = 0
  let rangeDuration = duration
  if (sequenceRangeActive(doc)) {
    const rangeError = sequenceRangeError(doc)
    if (rangeError) throw new Error(rangeError)
    const range = sequenceRangeFor(doc)
    start = range.start
    rangeDuration = range.end - range.start
  }
  const fps = doc.project.fps
  const total = exportFrameCount(rangeDuration, fps)
  const times: number[] = []
  for (let i = 0; i < total; i++) times.push(start + i / fps)
  return times
}

/** Asset ids referenced by video draws (for the decode warmup). */
export function videoAssetIds(plan: FramePlan[]): Set<string> {
  const ids = new Set<string>()
  for (const frame of plan) {
    for (const draw of flattenDraws(frame)) {
      if (draw.asset && draw.asset.kind === 'video') ids.add(draw.asset.id)
    }
  }
  return ids
}

/** True when any planned draw needs a reversed source read (root or nested). */
export function needsReverse(doc: Doc): boolean {
  const tracks = [...doc.project.tracks, ...rootReachableSequences(doc).flatMap((s) => s.tracks)]
  return tracks.some((t) => t.clips.some((c) => c.reverse))
}

/**
 * Video bitrate per quality tier (bits per second). The single source shared by
 * the exporter's encoder and the dialog's size estimate, so the two cannot
 * disagree about what a tier costs.
 */
export const EXPORT_VIDEO_BITRATES = {
  low: 2_500_000,
  medium: 6_000_000,
  high: 12_000_000,
} as const

/** The MP4 audio bitrate (bits per second), matching the exporter's audio track. */
export const EXPORT_AUDIO_BITRATE = 192_000

/**
 * Estimated video export size in bytes at a quality tier, from the same
 * bitrates the exporter encodes at. Used by `estimateExportBytesForOptions`
 * for the no-override path. Not a guarantee: the real file size varies with
 * encoder decisions.
 */
export function estimateExportBytes(
  duration: number,
  quality: keyof typeof EXPORT_VIDEO_BITRATES,
): number {
  if (!(duration > 0)) return 0
  const bits = duration * (EXPORT_VIDEO_BITRATES[quality] + EXPORT_AUDIO_BITRATE)
  return Math.round(bits / 8)
}
