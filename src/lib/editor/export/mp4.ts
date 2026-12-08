'use client'

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  CanvasSource,
  Input,
  MkvOutputFormat,
  MovOutputFormat,
  Mp4OutputFormat,
  Mp3OutputFormat,
  Output,
  Quality,
  StreamTarget,
  type StreamTargetChunk,
  VideoSampleSink,
  VideoSampleSource,
  WavOutputFormat,
} from 'mediabunny'
import { ensureProjectFontsReady } from '../media/font-store'
import {
  SOURCE_END_MARGIN,
  clampSourceTime,
  docDuration,
  findClip,
  findMedia,
  findSequence,
  sequenceTracks,
} from '../factories'
import { offlineAudibleMedia } from '../offline'
import { CAPTION_MAX_AUDIO_SECONDS } from '../caption-generation'
import { MAX_TIMELINE_SECONDS } from '../constants'
import { constantTimeScaleRate } from '../keyframes'
import { clipRendersAudio, linkGroupChangesRate } from '../links'
import { crossfadeFactor } from '../transition'
import { sequenceRangeError, sequenceRangeFor } from '../sequence-range'
import { audibleTrackIds } from '../tracks'
import { findLut } from '../lut'
import {
  blitTransformed,
  drawBlendedContain,
  drawContain,
  drawShapeClip,
  drawTextClip,
  getOrCreateAdjustmentSurfaces,
  motionPivot,
  paintSoftRectMask,
  paintSpatialMask,
  renderAdjustment,
  type AdjustmentSurfaces,
} from '../playback/compositor'
import { buildAudioChain, buildTrackBus, panAvailableFor } from '../playback/audio-chain'
import { isSilentTrackPath } from '../audio-mixer'
import { applyChromaKeyToRgba, buildMatteMask, parseKeyColor } from '../chroma-key'
import {
  areBlurSamplesIdentical,
  blendCompositeOperation,
  blurSampleTimes,
  cropFeatherPx,
  cropRect,
  effectKeyframeValue,
  effectSamples,
  isCropConsumed,
  resolveMatteTrack,
} from '../effects'
import { adjustmentIsNeutral } from '../clip-invariants'
import {
  blendWeight,
  clipCrossfadeSchedule,
  clipGainSchedule,
  clipTransform,
  EXPORT_AUDIO_BITRATE,
  EXPORT_VIDEO_BITRATES,
  exportAudioSampleCount,
  exportFrameCount,
  flattenDraws,
  planVideoFrame,
  scheduleValueAt,
  type ClipDraw,
  type GainEvent,
} from './offline'
import type { Clip, Doc, EffectEntry, Track } from '../types'
import type { ClipTransform } from '../transform'
import {
  containRect,
  containerSpec,
  resolveOutputSize,
  resolveVideoBitrate,
  EXPORT_MAX_DIMENSION,
  EXPORT_MIN_DIMENSION,
  type ExportContainer,
  type ExportContainerSpec,
} from './options'

/**
 * WebCodecs/MP4 export, offline (no realtime capture), frame-accurate.
 *
 * Wall time tracks source decode: roughly realtime for 1080p H.264 decoded in
 * software, faster where the browser can decode on the GPU.
 *
 * Video: the offline plan (offline.ts) drives an offscreen canvas; each frame
 * is composited from decoded source frames (Mediabunny VideoSampleSink) and
 * encoded to H.264 via CanvasSource. Reversed clips read source frames
 * backwards, which element-based playback cannot do.
 *
 * Audio: one OfflineAudioContext renders the whole mix (gain/pan/EQ/compressor
 * per clip), and the rendered buffer is encoded to AAC where the browser can
 * (Opus otherwise, see pickAudioCodec). EQ/compressor are NOT
 * re-applied here (they are baked into nothing): the offline mix applies gain
 * keyframes + pan natively; EQ/compression ride on the OfflineAudioContext
 * graph exactly like the preview graph.
 *
 * The old MediaRecorder/WebM path is retired: this pipeline needs WebCodecs
 * (Chromium, Edge, Firefox 130+, Safari 26+).
 */

export interface ExportHandle {
  cancelled: boolean
}

/**
 * The outcome of an export: a Blob for the in-memory Download, or the file
 * name and byte count for a streamed Export to file (no Blob exists there).
 */
export type ExportResult =
  | { kind: 'blob'; blob: Blob; mimeType: string; duration: number }
  | { kind: 'file'; fileName: string; bytes: number; mimeType: string; duration: number }

/**
 * The file-like sink a streamed export writes to. A `FileSystemWritableFileStream`
 * satisfies this structurally; keeping it minimal keeps the streamed target
 * Node-testable.
 */
export interface ExportFileSink {
  write(chunk: StreamTargetChunk): Promise<void>
  close(): Promise<void>
  abort(reason?: unknown): Promise<void>
}

export interface ExportOptions {
  onProgress?: (t: number, duration: number) => void
  /** User-facing fallback warnings (currently missing or corrupt project fonts). */
  onWarning?: (message: string) => void
  quality?: 'low' | 'medium' | 'high'
  /** Output container. Defaults to mp4. */
  container?: ExportContainer
  /** Video bitrate override in bits per second; clamped by the exporter. */
  videoBitrate?: number
  /** Output frame size. Both must be set, or neither (the project size). */
  width?: number
  height?: number
  /** Stream the output to this file sink instead of buffering it in memory. */
  fileStream?: ExportFileSink
  /** The name reported for a streamed export. */
  fileName?: string
}

const AUDIO_SAMPLE_RATE = 48_000
/** Audio is submitted to the muxer in these slices during a video export. */
const AUDIO_CHUNK_SECONDS = 1

export function webCodecsSupported(): boolean {
  return typeof window !== 'undefined' && 'VideoEncoder' in window && 'VideoFrame' in window
}

/** True when WebCodecs can encode audio at all; video encoding is not required. */
export function audioCodecSupported(): boolean {
  return typeof window !== 'undefined' && 'AudioEncoder' in window
}

/** Probes the compressed audio encoders the dialog can offer. */
export async function probeExportCodecs(): Promise<{ aac: boolean; mp3: boolean }> {
  if (!audioCodecSupported()) return { aac: false, mp3: false }
  const probe = async (codec: 'aac' | 'mp3'): Promise<boolean> => {
    try {
      return await canEncodeAudio(codec)
    } catch {
      return false
    }
  }
  const [aac, mp3] = await Promise.all([probe('aac'), probe('mp3')])
  return { aac, mp3 }
}

/** Decoded-frame provider per video asset, keyed by asset id. */
interface DecodeContext {
  sinks: Map<string, VideoSampleSink>
}

async function createDecodeContext(doc: Doc, inputs: Input[]): Promise<DecodeContext> {
  const sinks = new Map<string, VideoSampleSink>()
  for (const asset of doc.media) {
    if (asset.kind !== 'video' || !asset.file) continue
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(asset.file) })
    // Retain every Input from construction: a rejected track probe throws
    // before this function returns, so the caller-owned list is the only
    // reference the export's `finally` will have.
    inputs.push(input)
    const track = await input.getPrimaryVideoTrack()
    if (!track) continue
    sinks.set(asset.id, new VideoSampleSink(track))
  }
  return { sinks }
}

/**
 * Transparent scratch surfaces for compound group composites, indexed by
 * recursion depth. Lazily allocated and reused across frames; the stack depth
 * is bounded by the nesting limit, and each level is cleared before reuse so no
 * stale pixels leak between sibling compounds.
 */
const compoundScratch: HTMLCanvasElement[] = []

function scratchContext(
  depth: number,
  width: number,
  height: number,
): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  const canvas = (compoundScratch[depth] ??= document.createElement('canvas'))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  return canvas.getContext('2d')
}

/**
 * Draws one composited frame from the draw plan onto the export canvas.
 *
 * A compound clip's `nested` plan is composited into a transparent scratch
 * surface at this recursion level, then that single surface is drawn with the
 * container's alpha, filter and transform (a GROUP composite). `depth` is the
 * scratch index for compounds drawn at THIS level; the root call (depth 0)
 * fills the frame black, nested surfaces are cleared instead.
 */
export function compositeFrame(
  ctx: CanvasRenderingContext2D,
  doc: Doc,
  drawPlan: ReturnType<typeof planVideoFrame>,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  width: number,
  height: number,
  blends: Map<string, BlendSample>,
  depth = 0,
): void {
  ctx.save()
  ctx.globalAlpha = 1
  if (depth === 0) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, width, height)
  } else {
    ctx.clearRect(0, 0, width, height)
  }
  ctx.restore()
  const state = { opaque: depth === 0 }

  for (const draw of drawPlan.draws) {
    const spatial = draw.spatial
    if (spatial?.role === 'incoming' && spatial.geometry.wipeRect && spatial.geometry.featherBand) {
      paintFeatheredIncoming(
        ctx,
        doc,
        draw,
        frames,
        width,
        height,
        blends,
        depth,
        drawPlan.time,
        state,
      )
      continue
    }
    ctx.save()
    if (spatial) {
      const geo = spatial.geometry
      if (spatial.role === 'outgoing') {
        ctx.translate(geo.aOffset.x, geo.aOffset.y)
      } else if (geo.wipeRect) {
        ctx.beginPath()
        ctx.rect(geo.wipeRect.x, geo.wipeRect.y, geo.wipeRect.w, geo.wipeRect.h)
        ctx.clip()
      } else {
        ctx.translate(geo.bOffset.x, geo.bOffset.y)
      }
    }
    paintExportDraw(ctx, doc, draw, frames, width, height, blends, depth, drawPlan.time, state)
    ctx.restore()
  }
}

/** Dedicated scratch surfaces for feathered-wipe masking, one per nesting depth (never the compound scratch). */
const featherScratch: HTMLCanvasElement[] = []

/**
 * Feathered incoming picture: renders the draw into a scratch surface, masks
 * it with the shared `paintSpatialMask`, and blits the result. The outgoing
 * picture is already underneath at full opacity, so the band cross-blends
 * the pair with the frame fully covered.
 */
function paintFeatheredIncoming(
  ctx: CanvasRenderingContext2D,
  doc: Doc,
  draw: ClipDraw,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  width: number,
  height: number,
  blends: Map<string, BlendSample>,
  depth: number,
  frameTime: number,
  state: { opaque: boolean },
): void {
  const geo = draw.spatial?.geometry
  if (typeof document === 'undefined' || !geo) {
    ctx.save()
    if (geo?.wipeRect) {
      ctx.beginPath()
      ctx.rect(geo.wipeRect.x, geo.wipeRect.y, geo.wipeRect.w, geo.wipeRect.h)
      ctx.clip()
    }
    paintExportDraw(ctx, doc, draw, frames, width, height, blends, depth, frameTime, state)
    ctx.restore()
    return
  }
  const canvas = (featherScratch[depth] ??= document.createElement('canvas'))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const sctx = canvas.getContext('2d')
  if (!sctx) {
    ctx.save()
    if (geo.wipeRect) {
      ctx.beginPath()
      ctx.rect(geo.wipeRect.x, geo.wipeRect.y, geo.wipeRect.w, geo.wipeRect.h)
      ctx.clip()
    }
    paintExportDraw(ctx, doc, draw, frames, width, height, blends, depth, frameTime, state)
    ctx.restore()
    return
  }
  sctx.save()
  sctx.globalAlpha = 1
  sctx.clearRect(0, 0, width, height)
  paintExportDraw(sctx, doc, draw, frames, width, height, blends, depth, frameTime, {
    opaque: false,
  })
  paintSpatialMask(sctx, geo, width, height)
  sctx.restore()
  // The incoming draw's blend mode travels with the reveal (both
  // spatial-transition roles blend, per the plan): compositing the masked
  // scratch source-over would blend against nothing and drop the mode.
  const gco = blendCompositeOperation(draw.blendMode)
  ctx.save()
  if (gco !== 'source-over') ctx.globalCompositeOperation = gco
  ctx.drawImage(canvas, 0, 0)
  ctx.restore()
}

/**
 * Collects the matte-source draws a frame needs decoded (exported for tests).
 * Walks each plan's draws AND nested compound plans, carrying each plan's
 * LOCAL time: a matte inside a compound at container-local tau reads its
 * source at tau, not at the root timeline time. Hidden sources plan with
 * `includeHidden` (visibility skips the main composite, never the mask);
 * dedupe by clip id so each frame decodes once.
 */
export function collectMatteDraws(
  doc: Doc,
  draws: ClipDraw[],
  tLocal: number,
  seenIds: Set<string>,
  out: ClipDraw[],
): void {
  for (const draw of draws) {
    for (const e of draw.effects) {
      if (e.type !== 'trackMatte') continue
      const source = resolveMatteTrack(doc, draw.clip.id, e)
      if (!source) continue
      const owner = findClip(doc, draw.clip.id)
      const lanes = sequenceTracks(doc, owner?.sequenceId).filter((tr) => tr.id === source.id)
      const fresh: ClipDraw[] = []
      for (const md of flattenDraws(planVideoFrame(doc, tLocal, lanes, { includeHidden: true }))) {
        if (!seenIds.has(md.clip.id)) {
          seenIds.add(md.clip.id)
          fresh.push(md)
          out.push(md)
        }
      }
      // A matte source can itself carry a matte (same-sequence chains):
      // collect its sources too. seenIds is the cycle guard (a track that
      // points back at a collected clip contributes nothing new), and the
      // above-track rule keeps any chain finite.
      collectMatteDraws(doc, fresh, tLocal, seenIds, out)
    }
    if (draw.nested) collectMatteDraws(doc, draw.nested.draws, draw.nested.time, seenIds, out)
  }
}

let exportAdjustmentPool: AdjustmentSurfaces | null = null

/**
 * One adjustment draw in the exporter. `draw.alpha` already carries the
 * evaluated clip opacity, so it is consumed exactly once; the neutral helper
 * may evaluate the curve for the skip decision only. The shared renderer owns
 * the blend rules and the read-free canvas paths.
 */
function paintExportAdjustment(
  ctx: CanvasRenderingContext2D,
  doc: Doc,
  draw: ClipDraw,
  width: number,
  height: number,
  frameTime: number,
  state: { opaque: boolean },
): void {
  const clip = draw.clip
  const local = frameTime - clip.start
  if (adjustmentIsNeutral(clip, local)) return
  const opacity = Math.min(1, Math.max(0, draw.alpha))
  if (opacity <= 0) return
  const pool = getOrCreateAdjustmentSurfaces(exportAdjustmentPool, width, height)
  if (!pool) return
  exportAdjustmentPool = pool
  const lut = findLut(doc.project.luts, clip.lutId)
  const rendered = renderAdjustment({
    ctx,
    surfaces: pool,
    clip,
    local,
    opacity,
    filter: draw.filter,
    width,
    height,
    lut,
    state,
  })
  if (!rendered) exportAdjustmentPool = null
}

/** One plan entry onto the target context (extracted body of the draw loop). */
function paintExportDraw(
  ctx: CanvasRenderingContext2D,
  doc: Doc,
  draw: ClipDraw,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  width: number,
  height: number,
  blends: Map<string, BlendSample>,
  depth: number,
  frameTime: number,
  state: { opaque: boolean },
): void {
  if (draw.clip.adjustment === true) {
    paintExportAdjustment(ctx, doc, draw, width, height, frameTime, state)
    return
  }
  const gco = blendCompositeOperation(draw.blendMode)
  const frameLocal = frameTime - draw.clip.start
  // Fast path: no stack, no blend. A stack of only zero-sample blurs is
  // equally inert, so it takes the same direct draw instead of a scratch
  // round-trip. Bit-identical to the pre-effects draw.
  const inertBlur =
    draw.effects.length > 0 &&
    draw.effects.every(
      (e) =>
        e.type === 'motionBlur' &&
        effectSamples(effectKeyframeValue(e, 'shutter', frameLocal)) <= 0,
    )
  if ((draw.effects.length === 0 || inertBlur) && gco === 'source-over') {
    paintExportCore(
      ctx,
      doc,
      draw,
      frames,
      width,
      height,
      blends,
      depth,
      draw.alpha,
      draw.filter,
      draw.transform,
    )
    return
  }
  // Effect path mirrors the preview compositor: content renders opaque and
  // UNTRANSFORMED into a scratch surface (frozen source frame, filter and
  // opacity, stack before Motion), then one composite carries blend mode,
  // alpha and the Motion transform together.
  const blurs = draw.effects.filter((e) => e.type === 'motionBlur')
  const nonBlur = draw.effects.filter((e) => e.type !== 'motionBlur')
  // "Blurred" means some level actually ran its accumulator (2+ samples):
  // single-sample levels collapse to the unblurred stack, whose image is
  // untransformed and still needs its Motion blit below.
  const blurred =
    blurs.length > 0 &&
    blurs.some(
      (e, level) =>
        blurSampleTimes(frameTime, effectKeyframeValue(e, 'shutter', frameLocal), doc.project.fps)
          .length > 1 &&
        !areBlurSamplesIdentical(
          draw.clip,
          nonBlur,
          blurs,
          level,
          frameTime,
          frameLocal,
          doc.project.fps,
        ),
    )
  const image = renderExportEffectImage(doc, draw, frameTime, frames, width, height, blends, depth)
  if (!image) return
  ctx.save()
  if (gco !== 'source-over') ctx.globalCompositeOperation = gco
  ctx.globalAlpha = Math.min(1, Math.max(0, draw.alpha))
  if (blurred) {
    // Sub-sample transforms are already baked into the accumulation.
    ctx.drawImage(image, 0, 0)
  } else {
    // draw.transform is the plan-time Motion transform at frame time. Text
    // pivots on its measured box center, like the preview composite.
    blitTransformed(
      ctx,
      image,
      width,
      height,
      draw.transform,
      draw.transform ? motionPivot(ctx, draw.clip, draw.transform, width, height) : null,
    )
  }
  ctx.restore()
}

/**
 * The pre-effects export draw (the old paintExportDraw body): one plan entry
 * with caller-chosen alpha/filter/transform. Decoded source frames stay
 * frozen at plan time; motion-blur sub-samples vary only the transform.
 */
function paintExportCore(
  ctx: CanvasRenderingContext2D,
  doc: Doc,
  draw: ClipDraw,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  width: number,
  height: number,
  blends: Map<string, BlendSample>,
  depth: number,
  alpha: number,
  filter: string,
  transform: ClipTransform | null,
): void {
  // Alpha is clamped here: the plan carries the clip's own opacity stack and
  // a malformed doc must not draw outside 0..1. Both paths then share the
  // geometry, the grading and the blend compositing (playback/compositor.ts).
  const clamped = Math.min(1, Math.max(0, alpha))
  if (draw.nested) {
    const sctx = scratchContext(depth, width, height)
    if (!sctx) return
    compositeFrame(sctx, doc, draw.nested, frames, width, height, blends, depth + 1)
    const lut = findLut(doc.project.luts, draw.clip.lutId)
    drawContain(ctx, compoundScratch[depth], width, height, clamped, filter, transform, lut)
    return
  }
  // Text clips have no decoded frame: they are drawn by the same helper the
  // preview compositor uses, so exported titles match the program monitor.
  if (draw.clip.text !== undefined && draw.clip.style) {
    drawTextClip(ctx, draw.clip, width, height, clamped, filter, transform)
    return
  }
  // Shape clips are generated sources: no decode entry, one shared renderer.
  if (draw.clip.shape) {
    drawShapeClip(ctx, draw.clip, width, height, clamped, filter, transform)
    return
  }
  const source = frames.get(draw.clip.id)
  if (!source) return
  // The clip's LUT, resolved exactly the way the preview compositor resolves
  // it: a 1D shaper already rides `draw.filter`, a 3D cube is applied here.
  const lut = findLut(doc.project.luts, draw.clip.lutId)
  const blend = blends.get(draw.clip.id)
  if (blend && blend.frame !== source) {
    drawBlendedContain(ctx, {
      blend: { first: source, second: blend.frame, weight: blend.weight },
      width,
      height,
      alpha: clamped,
      filter,
      transform,
      lut,
    })
    return
  }
  drawContain(ctx, source, width, height, clamped, filter, transform, lut)
}

/**
 * Depth-indexed scratch surfaces for the export effect pipeline (0.8.6),
 * mirroring the preview compositor's pools: base content, zoom refill, per
 * blur-level accumulators, and per-matte-slot mask builds (one canvas per
 * track matte, so stacked mattes cannot overwrite one another). Lazily
 * allocated and cleared before reuse; matte mask renders recurse at
 * depth + 1.
 */
const exportEffectScratch: HTMLCanvasElement[] = []
const exportEffectZoom: HTMLCanvasElement[] = []
const exportEffectAccum: HTMLCanvasElement[][] = []
const exportEffectMaskRender: HTMLCanvasElement[] = []
const exportEffectMaskBuild: HTMLCanvasElement[][] = []
/** Transparent frame for null blur samples (consumed crop mid-shutter keeps its weight). */
const exportEffectClear: HTMLCanvasElement[] = []

function exportEffectSurface(
  pool: HTMLCanvasElement[],
  depth: number,
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; sctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null
  const canvas = (pool[depth] ??= document.createElement('canvas'))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const sctx = canvas.getContext('2d')
  return sctx ? { canvas, sctx } : null
}

function exportEffectAccumSurface(
  depth: number,
  level: number,
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; sctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null
  const byDepth = (exportEffectAccum[depth] ??= [])
  const canvas = (byDepth[level] ??= document.createElement('canvas'))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const sctx = canvas.getContext('2d')
  return sctx ? { canvas, sctx } : null
}

function exportMaskBuildSurface(
  depth: number,
  slot: number,
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; sctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null
  const byDepth = (exportEffectMaskBuild[depth] ??= [])
  const canvas = (byDepth[slot] ??= document.createElement('canvas'))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const sctx = canvas.getContext('2d')
  return sctx ? { canvas, sctx } : null
}

/**
 * One non-blur stack entry over export scratch content (mirrors the preview's
 * applyStackEntry through the same shared math: cropRect, cropFeatherPx,
 * paintSoftRectMask, applyChromaKeyToRgba, maskValue). Returns false when a
 * crop consumes the frame. Unresolvable mattes and unparseable keys skip.
 */
/**
 * Builds a track-matte mask surface once (0.8.6, mirrors the preview's
 * buildMatteSurface): plans the source track at frame time (hidden sources
 * included) and rewrites it to a white silhouette. Null when unresolvable
 * or surfaceless (callers skip the effect). Frame-time frozen, so blur
 * sub-samples share one build.
 */
function buildExportMatteSurface(
  doc: Doc,
  draw: ClipDraw,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  blends: Map<string, BlendSample>,
  entry: Extract<EffectEntry, { type: 'trackMatte' }>,
  frameTime: number,
  width: number,
  height: number,
  depth: number,
  slot: number,
): HTMLCanvasElement | null {
  const clip = draw.clip
  const source = resolveMatteTrack(doc, clip.id, entry)
  if (!source) return null
  const render = exportEffectSurface(exportEffectMaskRender, depth, width, height)
  const build = exportMaskBuildSurface(depth, slot, width, height)
  if (!render || !build) return null
  const owner = findClip(doc, clip.id)
  const tracks = sequenceTracks(doc, owner?.sequenceId).filter((tr) => tr.id === source.id)
  const mattePlan = planVideoFrame(doc, frameTime, tracks, { includeHidden: true })
  render.sctx.save()
  render.sctx.globalAlpha = 1
  render.sctx.clearRect(0, 0, width, height)
  compositeFrame(render.sctx, doc, mattePlan, frames, width, height, blends, depth + 1)
  render.sctx.restore()
  try {
    build.sctx.save()
    build.sctx.globalAlpha = 1
    build.sctx.clearRect(0, 0, width, height)
    build.sctx.drawImage(render.canvas, 0, 0)
    const img = build.sctx.getImageData(0, 0, width, height)
    buildMatteMask(img.data, entry.mode ?? 'luma', entry.reverse === true)
    build.sctx.putImageData(img, 0, 0)
    build.sctx.restore()
  } catch {
    try {
      build.sctx.restore()
    } catch {
      // Unbalanced save from the failed block above; ignore.
    }
    return null
  }
  return build.canvas
}

function applyExportStackEntry(
  canvas: HTMLCanvasElement,
  sctx: CanvasRenderingContext2D,
  doc: Doc,
  draw: ClipDraw,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  blends: Map<string, BlendSample>,
  frameTime: number,
  motionLocal: number,
  width: number,
  height: number,
  depth: number,
  entry: EffectEntry,
  masks: Map<string, HTMLCanvasElement | null>,
): boolean {
  const clip = draw.clip
  if (entry.type === 'crop') {
    if (isCropConsumed(entry, motionLocal)) return false
    const rect = cropRect(entry, motionLocal, width, height)
    paintSoftRectMask(sctx, rect, cropFeatherPx(entry, motionLocal, width, height))
    if (entry.zoom === true && rect.w > 0 && rect.h > 0) {
      const zoom = exportEffectSurface(exportEffectZoom, depth, width, height)
      if (!zoom) return true
      zoom.sctx.save()
      zoom.sctx.globalAlpha = 1
      zoom.sctx.clearRect(0, 0, width, height)
      zoom.sctx.drawImage(canvas, rect.x, rect.y, rect.w, rect.h, 0, 0, width, height)
      zoom.sctx.restore()
      sctx.save()
      sctx.globalAlpha = 1
      sctx.clearRect(0, 0, width, height)
      sctx.drawImage(zoom.canvas, 0, 0)
      sctx.restore()
    }
    return true
  }
  if (entry.type === 'chromaKey') {
    const rgb = parseKeyColor(entry.key ?? '#00ff00')
    if (!rgb) return true
    try {
      const img = sctx.getImageData(0, 0, width, height)
      applyChromaKeyToRgba(img.data, {
        key: [rgb[0], rgb[1], rgb[2]],
        similarity: entry.similarity ?? 0,
        blend: entry.blend ?? 0,
        clipBlack: entry.clipBlack ?? 0,
        clipWhite: entry.clipWhite ?? 1,
        despill: entry.despill ?? 0,
      })
      sctx.putImageData(img, 0, 0)
    } catch {
      // Tainted canvas: leave the pixels (same posture as the preview).
    }
    return true
  }
  // (Motion blur never reaches here: the caller applies non-blur entries.)
  if (entry.type !== 'trackMatte') return true
  const mask = masks.get(entry.id)
  // Absent from the map means unresolvable (or no surface): skip the effect.
  if (!mask) return true
  sctx.save()
  sctx.globalCompositeOperation = 'destination-in'
  sctx.drawImage(mask, 0, 0)
  sctx.restore()
  return true
}

/**
 * Export content plus the non-blur stack at one motion time: core draw opaque
 * (UNTRANSFORMED contain-fit, so the stack evaluates before Motion) into the
 * base scratch, then each enabled non-blur entry in stored order. Null on
 * consumed crops.
 */
function renderExportStackImage(
  doc: Doc,
  draw: ClipDraw,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  frameTime: number,
  motionLocal: number,
  width: number,
  height: number,
  blends: Map<string, BlendSample>,
  depth: number,
  masks: Map<string, HTMLCanvasElement | null>,
): HTMLCanvasElement | null {
  const base = exportEffectSurface(exportEffectScratch, depth, width, height)
  if (!base) return null
  base.sctx.save()
  base.sctx.globalAlpha = 1
  base.sctx.clearRect(0, 0, width, height)
  paintExportCore(base.sctx, doc, draw, frames, width, height, blends, depth, 1, draw.filter, null)
  for (const entry of draw.effects) {
    if (entry.type === 'motionBlur') continue
    const kept = applyExportStackEntry(
      base.canvas,
      base.sctx,
      doc,
      draw,
      frames,
      blends,
      frameTime,
      motionLocal,
      width,
      height,
      depth,
      entry,
      masks,
    )
    if (!kept) {
      base.sctx.restore()
      return null
    }
  }
  base.sctx.restore()
  return base.canvas
}

/**
 * The full export effect image: blur entries apply in stored order over the
 * frozen decoded frame, each accumulating the previous level across its own
 * shutter window (same recursion as the preview; same sample times from the
 * shared blurSampleTimes).
 */
function renderExportEffectImage(
  doc: Doc,
  draw: ClipDraw,
  frameTime: number,
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
  width: number,
  height: number,
  blends: Map<string, BlendSample>,
  depth: number,
): HTMLCanvasElement | null {
  const frameLocal = frameTime - draw.clip.start
  const blurs = draw.effects.filter((e) => e.type === 'motionBlur')
  const nonBlur = draw.effects.filter((e) => e.type !== 'motionBlur')
  // Matte masks build once at frame time and are reused by every sub-sample.
  const masks = new Map<string, HTMLCanvasElement | null>()
  let matteSlot = 0
  for (const entry of draw.effects) {
    if (entry.type !== 'trackMatte') continue
    masks.set(
      entry.id,
      buildExportMatteSurface(
        doc,
        draw,
        frames,
        blends,
        entry,
        frameTime,
        width,
        height,
        depth,
        matteSlot++,
      ),
    )
  }
  const renderLevel = (level: number, tTimeline: number): HTMLCanvasElement | null => {
    if (level < 0) {
      return renderExportStackImage(
        doc,
        draw,
        frames,
        frameTime,
        tTimeline - draw.clip.start,
        width,
        height,
        blends,
        depth,
        masks,
      )
    }
    const shutter = effectKeyframeValue(blurs[level], 'shutter', frameLocal)
    const times = blurSampleTimes(tTimeline, shutter, doc.project.fps)
    // A single sample lands exactly at t, so the accumulator would copy the
    // level below through one blit: collapse to the unblurred path instead.
    // A static window collapses the same way: its samples are identical.
    if (
      times.length <= 1 ||
      areBlurSamplesIdentical(
        draw.clip,
        nonBlur,
        blurs,
        level,
        tTimeline,
        frameLocal,
        doc.project.fps,
      )
    )
      return renderLevel(level - 1, tTimeline)
    const acc = exportEffectAccumSurface(depth, level, width, height)
    if (!acc) return renderLevel(level - 1, tTimeline)
    // Exact uniform mean via additive accumulation (same as the preview):
    // every sample lands at 1/N under 'lighter', so premultiplied color AND
    // alpha sum into the mean, transparent samples included.
    const clear = exportEffectSurface(exportEffectClear, depth, width, height)
    if (!clear) return renderLevel(level - 1, tTimeline)
    clear.sctx.save()
    clear.sctx.globalAlpha = 1
    clear.sctx.clearRect(0, 0, width, height)
    clear.sctx.restore()
    acc.sctx.save()
    acc.sctx.globalAlpha = 1
    acc.sctx.clearRect(0, 0, width, height)
    acc.sctx.globalCompositeOperation = 'lighter'
    acc.sctx.globalAlpha = 1 / times.length
    for (const tau of times) {
      // Null samples (consumed crop mid-shutter) contribute transparent
      // black at full weight, diluting the mean honestly. Each sample blits
      // with its own Motion transform (stack before Motion).
      const img = renderLevel(level - 1, tau) ?? clear.canvas
      const sampleTransform = clipTransform(draw.clip, tau - draw.clip.start)
      blitTransformed(
        acc.sctx,
        img,
        width,
        height,
        sampleTransform,
        sampleTransform ? motionPivot(acc.sctx, draw.clip, sampleTransform, width, height) : null,
      )
    }
    acc.sctx.restore()
    return acc.canvas
  }
  return renderLevel(blurs.length - 1, frameTime)
}

/** The second decoded frame of a sub-frame-rate draw, with its blend weight. */
interface BlendSample {
  frame: VideoFrame | ImageBitmap | HTMLImageElement
  weight: number
}

/** Output format for the offline mix. Defaults keep the export calibration. */
export interface AudioMixOptions {
  sampleRate?: number
  numberOfChannels?: number
  /** Absolute timeline second the mix starts at (default 0). */
  start?: number
}

/** The browser-supported OfflineAudioContext sample-rate range. */
export const MIN_AUDIO_SAMPLE_RATE = 8_000
export const MAX_AUDIO_SAMPLE_RATE = 96_000

/**
 * Builds the OfflineAudioContext graph mirroring the preview mixer and renders
 * the full audio mix. Returns null when the timeline has no audible audio or
 * when a finite duration is zero or negative; a non-finite duration throws.
 * @internal exported for tests
 */
export async function renderAudioMix(
  doc: Doc,
  duration: number,
  options: AudioMixOptions = {},
): Promise<AudioBuffer | null> {
  if (!Number.isFinite(duration)) throw new Error('Audio mix duration is invalid')
  // A finite duration at or below zero means there is nothing to render. A
  // non-finite duration is invalid and must not be mistaken for an empty mix.
  if (duration <= 0) return null
  const start = options.start ?? 0
  if (!Number.isFinite(start) || start < 0 || start + duration > MAX_TIMELINE_SECONDS) {
    throw new Error('Audio mix range is outside the timeline')
  }
  const window = { start, end: start + duration }
  if (!hasAudibleMix(doc, window)) return null
  // The export cap is sample-based, so a 16 kHz request would otherwise allow
  // 90 minutes and allocate roughly 345 MB. The caption ceiling is explicit
  // and matches the existing 48 kHz export duration limit.
  if (duration > CAPTION_MAX_AUDIO_SECONDS) {
    throw new Error(`Audio is too long to mix (over ${CAPTION_MAX_AUDIO_SECONDS / 60} minutes)`)
  }
  const sampleRate = options.sampleRate ?? AUDIO_SAMPLE_RATE
  const numberOfChannels = options.numberOfChannels ?? 2
  if (
    typeof sampleRate !== 'number' ||
    !Number.isFinite(sampleRate) ||
    sampleRate < MIN_AUDIO_SAMPLE_RATE ||
    sampleRate > MAX_AUDIO_SAMPLE_RATE
  ) {
    throw new Error(
      `Audio sample rate must be ${MIN_AUDIO_SAMPLE_RATE} to ${MAX_AUDIO_SAMPLE_RATE} Hz`,
    )
  }
  if (numberOfChannels !== 1 && numberOfChannels !== 2) {
    throw new Error('Audio output must be mono or stereo')
  }

  const length = exportAudioSampleCount(duration, sampleRate)
  const offline = new OfflineAudioContext({
    numberOfChannels,
    length,
    sampleRate,
  })
  const master = offline.createGain()
  master.connect(offline.destination)
  // One decode per ASSET, shared by every clip that references it: a music bed
  // placed 20 times would otherwise decode the identical file 20 times inside
  // this render, multiplying both decode cost and peak memory by the placement
  // count. Negative results are cached too, so a broken file fails once.
  const audioBuffers = new Map<string, AudioBuffer | null>()

  // The early-out is a prediction. `scheduleTracks` is the truth: a decode can
  // fail, or every source can fall outside the export interval. In those cases
  // a rendered AudioBuffer would be pure silence, so the caller must get null.
  let scheduled = 0
  await scheduleTracks(
    offline,
    master,
    doc,
    doc.project.tracks,
    0,
    audioBuffers,
    window.end,
    window,
    () => {
      scheduled++
    },
  )
  return scheduled > 0 ? offline.startRendering() : null
}

/**
 * Writes a gain envelope into the ranged mix. A clip that began before the
 * window starts at the interpolated schedule value at 0; later events keep
 * their window-relative times, and pre-window events are skipped so Web Audio
 * never receives a negative instant.
 */
function scheduleWindowedParam(
  param: AudioParam,
  events: readonly GainEvent[],
  offset: number,
  window: { start: number; end: number },
  boundarySet: boolean,
  boundaryValue: number,
): void {
  if (boundarySet) param.setValueAtTime(boundaryValue, 0)
  for (const ev of events) {
    const t = ev.time + offset - window.start
    // A clip that starts exactly at the window owns its t=0 event; only a
    // pre-window clip hands t=0 to the boundary value.
    if (t < 0 || (boundarySet && t === 0)) continue
    if (ev.kind === 'ramp') param.linearRampToValueAtTime(ev.value, t)
    else param.setValueAtTime(ev.value, t)
  }
}

/**
 * Schedules one sequence's tracks into the offline graph, recursing through
 * compound clips (0.8.1). A compound's child sequence mixes into a container
 * gain node that carries the container's gain, mute and volume-keyframe curve
 * ONCE (the group's automation); `offset` is the absolute timeline time of the
 * sequence's local 0, so a nested clip's automation lands at the right instant.
 */
async function scheduleTracks(
  ctx: OfflineAudioContext,
  master: AudioNode,
  doc: Doc,
  tracks: readonly Track[],
  offset: number,
  audioBuffers: Map<string, AudioBuffer | null>,
  /** Absolute timeline end of the innermost container and the export. */
  limitEnd: number = Number.POSITIVE_INFINITY,
  /** Absolute timeline window this mix renders. */
  window: { start: number; end: number } = { start: 0, end: Number.POSITIVE_INFINITY },
  /** Counts each source actually started into the graph. */
  onScheduled?: () => void,
  /** Enclosing lanes, outermost to innermost. */
  ancestors: readonly Track[] = [],
): Promise<void> {
  // Solo + mute for THIS sequence (tracks.ts). The container gate uses the
  // parent's set; the recursive call computes the child's own set, so a
  // nested solo never inherits its parent's state.
  const audibleTracks = audibleTrackIds(tracks)
  const panAvailable = panAvailableFor(
    ctx,
    typeof AudioContext !== 'undefined' ? AudioContext : undefined,
  )
  const trackBuses = new Map<string, ReturnType<typeof buildTrackBus>>()
  const busFor = (track: Track): AudioNode => {
    if (track.kind !== 'audio') return master
    let bus = trackBuses.get(track.id)
    if (!bus) {
      bus = buildTrackBus(ctx, track, master, panAvailable)
      trackBuses.set(track.id, bus)
    }
    return bus.input
  }
  for (const track of tracks) {
    for (const clip of track.clips) {
      const path = [track, ...ancestors.slice().reverse()]
      if (isSilentTrackPath(path)) continue
      if (clip.sequenceId) {
        const sequence = findSequence(doc, clip.sequenceId)
        if (!sequence) continue
        const containerStart = offset + clip.start
        const containerEnd = Math.min(limitEnd, containerStart + clip.duration)
        const visibleStart = Math.max(containerStart, window.start)
        const visibleEnd = Math.min(containerEnd, window.end)
        if (visibleEnd <= visibleStart) continue
        const containerGain = ctx.createGain()
        const containerXfade = ctx.createGain()
        // The container's own mute, its owning track's mute, or a solo set
        // that excludes that track silences the whole nested mix.
        if (clip.muted || !audibleTracks.has(track.id)) {
          containerGain.gain.value = 0
        } else {
          const events = clipGainSchedule(clip)
          scheduleWindowedParam(
            containerGain.gain,
            events,
            offset,
            window,
            containerStart < window.start,
            scheduleValueAt(events, Math.max(0, window.start - offset)),
          )
        }
        // The container's own crossfade ramps its nested audio too, matching
        // the preview mixer (which multiplies the ancestor crossfade factor).
        const xfadeEvents = clipCrossfadeSchedule(clip, track)
        scheduleWindowedParam(
          containerXfade.gain,
          xfadeEvents,
          offset,
          window,
          containerStart < window.start,
          crossfadeFactor(track, clip, window.start - offset),
        )
        containerGain.connect(containerXfade)
        containerXfade.connect(busFor(track))
        await scheduleTracks(
          ctx,
          containerGain,
          doc,
          sequence.tracks,
          containerStart,
          audioBuffers,
          containerEnd,
          window,
          onScheduled,
          [...ancestors, track],
        )
        continue
      }

      const scheduled = scheduledAudioSource(doc, track, clip, audibleTracks)
      if (!scheduled) continue
      // Clip the child to both its enclosing container and the export window.
      const startAt = offset + clip.start
      const endAt = Math.min(startAt + clip.duration, limitEnd)
      const visStart = Math.max(startAt, window.start)
      const visEnd = Math.min(endAt, window.end)
      if (visEnd <= visStart) continue

      let buffer = audioBuffers.get(scheduled.assetId)
      if (buffer === undefined) {
        buffer = await decodeAudio(scheduled.file, ctx)
        audioBuffers.set(scheduled.assetId, buffer)
      }
      if (!buffer) continue

      // The curve (any shape) overrides the static rate; a flat curve's rate
      // is a constant the buffer source resamples exactly like a speed.
      const constantRate = constantTimeScaleRate(clip) ?? clip.speed ?? 1
      const timelineSkip = visStart - startAt
      // The offset is clamped to the DECODED buffer here: hydration clamps a
      // known asset duration, but a missing asset (or a hostile hand-built
      // doc) can still carry an offset past the real end, and `source.start`
      // is not a trust boundary. A window that starts past the decoded buffer
      // has no audio to contribute: skip it before allocating the source so
      // the mix early-out can still report "no audible audio" instead of
      // scheduling a clamped sliver at the buffer tail.
      const sourceOffset = clip.inPoint + timelineSkip * constantRate
      if (sourceOffset >= buffer.duration - SOURCE_END_MARGIN) continue

      const source = ctx.createBufferSource()
      source.buffer = buffer

      const gain = ctx.createGain()
      // Crossfade ramps live on their own node: the preview mixer multiplies
      // them into the clip gain, and two gain nodes multiply the same way.
      const xfade = ctx.createGain()

      // Volume automation: one pure schedule (plan side) applied here, shifted
      // into the sequence's absolute timeline by `offset`.
      const gainEvents = clipGainSchedule(clip)
      scheduleWindowedParam(
        gain.gain,
        gainEvents,
        offset,
        window,
        startAt < window.start,
        scheduleValueAt(gainEvents, Math.max(0, window.start - offset)),
      )
      const xfadeEvents = clipCrossfadeSchedule(clip, track)
      scheduleWindowedParam(
        xfade.gain,
        xfadeEvents,
        offset,
        window,
        startAt < window.start,
        crossfadeFactor(track, clip, window.start - offset),
      )

      // EQ, denoise, clip panner, compressor: the same builder the preview
      // uses. Track gain and pan live on the shared track bus, after the clip
      // sum, so a track pans the whole mix rather than every clip separately.
      const shaping = buildAudioChain(ctx, source, clip, panAvailable)
      shaping.head.connect(gain)
      gain.connect(xfade)
      xfade.connect(busFor(track))

      const sourceSpan = (visEnd - visStart) * constantRate
      source.start(visStart - window.start, Math.max(0, sourceOffset), sourceSpan)
      if (constantRate !== 1) source.playbackRate.value = constantRate
      onScheduled?.()
    }
  }
}

/**
 * The decodable source a clip contributes to the mix, or null when the loop
 * would skip it: no file to decode, the shared audibility rule says silent, a
 * mute on the clip or its track, a reversed clip, or the derived rate rule
 * (a real ramp on the clip itself or a rate-disagreeing A/V pair; see
 * linkGroupChangesRate). ONE gate for the scheduling loop and the early-out:
 * when they disagree, a clip the early-out counts but the loop skips renders
 * a silent audio track instead of no track at all.
 */
function scheduledAudioSource(
  doc: Doc,
  track: Track,
  clip: Clip,
  audibleTracks: Set<string>,
): { assetId: string; file: File } | null {
  const asset = findMedia(doc, clip.mediaId)
  if (!asset?.file) return null
  if (!clipRendersAudio(doc, clip)) return null
  if (clip.muted || !audibleTracks.has(track.id) || clip.reverse || linkGroupChangesRate(doc, clip))
    return null
  return { assetId: asset.id, file: asset.file }
}

/**
 * True when any clip will be scheduled into the mix. The same
 * `scheduledAudioSource` gate the per-clip loop uses, so the early-out and
 * the loop cannot disagree: a doc whose only clips are skipped (muted,
 * soloed out, reversed or rate-dropped) returns null and gets no audio track
 * at all instead of a silent one. A solo video's embedded audio still makes
 * the doc audible, unlike the old asset-kind scan.
 */
export function hasAudibleMix(
  doc: Doc,
  range: { start: number; end: number } = { start: 0, end: Number.POSITIVE_INFINITY },
): boolean {
  const scan = (
    tracks: readonly Track[],
    offset: number,
    limitEnd: number,
    ancestors: readonly Track[] = [],
  ): boolean => {
    const audibleTracks = audibleTrackIds(tracks)
    return tracks.some((track) => {
      const path = [track, ...ancestors.slice().reverse()]
      if (isSilentTrackPath(path)) return false
      return track.clips.some((clip) => {
        const startAt = offset + clip.start
        const endAt = Math.min(startAt + clip.duration, limitEnd)
        if (Math.min(endAt, range.end) <= Math.max(startAt, range.start)) return false
        if (clip.sequenceId) {
          // A soloed-out or muted container silences everything inside it,
          // exactly as scheduleTracks' container gate does.
          if (clip.muted || !audibleTracks.has(track.id)) return false
          const sequence = findSequence(doc, clip.sequenceId)
          return sequence ? scan(sequence.tracks, startAt, endAt, [...ancestors, track]) : false
        }
        return scheduledAudioSource(doc, track, clip, audibleTracks) !== null
      })
    })
  }
  return scan(doc.project.tracks, 0, Number.POSITIVE_INFINITY)
}

/** Decodes an audio file into an AudioBuffer via the offline context. */
async function decodeAudio(file: File, ctx: BaseAudioContext): Promise<AudioBuffer | null> {
  try {
    const data = await file.arrayBuffer()
    return await ctx.decodeAudioData(data)
  } catch {
    return null
  }
}

/**
 * The muxer target for an export: an in-memory BufferTarget by default, or a
 * chunked StreamTarget over the caller's file sink. Node-constructible so the
 * streamed target shape is testable.
 *
 * The wrapper's `close()` deliberately does NOT touch the file: mediabunny
 * closes unfinalized targets in `Output.finalize()`'s `finally` even when
 * finalization threw, so a wrapper that committed on close would commit a
 * partial file on failure. The caller commits the file only after finalize
 * resolves.
 */
/** The muxer format for a container. MP4/M4A can fast-start in memory. */
function outputFormatFor(container: ExportContainer, streamed: boolean) {
  switch (container) {
    case 'mov':
      return new MovOutputFormat()
    case 'mkv':
      return new MkvOutputFormat()
    case 'wav':
      return new WavOutputFormat()
    case 'mp3':
      return new Mp3OutputFormat()
    case 'm4a':
    case 'mp4':
      return new Mp4OutputFormat(streamed ? undefined : { fastStart: 'in-memory' })
  }
}

export function createExportOutput(
  fileStream?: ExportFileSink,
  container: ExportContainer = 'mp4',
): {
  output: Output
  target: BufferTarget | StreamTarget
  streamed: boolean
} {
  if (!fileStream) {
    const target = new BufferTarget()
    return {
      output: new Output({ format: outputFormatFor(container, false), target }),
      target,
      streamed: false,
    }
  }
  const writable = new WritableStream<StreamTargetChunk>({
    write: (chunk) => fileStream.write(chunk),
  })
  const target = new StreamTarget(writable, { chunked: true })
  return {
    output: new Output({ format: outputFormatFor(container, true), target }),
    target,
    streamed: true,
  }
}

/** Aborts a file sink, ignoring one that is already closed. */
async function safeAbort(sink: ExportFileSink | undefined): Promise<void> {
  if (!sink) return
  try {
    await sink.abort()
  } catch {
    // already closed or aborted
  }
}

/** The result of a finalized output, shared by the video and audio-only paths. */
async function finishExport(
  target: BufferTarget | StreamTarget,
  streamed: boolean,
  opts: ExportOptions,
  spec: ExportContainerSpec,
  bytes: number,
  duration: number,
  handle: ExportHandle,
): Promise<ExportResult> {
  const sink = streamed ? opts.fileStream : undefined
  if (sink) {
    // The caller's last check ran before this call; `close()` is the commit.
    // Recheck at the boundary so a cancellation that landed in between aborts
    // the sink instead of committing a file the user no longer wants.
    if (handle.cancelled) throw new Error('Export cancelled')
    await sink.close()
    return {
      kind: 'file',
      fileName: opts.fileName ?? `export${spec.extension}`,
      bytes,
      mimeType: spec.mimeType,
      duration,
    }
  }
  const buffer = (target as BufferTarget).buffer
  if (!buffer) throw new Error('Export produced no data')
  return {
    kind: 'blob',
    blob: new Blob([buffer], { type: spec.mimeType }),
    mimeType: spec.mimeType,
    duration,
  }
}

/**
 * Sample ranges for bounded audio submission. One second by default, so the
 * muxer holds a small audio queue while the video loop runs.
 * @internal exported for tests
 */
export function audioChunkRanges(
  length: number,
  sampleRate: number,
  chunkSeconds = AUDIO_CHUNK_SECONDS,
): { start: number; end: number }[] {
  const frames = Math.max(0, Math.floor(length))
  const chunkFrames = Math.max(1, Math.floor(sampleRate * chunkSeconds))
  const ranges: { start: number; end: number }[] = []
  for (let start = 0; start < frames; start += chunkFrames) {
    ranges.push({ start, end: Math.min(frames, start + chunkFrames) })
  }
  return ranges
}

/** A copy of one channel-aligned slice of the rendered mix. */
function sliceAudioChunk(buffer: AudioBuffer, start: number, end: number): AudioBuffer {
  const chunk = new AudioBuffer({
    length: end - start,
    numberOfChannels: buffer.numberOfChannels,
    sampleRate: buffer.sampleRate,
  })
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    chunk.getChannelData(channel).set(buffer.getChannelData(channel).subarray(start, end))
  }
  return chunk
}

/** Renders the whole timeline to the chosen container. Throws on unsupported browsers. */
export async function exportTimeline(
  doc: Doc,
  opts: ExportOptions = {},
  handle: ExportHandle = { cancelled: false },
): Promise<ExportResult> {
  const container = opts.container ?? 'mp4'
  const spec = containerSpec(container)
  // Create the output (and any streamed sink) FIRST: every failure below,
  // including the preflight, must be able to abort a sink the caller opened.
  const { output, target, streamed } = createExportOutput(opts.fileStream, container)
  // The final file size, from the target's write ranges (the largest end offset).
  let bytes = 0
  if (streamed) {
    target.on('write', ({ end }) => {
      bytes = Math.max(bytes, end)
    })
  }

  const frames = new Map<string, VideoFrame | ImageBitmap | HTMLImageElement>()
  // The second decoded frame of a blended draw, keyed by clip id like `frames`
  // (which the blend never extends: a blended clip keeps its primary sample).
  const blends = new Map<string, BlendSample>()
  // Every mediabunny Input the export opens, retained from construction so the
  // finally below can release it even when a track probe rejects mid-loop.
  const inputs: Input[] = []
  // Set once `finalize()` resolves: a finalized output must not be cancelled
  // (cancel on it is a harmless no-op, but the flag keeps the intent exact).
  let finalized = false

  try {
    const range = sequenceRangeFor(doc)
    const duration = range.end - range.start
    if (!(docDuration(doc) > 0)) throw new Error('Timeline is empty, nothing to export')
    const rangeError = sequenceRangeError(doc)
    if (rangeError) throw new Error(rangeError)

    if (spec.audioOnly) {
      // Audio-only export never opens a video encoder. It still needs an
      // audible mix and a real audio encoder, so a silent timeline refuses
      // instead of writing an empty container. WAV uses PCM, so it needs no
      // AudioEncoder at all.
      const missingAudio = offlineAudibleMedia(doc, range)
      if (missingAudio.length > 0) {
        throw new Error(
          `Audio media is offline: ${missingAudio.join(', ')}. Relink the missing files before exporting.`,
        )
      }
      if (container !== 'wav' && !audioCodecSupported()) {
        throw new Error('This browser cannot encode audio for export')
      }
      if (handle.cancelled) throw new Error('Export cancelled')
      const audioBuffer = await renderAudioMix(doc, duration, { start: range.start })
      if (handle.cancelled) throw new Error('Export cancelled')
      if (!audioBuffer) throw new Error('Timeline has no audible audio to export')
      const audioSource = await createAudioSource(container)
      if (handle.cancelled) {
        // An unconnected source has no track yet, so mediabunny's close() is
        // invalid here. Dropping the unstarted source is the cleanup.
        throw new Error('Export cancelled')
      }
      output.addAudioTrack(audioSource)
      await output.start()
      if (handle.cancelled) throw new Error('Export cancelled')
      opts.onProgress?.(duration / 2, duration)
      if (handle.cancelled) throw new Error('Export cancelled')
      await audioSource.add(audioBuffer)
      audioSource.close()
      if (handle.cancelled) throw new Error('Export cancelled')
      opts.onProgress?.(duration, duration)
      await output.finalize()
      finalized = true
      if (handle.cancelled) throw new Error('Export cancelled')
      return await finishExport(target, streamed, opts, spec, bytes, duration, handle)
    }

    if (!webCodecsSupported()) {
      throw new Error(
        'This browser does not support WebCodecs export (use a current Chromium, Edge, Firefox 130+, or Safari 26+)',
      )
    }

    // Export waits for the project's custom fonts before the first frame. A
    // missing font is reported, never silently swapped mid-render.
    for (const warning of await ensureProjectFontsReady(doc)) opts.onWarning?.(warning)
    if (handle.cancelled) throw new Error('Export cancelled')

    const { width, height, fps } = doc.project
    const outputSize = resolveOutputSize(opts.width, opts.height, { width, height })
    if (!outputSize) {
      throw new Error(
        `Output size must be ${EXPORT_MIN_DIMENSION} to ${EXPORT_MAX_DIMENSION} pixels per side`,
      )
    }
    const bitrate =
      resolveVideoBitrate(opts.videoBitrate) ?? EXPORT_VIDEO_BITRATES[opts.quality ?? 'medium']

    // Offscreen export canvas at project size: the frame plan, effects,
    // transitions and text geometry never see the delivery size.
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable')

    // Every delivery frame goes through an opaque black matte, even when the
    // delivery size equals the project: an adjustment can leave transparency,
    // and the encoder must never receive an alpha canvas.
    const videoCanvas = document.createElement('canvas')
    videoCanvas.width = outputSize.width
    videoCanvas.height = outputSize.height
    const outputCtx = videoCanvas.getContext('2d')
    if (!outputCtx) throw new Error('Canvas 2D context unavailable')
    exportAdjustmentPool = null

    const totalFrames = exportFrameCount(duration, fps)

    const videoSource = new CanvasSource(videoCanvas, {
      codec: 'avc',
      quality: new Quality({ bitrate }),
    })
    output.addVideoTrack(videoSource, { frameRate: fps })

    // Decode contexts per video asset (frame-accurate reads).
    const decode = await createDecodeContext(doc, inputs)
    if (handle.cancelled) throw new Error('Export cancelled')

    // Audio mix first (fast, offline). Every track must exist before the output
    // is started, Mediabunny rejects `addTrack` afterwards, so the audio
    // source is created and attached here, then fed in slices during the video
    // loop. Matroska's muxer only interleaves while both tracks have queued
    // chunks; submitting the whole mix after every video packet would queue
    // the video until the end and defeat the streamed target's memory bound.
    const audioBuffer = await renderAudioMix(doc, duration, { start: range.start })
    if (handle.cancelled) throw new Error('Export cancelled')
    const audioSource = audioBuffer ? await createAudioSource(container) : null
    if (handle.cancelled) {
      // An unconnected source has no track yet, so mediabunny's close() is
      // invalid here. Dropping the unstarted source is the cleanup.
      throw new Error('Export cancelled')
    }
    if (audioSource) output.addAudioTrack(audioSource)
    const audioChunks = audioBuffer
      ? audioChunkRanges(audioBuffer.length, audioBuffer.sampleRate)
      : []
    let nextAudioChunk = 0

    await output.start()
    if (handle.cancelled) throw new Error('Export cancelled')

    // Image elements once (they never decode per-frame). Await the decode before
    // the loop: a still-decoding image would leave the first frames blank. A
    // failed decode only drops that image, it never aborts the export.
    const imageCache = new Map<string, HTMLImageElement>()
    const pendingImages: Promise<void>[] = []
    for (const asset of doc.media) {
      if (asset.kind !== 'image' || !asset.url) continue
      const img = new Image()
      img.src = asset.url
      imageCache.set(asset.id, img)
      // A failed decode drops the entry: the cache only ever holds drawable
      // images, so the export does not have to defend against broken ones.
      pendingImages.push(preloadImage(img, () => imageCache.delete(asset.id)))
    }
    await Promise.all(pendingImages)
    if (handle.cancelled) throw new Error('Export cancelled')

    for (let i = 0; i < totalFrames; i++) {
      if (handle.cancelled) throw new Error('Export cancelled')
      const elapsed = i / fps
      const t = range.start + elapsed
      const plan = planVideoFrame(doc, t)

      // Resolve every needed source frame for this timeline frame. Release the
      // previous frame's decoded surfaces first: they hold memory until closed.
      closeDecodedFrames(frames)
      frames.clear()
      for (const blend of blends.values()) closeDecodedFrame(blend.frame)
      blends.clear()
      // Matte sources decode too: a hidden matte track has no main-plan draws
      // (visibility skips it), but the mask still renders. Visible sources are
      // already in the plan; dedupe by clip id so each frame decodes once.
      const seenIds = new Set(flattenDraws(plan).map((d) => d.clip.id))
      const matteDraws: ClipDraw[] = []
      collectMatteDraws(doc, plan.draws, t, seenIds, matteDraws)
      for (const draw of [...flattenDraws(plan), ...matteDraws]) {
        const asset = draw.asset
        if (!asset) continue
        if (asset.kind === 'image') {
          const img = imageCache.get(asset.id)
          if (img?.complete) frames.set(draw.clip.id, img)
          continue
        }
        if (asset.kind !== 'video') continue
        const sink = decode.sinks.get(asset.id)
        if (!sink) continue
        // Reversed reads go backwards in source time, the whole point of
        // frame-accurate decode: the plan already mirrors the source position
        // (`sourceTimeAt`), and the query snaps to the frame boundary so each
        // rendered frame reads a distinct decoded sample.
        // A time-remap ramp can consume more source than the asset holds. The
        // excess freezes on the last frame (clamped here, exactly like the
        // preview transport clamps before an element seek) instead of asking
        // the decoder for a frame past the end.
        const sourceTime = clampSourceTime(draw.sourceTime, asset)
        const sample = await sink.getSample(
          draw.clip.reverse ? nextLowerFrame(sourceTime, fps) : sourceTime,
        )
        if (sample) {
          const primaryTimestamp = sample.timestamp
          // Close the decoded sample on BOTH outcomes: a rejected bitmap
          // conversion has no frame map entry to drain in the finally.
          const bitmap = await createImageBitmap(
            sample.toCanvasImageSource() as CanvasImageSource,
          ).finally(() => sample.close())
          frames.set(draw.clip.id, bitmap)
          if (draw.blendTime !== undefined) {
            // One extra sample per blended frame, and only when the decoder
            // actually advanced: a pair that snaps to the same frame has no
            // weight to give, so it is closed again and nothing is stored.
            const blendTime = clampSourceTime(draw.blendTime, asset)
            const second = await sink.getSample(
              draw.clip.reverse ? nextLowerFrame(blendTime, fps) : blendTime,
            )
            if (second) {
              try {
                const weight = blendWeight(sourceTime, primaryTimestamp, second.timestamp)
                if (weight > 0 && weight < 1) {
                  const blendBitmap = await createImageBitmap(
                    second.toCanvasImageSource() as CanvasImageSource,
                  )
                  blends.set(draw.clip.id, { frame: blendBitmap, weight })
                }
              } finally {
                second.close()
              }
            }
          }
        }
      }

      if (audioSource && audioBuffer) {
        // Keep the audio queue about one chunk ahead of the video. Mixing the
        // whole timeline into one `add()` here would leave every video packet
        // queued in the MKV muxer until the final audio submission.
        while (
          nextAudioChunk < audioChunks.length &&
          audioChunks[nextAudioChunk].start / audioBuffer.sampleRate <= elapsed + 1 / fps
        ) {
          const range = audioChunks[nextAudioChunk]
          await audioSource.add(sliceAudioChunk(audioBuffer, range.start, range.end))
          nextAudioChunk++
        }
      }

      compositeFrame(ctx, doc, plan, frames, width, height, blends)
      // Black bars are written explicitly; the fit never crops or stretches.
      outputCtx.save()
      outputCtx.globalAlpha = 1
      outputCtx.filter = 'none'
      outputCtx.fillStyle = '#000000'
      outputCtx.fillRect(0, 0, outputSize.width, outputSize.height)
      const rect = containRect(width, height, outputSize.width, outputSize.height)
      outputCtx.drawImage(canvas, rect.x, rect.y, rect.width, rect.height)
      outputCtx.restore()
      await videoSource.add(elapsed, 1 / fps)
      opts.onProgress?.(elapsed + 1 / fps, duration)
    }
    if (audioSource && audioBuffer) {
      while (nextAudioChunk < audioChunks.length) {
        const range = audioChunks[nextAudioChunk]
        await audioSource.add(sliceAudioChunk(audioBuffer, range.start, range.end))
        nextAudioChunk++
      }
      audioSource.close()
    }

    // A cancel during the last frame's submission must not spend the finalize
    // await on a file that is already unwanted.
    if (handle.cancelled) throw new Error('Export cancelled')
    await output.finalize()
    finalized = true

    if (handle.cancelled) throw new Error('Export cancelled')

    return await finishExport(target, streamed, opts, spec, bytes, duration, handle)
  } catch (error) {
    // Any failure discards the destination: a streamed file is aborted, never
    // committed (the wrapper's close() is a no-op, so nothing partial lands).
    if (streamed) await safeAbort(opts.fileStream)
    throw error
  } finally {
    exportAdjustmentPool = null
    for (const input of inputs) {
      try {
        input.dispose()
      } catch {
        // An Input already released by a failed probe is harmless.
      }
    }
    closeDecodedFrames(frames)
    for (const blend of blends.values()) closeDecodedFrame(blend.frame)
    blends.clear()
    // A cancel, an encoder error, or any throw leaves the Output holding a
    // live VideoEncoder; `Output.cancel()` is what force-closes the track
    // sources and releases it (mediabunny reaches `_flushOrWaitForOngoingClose`
    // only through cancel or finalize). Without this, one abandoned export
    // per attempt pins a hardware encoder until the tab dies.
    if (!finalized) {
      try {
        await output.cancel()
      } catch {
        // already cancelled or closed
      }
    }
  }
}

/**
 * Which audio codec the MP4 track uses: AAC when this browser can encode it,
 * Opus otherwise. WebCodecs has no AAC encoder on desktop Linux and none at
 * all in Firefox, so the fallback is what keeps export working there; Opus is
 * a valid MP4 audio codec and plays in every browser that can encode it.
 * @internal exported for tests
 */
export async function pickAudioCodec(
  canEncodeAac: () => Promise<boolean>,
): Promise<'aac' | 'opus'> {
  return (await canEncodeAac()) ? 'aac' : 'opus'
}

/**
 * Opens the audio track's source for a container. Video containers use AAC
 * when available and Opus otherwise; WAV is PCM, while MP3 and M4A need the
 * browser's matching encoder. The dialog disables those options when a probe
 * fails; the throws here are the export-path backstop.
 */
async function createAudioSource(container: ExportContainer): Promise<AudioBufferSource> {
  if (container === 'wav') {
    return new AudioBufferSource({ codec: 'pcm-s16' })
  }
  if (container === 'mp3') {
    if (!(await canEncodeAudio('mp3'))) {
      throw new Error('This browser cannot encode MP3 audio')
    }
    return new AudioBufferSource({
      codec: 'mp3',
      quality: new Quality({ bitrate: EXPORT_AUDIO_BITRATE }),
    })
  }
  if (container === 'm4a') {
    if (!(await canEncodeAudio('aac'))) {
      throw new Error('M4A export needs an AAC encoder, which this browser does not have')
    }
    return new AudioBufferSource({
      codec: 'aac',
      quality: new Quality({ bitrate: EXPORT_AUDIO_BITRATE }),
    })
  }
  return new AudioBufferSource({
    codec: await pickAudioCodec(() => canEncodeAudio('aac')),
    quality: new Quality({ bitrate: EXPORT_AUDIO_BITRATE }),
  })
}

/** The MP4 sample right at or before `sourceTime`, for reversed reads. */
function nextLowerFrame(sourceTime: number, fps: number): number {
  return Math.floor(sourceTime * fps) / fps
}

/**
 * Resolves once an image is decodable, calling `onFailure` when it is not. The
 * decode path is preferred; environments without `decode()` fall back to the
 * load/error events. Either way the promise always resolves, so one broken
 * image never aborts the export.
 * @internal exported for tests
 */
export function preloadImage(img: HTMLImageElement, onFailure: () => void): Promise<void> {
  if (typeof img.decode === 'function') {
    return img.decode().catch(() => {
      onFailure()
    })
  }
  return new Promise<void>((resolve) => {
    img.addEventListener('load', () => resolve(), { once: true })
    img.addEventListener(
      'error',
      () => {
        onFailure()
        resolve()
      },
      { once: true },
    )
  })
}

/**
 * Closes the decoded surfaces (VideoFrame / ImageBitmap) held by a frame map.
 * Image elements and environments without those types are left alone, and an
 * already-closed surface is not an error.
 * @internal exported for tests
 */
export function closeDecodedFrames(
  frames: Map<string, VideoFrame | ImageBitmap | HTMLImageElement>,
): void {
  for (const frame of frames.values()) closeDecodedFrame(frame)
}

/**
 * Closes one decoded surface (a no-op for an image element, and for an already
 * closed surface). Frame blending holds a SECOND surface per blended clip, so
 * the single-surface form is what the blend map can reuse.
 * @internal exported for tests
 */
export function closeDecodedFrame(frame: VideoFrame | ImageBitmap | HTMLImageElement): void {
  const closable = frame as { close?: () => void }
  if (typeof closable.close !== 'function') return
  try {
    closable.close()
  } catch {
    // already closed
  }
}

/** Triggers a browser download for an exported blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
