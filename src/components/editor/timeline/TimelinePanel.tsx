'use client'

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  Volume2,
  VolumeX,
  Video,
  AudioLines,
  Plus,
  Type as TypeIcon,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Layers,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'

import { Ruler } from './Ruler'
import { ClipView, computeFadeIn } from './ClipView'
import { SequenceMarkers } from './SequenceMarkers'
import { SequenceRange } from './SequenceRange'
import {
  filmstripProgressSnapshot,
  filmstripsReady,
  subscribeFilmstripProgress,
  subscribeFilmstripReadiness,
} from '@/lib/editor/media/filmstrip-cache'
import {
  commandsToAddMedia,
  commandsToAddMediaInNewTrack,
  commandsToPlaceMedia,
  trackFitsAsset,
  trackKindForMedia,
} from '@/lib/editor/actions'
import { placementRefusalMessage } from '@/lib/editor/sequence-ops'
import { previewTrackName } from '@/lib/editor/commands'
import { computeTrackDropTarget, mediaKindFromDragEvent } from '@/lib/editor/timeline-drop'
import { TIMELINE_SCROLL_ATTRIBUTE } from '@/lib/editor/ui-contracts'
import {
  marqueeHitClipIds,
  normalizeMarquee,
  resolveMarqueeSelection,
  type MarqueeMode,
  type MarqueeRect,
} from '@/lib/editor/marquee'
import { autoScrollStep, autoScrollStepX, nextZoomPxPerSec } from '@/lib/editor/timeline-scroll'
import { canCloseGaps } from '@/lib/editor/timeline-edit-plan'
import {
  activeSequenceDuration,
  activeTracks,
  docDuration,
  findSequence,
  findTrackIn,
  sequenceDuration,
  uid,
} from '@/lib/editor/factories'
import {
  groupFlagDisplay,
  groupTracks,
  planGroupFlag,
  trackGroupById,
  trackGroupMembership,
} from '@/lib/editor/track-groups'
import { markersEnd, visibleClipMarkers } from '@/lib/editor/markers'
import { applySnap, computeSnapPoints } from '@/lib/editor/snap'
import { playbackRef } from '@/lib/editor/playback/engine-ref'
import { useEditorStore } from '@/lib/editor/store'
import { SNAP_THRESHOLD_PX, TRACK_GROUP_NAME_MAX, TRACK_HEADER_WIDTH } from '@/lib/editor/constants'
import type { Track, TrackGroup, TrackKind } from '@/lib/editor/types'
import { cn } from '@/lib/utils'

/** Sticky header column width (moved to constants for cross-module reuse). */
export { TRACK_HEADER_WIDTH }

const TRACK_HEIGHT: Record<TrackKind, number> = {
  video: 44,
  audio: 40,
  text: 36,
}
const RULER_HEIGHT = 28
const TAIL_PADDING_SEC = 20
/** Grab width around the 1px playhead line so the line itself can be dragged. */
const PLAYHEAD_HIT_WIDTH = 9
/** Bottom of a lane reserved for the clip inset plus the 8px marker tabs. */
const PLAYHEAD_HIT_BOTTOM_INSET = 16
/** Clip marker tab width (`w-2` in ClipMarkers). */
const CLIP_MARKER_TAB_WIDTH = 8

/**
 * True when a clip marker tab in this lane overlaps the playhead grab strip.
 * Only then may the strip stop above the tab row; everywhere else it covers
 * the whole lane so a lower press scrubs instead of moving the clip.
 */
function markerTabAtPlayhead(track: Track, playhead: number, pxPerSec: number): boolean {
  const reach = (PLAYHEAD_HIT_WIDTH + CLIP_MARKER_TAB_WIDTH) / 2
  return track.clips.some((clip) =>
    visibleClipMarkers(clip).some(
      ({ timelineTime }) => Math.abs((timelineTime - playhead) * pxPerSec) <= reach,
    ),
  )
}

/** Lane highlight while dragged media hovers over the row itself (drop ONTO the track). */
const LANE_DROP_HIGHLIGHT: Record<TrackKind, string> = {
  video: 'bg-emerald-400/10 ring-1 ring-inset ring-emerald-400/50',
  audio: 'bg-amber-400/10 ring-1 ring-inset ring-amber-400/50',
  text: 'bg-violet-400/10 ring-1 ring-inset ring-violet-400/50',
}

/**
 * Transient drop feedback while media drags over the timeline (component
 * state — it never outlives the gesture, so it stays out of the store).
 * `insert` carries the boundary offset (px within the rows region), the kind
 * of track that would be created and its preview name ("+ V2").
 */
type DropIndicator =
  | { mode: 'lane'; index: number }
  | { mode: 'insert'; index: number; top: number; kind: 'video' | 'audio'; name: string }

/**
 * Multi-track timeline: sticky track headers, canvas ruler with scrubbing,
 * draggable/trimmable clips, playhead, snap guide and media-bin drop target.
 *
 * Stacking scale (all in the content div's stacking context) — the playhead
 * lives in CONTENT coordinates, so when the user scrolls it slides beneath
 * the sticky header column and must be PAINTED under it, never over:
 *   clips (auto, selected z-10) < marquee z-[12] < snap guide z-15
 *   < playhead line z-20 < track headers z-30 < ruler row z-40 (corner cell
 *   z-50 inside it).
 * The diamond and the sequence marker tabs live INSIDE the ruler row (z-30
 * and z-20, both under the corner z-50) so the sticky corner cell covers them
 * exactly like it covers the line.
 *
 * Two more artifact rules learned the hard way (user screenshots):
 * - The line/guide are confined to the track rows (top: rowsTop,
 *   height: tracksHeight) — running to the content bottom painted a stray
 *   dot in the empty strip below the last row where no header can cover it.
 * - Row separators live on the lane + header cells, NOT on the row div:
 *   a row-level border-b is painted below the header's box, and the line
 *   (z-20) showed through it as one magenta dot per row boundary.
 *
 * Media drop zones (HTML5 DnD from the media bin): handlers live on the
 * CONTENT div and are guarded by the `application/x-media-id` payload type,
 * so pointer-driven clip gestures and OS file drags are untouched. The middle
 * of a row drops ONTO that track; a thin edge strip at each row boundary (and
 * the empty strip below the last row) INSERTS a new track at exactly that
 * z-position — geometry in lib/editor/timeline-drop.ts. The insertion line
 * renders at z-[25]: above clips/playhead, below the sticky headers (z-30).
 */
export function TimelinePanel() {
  const doc = useEditorStore((s) => s.doc)
  const pxPerSec = useEditorStore((s) => s.pxPerSec)
  const playhead = useEditorStore((s) => s.playhead)
  const playing = useEditorStore((s) => s.playing)
  const snapLine = useEditorStore((s) => s.snapLine)
  const activeTool = useEditorStore((s) => s.activeTool)
  const dropMode = useEditorStore((s) => s.dropMode)

  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const scrubbingRef = useRef(false)
  const playheadDragRef = useRef<{ pointerId: number; offset: number } | null>(null)
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null)
  /** Group rename dialog target and draft (0.26.0). */
  const [groupEdit, setGroupEdit] = useState<TrackGroup | null>(null)
  const [groupNameDraft, setGroupNameDraft] = useState('')
  const [groupRenameError, setGroupRenameError] = useState<string | null>(null)
  /** Visible lane width (scroll viewport minus the sticky header). A short
   *  sequence must still paint its rows and ruler to the panel edge instead of
   *  ending in a black strip. */
  const [viewportLaneWidth, setViewportLaneWidth] = useState(0)

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setViewportLaneWidth(Math.max(0, el.clientWidth - TRACK_HEADER_WIDTH))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Marquee (box) selection: the live rect while dragging, null when idle.
  // Deliberately component state, not store state: a drag in flight is not
  // undoable and must not outlive the gesture.
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null)

  /** Active marquee drag (null when idle). Listeners live on `window`, like
   *  ClipView's, because the lanes re-render under the drag and element-bound
   *  handlers (or pointer capture) would die with the element they started on. */
  const marqueeRef = useRef<null | {
    mode: MarqueeMode
    /** Gesture anchor in lane coordinates: x after the header column, y after the ruler. */
    anchorX: number
    anchorY: number
    lastX: number
    lastY: number
    startX: number
    startY: number
    moved: boolean
    rect: MarqueeRect
    raf: number | null
    /** Initiating pointer; other pointers' events are ignored (multi-touch),
     *  because their move would steer the box and their release would commit a
     *  partial selection. */
    pointerId: number
    onMove: (ev: PointerEvent) => void
    onUp: (ev: PointerEvent) => void
    onCancel: (ev: PointerEvent) => void
  }>(null)

  // The open compound sequence's lanes (root when the path is empty). The whole
  // timeline renders and gestures over THIS list, so editing a nested sequence
  // never touches a root lane.
  const activeSequencePath = useEditorStore((s) => s.activeSequencePath)
  // The compound breadcrumb is a real row between the ruler and the lanes.
  // Measure it so the playhead line, grab strips and row overlays start at the
  // first lane instead of the ruler bottom. Zero when the breadcrumb is absent.
  const breadcrumbRef = useRef<HTMLDivElement>(null)
  const [breadcrumbHeight, setBreadcrumbHeight] = useState(0)
  useLayoutEffect(() => {
    const el = breadcrumbRef.current
    setBreadcrumbHeight(el ? el.getBoundingClientRect().height : 0)
  }, [activeSequencePath])
  const rowsTop = RULER_HEIGHT + breadcrumbHeight
  const tracks = useMemo(() => activeTracks(doc, activeSequencePath), [doc, activeSequencePath])
  // True only after every mounted video/image strip request has settled; the
  // screenshot procedure waits on this root marker instead of a hand-picked clip.
  const filmstripsSettled = useSyncExternalStore(
    subscribeFilmstripReadiness,
    filmstripsReady,
    () => true,
  )
  const activeSequence =
    activeSequencePath.length > 0
      ? findSequence(doc, activeSequencePath[activeSequencePath.length - 1])
      : undefined

  const duration = activeSequence ? sequenceDuration(activeSequence) : docDuration(doc)
  // Sequence markers can sit past the last clip; the scrollable width must
  // reach them or a marker would be parked off-screen with no way to scroll
  // to it. Markers are root-scoped, so a child sequence shows none.
  const markerEnd = useMemo(() => markersEnd(doc.project), [doc.project])
  const rangeEnd = activeSequencePath.length === 0 ? (doc.project.sequenceOut ?? 0) : 0
  const contentWidth = Math.max(
    600,
    (Math.max(duration, markerEnd, rangeEnd) + TAIL_PADDING_SEC) * pxPerSec,
    viewportLaneWidth,
  )
  // Total pixel height of the track rows — bounds the playhead line and snap
  // guide so they never render in the empty strip below the last row.
  const tracksHeight = useMemo(() => tracks.reduce((h, t) => h + TRACK_HEIGHT[t.kind], 0), [tracks])

  // ————— seeking —————
  const seekToClientX = useCallback(
    (clientX: number) => {
      const rulerEl = contentRef.current?.querySelector('[data-ruler]')
      if (!rulerEl) return
      const rect = rulerEl.getBoundingClientRect()
      const t = Math.max(0, (clientX - rect.left) / pxPerSec)
      playbackRef.current?.seek(t)
    },
    [pxPerSec],
  )

  // ————— playhead follow during playback —————
  useEffect(() => {
    if (!playing) return
    const el = scrollRef.current
    if (!el) return
    const x = playhead * pxPerSec
    const viewStart = el.scrollLeft
    const viewEnd = viewStart + el.clientWidth - TRACK_HEADER_WIDTH
    if (x > viewEnd - 60 || x < viewStart) {
      el.scrollLeft = Math.max(0, x - 120)
    }
  }, [playhead, playing, pxPerSec])

  // ————— ctrl+wheel zoom around the cursor (non-passive) —————
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const store = useEditorStore.getState()
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
      const next = nextZoomPxPerSec(store.pxPerSec, factor)
      if (next === store.pxPerSec) return
      // keep the time under the cursor stationary
      const rect = el.getBoundingClientRect()
      const cursorX = e.clientX - rect.left - TRACK_HEADER_WIDTH
      const cursorTime = (el.scrollLeft + cursorX) / store.pxPerSec
      store.setPxPerSec(next)
      requestAnimationFrame(() => {
        el.scrollLeft = Math.max(0, cursorTime * next - cursorX)
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // ----- marquee (box) selection -----

  /**
   * Pointer position in lane coordinates: x from the lanes' origin (after the
   * sticky header column), y from the top of the first row (after the ruler
   * and any compound breadcrumb). The content box is re-read on every call, so
   * the mapping stays correct while the view auto-scrolls under a stationary
   * pointer.
   */
  const lanePointFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const contentEl = contentRef.current
      if (!contentEl) return null
      const rect = contentEl.getBoundingClientRect()
      return {
        x: clientX - rect.left - TRACK_HEADER_WIDTH,
        y: clientY - rect.top - rowsTop,
      }
    },
    [rowsTop],
  )

  /** Vertical span of every lane in lane coordinates, from the same row-height
   *  constants the lanes render with. */
  const laneBoxes = useCallback((tracks: Track[]) => {
    let top = 0
    return tracks.map((track) => {
      const box = { trackId: track.id, top, height: TRACK_HEIGHT[track.kind] }
      top += TRACK_HEIGHT[track.kind]
      return box
    })
  }, [])

  const updateMarqueeRect = (g: NonNullable<typeof marqueeRef.current>) => {
    const point = lanePointFromClient(g.lastX, g.lastY)
    if (!point) return
    g.rect = normalizeMarquee(g.anchorX, g.anchorY, point.x, point.y)
    setMarquee(g.rect)
  }

  /** The lane region's right edge: the scroll container's border box minus the
   *  vertical scrollbar gutter, which `getBoundingClientRect` includes. */
  const laneRightEdge = (el: HTMLDivElement, scrollRect: DOMRect) =>
    scrollRect.right - (el.offsetWidth - el.clientWidth)

  /**
   * One frame of edge auto-scroll: move the view, then re-derive the rect,
   * because the content slid under a stationary pointer and a scroll fires no
   * pointermove.
   */
  const marqueeTick = () => {
    const g = marqueeRef.current
    const el = scrollRef.current
    if (!g || !el) return
    g.raf = null
    const scrollRect = el.getBoundingClientRect()
    const dy = autoScrollStep(g.lastY, scrollRect)
    const dx = autoScrollStepX(g.lastX, {
      left: scrollRect.left + TRACK_HEADER_WIDTH,
      right: laneRightEdge(el, scrollRect),
    })
    if (dy === 0 && dx === 0) return
    const beforeTop = el.scrollTop
    const beforeLeft = el.scrollLeft
    el.scrollTop += dy
    el.scrollLeft += dx
    if (el.scrollTop === beforeTop && el.scrollLeft === beforeLeft) return
    // Queue the next frame before touching the overlay, so a re-entrant call
    // cannot stack a second loop on top of this one.
    g.raf = requestAnimationFrame(marqueeTick)
    updateMarqueeRect(g)
  }

  /** Run the auto-scroll loop only while the pointer holds an edge band. */
  const syncMarqueeAutoScroll = (g: NonNullable<typeof marqueeRef.current>) => {
    const el = scrollRef.current
    if (!el) return
    const scrollRect = el.getBoundingClientRect()
    const dy = autoScrollStep(g.lastY, scrollRect)
    const dx = autoScrollStepX(g.lastX, {
      left: scrollRect.left + TRACK_HEADER_WIDTH,
      right: laneRightEdge(el, scrollRect),
    })
    if (dy === 0 && dx === 0) {
      if (g.raf !== null) {
        cancelAnimationFrame(g.raf)
        g.raf = null
      }
      return
    }
    if (g.raf === null) g.raf = requestAnimationFrame(marqueeTick)
  }

  const moveMarquee = (clientX: number, clientY: number) => {
    const g = marqueeRef.current
    if (!g) return
    g.lastX = clientX
    g.lastY = clientY
    // A tiny wobble stays a click, so deselecting on empty space remains easy.
    if (!g.moved && Math.abs(clientX - g.startX) < 3 && Math.abs(clientY - g.startY) < 3) return
    g.moved = true
    updateMarqueeRect(g)
    syncMarqueeAutoScroll(g)
  }

  /**
   * A browser-cancelled gesture (touch pan, native drag) never completed as
   * intended, so it must not rewrite the selection: tear the gesture down
   * without committing. `pointerup` still commits via endMarquee.
   */
  const cancelMarquee = () => {
    const g = marqueeRef.current
    if (!g) return
    window.removeEventListener('pointermove', g.onMove)
    window.removeEventListener('pointerup', g.onUp, true)
    window.removeEventListener('pointercancel', g.onCancel, true)
    if (g.raf !== null) cancelAnimationFrame(g.raf)
    marqueeRef.current = null
    setMarquee(null)
  }

  const endMarquee = () => {
    const g = marqueeRef.current
    if (!g) return
    window.removeEventListener('pointermove', g.onMove)
    window.removeEventListener('pointerup', g.onUp, true)
    window.removeEventListener('pointercancel', g.onCancel, true)
    if (g.raf !== null) cancelAnimationFrame(g.raf)
    marqueeRef.current = null
    setMarquee(null)
    const store = useEditorStore.getState()
    if (!g.moved) {
      // A click on empty space clears the selection (the pre-marquee
      // behavior); a modifier click leaves it alone, since the user was
      // aiming at a selection edit they never completed.
      if (g.mode === 'replace') store.select(null)
      return
    }
    const hits = marqueeHitClipIds(
      store.doc,
      laneBoxes(activeTracks(store.doc, store.activeSequencePath)),
      g.rect,
      store.pxPerSec,
    )
    store.setSelections(resolveMarqueeSelection(store.doc, hits, store.selections, g.mode))
  }

  /**
   * Pointer-down on empty lane space starts a box selection. Clips (their own
   * gesture), the ruler (scrubbing) and the track headers are excluded. With
   * the razor tool active a click on empty space keeps its old deselect
   * behavior instead of arming a marquee.
   */
  const beginMarquee = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('[data-testid^="clip-"]')) return
    if (target.closest('[data-ruler]')) return
    if (target.closest('[data-testid^="track-header-"]')) return
    if (target !== e.currentTarget && !target.dataset.laneId) return
    const store = useEditorStore.getState()
    if (store.activeTool !== 'select') {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) store.select(null)
      return
    }
    // One gesture at a time, like ClipView: a marquee whose pointerup was lost
    // (released outside the window) must not swallow the next drag. Close it
    // first, then start this one.
    if (marqueeRef.current) endMarquee()
    const anchor = lanePointFromClient(e.clientX, e.clientY)
    if (!anchor) return
    const mode: MarqueeMode = e.shiftKey ? 'add' : e.ctrlKey || e.metaKey ? 'toggle' : 'replace'
    const g = {
      mode,
      anchorX: anchor.x,
      anchorY: anchor.y,
      lastX: e.clientX,
      lastY: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      rect: normalizeMarquee(anchor.x, anchor.y, anchor.x, anchor.y),
      raf: null as number | null,
      pointerId: e.pointerId,
      onMove: (ev: PointerEvent) => {
        if (ev.pointerId !== marqueeRef.current?.pointerId) return
        moveMarquee(ev.clientX, ev.clientY)
      },
      onUp: (ev: PointerEvent) => {
        if (ev.pointerId !== marqueeRef.current?.pointerId) return
        endMarquee()
      },
      onCancel: (ev: PointerEvent) => {
        if (ev.pointerId !== marqueeRef.current?.pointerId) return
        cancelMarquee()
      },
    }
    marqueeRef.current = g
    // No overlay yet: a pointerdown that never travels must stay an invisible
    // click, not a zero-size flash of the rect.
    window.addEventListener('pointermove', g.onMove)
    // Capture phase, like ClipView's drags: EditorShell's dangling-gesture net
    // listens on bubble and must never pre-empt the owner's pointerup.
    window.addEventListener('pointerup', g.onUp, true)
    window.addEventListener('pointercancel', g.onCancel, true)
  }

  /**
   * The playhead line doubles as a scrub handle. The ruler already scrubs, but
   * the long pink line is the affordance users reach for over the clips. When
   * it was pointer-events-none, that press fell through to the clip and moved
   * it instead. The narrow wrapper captures the drag without widening the line.
   */
  const playheadTimeAt = (clientX: number, clientY: number): number => {
    const point = lanePointFromClient(clientX, clientY)
    // Signed: the grab offset is computed from this, and movePlayheadDrag does
    // the final [0, duration] clamp. Pre-clamping here made a left-edge grab
    // carry a positive offset it could never spend, so the playhead could not
    // reach zero.
    return point ? point.x / pxPerSec : 0
  }

  const beginPlayheadDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    // One pointer owns the scrub. A second press must not replace the owner
    // and strand the first pointer's capture.
    if (playheadDragRef.current) return
    const time = playheadTimeAt(e.clientX, e.clientY)
    playheadDragRef.current = { pointerId: e.pointerId, offset: playhead - time }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* headless/automation: proceed without capture */
    }
    playbackRef.current?.pause()
    playbackRef.current?.seek(playhead)
  }

  const movePlayheadDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = playheadDragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    // A release outside the strip (or a lane removed under the capture) must
    // not leave a hover seeking with no button down.
    if (e.buttons === 0) {
      playheadDragRef.current = null
      return
    }
    const store = useEditorStore.getState()
    const duration = activeSequenceDuration(store.doc, store.activeSequencePath)
    const next = Math.min(Math.max(playheadTimeAt(e.clientX, e.clientY) + drag.offset, 0), duration)
    playbackRef.current?.seek(next)
  }

  const endPlayheadDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = playheadDragRef.current
    if (!drag || e.pointerId !== drag.pointerId) return
    playheadDragRef.current = null
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* synthetic pointer */
    }
  }

  // Unmount safety net: never leave window listeners or a rAF loop behind.
  useEffect(
    () => () => {
      const g = marqueeRef.current
      if (!g) return
      window.removeEventListener('pointermove', g.onMove)
      window.removeEventListener('pointerup', g.onUp, true)
      window.removeEventListener('pointercancel', g.onCancel, true)
      if (g.raf !== null) cancelAnimationFrame(g.raf)
      marqueeRef.current = null
    },
    [],
  )

  // ————— media drop zones (onto a lane, or BETWEEN tracks) —————

  /** Resolves a drag position to the drop feedback to show (null = not a target). */
  const computeIndicator = useCallback(
    (e: React.DragEvent): DropIndicator | null => {
      const scrollEl = scrollRef.current
      const contentEl = contentRef.current
      if (!scrollEl || !contentEl) return null
      const scrollRect = scrollEl.getBoundingClientRect()
      const contentRect = contentEl.getBoundingClientRect()
      // The sticky ruler zone and the sticky header column are not drop
      // targets — this also rejects the ruler's home position when unscrolled.
      if (e.clientY < scrollRect.top + RULER_HEIGHT) return null
      if (e.clientX < scrollRect.left + TRACK_HEADER_WIDTH) return null
      const heights = tracks.map((t) => TRACK_HEIGHT[t.kind])
      const target = computeTrackDropTarget(e.clientY - contentRect.top - rowsTop, heights)
      if (!target) return null
      if (target.mode === 'lane') return { mode: 'lane', index: target.index }
      const dragKind = mediaKindFromDragEvent(e)
      const kind = dragKind ? trackKindForMedia(dragKind) : 'video'
      return {
        mode: 'insert',
        index: target.index,
        top: target.y,
        kind,
        name: previewTrackName(doc, kind, activeSequencePath[activeSequencePath.length - 1]),
      }
    },
    [doc, tracks, activeSequencePath, rowsTop],
  )

  const handleDragOver = (e: React.DragEvent) => {
    // React only to media-bin drags: clip move/trim gestures use pointer
    // events (no dataTransfer payload) and OS file drags keep their native
    // behavior (import happens via the media bin).
    if (!e.dataTransfer.types.includes('application/x-media-id')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDropIndicator(computeIndicator(e))
  }

  const handleDragLeave = (e: React.DragEvent) => {
    // Fires when moving BETWEEN children too — only clear when genuinely
    // leaving the timeline content (or the window).
    const next = e.relatedTarget as Node | null
    if (next && contentRef.current?.contains(next)) return
    setDropIndicator(null)
  }

  const handleDrop = (e: React.DragEvent) => {
    setDropIndicator(null)
    if (!e.dataTransfer.types.includes('application/x-media-id')) return
    e.preventDefault()
    const target = computeIndicator(e)
    const contentEl = contentRef.current
    if (!target || !contentEl) return
    const store = useEditorStore.getState()
    const mediaId = e.dataTransfer.getData('application/x-media-id')
    const asset = store.doc.media.find((m) => m.id === mediaId)
    if (!asset) return

    // Drop time from the content-frame x (lanes start after the header column).
    let t = Math.max(
      0,
      (e.clientX - contentEl.getBoundingClientRect().left - TRACK_HEADER_WIDTH) / store.pxPerSec,
    )
    if (store.snapEnabled) {
      const points = computeSnapPoints(store.doc, {
        includeTimelineEnd: false,
        playhead: store.playhead,
        activeSequencePath: store.activeSequencePath,
      })
      t = applySnap(t, points, SNAP_THRESHOLD_PX / store.pxPerSec).time
    }

    // A non-finite drop time has no position to place at. The lane and
    // new-track paths both use `t`, so refuse once before either can build.
    if (!Number.isFinite(t)) {
      toast({
        title: 'Placement refused',
        description: placementRefusalMessage('time'),
        variant: 'destructive',
      })
      return
    }

    if (target.mode === 'lane') {
      const track = tracks[target.index]
      const incompatible = !trackFitsAsset(track, asset.kind)
      // Refusal precedence: an incompatible lane beats the mode, and an atomic
      // placement refusal beats the commit. In the two new modes a wrong-kind
      // lane refuses outright instead of silently relocating (behavior change).
      if (incompatible && store.dropMode !== 'place') {
        toast({
          title: 'Incompatible track',
          description: `${asset.kind} material cannot go on a ${track.kind} track`,
          variant: 'destructive',
        })
        return
      }
      if (store.dropMode !== 'place') {
        const outcome = commandsToPlaceMedia(
          store.doc,
          asset,
          t,
          store.dropMode,
          track.id,
          store.untargetedTracks,
          store.activeSequencePath[store.activeSequencePath.length - 1],
        )
        if (!outcome.commands) {
          toast({
            title: 'Placement refused',
            description: placementRefusalMessage(outcome.refusal ?? 'span'),
            variant: 'destructive',
          })
          return
        }
        store.apply(outcome.commands)
        return
      }
      // `place` keeps today's plain drop, including its silent lane relocation.
      const commands = commandsToAddMedia(
        store.doc,
        asset,
        t,
        track.id,
        store.untargetedTracks,
        store.activeSequencePath[store.activeSequencePath.length - 1],
      )
      if (!commands) {
        toast({
          title: 'Incompatible track',
          description: `${asset.kind} material cannot go on a ${track.kind} track`,
          variant: 'destructive',
        })
        return
      }
      store.apply(commands)
      return
    }
    // Edge strip / empty area below the rows: create a layer at the exact
    // boundary the user pointed at (Premiere-style drop-between-tracks).
    store.apply(
      commandsToAddMediaInNewTrack(
        store.doc,
        asset,
        t,
        target.index,
        store.untargetedTracks,
        store.activeSequencePath[store.activeSequencePath.length - 1],
      ),
    )
  }

  // Safety net: drags that end outside the timeline (dropped back on the bin,
  // cancelled, Escape) never hit our drop/dragleave handlers — `dragend`
  // always fires on the drag source, so a window-level listener clears the
  // indicator no matter where the gesture ends.
  useEffect(() => {
    if (!dropIndicator) return
    const clear = () => setDropIndicator(null)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [dropIndicator])

  const addTrack = useCallback((kind: TrackKind) => {
    const sequenceId = useEditorStore.getState().activeSequencePath
    const id = sequenceId[sequenceId.length - 1]
    useEditorStore.getState().apply({
      type: 'addTrack',
      kind,
      trackId: uid('track'),
      ...(id ? { sequenceId: id } : {}),
    })
  }, [])

  // ————— keep the view on the lanes you were looking at when a track is added —————
  // Only ~two rows fit in the track area, so a new lane takes its slot out of
  // the lanes below it — which is how "add an audio track" used to hide the very
  // clip you meant to drag onto it. Adding a lane shifts every lane below the
  // insertion down by exactly one row, so scrolling by that row cancels the
  // shift and leaves them where they were. The browser clamps, so when every lane
  // still fits nothing moves at all. The new lane is not force-scrolled into view
  // on purpose: the lanes you were working on win, and drag auto-scroll is what
  // reaches a lane that is off-screen.
  const trackIdsRef = useRef<string[]>([])
  useEffect(() => {
    const ids = tracks.map((t) => t.id)
    const prev = trackIdsRef.current
    trackIdsRef.current = ids
    // Only a genuine ADD scrolls — project load, undo/redo and deletes must not
    // move the viewport under the user.
    if (prev.length === 0 || ids.length <= prev.length) return
    const added = ids.find((id) => !prev.includes(id))
    const scrollEl = scrollRef.current
    // Match on the dataset rather than interpolating the id into a selector:
    // a track id can arrive from a loaded project file and may contain quotes.
    const rowEl = added
      ? Array.from(scrollEl?.querySelectorAll<HTMLElement>('[data-track-row]') ?? []).find(
          (el) => el.dataset.trackRow === added,
        )
      : null
    if (!scrollEl || !rowEl) return
    scrollEl.scrollTop += rowEl.getBoundingClientRect().height
  }, [tracks])

  /** Commit a group rename, keeping the dialog and draft open on refusal. */
  const submitGroupRename = () => {
    if (!groupEdit) return
    try {
      useEditorStore.getState().apply({
        type: 'renameTrackGroup',
        groupId: groupEdit.id,
        name: groupNameDraft,
      })
      setGroupEdit(null)
      setGroupRenameError(null)
    } catch (error) {
      setGroupRenameError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <section
      aria-label="Timeline"
      data-filmstrips-ready={filmstripsSettled ? 'true' : 'false'}
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      <div
        ref={scrollRef}
        {...{ [TIMELINE_SCROLL_ATTRIBUTE]: '' }}
        className="editor-scroll relative min-h-0 flex-1 overflow-auto"
        onPointerDown={(e) => {
          // A click on the bare scroll surface (outside the content box, e.g.
          // right of a short timeline) deselects; lane clicks are owned by
          // beginMarquee on the content div.
          if (e.target === e.currentTarget) useEditorStore.getState().select(null)
        }}
      >
        <div
          ref={contentRef}
          className="relative"
          style={{
            width: TRACK_HEADER_WIDTH + contentWidth,
            minHeight: '100%',
          }}
          onPointerDown={beginMarquee}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {/* ruler row — z-40: covers clips, playhead line and track headers
              when they scroll beneath it vertically */}
          <div className="sticky top-0 z-40 flex bg-card" style={{ height: RULER_HEIGHT }}>
            <div
              className="sticky left-0 z-50 flex shrink-0 items-center justify-between border-b border-r bg-card py-1 pl-2 pr-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
              style={{ width: TRACK_HEADER_WIDTH }}
            >
              <div className="flex min-w-0 flex-col">
                <span>Timeline</span>
                <TimelineFilmstripProgress />
              </div>
              {/* Always-visible add-track affordance right where the tracks
                  live (the toolbar "+" dropdown alone was not discoverable —
                  user feedback: "I don't see a way to add another video"). */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6"
                    aria-label="Add track"
                    title="Add track (video / audio / text)"
                  >
                    <Plus className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => addTrack('video')}>
                    <Video className="mr-2 size-4 text-emerald-400" /> Video track
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addTrack('audio')}>
                    <AudioLines className="mr-2 size-4 text-amber-400" /> Audio track
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => addTrack('text')}>
                    <TypeIcon className="mr-2 size-4 text-violet-400" /> Text track
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div data-ruler className="relative border-b">
              <Ruler
                width={contentWidth}
                pxPerSec={pxPerSec}
                onScrubStart={(t) => {
                  scrubbingRef.current = true
                  // Scrubbing pauses playback, as in Premiere: dragging the
                  // playhead through a seek-latency storm (one force-seek per
                  // move with the clock running) is the one path that can
                  // starve every element of a decode and black out the preview.
                  playbackRef.current?.pause()
                  playbackRef.current?.seek(t)
                }}
                onScrub={(t) => playbackRef.current?.seek(t)}
                onScrubEnd={() => {
                  scrubbingRef.current = false
                }}
              />
              {/* Sequence In/Out work area, below the marker tabs */}
              <SequenceRange pxPerSec={pxPerSec} />
              {/* Sequence markers: DOM overlay above the ruler canvas */}
              <SequenceMarkers pxPerSec={pxPerSec} />
            </div>
            {/* playhead diamond — inside the ruler row so the sticky corner
                cell paints over it when the playhead scrolls under the header
                column (it used to be a z-40 full-height element that sliced
                through the V1/A1 headers — user-reported visual bug) */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 z-30"
              style={{ left: TRACK_HEADER_WIDTH + playhead * pxPerSec }}
            >
              <div className="absolute -left-[5px] top-0 size-[11px] rotate-45 bg-rose-500" />
            </div>
          </div>

          {/* Compound breadcrumb (0.8.1): visible only inside a child sequence.
              Each crumb jumps to that level; "Project" returns to the root. */}
          {activeSequencePath.length > 0 && (
            <div
              ref={breadcrumbRef}
              data-testid="sequence-breadcrumb"
              className="flex items-center gap-1 border-b border-border/60 bg-background/80 px-2 py-1 text-[11px]"
            >
              <button
                type="button"
                className="rounded px-1 text-muted-foreground hover:text-foreground"
                onClick={() => useEditorStore.getState().setActiveSequencePath([])}
              >
                Project
              </button>
              {activeSequencePath.map((id, i) => {
                const isLast = i === activeSequencePath.length - 1
                return (
                  <span key={id} className="flex items-center gap-1">
                    <span className="text-muted-foreground">/</span>
                    <button
                      type="button"
                      className={cn(
                        'rounded px-1',
                        isLast ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                      onClick={() =>
                        useEditorStore
                          .getState()
                          .setActiveSequencePath(activeSequencePath.slice(0, i + 1))
                      }
                    >
                      {findSequence(doc, id)?.name ?? 'Sequence'}
                    </button>
                  </span>
                )
              })}
            </div>
          )}

          {/* track rows — the row INDEX doubles as the z-position: index 0 is
              the topmost compositing layer (compositor draws last→first), so
              a drop between rows maps 1:1 to an addTrack atIndex insertion */}
          {tracks.map((track, rowIndex) => (
            <div
              key={track.id}
              data-track-row={track.id}
              className="flex"
              style={{ height: TRACK_HEIGHT[track.kind] }}
            >
              <TrackHeader
                track={track}
                canDelete={tracks.length > 1}
                onRenameGroup={(group) => {
                  setGroupEdit(group)
                  setGroupNameDraft(group.name)
                  setGroupRenameError(null)
                }}
              />
              <div
                data-lane-id={track.id}
                data-lane-kind={track.kind}
                data-visible={track.visible === false ? 'false' : 'true'}
                data-locked={track.locked === true ? 'true' : 'false'}
                className={cn(
                  'relative flex-1 border-b border-border/60',
                  track.visible === false && 'opacity-60',
                  track.kind === 'video' && 'bg-emerald-950/20',
                  track.kind === 'audio' && 'bg-amber-950/20',
                  track.kind === 'text' && 'bg-violet-950/20',
                  dropIndicator?.mode === 'lane' &&
                    dropIndicator.index === rowIndex &&
                    LANE_DROP_HIGHLIGHT[track.kind],
                  // Razor tool (Premiere C): the blade cursor everywhere on
                  // the lanes — pointer-down on a clip now cuts it.
                  activeTool === 'razor' && 'cursor-crosshair',
                )}
                style={{ width: contentWidth }}
              >
                {/* Pending lane-drop behavior: a mode badge on the lane only.
                    The between-rows insertion line keeps its create-track
                    meaning and is never relabeled as a placement mode. */}
                {dropIndicator?.mode === 'lane' &&
                  dropIndicator.index === rowIndex &&
                  dropMode !== 'place' && (
                    <span
                      aria-hidden="true"
                      data-testid="lane-drop-mode"
                      className="pointer-events-none absolute left-2 top-1 z-10 rounded bg-rose-500/90 px-1.5 py-0.5 text-[10px] font-semibold text-rose-50 shadow-md"
                    >
                      {dropMode === 'insert' ? 'Insert' : 'Overwrite'}
                    </span>
                  )}
                {track.clips.map((clip, i) => (
                  <ClipView
                    key={clip.id}
                    doc={doc}
                    clip={clip}
                    track={track}
                    pxPerSec={pxPerSec}
                    height={TRACK_HEIGHT[track.kind]}
                    fadeIn={computeFadeIn(track.clips, i)}
                    onSnapGuide={(t) => useEditorStore.getState().setSnapLine(t)}
                  />
                ))}
              </div>
            </div>
          ))}

          {/* playhead line — starts BELOW the ruler (the diamond lives in the
              ruler row above), spans exactly the track rows, and paints UNDER
              the sticky headers (z-30) so scrolling it beneath the header
              column hides it instead of slicing through the V1/A1 labels. */}
          <div
            aria-hidden="true"
            data-testid="playhead-line"
            className="pointer-events-none absolute z-20 w-px bg-rose-500/90"
            style={{
              left: TRACK_HEADER_WIDTH + playhead * pxPerSec,
              top: rowsTop,
              height: tracksHeight,
            }}
          />
          {/* Per-lane grab strips: pressing the line scrubs instead of
              falling through to the clip. They cover the whole lane except
              when a clip marker tab sits on the playhead; only that lane
              keeps the bottom inset so the marker stays clickable. The razor
              owns every press over a clip, so the strips step aside. */}
          {activeTool !== 'razor' &&
            laneBoxes(tracks).map((box) => {
              const track = tracks.find((t) => t.id === box.trackId)
              const reserveMarkerRow =
                track !== undefined && markerTabAtPlayhead(track, playhead, pxPerSec)
              return (
                <div
                  key={`playhead-hit-${box.trackId}`}
                  aria-hidden="true"
                  data-playhead-hit={box.trackId}
                  className="absolute z-20 cursor-ew-resize touch-none"
                  style={{
                    left: TRACK_HEADER_WIDTH + playhead * pxPerSec - PLAYHEAD_HIT_WIDTH / 2,
                    top: rowsTop + box.top,
                    height: Math.max(
                      0,
                      box.height - (reserveMarkerRow ? PLAYHEAD_HIT_BOTTOM_INSET : 0),
                    ),
                    width: PLAYHEAD_HIT_WIDTH,
                  }}
                  onPointerDown={beginPlayheadDrag}
                  onPointerMove={movePlayheadDrag}
                  onPointerUp={endPlayheadDrag}
                  onPointerCancel={endPlayheadDrag}
                  onLostPointerCapture={(e) => {
                    if (playheadDragRef.current?.pointerId === e.pointerId) {
                      playheadDragRef.current = null
                    }
                  }}
                />
              )
            })}

          {/* snap guide — above clips, below playhead/headers/ruler, and
              confined to the track rows like the playhead line */}
          {snapLine !== null && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-[15] w-px bg-amber-300"
              style={{
                left: TRACK_HEADER_WIDTH + snapLine * pxPerSec,
                top: rowsTop,
                height: tracksHeight,
              }}
            />
          )}

          {/* marquee (box) selection: rose like the selection ring, above the
              clips (z-10) and under the snap guide (z-15). Pointer-events-none
              so the drag that draws it stays on the background. */}
          {marquee && (
            <div
              aria-hidden="true"
              data-testid="marquee-rect"
              className="pointer-events-none absolute z-[12] rounded-sm border border-rose-400/80 bg-rose-500/10"
              style={{
                left: TRACK_HEADER_WIDTH + marquee.left,
                top: rowsTop + marquee.top,
                width: Math.max(0, marquee.right - marquee.left),
                height: Math.max(0, marquee.bottom - marquee.top),
              }}
            />
          )}

          {/* drop-between-tracks indicator: a kind-colored line at the exact
              boundary where a new track will be created, with a "+ V2" preview
              pill. Content-frame coordinates (scrolls with the rows); painted
              above clips and the playhead (z-[25]) but under the sticky
              headers (z-30) and ruler (z-40). */}
          {dropIndicator?.mode === 'insert' && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-[25]"
              style={{
                left: TRACK_HEADER_WIDTH,
                width: contentWidth,
                // Keep the 2px line fully inside the rows region — at the top
                // boundary it would otherwise hide under the sticky ruler.
                top: rowsTop + Math.max(0, dropIndicator.top - 1),
              }}
            >
              <div
                data-testid="track-insert-line"
                className={cn(
                  'h-0.5 rounded-full',
                  dropIndicator.kind === 'video' ? 'bg-emerald-400' : 'bg-amber-400',
                )}
              />
              <div
                data-testid="track-insert-label"
                className={cn(
                  'absolute left-2 flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold shadow-md',
                  // Above the topmost boundary the pill would slide under the
                  // sticky ruler — flip it below the line instead.
                  dropIndicator.top === 0 ? 'top-1' : '-top-5',
                  dropIndicator.kind === 'video'
                    ? 'bg-emerald-500 text-emerald-50'
                    : 'bg-amber-500 text-amber-50',
                )}
              >
                <Plus className="size-3" />
                {dropIndicator.name}
              </div>
            </div>
          )}
        </div>
      </div>

      <Dialog
        open={groupEdit !== null}
        onOpenChange={(next) => {
          if (next) return
          setGroupEdit(null)
          setGroupRenameError(null)
        }}
      >
        <DialogContent className="sm:max-w-sm" data-testid="track-group-rename-dialog">
          <DialogHeader>
            <DialogTitle>Rename group</DialogTitle>
            <DialogDescription>Group controls write every member track.</DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Group name"
            value={groupNameDraft}
            maxLength={TRACK_GROUP_NAME_MAX}
            onChange={(event) => {
              setGroupNameDraft(event.target.value)
              if (groupRenameError) setGroupRenameError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submitGroupRename()
              }
            }}
          />
          {groupRenameError && (
            <p
              role="alert"
              data-testid="track-group-rename-error"
              className="text-xs text-destructive"
            >
              {groupRenameError}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setGroupEdit(null)}>
              Cancel
            </Button>
            <Button data-testid="track-group-rename-save" onClick={submitGroupRename}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

/**
 * A timeline lane's header: kind icon, name (double-click or the menu to
 * rename), the visibility/mute/solo/lock controls, and the track menu.
 *
 * The menu is where the track-level commands live — `renameTrack` and
 * `removeTrack` had no UI reachable from anywhere, so neither was usable.
 */
/**
 * Global thumbnail progress in the timeline header (0.18.0): sums every
 * active and queued strip job. Hidden until a job has run for 300 ms.
 */
function TimelineFilmstripProgress() {
  const progress = useSyncExternalStore(
    subscribeFilmstripProgress,
    filmstripProgressSnapshot,
    filmstripProgressSnapshot,
  )
  const signature = progress.map((entry) => `${entry.key}:${entry.total}`).join('|')
  const [armed, setArmed] = useState<string | null>(null)
  const completed = progress.reduce((sum, entry) => sum + entry.completed, 0)
  const total = progress.reduce((sum, entry) => sum + entry.total, 0)

  useEffect(() => {
    if (!signature) return
    const timer = setTimeout(() => setArmed(signature), 300)
    return () => clearTimeout(timer)
  }, [signature])

  if (!signature || total === 0 || armed !== signature) return null
  return (
    <div
      data-testid="timeline-filmstrip-progress"
      role="progressbar"
      aria-label="Thumbnails"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={completed}
      className="mt-0.5 w-full normal-case tracking-normal"
    >
      <div className="h-0.5 w-full overflow-hidden rounded bg-border">
        <div
          className="h-full bg-foreground/80 transition-[width] duration-150"
          style={{ width: `${(completed / Math.max(1, total)) * 100}%` }}
        />
      </div>
      <span className="text-[9px] tabular-nums text-muted-foreground">
        Thumbnails {completed}/{total}
      </span>
    </div>
  )
}

/**
 * A grouped track's compact chip and shared controls (0.26.0). The chip fits
 * the crowded header; the dropdown owns the batch controls. Each control plans
 * the mixed-state next value from the current member flags, so the command
 * writes one value to every participant and one undo entry covers the action.
 */
function GroupChip({
  group,
  trackId,
  members,
  onRename,
}: {
  group: TrackGroup
  trackId: string
  members: Track[]
  onRename: (group: TrackGroup) => void
}) {
  const apply = useEditorStore((s) => s.apply)
  const setFlag = (flag: 'muted' | 'solo' | 'hidden' | 'locked') => {
    const value = planGroupFlag(members, flag)
    if (value === undefined) return
    apply({ type: 'setTrackGroupFlag', groupId: group.id, flag, value })
  }
  const mutedNext = planGroupFlag(members, 'muted')
  const hiddenNext = planGroupFlag(members, 'hidden')
  const lockedNext = planGroupFlag(members, 'locked')
  const soloNext = planGroupFlag(members, 'solo')
  const mutedState = groupFlagDisplay(members, 'muted')
  const hiddenState = groupFlagDisplay(members, 'hidden')
  const lockedState = groupFlagDisplay(members, 'locked')
  const soloState = groupFlagDisplay(members, 'solo')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          data-testid={`track-group-${trackId}`}
          className="size-5 shrink-0 text-sky-400"
          aria-label={`${group.name} group controls`}
          title={`Group: ${group.name}`}
        >
          <Layers className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuLabel className="truncate">{group.name}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => useEditorStore.getState().selectTrackGroup(group.id)}>
          Select group
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-testid="group-toggle-mute"
          onSelect={() => setFlag('muted')}
          disabled={mutedNext === undefined}
        >
          {mutedNext ? 'Mute group' : 'Unmute group'}
          {mutedState === 'mixed' && (
            <span className="ml-auto text-[10px] text-muted-foreground">mixed</span>
          )}
        </DropdownMenuItem>
        {soloNext !== undefined && (
          <DropdownMenuItem data-testid="group-toggle-solo" onSelect={() => setFlag('solo')}>
            {soloNext ? 'Solo group' : 'Unsolo group'}
            {soloState === 'mixed' && (
              <span className="ml-auto text-[10px] text-muted-foreground">mixed</span>
            )}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          data-testid="group-toggle-hidden"
          onSelect={() => setFlag('hidden')}
          disabled={hiddenNext === undefined}
        >
          {hiddenNext ? 'Hide group' : 'Show group'}
          {hiddenState === 'mixed' && (
            <span className="ml-auto text-[10px] text-muted-foreground">mixed</span>
          )}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="group-toggle-lock"
          onSelect={() => setFlag('locked')}
          disabled={lockedNext === undefined}
        >
          {lockedNext ? 'Lock group' : 'Unlock group'}
          {lockedState === 'mixed' && (
            <span className="ml-auto text-[10px] text-muted-foreground">mixed</span>
          )}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="group-rename" onSelect={() => onRename(group)}>
          Rename group…
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="group-remove-track"
          onSelect={() => apply({ type: 'removeTrackFromGroup', trackId })}
        >
          Remove track from group
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="group-delete"
          onSelect={() => apply({ type: 'removeTrackGroup', groupId: group.id })}
        >
          Delete group
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TrackHeader({
  track,
  canDelete,
  onRenameGroup,
}: {
  track: Track
  canDelete: boolean
  onRenameGroup: (group: TrackGroup) => void
}) {
  const KindIcon = track.kind === 'video' ? Video : track.kind === 'audio' ? AudioLines : TypeIcon
  const untargeted = useEditorStore((s) => s.untargetedTracks.includes(track.id))
  const doc = useEditorStore((s) => s.doc)
  const activeSequencePath = useEditorStore((s) => s.activeSequencePath)
  const owner = findTrackIn(doc, track.id)?.sequenceId
  const group = trackGroupById(doc.project, track.groupId)
  const groupMembers = group ? groupTracks(activeTracks(doc, activeSequencePath), group.id) : []
  const availableGroups = (doc.project.trackGroups ?? []).filter(
    (entry) => trackGroupMembership(doc, entry.id)?.sequenceId === owner,
  )
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(track.name)
  const renameInputRef = useRef<HTMLInputElement>(null)
  // Choosing “Rename Track…” has to out-race Radix's focus return: the field
  // mounts only once the menu unmounts, and the menu then hands focus back to
  // the header — which silently swallowed every keystroke. The flag lets us
  // suppress that one focus restore; the effect below focuses the field.
  const renameFromMenuRef = useRef(false)
  const toggleMute = () =>
    useEditorStore.getState().apply({ type: 'toggleTrackMute', trackId: track.id })
  // Solo is an audio-monitoring control (0.14.0): the header only shows it on
  // audio lanes, and the command refuses it on any other kind anyway.
  const soloed = track.solo === true
  const setSolo = (solo: boolean) => {
    if (soloed === solo) return
    useEditorStore.getState().apply({ type: 'setTrackSolo', trackId: track.id, solo })
  }
  // Lock (0.14.0): valid on every lane kind. Dispatch only on a real change;
  // the command layer always writes a history entry, so the UI must not send
  // a no-op.
  const locked = track.locked === true
  const setLocked = (next: boolean) => {
    if (locked === next) return
    useEditorStore.getState().apply({ type: 'setTrackLocked', trackId: track.id, locked: next })
  }
  // Visibility eyeball (0.8.6): video/text lanes only. Audio lanes keep the
  // mute toggle above; a video-only flag would do nothing there.
  const hidden = track.visible === false
  const toggleVisible = () =>
    useEditorStore.getState().apply({ type: 'setTrackVisible', trackId: track.id, visible: hidden })
  const setTargeted = (targeted: boolean) =>
    useEditorStore.getState().setTrackTargeted(track.id, targeted)
  const deleteTrack = () =>
    useEditorStore.getState().apply({ type: 'removeTrack', trackId: track.id })
  // Close Gaps targets THIS lane, which is what makes the per-track row work
  // with nothing selected. The shared predicate covers both the plan and the
  // lock gate, so the row cannot promise a refused edit.
  const closeGapsAvailable = canCloseGaps(doc, track.id)
  const closeGaps = () => {
    const store = useEditorStore.getState()
    if (!canCloseGaps(store.doc, track.id)) return
    store.apply({ type: 'closeGaps', trackId: track.id })
  }
  const startRename = () => {
    setDraft(track.name)
    setRenaming(true)
  }
  const commitRename = () => {
    const name = draft.trim()
    if (name && name !== track.name) {
      useEditorStore.getState().apply({ type: 'renameTrack', trackId: track.id, name })
    }
    setRenaming(false)
  }

  useEffect(() => {
    if (!renaming) return
    // A frame later, so this lands after Radix has finished closing the menu
    // and any of its focus juggling has settled.
    const id = requestAnimationFrame(() => renameInputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [renaming])

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid={`track-header-${track.id}`}
          data-targeted={untargeted ? 'false' : 'true'}
          data-visible={hidden ? 'false' : 'true'}
          data-locked={locked ? 'true' : 'false'}
          className={cn(
            'sticky left-0 z-30 flex shrink-0 items-center gap-1.5 border-b border-r border-b-border/60 bg-card px-2',
            hidden && 'opacity-60',
          )}
          style={{ width: TRACK_HEADER_WIDTH }}
        >
          <KindIcon
            className={cn(
              'size-3.5 shrink-0',
              untargeted && 'opacity-40',
              track.kind === 'video' && 'text-emerald-400',
              track.kind === 'audio' && 'text-amber-400',
              track.kind === 'text' && 'text-violet-400',
            )}
          />
          {renaming ? (
            <Input
              ref={renameInputRef}
              aria-label={`Rename ${track.name}`}
              className="h-6 min-w-0 flex-1 px-1 text-xs"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitRename()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setRenaming(false)
                }
              }}
            />
          ) : (
            <span
              className="min-w-0 flex-1 truncate text-xs font-medium"
              title={track.name}
              onDoubleClick={startRename}
            >
              {track.name}
            </span>
          )}
          {group && (
            <GroupChip
              group={group}
              trackId={track.id}
              members={groupMembers}
              onRename={onRenameGroup}
            />
          )}
          {track.kind !== 'audio' && (
            <Button
              variant="ghost"
              size="icon"
              className="size-6"
              aria-label={hidden ? `Show ${track.name}` : `Hide ${track.name}`}
              aria-pressed={!hidden}
              onClick={toggleVisible}
            >
              {hidden ? (
                <EyeOff className="size-3.5 text-muted-foreground" />
              ) : (
                <Eye className="size-3.5" />
              )}
            </Button>
          )}
          {track.kind === 'audio' ? (
            <Button
              variant="ghost"
              size="icon"
              data-testid={`track-mute-${track.id}`}
              className={cn(
                'size-6 text-[10px] font-semibold',
                track.muted ? 'bg-rose-500/15 text-rose-400' : 'text-muted-foreground',
              )}
              aria-label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
              aria-pressed={track.muted === true}
              onClick={toggleMute}
            >
              M
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="icon"
              className="size-6"
              aria-label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
              aria-pressed={track.muted === true}
              onClick={toggleMute}
            >
              {track.muted ? (
                <VolumeX className="size-3.5 text-rose-400" />
              ) : (
                <Volume2 className="size-3.5" />
              )}
            </Button>
          )}
          {track.kind === 'audio' && (
            <Button
              variant="ghost"
              size="icon"
              data-testid={`track-solo-${track.id}`}
              className={cn(
                'size-6 text-[10px] font-semibold',
                soloed ? 'bg-amber-500/20 text-amber-300' : 'text-muted-foreground',
              )}
              aria-label={soloed ? `Unsolo ${track.name}` : `Solo ${track.name}`}
              aria-pressed={soloed}
              onClick={() => setSolo(!soloed)}
            >
              S
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            data-testid={`track-lock-${track.id}`}
            className={cn(
              'size-6',
              locked ? 'bg-amber-500/15 text-amber-400' : 'text-muted-foreground',
            )}
            aria-label={locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
            aria-pressed={locked}
            onClick={() => setLocked(!locked)}
          >
            {locked ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
          </Button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        data-testid="track-context-menu"
        onCloseAutoFocus={(event) => {
          if (!renameFromMenuRef.current) return
          renameFromMenuRef.current = false
          event.preventDefault()
        }}
      >
        <ContextMenuItem
          data-testid="track-menu-rename"
          onSelect={() => {
            renameFromMenuRef.current = true
            startRename()
          }}
        >
          Rename Track…
        </ContextMenuItem>
        <ContextMenuCheckboxItem
          data-testid="track-menu-target"
          checked={!untargeted}
          onCheckedChange={(next) => setTargeted(next)}
        >
          Target Track
        </ContextMenuCheckboxItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger data-testid="track-menu-group">Group</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {availableGroups.length === 0 && (
              <ContextMenuItem disabled>No groups in this sequence</ContextMenuItem>
            )}
            {availableGroups.map((entry) => (
              <ContextMenuCheckboxItem
                key={entry.id}
                data-testid={`track-menu-group-${entry.id}`}
                checked={track.groupId === entry.id}
                onCheckedChange={(next) => {
                  const store = useEditorStore.getState()
                  if (next) {
                    store.apply({ type: 'addTrackToGroup', groupId: entry.id, trackId: track.id })
                  } else if (track.groupId === entry.id) {
                    store.apply({ type: 'removeTrackFromGroup', trackId: track.id })
                  }
                }}
              >
                {entry.name}
              </ContextMenuCheckboxItem>
            ))}
            {track.groupId && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  data-testid="track-menu-group-remove"
                  onSelect={() =>
                    useEditorStore
                      .getState()
                      .apply({ type: 'removeTrackFromGroup', trackId: track.id })
                  }
                >
                  Remove from Group
                </ContextMenuItem>
              </>
            )}
          </ContextMenuSubContent>
        </ContextMenuSub>
        {track.kind === 'audio' && (
          <ContextMenuCheckboxItem
            data-testid="track-menu-solo"
            checked={soloed}
            onCheckedChange={(next) => setSolo(next)}
          >
            Solo Track
          </ContextMenuCheckboxItem>
        )}
        <ContextMenuCheckboxItem
          data-testid="track-menu-lock"
          checked={locked}
          onCheckedChange={(next) => setLocked(next)}
        >
          Lock Track
        </ContextMenuCheckboxItem>
        <ContextMenuItem
          data-testid="track-menu-select"
          disabled={track.clips.length === 0}
          onSelect={() => useEditorStore.getState().selectTrackClips(track.id)}
        >
          Select Track Clips
        </ContextMenuItem>
        <ContextMenuItem
          data-testid="track-menu-close-gaps"
          disabled={!closeGapsAvailable}
          onSelect={closeGaps}
        >
          Close Gaps
        </ContextMenuItem>
        <ContextMenuItem data-testid="track-menu-mute" onSelect={toggleMute}>
          {track.muted ? 'Unmute Track' : 'Mute Track'}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          data-testid="track-menu-delete"
          disabled={!canDelete}
          onSelect={deleteTrack}
        >
          Delete Track
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
