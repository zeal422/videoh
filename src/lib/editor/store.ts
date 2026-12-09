import { create } from 'zustand'
import { HISTORY_LIMIT, PPS_DEFAULT } from './constants'
import { clearClipboard } from './clipboard'
import { applyCommand, applyCommands, EditorCommand, TrackLockedError } from './commands'
import { activeTracks, createDoc, findClip, findSequence, findTrack } from './factories'
import { batchLabel } from './history-labels'
import { linkedClips } from './links'
import { isNativeFile } from './media/relink'
import { markerSelectionExists, type MarkerSelection } from './markers'
import type { PlacementMode } from './sequence-ops'
import { pruneEmptiedTracks, pruneOrphanSequences } from './tracks'
import { clamp } from './time'
import { groupTracks } from './track-groups'
import type { ProxyEntry } from './proxy'
import type { Doc, PendingRestore, Track } from './types'

/** Why Clean Unused Media is unavailable; null means it may run. */
export type MediaCleanBlockReason = 'claims-missing' | 'unclaimed' | 'storage-unavailable'

/**
 * Editor store (zustand).
 *
 * History model: before each committed command we push a whole-`Doc` snapshot
 * onto `past`. `undo` pops a snapshot and pushes the current doc to `future`.
 * Doc JSON is small (kilobytes), so full snapshots are cheap and make every
 * command trivially reversible.
 *
 * Drag interactions use *transient* updates: `beginTransient()` snapshots the
 * base doc, every pointermove applies its command WITHOUT history, and
 * `commitTransient()` finally pushes the base snapshot — one undo step per gesture.
 *
 * Selection model (Premiere-style): `selections` is the ordered list of
 * selected clip ids (primary first); `selection` mirrors the PRIMARY id for
 * the many single-selection consumers. Shift+click ADDS a clip's whole link
 * group, Ctrl+click toggles it, plain click resets to one group. Link-group
 * expansion happens in the store so highlight, group ops and the context
 * menu all agree on one truth. Markers keep their own single selection
 * (`selectedMarker`): it is exclusive with the clip selection, and normalized
 * away when its marker stops existing (undo/redo, deletes).
 */

/**
 * The browser-side wiring for the pure command core: the store owns the one
 * native File check (`isNativeFile`), so `commands.ts` never reads platform
 * globals. One stable object, reused by committed and transient dispatches.
 */
const COMMAND_OPTIONS = { validateRelinkFile: isNativeFile }

export type AutosaveStatus =
  | 'idle'
  | 'pending'
  | 'saved'
  | 'error' /** Timeline editing tools (Premiere: V = selection, C = razor). */
export type EditorTool = 'select' | 'razor' | 'ripple' | 'slip' | 'pen'

/** Persistent decode-recovery notice for the preview overlay (session only). */
export interface MediaErrorState {
  clipId: string
  code: number
  time: number
  skippedTo?: number
  terminal: boolean
}

export interface EditorState {
  doc: Doc
  past: Doc[]
  future: Doc[]
  /**
   * Undo labels parallel to `past`/`future` (0.37.0). Kept as parallel arrays
   * so every existing consumer of the Doc snapshots is unchanged.
   */
  pastLabels: string[]
  futureLabels: string[]
  /**
   * True when the document changed since the last explicit project save or
   * export, or manual snapshot (0.37.0). Session-only, never serialized. The
   * browser unload guard stays autosave-based: this flag gates replacing the
   * document, not closing the tab.
   */
  dirty: boolean
  /**
   * Monotonic document revision (0.37.0). A save captures it and clears dirty
   * only when the live revision still matches, so an edit that lands while an
   * async save runs cannot be reported as saved.
   */
  docRevision: number

  /** All selected clip ids, ordered (primary/anchor first). */
  selections: string[]
  /** Primary selected clip id (`selections[0]`, kept in sync). */
  selection: string | null
  /**
   * The selected marker, if any. Store-only state (never part of the Doc).
   * Selecting a marker clears the clip selection and vice versa.
   */
  selectedMarker: MarkerSelection | null

  playhead: number
  playing: boolean
  /** Session-only preview master volume, 0..1. */
  masterVolume: number
  /**
   * The latest decode-recovery notice. Session-only, never in the Doc, and
   * replaced by a newer notice. A terminal notice has priority while its
   * record is active at the playhead.
   */
  mediaError: MediaErrorState | null
  /**
   * True while the paused/scrub preview is retrying a frame the decoder has
   * not delivered yet (0.18.0). A neutral "Preview catching up" notice, never
   * the damaged-media notice.
   */
  previewRecovering: boolean
  /** Bumped only by replaceDoc, so edits do not look like project replacement. */
  projectEpoch: number
  pxPerSec: number
  snapEnabled: boolean
  /** While dragging: the time a snap guide line should be drawn at (or null). */
  snapLine: number | null
  /** Active timeline tool (Premiere: V selection / C razor). UI-only state. */
  activeTool: EditorTool
  /**
   * Sticky placement mode for lane drops (Premiere-style Place / Insert /
   * Overwrite). Session UI state, never part of the Doc, and it survives a
   * project open like `activeTool`. `,`/`.` are independent one-shot keys.
   */
  dropMode: PlacementMode
  /**
   * The media bin asset the Source monitor shows, or null. Session state: the
   * marks and the source playhead belong to it and clear whenever it changes.
   */
  sourceAssetId: string | null
  /** Marked source in point (seconds), null = open end. */
  sourceIn: number | null
  /** Marked source out point (seconds), null = open end. */
  sourceOut: number | null
  /**
   * The ONE owner of the source monitor's time: the source preview element
   * writes it from its playback/seek callbacks, and the panel readout, I/O
   * marks and the placement range all read this field.
   */
  sourcePlayhead: number
  /**
   * Track ids the user turned OFF for lane-less placement (paste, quick-add,
   * add text). Session UI state, never part of the Doc: an absent id means
   * targeted, so the default empty list targets everything and a new track is
   * targeted with no extra code. Ids of removed tracks stay inert; undo that
   * restores the track restores its posture.
   */
  untargetedTracks: string[]
  /**
   * Whether proxies are used for preview (View > Use Proxies). Session-only,
   * never in the Doc, and it survives a project open like `activeTool`.
   */
  proxiesEnabled: boolean
  /**
   * Per-asset proxy build state (status + object URL). Session-only and outside
   * document history and serialization; the object URLs are owned by the
   * `media/proxies.ts` registry, which revokes them on drop.
   */
  proxyByAssetId: Record<string, ProxyEntry>
  /**
   * The open compound sequence path (0.8.1): empty at the project root,
   * otherwise the sequence ids from the root to the open child. The timeline
   * and preview render the ACTIVE sequence's tracks. Session-only: never in the
   * Doc, never serialized, never undoable. Normalized against the doc whenever
   * the doc changes (a compound deletion or an undo past creation truncates it).
   */
  activeSequencePath: string[]
  /**
   * Armed chroma-key eyedropper (0.8.6): the clip + effect awaiting a Program
   * Monitor click to sample. Session-only: never in the Doc, never
   * serialized, never undoable. Cleared on sample, on second button click,
   * on Escape, and whenever the doc changes under it.
   */
  eyedropper: { clipId: string; effectId: string } | null

  autosaveStatus: AutosaveStatus
  autosavedAt: number | null
  /** Parsed, validated autosave awaiting user confirmation (startup banner). */
  pendingRestore: PendingRestore | null
  /**
   * True when another tab imported a project and this tab must not write the
   * shared autosave slot until it reloads (0.28.0). The shell shows a reload
   * prompt; the flag is session-only.
   */
  autosavePaused: boolean
  /**
   * Why Clean Unused Media is unavailable (0.28.2), or null when it is safe.
   * `claims-missing` means the project lost its saved-copy records; `unclaimed`
   * means the claim write failed; `storage-unavailable` means the store could
   * not be opened at all. The reason picks the dialog guidance, and a save
   * clears it only when the stored bytes are covered by the snapshot or a claim.
   */
  mediaCleanBlockReason: MediaCleanBlockReason | null
  /**
   * The latest command refused because a track was locked (0.14.0). Session
   * state, never in the Doc and never undoable: the shell watches it and shows
   * one toast with the command layer's own message, so every dispatch path
   * (keyboard, menu, drag, Inspector, envelope) reports the refusal the same
   * way without each call site growing its own catch.
   */
  lockNotice: { id: number; message: string; trackId: string } | null

  /**
   * Applies one command or a batch and returns true when it landed. A command
   * refused because a track is locked returns false: the doc and history stay
   * untouched and `lockNotice` carries the message for the UI. Other command
   * errors still throw (callers own their messages).
   */
  apply: (command: EditorCommand | EditorCommand[], label?: string) => boolean
  /**
   * Begins a gesture slot and returns its token, or null when another gesture
   * already owns the slot; pass the initiating pointerId and an undo label.
   */
  beginTransient: (pointerId?: number, label?: string) => number | null
  applyTransient: (command: EditorCommand) => void
  /**
   * Applies a frame against the gesture's base and installs it only on
   * success. A rejected frame leaves the last valid transient installed,
   * unlike a reset followed by a swallowed apply. Adjustment trims use this
   * because their curve windows are destructive.
   */
  applyTransientFromBase: (command: EditorCommand) => void
  /**
   * Validates a whole command batch on a clone and installs it once. A later
   * refusal discards the clone, so a multi-clip frame never leaves a partial
   * edit behind. Gestures that shift several clips (ripple trim) use this.
   */
  applyTransientBatch: (commands: EditorCommand[]) => void
  /** Batch form of `applyTransientFromBase`, for ripple adjustment trims. */
  applyTransientBatchFromBase: (commands: EditorCommand[]) => void
  /**
   * Restores the live doc to the gesture's base without ending the gesture.
   * A no-op drag frame uses this, so returning to the origin cannot leave a
   * stale edit for the commit to record.
   */
  resetTransient: () => void
  commitTransient: (label?: string) => void
  cancelTransient: () => void

  undo: () => void
  redo: () => void
  /**
   * Jump to a history position: the number of `past` entries to keep. Rolls a
   * live gesture back first, normalizes the target like undo/redo, and sets
   * dirty. A no-op at the current position or outside the boundaries.
   */
  jumpToHistory: (targetPastLength: number) => void
  /**
   * Clear dirty only when the live revision still matches the captured one.
   * A save that finishes after a newer edit leaves dirty set.
   */
  markSaved: (revision: number) => void
  /** Mark the installed document as unsaved (autosave banner restore). */
  setDirty: (dirty: boolean) => void

  replaceDoc: (doc: Doc) => void
  /** Reset to a single (primary) selection; null clears. */
  select: (clipId: string | null) => void
  /** Marquee commit: set the selection to a whole id list (primary first). */
  setSelections: (clipIds: string[]) => void
  /** Select a marker (clears the clip selection), or null to clear it. */
  selectMarker: (selection: MarkerSelection | null) => void
  /** Shift+click: ADD the clip's whole link group to the selection. */
  addSelection: (clipId: string) => void
  /** Ctrl+click: toggle the clip's whole link group in/out of the selection. */
  toggleSelection: (clipId: string) => void
  /** Select every clip in the doc (Premiere Ctrl+A). */
  selectAll: () => void
  /** Clear the selection (Premiere Ctrl+Shift+A). */
  deselectAll: () => void
  setPlayhead: (t: number) => void
  setPlaying: (playing: boolean) => void
  setMasterVolume: (v: number) => void
  /** Show the latest decode notice, or clear the one owned by `clipId`. */
  setMediaError: (info: MediaErrorState | null, clipId?: string) => void
  /** Clear the decode notice unconditionally (Dismiss and project replacement). */
  clearMediaError: () => void
  /**
   * Runtime audio-mute badges (0.29.5), one entry per muted clip id. The union
   * of the engine's failed and pending sets; view state only, never serialized.
   */
  audioMutedClipIds: string[]
  /** Set one clip's badge (idempotent); false also removes pending entries. */
  setAudioMuted: (clipId: string, muted: boolean) => void
  clearAudioMuted: () => void
  /** Neutral scrub-recovery state; never the damaged-media notice. */
  setPreviewRecovering: (recovering: boolean) => void
  setPxPerSec: (pps: number) => void
  toggleSnap: () => void
  setSnapLine: (t: number | null) => void
  setActiveTool: (tool: EditorTool) => void
  setDropMode: (mode: PlacementMode) => void
  /** Select the Source monitor's asset; changing it clears the marks and the time. */
  setSourceAsset: (assetId: string | null) => void
  /** Write the source time (clamped into the asset), from element callbacks. */
  setSourcePlayhead: (t: number) => void
  /** Mark In at the source playhead (no-op without a duration-bearing asset). */
  markSourceIn: () => void
  /** Mark Out at the source playhead. */
  markSourceOut: () => void
  clearSourceMarks: () => void
  /** Toggle a lane's targeting: session UI state, never a history entry. */
  setTrackTargeted: (trackId: string, targeted: boolean) => void
  /** Arm or disarm the chroma-key eyedropper (session UI state, never a history entry). */
  setEyedropper: (armed: { clipId: string; effectId: string } | null) => void
  /** Enable or disable proxies for preview (View > Use Proxies). */
  setProxiesEnabled: (enabled: boolean) => void
  /** Record one asset's proxy build state (status + optional object URL). */
  setProxyEntry: (assetId: string, entry: ProxyEntry) => void
  /** Forget one asset's proxy entry (the registry revokes its URL first). */
  clearProxyEntry: (assetId: string) => void
  /** Open a compound sequence (pushes onto the active path). */
  openSequence: (sequenceId: string) => void
  /** Jump the breadcrumb: keep the path up to and including `index` (-1 = root). */
  setActiveSequencePath: (path: string[]) => void
  /**
   * Select every clip on a lane, expanding each clip's link group so an A/V
   * pair split across lanes selects both halves. The lane's first clip is the
   * primary; the marker selection clears.
   */
  selectTrackClips: (trackId: string) => void
  /**
   * Select every clip on every track in a group, expanding link groups like
   * `selectTrackClips`. Scoped to the active sequence.
   */
  selectTrackGroup: (groupId: string) => void
  setAutosaveStatus: (status: AutosaveStatus) => void
  markAutosaved: () => void
  setPendingRestore: (restore: PendingRestore | null) => void
  setAutosavePaused: (paused: boolean) => void
  /** Session state: why clean is unavailable, or null when it may run. */
  setMediaCleanBlockReason: (reason: MediaCleanBlockReason | null) => void
  /** Dismiss the restore banner (install, discard, or failed restore). */
  clearPendingRestore: () => void
}

/**
 * The asset the Source monitor is showing, or undefined when none is selected
 * (or the asset has no source window: images have none).
 */
function sourceAssetOf(state: {
  doc: Doc
  sourceAssetId: string | null
}): { id: string; duration: number } | undefined {
  const asset = state.sourceAssetId
    ? state.doc.media.find((m) => m.id === state.sourceAssetId)
    : undefined
  if (!asset || asset.kind === 'image' || asset.duration <= 0) return undefined
  return asset
}

/**
 * Drops the source selection when its asset no longer exists (a media
 * removal); a live selection whose asset is present is untouched.
 */
function normalizeSourceState(
  doc: Doc,
  state: { sourceAssetId: string | null },
): Partial<EditorState> {
  if (!state.sourceAssetId) return {}
  if (doc.media.some((m) => m.id === state.sourceAssetId)) return {}
  return { sourceAssetId: null, sourceIn: null, sourceOut: null, sourcePlayhead: 0 }
}

/**
 * The live gesture slot (0.20.0). One module-local object owns the transient
 * bookkeeping that used to be four top-level variables:
 *
 * - `base` is the live gesture's snapshot.
 * - `displayDoc` is the pre-gesture doc the stable panels keep rendering.
 * - `token` is a monotonic id handed to a drag by `beginTransient()` and bumped
 *   whenever the slot ends (commit, cancel, or a foreign apply/undo/redo): a
 *   drag whose token no longer matches knows its gesture is gone and must not
 *   apply further frames (they would mutate the doc with no undo entry).
 * - `pointerId` records which pointer owns the gesture so a stray pointer
 *   cannot end it.
 */
class GestureSlot {
  private baseDoc: Doc | null = null
  private display: Doc | null = null
  private pointer: number | null = null
  private slotToken = 0
  private pendingLabel: string | null = null

  get isActive(): boolean {
    return this.baseDoc !== null
  }

  get base(): Doc | null {
    return this.baseDoc
  }

  get displayDoc(): Doc | null {
    return this.display
  }

  get pointerId(): number | null {
    return this.pointer
  }

  get label(): string | null {
    return this.pendingLabel
  }

  get token(): number {
    return this.slotToken
  }

  /**
   * Snapshots `base` and returns the new gesture token, or null when a gesture
   * is already live. A refused begin changes nothing: the owning gesture keeps
   * its base, display doc, pointer, label, and token.
   */
  begin(base: Doc, pointerId?: number, label?: string): number | null {
    if (this.isActive) return null
    this.baseDoc = structuredClone(base)
    this.display = base
    this.pointer = pointerId ?? null
    this.pendingLabel = label ?? null
    return ++this.slotToken
  }

  /** Ends the slot: invalidates the live token and forgets its pointer/label. */
  end(): void {
    this.baseDoc = null
    this.display = null
    this.pointer = null
    this.pendingLabel = null
    this.slotToken++
  }
}

const gesture = new GestureSlot()
/** Monotonic id for lock refusals, so the shell reacts to each new one. */
let lockNoticeId = 0

/** Restores the base doc over a live gesture's in-flight frames. */
function rollbackToBase(set: (partial: Partial<EditorState>) => void, get: () => EditorState) {
  const base = gesture.base
  gesture.end()
  if (base) {
    const path = normalizeActivePath(base, get().activeSequencePath)
    set({
      doc: base,
      activeSequencePath: path,
      ...normalizeSelections(base, get().selections, path),
      selectedMarker: normalizeMarkerSelection(base, get().selectedMarker),
    })
  }
}

/** Drops a marker selection whose marker no longer exists (undo/redo, deletes). */
function normalizeMarkerSelection(
  doc: Doc,
  selection: MarkerSelection | null,
): MarkerSelection | null {
  if (!selection) return null
  return markerSelectionExists(doc, selection) ? selection : null
}

/**
 * Normalizes selections: dedupe, drop ids that no longer exist, primary first.
 * Scoped to the ACTIVE sequence: a selection can only reference clips in the
 * open sequence, so a stale id from another sequence is dropped.
 */
function normalizeSelections(
  doc: Doc,
  ids: string[],
  activeSequencePath: readonly string[],
): { selections: string[]; selection: string | null } {
  const seen = new Set<string>()
  const valid: string[] = []
  const inScope = new Set<string>()
  for (const track of activeTracks(doc, activeSequencePath)) {
    for (const clip of track.clips) inScope.add(clip.id)
  }
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    if (inScope.has(id)) valid.push(id)
  }
  return { selections: valid, selection: valid[0] ?? null }
}

/**
 * Truncates the active path at the first id the doc no longer resolves, so an
 * undo past a compound creation (or a container deletion) falls back to its
 * surviving parent rather than rendering a sequence that is gone.
 */
function normalizeActivePath(doc: Doc, path: readonly string[]): string[] {
  const out: string[] = []
  // Each step must be a real parent-child edge: the sequence is referenced by a
  // compound on the preceding sequence's (or root's) tracks. An id that exists
  // but is no longer a child of its predecessor truncates the path.
  let parentTracks: readonly Track[] = doc.project.tracks
  for (const id of path) {
    const sequence = findSequence(doc, id)
    if (!sequence) break
    const isChild = parentTracks.some((t) => t.clips.some((c) => c.sequenceId === id))
    if (!isChild) break
    out.push(id)
    parentTracks = sequence.tracks
  }
  return out
}

/** The four commit paths whose post-commit normalization differs in scope. */
export type CommitMode = 'apply' | 'commit' | 'undo' | 'redo'

/** The current session fields `normalizeCommittedState` reads. */
export interface CommittedStateInput {
  activeSequencePath: readonly string[]
  selections: string[]
  selectedMarker: MarkerSelection | null
  eyedropper: EditorState['eyedropper']
  sourceAssetId: string | null
}

/**
 * The post-commit normalization every mutation path shares, with the per-path
 * differences kept explicit instead of copied:
 *
 * - all modes: truncate the active path, drop dangling selection ids, drop a
 *   marker selection whose marker is gone.
 * - `apply`: also disarm a stale eyedropper and drop a source selection whose
 *   asset was removed.
 * - `undo`/`redo`: also clear the eyedropper (the old code did this
 *   unconditionally), but leave source state alone.
 * - `commit`: touches neither eyedropper nor source state, matching the
 *   transient commit path's documented behavior.
 */
export function normalizeCommittedState(
  doc: Doc,
  state: CommittedStateInput,
  mode: CommitMode,
): Partial<EditorState> {
  const activeSequencePath = normalizeActivePath(doc, state.activeSequencePath)
  const next: Partial<EditorState> = {
    activeSequencePath,
    ...normalizeSelections(doc, state.selections, activeSequencePath),
    selectedMarker: normalizeMarkerSelection(doc, state.selectedMarker),
  }
  if (mode === 'undo' || mode === 'redo') {
    next.eyedropper = null
  } else if (mode === 'apply') {
    const armed = state.eyedropper
    const eyedropperAlive =
      armed !== null &&
      (() => {
        const entry = findClip(doc, armed.clipId)?.clip.effects?.find(
          (e) => e.id === armed.effectId,
        )
        return entry?.type === 'chromaKey'
      })()
    if (!eyedropperAlive) next.eyedropper = null
    Object.assign(next, normalizeSourceState(doc, state))
  }
  return next
}

export const useEditorStore = create<EditorState>((set, get) => ({
  doc: createDoc(),
  past: [],
  future: [],
  pastLabels: [],
  futureLabels: [],
  dirty: false,
  docRevision: 0,
  selections: [],
  selection: null,
  selectedMarker: null,
  playhead: 0,
  playing: false,
  masterVolume: 1,
  mediaError: null,
  audioMutedClipIds: [],
  previewRecovering: false,
  projectEpoch: 0,
  pxPerSec: PPS_DEFAULT,
  snapEnabled: true,
  snapLine: null,
  activeTool: 'select',
  dropMode: 'place',
  sourceAssetId: null,
  sourceIn: null,
  sourceOut: null,
  sourcePlayhead: 0,
  untargetedTracks: [],
  proxiesEnabled: false,
  proxyByAssetId: {},
  activeSequencePath: [],
  eyedropper: null,
  autosaveStatus: 'idle',
  autosavedAt: null,
  pendingRestore: null,
  autosavePaused: false,
  mediaCleanBlockReason: null,
  lockNotice: null,

  apply: (command, label) => {
    // A foreign commit during a live gesture (keyboard delete, menu action,
    // ...) resolves the gesture FIRST: the doc rolls back to the base so the
    // history snapshot and the new edit both start from the last state with a
    // real history entry — drag frames never leak into `past`. The token bump
    // makes the drag's later frames refuse to apply.
    rollbackToBase(set, get)
    const { doc, past, pastLabels, docRevision } = get()
    const batch = Array.isArray(command) ? command : [command]
    let next: Doc
    try {
      next = Array.isArray(command)
        ? applyCommands(doc, command, COMMAND_OPTIONS)
        : applyCommand(doc, command, COMMAND_OPTIONS)
    } catch (error) {
      // A locked track refuses the whole dispatch at the command layer: no
      // doc write, no history entry. Surface it through the shell's one
      // notice and let the caller keep its normal control flow.
      if (error instanceof TrackLockedError) {
        set({
          lockNotice: { id: ++lockNoticeId, message: error.message, trackId: error.trackId },
        })
        return false
      }
      throw error
    }
    // An edit that takes a lane's last clip takes the lane with it (empty
    // layers never linger), and an edit that drops the last container of a
    // compound takes its sequence with it. Both ride in the same history entry
    // as the edit, so undo restores them.
    const pruned = pruneOrphanSequences(pruneEmptiedTracks(doc, next))
    const resolvedLabel = label ?? batchLabel(batch)
    set({
      doc: pruned,
      past: [...past, doc].slice(-HISTORY_LIMIT),
      pastLabels: [...pastLabels, resolvedLabel].slice(-HISTORY_LIMIT),
      future: [],
      futureLabels: [],
      docRevision: docRevision + 1,
      dirty: true,
      ...normalizeCommittedState(pruned, get(), 'apply'),
    })
    return true
  },

  beginTransient: (pointerId, label) => gesture.begin(get().doc, pointerId, label),

  applyTransient: (command) => {
    // Slider previews (InspectorPanel, EffectControls) open one gesture on
    // their first frame and commit it through `apply`, which rolls it back
    // first. Drag gestures guard their own frames by token instead.
    // `applyCommand` runs the lock guard first, so a mid-drag frame on a
    // locked track writes nothing; the committed `apply` raises the one
    // notice. Gesture paths also pre-check the lock before `beginTransient`,
    // so a refused drag never starts.
    const { doc } = get()
    try {
      set({ doc: applyCommand(doc, command, COMMAND_OPTIONS) })
    } catch {
      // Transient (mid-drag) commands may transiently violate constraints;
      // the drag code clamps beforehand — swallow here to keep gestures smooth.
    }
  },

  applyTransientBatch: (commands) => {
    // `applyCommands` validates every command against the in-flight clone and
    // discards the whole clone when one command refuses, so the live doc sees
    // either the complete batch or no change. A transient frame may still be
    // clamped by the caller; swallow errors exactly like `applyTransient`.
    const { doc } = get()
    try {
      set({ doc: applyCommands(doc, commands, COMMAND_OPTIONS) })
    } catch {
      // Mid-gesture frame invalid; the previous frame stays installed.
    }
  },

  applyTransientFromBase: (command) => {
    const base = gesture.base
    if (!base) return
    try {
      set({ doc: applyCommand(base, command, COMMAND_OPTIONS) })
    } catch {
      // Mid-gesture frame invalid; keep the last valid transient installed.
    }
  },

  applyTransientBatchFromBase: (commands) => {
    const base = gesture.base
    if (!base) return
    try {
      set({ doc: applyCommands(base, commands, COMMAND_OPTIONS) })
    } catch {
      // Mid-gesture frame invalid; keep the last valid transient installed.
    }
  },

  resetTransient: () => {
    if (!gesture.isActive) return
    const base = gesture.base as Doc
    // Keep the gesture open: do NOT call `gesture.end`, or the next frame's
    // token check would fail and the release would have nothing to commit.
    // Commands clone the live doc before mutating, so installing the base
    // object here cannot mutate the snapshot itself.
    set({
      doc: base,
      selectedMarker: normalizeMarkerSelection(base, get().selectedMarker),
    })
  },

  commitTransient: (label) => {
    const { doc, past, pastLabels, docRevision } = get()
    if (!gesture.isActive) return
    const base = gesture.base as Doc
    // Prune only now, on commit: mid-gesture the source lane is legitimately
    // empty for a frame, and removing it would delete the lane being dragged out of.
    const pruned = pruneOrphanSequences(pruneEmptiedTracks(base, doc))
    const changed = JSON.stringify(base) !== JSON.stringify(pruned)
    const resolvedLabel = label ?? gesture.label ?? 'Edit'
    // Clear the transient flag BEFORE set() — the autosave subscription runs
    // synchronously and must observe a non-transient state to schedule a save.
    gesture.end()
    if (changed) {
      set({
        doc: pruned,
        past: [...past, base].slice(-HISTORY_LIMIT),
        pastLabels: [...pastLabels, resolvedLabel].slice(-HISTORY_LIMIT),
        future: [],
        futureLabels: [],
        docRevision: docRevision + 1,
        dirty: true,
        ...normalizeCommittedState(pruned, get(), 'commit'),
      })
    }
  },

  cancelTransient: () => {
    if (!gesture.isActive) return
    const base = gesture.base as Doc
    gesture.end()
    set({
      doc: base,
      // The restored BASE doc decides what still exists: the LIVE selection
      // survives only if it still resolves there. A selection cleared
      // mid-gesture stays cleared, and one that never existed in the base is
      // dropped — cancel never resurrects a selection the user changed.
      selectedMarker: normalizeMarkerSelection(base, get().selectedMarker),
    })
  },

  undo: () => {
    // Same hazard as `apply`: resolve a live gesture first so the undo starts
    // from the base doc and no drag frames leak into `future`.
    rollbackToBase(set, get)
    const { past, pastLabels, future, futureLabels, doc, docRevision } = get()
    if (past.length === 0) return
    const previous = past[past.length - 1]
    set({
      doc: previous,
      past: past.slice(0, -1),
      pastLabels: pastLabels.slice(0, -1),
      future: [doc, ...future].slice(0, HISTORY_LIMIT),
      futureLabels: [pastLabels[pastLabels.length - 1]!, ...futureLabels].slice(0, HISTORY_LIMIT),
      docRevision: docRevision + 1,
      dirty: true,
      ...normalizeCommittedState(previous, get(), 'undo'),
    })
  },
  redo: () => {
    // Same hazard as `apply`.
    rollbackToBase(set, get)
    const { past, pastLabels, future, futureLabels, doc, docRevision } = get()
    if (future.length === 0) return
    const next = future[0]
    set({
      doc: next,
      past: [...past, doc].slice(-HISTORY_LIMIT),
      pastLabels: [...pastLabels, futureLabels[0]!].slice(-HISTORY_LIMIT),
      future: future.slice(1),
      futureLabels: futureLabels.slice(1),
      docRevision: docRevision + 1,
      dirty: true,
      ...normalizeCommittedState(next, get(), 'redo'),
    })
  },

  jumpToHistory: (targetPastLength) => {
    rollbackToBase(set, get)
    const state = get()
    if (!Number.isInteger(targetPastLength)) return
    const target = Math.max(0, Math.min(state.past.length + state.future.length, targetPastLength))
    if (target === state.past.length) return
    let doc = state.doc
    let past = state.past
    let pastLabels = state.pastLabels
    let future = state.future
    let futureLabels = state.futureLabels
    if (target < past.length) {
      while (past.length > target) {
        const previous = past[past.length - 1]!
        const label = pastLabels[pastLabels.length - 1]!
        future = [doc, ...future].slice(0, HISTORY_LIMIT)
        futureLabels = [label, ...futureLabels].slice(0, HISTORY_LIMIT)
        past = past.slice(0, -1)
        pastLabels = pastLabels.slice(0, -1)
        doc = previous
      }
    } else {
      while (past.length < target && future.length > 0) {
        const next = future[0]!
        const label = futureLabels[0]!
        past = [...past, doc].slice(-HISTORY_LIMIT)
        pastLabels = [...pastLabels, label].slice(-HISTORY_LIMIT)
        future = future.slice(1)
        futureLabels = futureLabels.slice(1)
        doc = next
      }
    }
    set({
      doc,
      past,
      pastLabels,
      future,
      futureLabels,
      docRevision: state.docRevision + 1,
      dirty: true,
      ...normalizeCommittedState(doc, get(), target < state.past.length ? 'undo' : 'redo'),
    })
  },

  markSaved: (revision) => {
    if (get().docRevision === revision) set({ dirty: false })
  },
  setDirty: (dirty) => set({ dirty }),

  replaceDoc: (doc) => {
    const { docRevision } = get()
    // Same stale-base hazard as `apply`: a newly installed project must not
    // be revertible by a gesture cleanup still holding a pre-install base.
    // No rollback: the incoming doc replaces everything anyway; the token
    // bump alone retires any live drag.
    gesture.end()
    // A clipboard entry belongs to the project it was copied from: its clips
    // (and any compound sequence they reference) may not exist here.
    clearClipboard()
    set({
      doc,
      // Installing a project RESETS history (0.37.0): History is per project,
      // and the old safety net of pushing the previous project onto `past` is
      // replaced by the shared dirty confirmation on every install path.
      past: [],
      future: [],
      pastLabels: [],
      futureLabels: [],
      dirty: false,
      docRevision: docRevision + 1,
      selections: [],
      selection: null,
      selectedMarker: null,
      eyedropper: null,
      // The source selection references doc assets, so a project open drops
      // it. `dropMode` is a tool posture (like `activeTool`) and survives.
      sourceAssetId: null,
      sourceIn: null,
      sourceOut: null,
      sourcePlayhead: 0,
      untargetedTracks: [],
      proxyByAssetId: {},
      activeSequencePath: [],
      playhead: 0,
      playing: false,
      mediaError: null,
      audioMutedClipIds: [],
      previewRecovering: false,
      projectEpoch: get().projectEpoch + 1,
    })
  },

  select: (clipId) =>
    set(
      clipId
        ? {
            ...normalizeSelections(get().doc, [clipId], get().activeSequencePath),
            selectedMarker: null,
          }
        : { selections: [], selection: null, selectedMarker: null },
    ),

  setSelections: (clipIds) =>
    set({
      ...normalizeSelections(get().doc, clipIds, get().activeSequencePath),
      selectedMarker: null,
    }),

  setTrackTargeted: (trackId, targeted) => {
    const { untargetedTracks } = get()
    const next = targeted
      ? untargetedTracks.filter((id) => id !== trackId)
      : untargetedTracks.includes(trackId)
        ? untargetedTracks
        : [...untargetedTracks, trackId]
    set({ untargetedTracks: next })
  },

  setProxiesEnabled: (enabled) => set({ proxiesEnabled: enabled }),
  setEyedropper: (armed) => set({ eyedropper: armed }),

  setProxyEntry: (assetId, entry) =>
    set((s) => ({ proxyByAssetId: { ...s.proxyByAssetId, [assetId]: entry } })),

  clearProxyEntry: (assetId) =>
    set((s) => {
      if (!(assetId in s.proxyByAssetId)) return {}
      const next = { ...s.proxyByAssetId }
      delete next[assetId]
      return { proxyByAssetId: next }
    }),

  openSequence: (sequenceId) => {
    const { doc, activeSequencePath } = get()
    if (!findSequence(doc, sequenceId)) return
    if (activeSequencePath.includes(sequenceId)) return
    get().setActiveSequencePath([...activeSequencePath, sequenceId])
  },

  setActiveSequencePath: (path) => {
    const next = normalizeActivePath(get().doc, path)
    const current = get().activeSequencePath
    const changed = next.length !== current.length || next.some((id, i) => id !== current[i])
    // Opening or leaving a sequence scopes every editing surface, so a stale
    // selection, marker selection or lane posture from the old scope is cleared.
    // A real path change also parks the playhead at the new sequence's start;
    // a playhead written after this call wins, so same-tick explicit seeks
    // survive. Same-path calls keep the playhead untouched.
    set({
      activeSequencePath: next,
      selections: [],
      selection: null,
      selectedMarker: null,
      untargetedTracks: [],
      ...(changed ? { playhead: 0 } : null),
    })
  },

  selectTrackClips: (trackId) => {
    const { doc } = get()
    const track = findTrack(doc, trackId)
    if (!track) return
    const ids: string[] = []
    for (const clip of track.clips) {
      if (ids.includes(clip.id)) continue
      ids.push(clip.id)
      for (const member of linkedClips(doc, clip.id)) {
        if (!ids.includes(member.id)) ids.push(member.id)
      }
    }
    set({
      ...normalizeSelections(doc, ids, get().activeSequencePath),
      selectedMarker: null,
    })
  },

  selectMarker: (selection) =>
    set(
      selection
        ? { selectedMarker: selection, selections: [], selection: null }
        : { selectedMarker: null },
    ),

  selectTrackGroup: (groupId) => {
    const { doc, activeSequencePath } = get()
    const ids: string[] = []
    for (const track of groupTracks(activeTracks(doc, activeSequencePath), groupId)) {
      for (const clip of track.clips) {
        if (ids.includes(clip.id)) continue
        ids.push(clip.id)
        for (const member of linkedClips(doc, clip.id)) {
          if (!ids.includes(member.id)) ids.push(member.id)
        }
      }
    }
    set({
      ...normalizeSelections(doc, ids, activeSequencePath),
      selectedMarker: null,
    })
  },

  addSelection: (clipId) => {
    const { doc, selections, activeSequencePath } = get()
    const group = linkedClips(doc, clipId).map((c) => c.id)
    set({
      ...normalizeSelections(doc, [...selections, ...group], activeSequencePath),
      selectedMarker: null,
    })
  },

  toggleSelection: (clipId) => {
    const { doc, selections, activeSequencePath } = get()
    const group = linkedClips(doc, clipId).map((c) => c.id)
    const allIn = group.every((id) => selections.includes(id))
    const next = allIn ? selections.filter((id) => !group.includes(id)) : [...selections, ...group]
    set({ ...normalizeSelections(doc, next, activeSequencePath), selectedMarker: null })
  },

  selectAll: () => {
    const { doc, activeSequencePath } = get()
    set({
      ...normalizeSelections(
        doc,
        activeTracks(doc, activeSequencePath).flatMap((t) => t.clips.map((c) => c.id)),
        activeSequencePath,
      ),
      selectedMarker: null,
    })
  },

  deselectAll: () => set({ selections: [], selection: null, selectedMarker: null }),

  setPlayhead: (t) => {
    if (!Number.isFinite(t)) return
    set({ playhead: Math.max(0, t) })
  },
  setPlaying: (playing) => set({ playing }),
  setMasterVolume: (v) => {
    if (!Number.isFinite(v)) return
    const masterVolume = clamp(v, 0, 1)
    if (get().masterVolume !== masterVolume) set({ masterVolume })
  },
  setMediaError: (info, clipId) =>
    set((state) => {
      if (info !== null) return { mediaError: info }
      if (clipId !== undefined && state.mediaError?.clipId !== clipId) return {}
      return { mediaError: null }
    }),
  clearMediaError: () => set({ mediaError: null }),
  setAudioMuted: (clipId, muted) =>
    set((state) => {
      const has = state.audioMutedClipIds.includes(clipId)
      if (muted === has) return {}
      return {
        audioMutedClipIds: muted
          ? [...state.audioMutedClipIds, clipId]
          : state.audioMutedClipIds.filter((id) => id !== clipId),
      }
    }),
  clearAudioMuted: () => set({ audioMutedClipIds: [] }),
  setPreviewRecovering: (recovering) => {
    if (get().previewRecovering === recovering) return
    set({ previewRecovering: recovering })
  },
  setPxPerSec: (pps) => set({ pxPerSec: pps }),
  toggleSnap: () => set({ snapEnabled: !get().snapEnabled }),
  setSnapLine: (t) => {
    // A move that snaps to nothing reports null every frame. Re-setting the
    // same value would notify the timeline and re-render it for no change.
    if (get().snapLine === t) return
    set({ snapLine: t })
  },
  setActiveTool: (tool) => set({ activeTool: tool }),
  setDropMode: (dropMode) => set({ dropMode }),

  setSourceAsset: (assetId) => {
    if (get().sourceAssetId === assetId) return
    // Both marks and the time belong to the asset, so a selection change
    // clears them together (the panel and keys read one truth).
    set({ sourceAssetId: assetId, sourceIn: null, sourceOut: null, sourcePlayhead: 0 })
  },

  setSourcePlayhead: (t) => {
    if (!Number.isFinite(t)) return
    const { doc, sourceAssetId } = get()
    const asset = sourceAssetId ? doc.media.find((m) => m.id === sourceAssetId) : undefined
    const max = asset && asset.kind !== 'image' && asset.duration > 0 ? asset.duration : undefined
    set({ sourcePlayhead: Math.max(0, max === undefined ? t : Math.min(t, max)) })
  },

  markSourceIn: () => {
    const asset = sourceAssetOf(get())
    if (!asset) return
    set({ sourceIn: Math.min(Math.max(0, get().sourcePlayhead), asset.duration) })
  },

  markSourceOut: () => {
    const asset = sourceAssetOf(get())
    if (!asset) return
    set({ sourceOut: Math.min(Math.max(0, get().sourcePlayhead), asset.duration) })
  },

  clearSourceMarks: () => set({ sourceIn: null, sourceOut: null }),

  setAutosaveStatus: (status) => set({ autosaveStatus: status }),
  markAutosaved: () => set({ autosavedAt: Date.now() }),
  setPendingRestore: (restore) => set({ pendingRestore: restore }),
  setAutosavePaused: (paused) => set({ autosavePaused: paused }),
  clearPendingRestore: () => set({ pendingRestore: null }),
  setMediaCleanBlockReason: (reason) => set({ mediaCleanBlockReason: reason }),
}))

/** Raw (non-hook) access for engine code and tests. */
export const editorStore = {
  getState: useEditorStore.getState,
  setState: useEditorStore.setState,
  subscribe: useEditorStore.subscribe,
}

/** True when a drag gesture is currently in progress. */
/**
 * The doc a panel that does not need live drag frames should render (0.18.0).
 * During a transient gesture it returns the pre-gesture doc, so a pointermove
 * does not re-render the menubar, toolbar, media bin, or dialogs. The timeline,
 * preview, and inspector keep the live `s.doc`.
 */
export function stableDocForRender(doc: Doc): Doc {
  return gesture.isActive ? gesture.displayDoc! : doc
}

export function useStableDoc(): Doc {
  return useEditorStore((s) => stableDocForRender(s.doc))
}

export function isTransientActive(): boolean {
  return gesture.isActive
}

/** True only for the token of the live gesture; null never owns the slot. */
export function ownsTransient(token: number | null): boolean {
  return token !== null && gesture.isActive && gesture.token === token
}

/** Monotonic token of the gesture slot; drags compare to detect a foreign end. */
export function currentTransientToken(): number {
  return gesture.token
}

/** Initiating pointerId of the live gesture, or null when none is recorded. */
export function activeTransientPointerId(): number | null {
  return gesture.pointerId
}
