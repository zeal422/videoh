/**
 * Core data model for the Web Video Editor.
 *
 * ## Conventions (non-negotiable)
 * - **All time values are seconds (floats).** Timeline positions use `start` / `duration`;
 *   source-relative positions use `inPoint`.
 * - **Single source of truth:** the entire edit is one serializable {@link Doc} object.
 *   The UI is a view of it; every mutation goes through a named command (`commands.ts`).
 * - **Track order defines compositing z-order:** `tracks[0]` is the *topmost* layer.
 *   The compositor draws tracks from last to first.
 * - Media assets live beside the project in {@link Doc.media}; `MediaAsset.url` is an
 *   in-memory object URL and is **never serialized** (see `serialization.ts`).
 */

export type TrackKind = 'video' | 'audio' | 'text'
export type MediaKind = 'video' | 'audio' | 'image'

/** Marker colors (content data, not theme tokens). Green is the default. */
export type MarkerColor =
  'green' | 'red' | 'orange' | 'yellow' | 'blue' | 'cyan' | 'purple' | 'magenta'

/**
 * A timeline or clip marker. `time` is in seconds, and its basis depends on
 * the owner: sequence markers (`Project.markers`) use timeline seconds, clip
 * markers (`Clip.markers`) use SOURCE seconds, the same basis as
 * `Clip.inPoint`, so they stay pinned to the media through trims, speed
 * changes and reversal. Both are point positions.
 */
export interface Marker {
  id: string
  time: number
  name?: string
  color?: MarkerColor
  notes?: string
}

/** Fields a marker update command may patch. */
export type MarkerPatch = Partial<Pick<Marker, 'name' | 'color' | 'notes'>>

/** Styling options for a text clip. Font size is expressed in project-space pixels. */
export interface TextStyle {
  /** Font size in project-space pixels (e.g. 64 at 1080p). */
  fontSize: number
  color: string
  fontFamily: string
  bold: boolean
  italic: boolean
  align: 'left' | 'center' | 'right'
  /** Horizontal anchor, 0..1 relative to project width. */
  x: number
  /** Vertical anchor, 0..1 relative to project height. */
  y: number
  shadow: boolean
}

/** A saved text style (0.8.3), applied via `setTextStyle`, never touches text. */
export interface TextPreset {
  id: string
  name: string
  style: TextStyle
}

/**
 * A custom font uploaded into the project (0.25.0). The bytes live in the
 * project's font namespace in OPFS, keyed by `contentHash`; the project file
 * carries metadata only. `family` is generated from `id` and is immutable, so
 * renaming a font never breaks the `TextStyle.fontFamily` strings that
 * reference it.
 */
export interface ProjectFont {
  /** `font_` id, unique within the project. */
  id: string
  /** Display name shown in the picker. */
  name: string
  /** Generated CSS font-family string, including a fallback stack. */
  family: string
  /** SHA-256 of the stored font bytes. */
  contentHash: string
  /** CSS weight 100..900. Absent means the browser default (400). */
  weight?: number
  /** CSS style. Absent means normal. */
  style?: 'normal' | 'italic'
}

/**
 * A named track group (0.26.0). A group is a selection and control shortcut
 * over its member tracks: mute, solo, visibility, and lock write the members'
 * own flags, so member state stays the single source of truth.
 */
export interface TrackGroup {
  id: string
  name: string
}

/** One saved brand color (0.26.0). `value` is a strict `#rrggbb` string. */
export interface BrandColor {
  id: string
  name: string
  value: string
}

/**
 * The project brand kit (0.26.0): a small palette plus font family references.
 * A font reference may name a family this project no longer has; the UI shows
 * it as unavailable instead of failing the load.
 */
export interface BrandKit {
  colors: BrandColor[]
  fontFamilies?: string[]
}

/** Parameterized shape primitives (0.25.0). No arbitrary paths or morphing. */
export type ShapeKind = 'rectangle' | 'ellipse' | 'triangle' | 'star' | 'polygon' | 'heart'

/** The fill/stroke settings of a shape clip. */
export interface ShapeStyle {
  kind: ShapeKind
  /** `#rrggbb` fill color. */
  fill: string
  /** `#rrggbb` stroke color. Absent means no stroke. */
  stroke?: string
  /** Stroke width in project pixels, 0..SHAPE_STROKE_MAX. */
  strokeWidth?: number
  /** Corner radius in project pixels, rectangle only, 0..SHAPE_RADIUS_MAX. */
  radius?: number
  /** Point count, star and polygon only, SHAPE_POINTS_MIN..SHAPE_POINTS_MAX. */
  points?: number
}

/** Cross-dissolve, dip-to-black, or a spatial move into the next clip (0.8.4 adds the spatial types). */
export type TransitionType = 'crossfade' | 'dipToBlack' | 'wipe' | 'slide' | 'push'

/** Edge the incoming picture enters from for wipe/slide/push. Defaults to 'left'. */
export type TransitionDirection = 'left' | 'right' | 'up' | 'down'

/** Wipe boundary look. Read by wipe only. Defaults to 'hard'. */
export type WipeEdge = 'hard' | 'feathered'

export interface Transition {
  type: TransitionType
  duration: number
  /** Edge the incoming picture enters from. Read by wipe/slide/push. Defaults to 'left'. */
  direction?: TransitionDirection
  /** Wipe boundary look. Read by wipe only. Defaults to 'hard'. */
  edge?: WipeEdge
  /** Feather width as a fraction of the motion-axis frame dimension, 0..0.5. Read by feathered wipes. Defaults to 0.1. */
  feather?: number
}

/**
 * Blend modes (0.8.6): the canvas-supported intersection of Premiere's set,
 * stored as a fixed clip field (NOT a stack entry) beside `opacity`.
 * Absent means 'normal'. The exotic remainder (Dissolve, Divide, Subtract,
 * Vivid/Linear/Pin Light, Hard Mix) is a recorded non-goal: no canvas
 * primitive exists for them.
 */
export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'softLight'
  | 'hardLight'
  | 'darken'
  | 'lighten'
  | 'colorDodge'
  | 'colorBurn'
  | 'linearDodge'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'

/** Per-effect keyframable property names (0.8.6). The flat `KeyframeProperty` enum is untouched. */
export type EffectKeyframeProperty = 'left' | 'right' | 'top' | 'bottom' | 'feather' | 'shutter'

/** Per-effect keyframe curves, keyed by the entry's own property names. */
export type EffectKeyframeMap = Partial<Record<EffectKeyframeProperty, Keyframe[]>>

export interface EffectBase {
  id: string
  type: 'crop' | 'chromaKey' | 'trackMatte' | 'motionBlur'
  /** Per-effect bypass. Absent reads as enabled. */
  enabled?: boolean
  keyframes?: EffectKeyframeMap
}

/** Crop effect (0.8.6): four sides in percent plus feather and zoom refill. */
export interface CropEffect extends EffectBase {
  type: 'crop'
  left?: number
  right?: number
  top?: number
  bottom?: number
  feather?: number
  zoom?: boolean
}

/** Chroma key effect (0.8.6): Ultra-Key-lite, all static. */
export interface ChromaKeyEffect extends EffectBase {
  type: 'chromaKey'
  key?: string
  similarity?: number
  blend?: number
  clipBlack?: number
  clipWhite?: number
  despill?: number
}

/** Track matte effect (0.8.6): id reference into the owning sequence. All static. */
export interface TrackMatteEffect extends EffectBase {
  type: 'trackMatte'
  trackId?: string
  mode?: 'luma' | 'alpha'
  reverse?: boolean
}

/** Motion blur effect (0.8.6): temporal accumulation over a shutter window. */
export interface MotionBlurEffect extends EffectBase {
  type: 'motionBlur'
  shutter?: number
}

/** Ordered per-clip effect stack (0.8.6). Duplicates allowed; motion blur always evaluates last. */
export type EffectEntry = CropEffect | ChromaKeyEffect | TrackMatteEffect | MotionBlurEffect

/**
 * Interpolation of the segment that STARTS at a keyframe (the curve runs from
 * this keyframe to the next one). The named easings are Premiere's defaults;
 * see bezier.ts for their control points. Unknown values read as 'linear'.
 */
export type KeyframeInterpolation = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut'

/** One keyframe: clip-local time (seconds from clip start) and clamped value. */
export interface Keyframe {
  time: number
  value: number
  interpolation?: KeyframeInterpolation
  /**
   * Exact shape of the segment that STARTS here, as cubic-bezier(x1, y1,
   * x2, y2) control data (see `ease-segment.ts`). Absent means the preset
   * `interpolation` names (linear when that is absent too), so files written
   * before the field existed read identically. Written by the split and trim
   * rebases, which subdivide an eased segment at the cut instead of
   * re-approximating it from the preset name.
   */
  easeOut?: readonly [number, number, number, number]
}

/**
 * The animatable per-clip properties (0.5.0): opacity, position, scale,
 * volume and the ctx.filter color set. A property is animated when its
 * keyframe array exists and is non-empty; otherwise the static value wins.
 *
 * `timeScale` (0.6.0) is the odd one out: its curve is a time-remap ramp, so
 * it is read through `sourceTimeAt`'s integral rather than as a per-frame
 * value, and its static source is the clip's `speed` field.
 */
export type KeyframeProperty =
  | 'opacity'
  | 'positionX'
  | 'positionY'
  | 'scale'
  | 'rotation'
  | 'volume'
  | 'exposure'
  | 'contrast'
  | 'saturation'
  | 'brightness'
  | 'hue'
  | 'timeScale'

/**
 * Per-property default easing for newly authored keyframes (0.6.4). Absent
 * entries read as linear, and a linear default is never STORED (the command
 * deletes it), so an absent field and a linear default are the same thing.
 */
export type KeyframeDefaults = Partial<Record<KeyframeProperty, KeyframeInterpolation>>

/**
 * Animatable properties that keep a static value in `clip.animStatics`.
 * opacity, rotation, and volume have dedicated fields and timeScale's static
 * source is `clip.speed`, so none of the four belongs here.
 */
export type AnimStaticProperty = Exclude<
  KeyframeProperty,
  'opacity' | 'rotation' | 'volume' | 'timeScale'
>

/** Cube LUT kinds: a 1D shaper (three per-channel tables) or a 3D cube. */
export type LutKind = '1d' | '3d'

/**
 * One project-level LUT library entry (0.7.0), parsed from a `.cube` file.
 *
 * The grid is stored as base64 of 8-bit RGB bytes, which is what keeps a
 * project file small: a 33-cube is about 144 KB here instead of roughly 1 MB of
 * JSON decimals. `size` is the entries per axis (`LUT_1D_SIZE` / `LUT_3D_SIZE`),
 * so `data` decodes to `size * 3` bytes for a shaper and `size^3 * 3` for a
 * cube, red varying fastest (the `.cube` row order). 8 bits costs nothing
 * visible because the render pass runs on a `Uint8ClampedArray` canvas buffer.
 *
 * A library entry is shared: many clips can hold the same `lutId`, and the
 * library holds one copy per unique import.
 */
export interface ProjectLut {
  id: string
  name: string
  kind: LutKind
  size: number
  /** base64 of the 8-bit RGB grid (see the interface doc for the byte count). */
  data: string
}

/**
 * A clip is an occurrence of media (or text) on a track.
 * `duration` may differ from the source length: trimming changes
 * `inPoint` (left edge) and/or `duration` (right edge). With `speed` set,
 * the source span consumed is `duration × speed`.
 */
export interface Clip {
  id: string
  /** Reference into `Doc.media`. Undefined for text clips. */
  mediaId?: string
  /**
   * Links the video part and the audio part of the same source occurrence
   * (Premiere-style A/V linked clips). All clips sharing a `linkId` behave as
   * one: selected/moved/deleted/split together until unlinked.
   */
  linkId?: string
  /**
   * True for the audio part of an A/V pair (or any audio-only occurrence of a
   * video asset): the clip carries sound but never picture, which is what
   * allows it to live on `audio` tracks despite referencing a video asset.
   */
  audioOnly?: boolean
  /** Timeline start in seconds. Always >= 0. */
  start: number
  /** Timeline duration in seconds. Always > MIN_CLIP_DURATION. */
  duration: number
  /** Source time (seconds) where playback starts. >= 0 for media clips. */
  inPoint: number
  /**
   * Playback rate multiplier (0.25..4, default 1): timeline duration = source
   * span / speed. Absent means 1. Text clips cannot be re-timed.
   */
  speed?: number
  /**
   * Play this clip backwards (video clips only, 0.5.0). Export decodes the
   * source span backwards; preview shows a stepped approximation and the
   * clip's audio is dropped (Premiere drops it too).
   */
  reverse?: boolean
  /** Linear audio gain, 0..GAIN_MAX (default 1). Static source for the volume property. */
  gain?: number
  /** Stereo pan, -1 (left) .. 1 (right), default 0. Static (not animatable in 0.5.0). */
  pan?: number
  /**
   * Three-band EQ, dB gains -24..24 (low shelf 200 Hz, mid peak 1 kHz,
   * high shelf 4 kHz). Undefined = flat/off.
   */
  eq?: { low: number; mid: number; high: number }
  /** DynamicsCompressor with fixed musical defaults (threshold -24 dB, ratio 4). */
  compressor?: boolean
  /**
   * Broadband noise reduction (0.6.0): a rumble high-pass, a hiss low-pass and
   * a narrow cut in the hiss band, all fixed Web Audio biquads. Undefined = off.
   * Both render paths build the same chain from the DENOISE_* constants.
   */
  denoise?: boolean
  muted?: boolean
  /**
   * Visual opacity, 0..1 (default 1). Multiplies into every draw of this clip
   * (video/image/text) and stacks with crossfade alphas — how higher tracks
   * see-through to lower ones (layering, Premiere/Photoshop style).
   */
  opacity?: number
  /**
   * Visual rotation in degrees, -3600..3600 (0.24.0). Absent means 0. The
   * authored value is kept as-is (720 is two turns), never modulo 360, so the
   * numeric control and the rotation curve read the same number. Keyframe-able
   * through the `rotation` property; this field is the static source.
   */
  rotation?: number
  /**
   * Non-uniform static stretch (0.29.5), 0.1..4, default 1. Multiplies the
   * uniform `scale` per axis for a static squash/stretch; it is not
   * keyframeable, so the `scale` curve stays the one animation source. Absent
   * means 1. Persisted in project format v9.
   */
  stretchX?: number
  stretchY?: number
  /**
   * Mirror the drawn picture horizontally (0.24.0). Absent means false. Flip is
   * an explicit boolean pair rather than a negative scale, so scale keyframes
   * keep their meaning and the preferred size stays positive.
   */
  flipX?: boolean
  /** Mirror the drawn picture vertically (0.24.0). Absent means false. */
  flipY?: boolean
  /**
   * Adjustment layer (0.36.0): the clip draws no picture of its own and applies
   * its grade, LUT, opacity, blend, crop, and chroma key to the lower composite
   * inside its own sequence. The discriminator is `true` only, so a runtime
   * `false` is refused rather than silently treated as a normal clip.
   */
  adjustment?: true
  /** Text content — present for text clips only. */
  text?: string
  style?: TextStyle
  /** Caption cue (0.8.5). Set on text clips by SRT import; SRT export collects flagged clips. */
  isCaption?: boolean
  /**
   * Shape settings (0.25.0): present for shape clips only. Mutually exclusive
   * with `mediaId`, `text`/`style`, `isCaption`, `sequenceId`, and audio-only
   * fields; shape clips render picture and live on a video track. `inPoint` is
   * ignored (text semantics); `speed` and `reverse` are refused.
   */
  shape?: ShapeStyle
  /**
   * Ordered per-clip effect stack (0.8.6). Absent means an empty stack, never
   * null. Applies top-first with motion blur always evaluating last;
   * clip Motion and Opacity apply after the whole stack.
   */
  effects?: EffectEntry[]
  /**
   * Blend mode with the backdrop (0.8.6), a fixed field beside `opacity`
   * (Premiere keeps it under Opacity too). Absent means 'normal'. Applies
   * before opacity multiplies at composite time.
   */
  blendMode?: BlendMode
  /** Cross-dissolve into the next clip on the same track. */
  transitionOut?: Transition
  /** Clip markers, `time` in source seconds (see {@link Marker}). */
  markers?: Marker[]
  /**
   * Static values for animatable properties without keyframes (position,
   * scale, the color set). Absent fields mean neutral defaults. opacity and
   * volume keep their dedicated fields as the static source.
   */
  animStatics?: Partial<Record<AnimStaticProperty, number>>
  /** Per-property keyframe curves, when animated. See keyframes.ts. */
  keyframes?: KeyframeMap
  /**
   * White-balance grade, -100 (cool/blue) .. 100 (warm/orange), 0 = neutral
   * (0.6.0). Static, and not part of the ctx.filter chain: it compiles to an
   * SVG feColorMatrix (`color.ts`) that both render paths reference by id.
   */
  temperature?: number
  /**
   * Green/magenta grade, -100 (magenta) .. 100 (green), 0 = neutral (0.6.0).
   * Static, same SVG matrix path as `temperature`.
   */
  tint?: number
  /**
   * Reference into `Project.luts` (0.7.0): the `.cube` this clip grades
   * through. Undefined = no LUT. A `1d` entry rides the shared SVG filter
   * string as per-channel shapers; a `3d` entry runs a per-frame pixel pass
   * (see `lut.ts`). A `lutId` naming no library entry hydrates to nothing, so a
   * set id always resolves.
   */
  lutId?: string
  /**
   * Reference into `Project.sequences` (0.8.1): this clip is a COMPOUND that
   * composites the referenced sequence at container-local time. Mutually
   * exclusive with `mediaId`, `text` and `audioOnly`; it renders picture, so
   * it lives on a video track. Its own visual/audio container properties
   * (opacity, transform, grade, gain, mute, volume curve) apply to the
   * composited nested result as a group.
   */
  sequenceId?: string
}

export interface Track {
  id: string
  kind: TrackKind
  name: string
  /**
   * True when the name is editor-generated (`A2`, `V3`) and may be renumbered
   * positionally when tracks are added (0.18.0). Absent means auto for a name
   * matching `^[VAT]\d+$`; an explicit `false` marks a custom name, so a
   * custom name that happens to match the pattern is never renumbered.
   */
  autoName?: boolean
  /** Mutes the whole track (audio only; video frames still render). */
  muted?: boolean
  /**
   * Track visibility eyeball (0.8.6): hidden tracks skip the video composite
   * in preview and export. Absent means visible. Audio muting stays on
   * `muted`; a hidden track still serves as a track-matte source.
   */
  visible?: boolean
  /**
   * Audio monitoring solo (0.14.0). Audio tracks only; absent means false.
   * While any audio track in a sequence is soloed, only soloed audio tracks
   * are audible there; a soloed track that is also muted stays silent. The one
   * shared rule lives in `tracks.ts` and gates preview and both export paths.
   */
  solo?: boolean
  /**
   * Linear track gain (0.35.0). Audio tracks only; absent means 1. Applies to
   * every clip on the lane after the clip shaping chain.
   */
  gain?: number
  /**
   * Track pan (0.35.0). Audio tracks only; absent means center (0), range
   * -1..1. Applied to the summed lane on the track bus, after the clip sum.
   */
  pan?: number
  /**
   * Track three-band EQ (0.37.0). Audio tracks only; dB gains -24..24 (low
   * shelf 200 Hz, mid peak 1 kHz, high shelf 4 kHz). Undefined = flat.
   * All three bands are required when present.
   */
  eq?: { low: number; mid: number; high: number }
  /** Track DynamicsCompressor with the fixed musical defaults (0.37.0). Audio tracks only. */
  compressor?: boolean
  /**
   * Track broadband noise reduction (0.37.0): the same fixed Web Audio
   * biquads the clip chain builds. Undefined = off. Audio tracks only.
   */
  denoise?: boolean
  /**
   * Track lock (0.14.0). Absent means false. A locked track's clips cannot be
   * moved, trimmed, split, deleted, or property-edited; playback, selection and
   * inspection stay available, as do the track controls that can unlock it.
   * Enforced by the command layer (`LOCK_RULES`), not only by the UI.
   */
  locked?: boolean
  /**
   * Track group membership (0.26.0). A track belongs to at most one group, and
   * a group's members all live in one sequence. Absent means ungrouped.
   */
  groupId?: string
  clips: Clip[]
}

/**
 * A compound clip's referenced sequence (0.8.1). Lives on `Project.sequences`
 * and is SHARED by every compound clip that references it, so editing the
 * sequence propagates to all of its containers (the roadmap's "reusable unit").
 * `tracks[0]` is the topmost layer, the same convention as `Project.tracks`.
 */
export interface Sequence {
  id: string
  name: string
  tracks: Track[]
}

/**
 * A flat media folder (0.34.0). Folders group assets in the media bin; they
 * never touch media bytes or clips. Deleting a folder unfiles its assets.
 */
export interface MediaFolder {
  id: string
  name: string
}

export interface Project {
  id: string
  /**
   * Durable document identity (0.37.0), distinct from the project id. A
   * same-id replacement gets a new document id, so version history never mixes
   * two documents. A missing or invalid value is regenerated as a random id
   * during load and persisted on the next save.
   */
  documentId?: string
  name: string
  width: number
  height: number
  fps: number
  /** Sequence markers, `time` in timeline seconds (see {@link Marker}). */
  markers?: Marker[]
  /**
   * Per-property default easing for newly authored keyframes; an absent entry
   * reads as linear (see {@link KeyframeDefaults}).
   */
  keyframeDefaults?: KeyframeDefaults
  /**
   * The project's LUT library (0.7.0): one entry per unique imported `.cube`,
   * referenced by `Clip.lutId`. Lives on the project (not on `Doc`) so it
   * travels with the edit and hydrates beside `keyframeDefaults`.
   */
  luts?: ProjectLut[]
  /**
   * Compound clip sequences (0.8.1), referenced by `Clip.sequenceId`. Shared
   * by every container that references one, and pruned when the last reference
   * is removed. Absent for a project with no compound clips.
   */
  sequences?: Sequence[]
  /**
   * The project's title preset library (0.8.3): user-saved text styles.
   * Lives on the project (not on `Doc`) so it travels with the edit,
   * like `luts`. Absent for a project with no saved presets.
   */
  textPresets?: TextPreset[]
  /**
   * The project's custom font library (0.25.0). Font bytes live in OPFS under
   * this project's font namespace, keyed by each entry's content hash. Absent
   * for a project with no uploaded fonts.
   */
  fonts?: ProjectFont[]
  /**
   * Track groups (0.26.0), referenced by `Track.groupId`. Members of one group
   * live in one sequence. The group stores only its name: controls write the
   * member tracks' own flags, never a second source of truth.
   */
  trackGroups?: TrackGroup[]
  /** The project brand kit (0.26.0): saved hex colors and font references. */
  brandKit?: BrandKit
  /**
   * Flat project media folders (0.34.0), referenced by `MediaAsset.folderId`.
   * Names are unique case-insensitively. Absent for a project with no folders.
   */
  mediaFolders?: MediaFolder[]
  /**
   * Root sequence In mark in timeline seconds (0.33.0). Absent means 0.
   * Persisted as project format v10.
   */
  sequenceIn?: number
  /**
   * Root sequence Out mark in timeline seconds (0.33.0). Absent means the
   * sequence end. Persisted as project format v10.
   */
  sequenceOut?: number
  /** Index 0 = topmost layer. Conventional order: text tracks, video tracks, audio tracks. */
  tracks: Track[]
}

export interface MediaAsset {
  id: string
  name: string
  kind: MediaKind
  /** Source duration in seconds. Images report 0 (they have intrinsic unlimited length). */
  duration: number
  width: number
  height: number
  /** Object URL — in-memory only, never serialized. */
  url: string
  /**
   * The source File handle for this session (never serialized). The WebCodecs
   * export pipeline reads frames/audio straight from it (MediaAsset only
   * carries the object URL, which cannot be decoded frame-accurately).
   */
  file?: File
  /**
   * SHA-256 of the source bytes, lowercase hex (0.23.0). It keys the durable
   * OPFS copy, so a saved project can rehydrate this asset after a reload, and
   * a relink in one copy never changes the bytes another copy loads. Absent for
   * a session-only import or a legacy (v4) project.
   */
  contentHash?: string
  /** Small JPEG dataURL used by the media bin. */
  thumbnail?: string
  /**
   * True when the file has a decodable audio track (probed at import).
   * Audio assets are implicitly `true`; `undefined` on legacy saves means
   * "unknown" — `assetHasAudio()` falls back to the waveform-peaks heuristic.
   */
  hasAudio?: boolean
  /**
   * Normalized waveform peaks (0..1), `WAVEFORM_BUCKETS` buckets spanning the
   * full source duration. Optional — missing when audio could not be decoded.
   */
  waveformPeaks?: number[]
  /**
   * Project media folder membership (0.34.0). A valid `Project.mediaFolders`
   * id or absent for unfiled. Deleting the folder clears this field.
   */
  folderId?: string
  /** Pinned in the media bin (0.34.0). Absent means false. */
  favorite?: boolean
  /** True when the project was loaded from disk and this asset has no `url` yet. */
  missing?: boolean
}

/**
 * The complete editable document — the unit of undo/redo, autosave and
 * project serialization. Everything the editor renders derives from this.
 */
export interface Doc {
  project: Project
  media: MediaAsset[]
}

/**
 * A validated autosave awaiting the restore banner's decision (0.20.0). The
 * document is parsed ONCE when discovered; the store holds this object, and
 * `installProject` clears it whenever any project is installed.
 */
export interface PendingRestore {
  doc: Doc
  warnings: string[]
  /** The raw slot text this banner was built from. Discard clears only this. */
  raw?: string
}

/** Per-property keyframe arrays, time-sorted, clip-local times. */
export type KeyframeMap = Partial<Record<KeyframeProperty, Keyframe[]>>
