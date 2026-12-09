import { EQ_DB_MAX, EQ_DB_MIN, EQ_HIGH_HZ, EQ_LOW_HZ, EQ_MID_HZ } from '../constants'
import { supportsStereoPanner, trackEq, trackGain, trackPan } from '../audio-mixer'
import { clamp } from '../time'
import type { Clip, Track } from '../types'
import { denoiseFilters } from './denoise'

/**
 * The shared per-clip audio shaping chain (0.20.0): EQ, denoise, panner,
 * compressor. Both engines build through this one function, so preview and
 * export cannot drift apart:
 *
 *   source -> EQ (3 biquads)? -> denoise (3 biquads)? -> panner? -> compressor?
 *
 * The panner ALWAYS exists when the context supports it, including pan 0, and
 * it sits BEFORE the compressor. Chrome's `DynamicsCompressorNode` outputs two
 * channels from a mono input, so a panner after the compressor would see
 * stereo at pan 0 and apply identity instead of the equal-power split. Putting
 * the panner first preserves the mono center split; the compressor then sees
 * the panned signal, which can change gain reduction (documented in the
 * release notes and the behavior matrix).
 *
 * The caller owns the returned nodes and connects `head` to its gain node.
 * `nodes` is the release list for chain teardown.
 */
export interface AudioChain {
  head: AudioNode
  nodes: AudioNode[]
}

/**
 * `clamp` propagates NaN, and Web Audio would accept it as a parameter value.
 * A missing or NaN input has no meaningful side, so use the neutral value
 * (pan center, 0 dB); infinities still clamp to the finite edge.
 */
function clampAudioValue(value: number, min: number, max: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return clamp(value, min, max)
}

/**
 * Preview and export must agree about panning. When both context constructors
 * are present, both must expose `createStereoPanner`; if the counterpart is
 * absent (a test or an unsupported environment), the supplied context decides.
 */
export function panAvailableFor(
  ctx: { prototype?: object; createStereoPanner?: unknown },
  counterpart: { prototype?: object; createStereoPanner?: unknown } | undefined,
): boolean {
  return supportsStereoPanner(ctx) && (!counterpart || supportsStereoPanner(counterpart))
}

/** The three-band EQ, always in low -> mid -> high order (unconnected tail). */
function buildEq(
  ctx: BaseAudioContext,
  eq: { low: number; mid: number; high: number },
): BiquadFilterNode[] {
  const low = ctx.createBiquadFilter()
  low.type = 'lowshelf'
  low.frequency.value = EQ_LOW_HZ
  low.gain.value = clampAudioValue(eq.low, EQ_DB_MIN, EQ_DB_MAX)
  const mid = ctx.createBiquadFilter()
  mid.type = 'peaking'
  mid.frequency.value = EQ_MID_HZ
  mid.Q.value = 1
  mid.gain.value = clampAudioValue(eq.mid, EQ_DB_MIN, EQ_DB_MAX)
  const high = ctx.createBiquadFilter()
  high.type = 'highshelf'
  high.frequency.value = EQ_HIGH_HZ
  high.gain.value = clampAudioValue(eq.high, EQ_DB_MIN, EQ_DB_MAX)
  // Unconnected tail, like `denoiseFilters`: the caller owns the routing.
  return [low, mid, high]
}

/** The fixed compressor shared by the clip chain and the track bus. */
function buildCompressor(ctx: BaseAudioContext): DynamicsCompressorNode {
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -24
  comp.knee.value = 12
  comp.ratio.value = 4
  comp.attack.value = 0.005
  comp.release.value = 0.18
  return comp
}

/** Connects `head -> nodes[0] -> ...` and returns the new tail. */
function connectSeries(head: AudioNode, nodes: readonly AudioNode[]): AudioNode {
  let tail = head
  for (const node of nodes) {
    tail.connect(node)
    tail = node
  }
  return tail
}

export function buildAudioChain(
  ctx: BaseAudioContext,
  source: AudioNode,
  clip: Clip,
  panAvailable = supportsStereoPanner(ctx),
): AudioChain {
  const nodes: AudioNode[] = []
  let head = source

  // Three-band EQ (low shelf / mid peak / high shelf) when configured.
  if (clip.eq) {
    const eq = buildEq(ctx, clip.eq)
    head = connectSeries(head, eq)
    nodes.push(...eq)
  }

  if (clip.denoise) {
    const filters = denoiseFilters(ctx)
    head = connectSeries(head, filters)
    nodes.push(...filters)
  }

  // Always create the panner when the context supports it: pan 0 is the
  // equal-power center split for mono sources, not a no-op. A context without
  // `createStereoPanner` intentionally omits the panner, so preview and export
  // use the chain they can build.
  if (panAvailable && 'createStereoPanner' in ctx) {
    const panner = ctx.createStereoPanner()
    panner.pan.value = clampAudioValue(clip.pan ?? 0, -1, 1)
    head.connect(panner)
    head = panner
    nodes.push(panner)
  }

  if (clip.compressor) {
    const comp = buildCompressor(ctx)
    head.connect(comp)
    head = comp
    nodes.push(comp)
  }

  return { head, nodes }
}

/**
 * One per-track submix (0.35.0, effects in 0.37.0): every clip on the lane
 * connects to `input`, then gain, EQ, denoise, pan, compression, and output
 * gain apply once to the summed lane:
 *
 *   input -> EQ -> denoise? -> panner? -> compressor? -> output -> destination
 *
 * `input`, the three `eqNodes`, `panner`, and `output` are STABLE for the
 * chain's lifetime. A topology change rebuilds only the internal effect nodes
 * and their connections, so live clip chains, child buses, and meters stay
 * connected. `head` is an alias for `output`; meters attach to `output`.
 */
export interface TrackBusChain {
  input: GainNode
  output: GainNode
  panner: StereoPannerNode | null
  /** Stable three-band EQ; a neutral EQ is 0 dB, never a missing node. */
  eqNodes: BiquadFilterNode[]
  /** Current non-stable effect nodes (denoise filters, compressor). */
  effectNodes: AudioNode[]
  /** Release list: every node the chain owns. */
  nodes: AudioNode[]
  /** Switch presence only: denoise, compressor, panner availability. */
  topology: string
  pannerAvailable: boolean
  /** The fixed destination, kept so a rebuild never disconnects `output`. */
  destination: AudioNode
  /** The chain tail, kept as an alias for `output` (meter readers). */
  head: AudioNode
}

function topologyOf(track: Track, pannerAvailable: boolean): string {
  return `${track.denoise === true ? 1 : 0}${track.compressor === true ? 1 : 0}${pannerAvailable ? 1 : 0}`
}

/**
 * Rebuilds the internal topology around the stable nodes. `output` keeps its
 * destination connection; only edges between `input`, EQ, effects, panner, and
 * `output` are replaced.
 */
function rebuildTrackBus(ctx: BaseAudioContext, chain: TrackBusChain, track: Track): void {
  // Sever every internal edge. `output` is deliberately not disconnected, so
  // the destination connection survives the rebuild. A test double may expose
  // connect() without disconnect(); the real Web Audio nodes always have it.
  const sever = (node: AudioNode) => {
    if (typeof node.disconnect === 'function') node.disconnect()
  }
  sever(chain.input)
  for (const node of chain.eqNodes) sever(node)
  if (chain.panner) sever(chain.panner)
  for (const node of chain.effectNodes) sever(node)

  const effectNodes: AudioNode[] = []
  let tail: AudioNode = connectSeries(chain.input, chain.eqNodes)
  if (track.denoise === true) {
    const filters = denoiseFilters(ctx)
    tail = connectSeries(tail, filters)
    effectNodes.push(...filters)
  }
  if (chain.panner) {
    tail.connect(chain.panner)
    tail = chain.panner
  }
  if (track.compressor === true) {
    const comp = buildCompressor(ctx)
    tail.connect(comp)
    tail = comp
    effectNodes.push(comp)
  }
  tail.connect(chain.output)

  chain.effectNodes = effectNodes
  chain.topology = topologyOf(track, chain.pannerAvailable)
  chain.nodes = [
    chain.input,
    ...chain.eqNodes,
    ...effectNodes,
    ...(chain.panner ? [chain.panner] : []),
    chain.output,
  ]
}

/**
 * Builds the track bus a real mixer needs: every clip on the lane connects to
 * `input`, so panning happens after the sum, not per clip. The full effect
 * topology is installed here, so the export path (which builds each bus once)
 * gets track effects without ever calling `applyTrackBus`.
 */
export function buildTrackBus(
  ctx: BaseAudioContext,
  track: Track,
  destination: AudioNode,
  panAvailable = supportsStereoPanner(ctx),
): TrackBusChain {
  const input = ctx.createGain()
  input.gain.value = clampAudioValue(trackGain(track), 0, 2)
  // Real contexts always expose createBiquadFilter; a minimal test double may
  // not. Skipping the EQ there is the same capability gate as the panner.
  const eqAvailable = typeof ctx.createBiquadFilter === 'function'
  const eqNodes = eqAvailable ? buildEq(ctx, trackEq(track)) : []
  const output = ctx.createGain()
  output.gain.value = 1
  const pannerAvailable = panAvailable && 'createStereoPanner' in ctx
  const panner = pannerAvailable ? ctx.createStereoPanner() : null
  if (panner) panner.pan.value = clampAudioValue(trackPan(track), -1, 1)
  output.connect(destination)

  const chain: TrackBusChain = {
    input,
    output,
    panner,
    eqNodes,
    effectNodes: [],
    nodes: [input, ...eqNodes, ...(panner ? [panner] : []), output],
    topology: '',
    pannerAvailable,
    destination,
    head: output,
  }
  rebuildTrackBus(ctx, chain, track)
  return chain
}

/**
 * Updates a track bus in place. Gain, pan, and the three EQ gains are written
 * without a rebuild; a switch change rebuilds only the internal effect nodes.
 */
export function applyTrackBus(ctx: BaseAudioContext, chain: TrackBusChain, track: Track): void {
  chain.input.gain.value = clampAudioValue(trackGain(track), 0, 2)
  if (chain.panner) {
    chain.panner.pan.value = clampAudioValue(trackPan(track), -1, 1)
  }
  const eq = trackEq(track)
  if (chain.eqNodes.length === 3) {
    chain.eqNodes[0]!.gain.value = clampAudioValue(eq.low, EQ_DB_MIN, EQ_DB_MAX)
    chain.eqNodes[1]!.gain.value = clampAudioValue(eq.mid, EQ_DB_MIN, EQ_DB_MAX)
    chain.eqNodes[2]!.gain.value = clampAudioValue(eq.high, EQ_DB_MIN, EQ_DB_MAX)
  }
  if (chain.topology !== topologyOf(track, chain.pannerAvailable)) {
    rebuildTrackBus(ctx, chain, track)
  }
}
