'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'

import { docDuration } from '@/lib/editor/factories'
import { sequenceRangeFor, sequenceRangeMin } from '@/lib/editor/sequence-range'
import { currentTransientToken, ownsTransient, useEditorStore } from '@/lib/editor/store'
import { clamp } from '@/lib/editor/time'

/** A wobble below this remains a click, matching the marker gesture. */
const DRAG_THRESHOLD_PX = 3
/** Visible end cap; the hit target extends outward so overlapping caps stay usable. */
const HANDLE_VISUAL_WIDTH = 8
const HANDLE_HIT_WIDTH = 16

/**
 * Root sequence In/Out marks: an always-visible work-area bar in the lower
 * ruler, with draggable end handles and a center you can grab to slide the
 * whole range. The marks are persisted project state, so this is a view over
 * `project.sequenceIn`/`sequenceOut`, not a second range.
 *
 * The bar spans the full sequence until a mark is set, so the work area and
 * its handles are visible before the user knows the feature exists. Gestures
 * use the marker pattern: one transient per drag, clamp against the live
 * sequence, and one undo entry on release. The bar consumes its own presses,
 * so dragging it never moves the playhead, matching Premiere.
 */
export function SequenceRange({ pxPerSec }: { pxPerSec: number }) {
  const doc = useEditorStore((s) => s.doc)
  const activeSequencePath = useEditorStore((s) => s.activeSequencePath)
  const duration = docDuration(doc)
  const active = activeSequencePath.length === 0 && duration >= sequenceRangeMin(doc)
  const range = sequenceRangeFor(doc)
  const startX = range.start * pxPerSec
  const endX = range.end * pxPerSec

  const detachRef = useRef<(() => void) | null>(null)
  const tokenRef = useRef<number | null>(null)
  const dragScaleRef = useRef<number | null>(null)
  const pxPerSecRef = useRef(pxPerSec)
  // Layout effects flush before the next pointer event, so a zoom followed by
  // an immediate release cannot reach EditorShell's dangling-commit net with
  // the old scale's transient still live.
  useLayoutEffect(() => {
    pxPerSecRef.current = pxPerSec
    if (dragScaleRef.current === null || dragScaleRef.current === pxPerSec) return
    detachRef.current?.()
    const token = tokenRef.current
    tokenRef.current = null
    if (ownsTransient(token)) useEditorStore.getState().cancelTransient()
  }, [pxPerSec])
  useEffect(
    () => () => {
      detachRef.current?.()
      const token = tokenRef.current
      tokenRef.current = null
      if (ownsTransient(token)) useEditorStore.getState().cancelTransient()
    },
    [],
  )
  // Navigating into a child sequence hides this root-only control without
  // unmounting it. Retire the pointer so its window listener cannot start a
  // root range edit from inside the child.
  useEffect(() => {
    if (active) return
    detachRef.current?.()
    const token = tokenRef.current
    tokenRef.current = null
    if (ownsTransient(token)) useEditorStore.getState().cancelTransient()
  }, [active])

  function beginPointerDrag(e: React.PointerEvent, edge: 'in' | 'out' | 'move') {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    // One pointer owns the gesture. A second finger on either handle must not
    // detach the first listener or cancel its transient.
    if (detachRef.current) return

    const pointerId = e.pointerId
    const startClientX = e.clientX
    const rulerEl = (e.currentTarget as HTMLElement).closest('[data-ruler]') as HTMLElement | null
    const startRulerLeft = rulerEl?.getBoundingClientRect().left ?? 0
    const startPxPerSec = pxPerSec
    dragScaleRef.current = startPxPerSec
    const initialStart = range.start
    const initialEnd = range.end
    const initialLength = initialEnd - initialStart
    // A full-sequence bar has nowhere to slide. Consume the press (so the
    // ruler below does not scrub) but never open an empty undo gesture.
    if (edge === 'move' && initialLength >= duration - 1e-9) return
    const startProjectId = useEditorStore.getState().doc.project.id
    const startProjectEpoch = useEditorStore.getState().projectEpoch
    let moved = false
    let token: number | null = null

    function onMove(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      // Ctrl+wheel can change the zoom mid-drag. The captured px/s would then
      // misplace every later frame, so retire the gesture instead of mixing
      // two scales. The current calculation stays for an unchanged scale.
      if (pxPerSecRef.current !== startPxPerSec) {
        detach()
        const activeToken = tokenRef.current
        tokenRef.current = null
        if (ownsTransient(activeToken)) useEditorStore.getState().cancelTransient()
        return
      }
      const liveBefore = useEditorStore.getState()
      if (
        liveBefore.doc.project.id !== startProjectId ||
        liveBefore.projectEpoch !== startProjectEpoch
      ) {
        // A project install invalidates the captured endpoint. Retire the
        // pointer without starting a transient on the new project.
        detach()
        return
      }
      // Measure against the ruler, not the viewport: auto-scroll or a wheel
      // during the drag moves the timeline under a stationary pointer, and a
      // raw clientX delta would shrink the range edit by the scroll distance.
      const rulerLeft = rulerEl?.getBoundingClientRect().left ?? startRulerLeft
      const dx = ev.clientX - startClientX + (startRulerLeft - rulerLeft)
      if (!moved) {
        if (Math.abs(dx) < DRAG_THRESHOLD_PX) return
        token = useEditorStore.getState().beginTransient(pointerId)
        if (token === null) return
        moved = true
        tokenRef.current = token
      }
      if (currentTransientToken() !== token) return
      const live = useEditorStore.getState()
      const liveDuration = docDuration(live.doc)
      if (edge === 'move') {
        // Slide both marks by the same delta, clamped so the range keeps its
        // length and neither end leaves the sequence.
        const shift = Math.min(Math.max(dx / pxPerSec, -initialStart), liveDuration - initialEnd)
        live.applyTransient({
          type: 'setSequenceRange',
          sequenceIn: initialStart + shift,
          sequenceOut: initialEnd + shift,
        })
        return
      }
      const min = sequenceRangeMin(live.doc)
      const liveRange = sequenceRangeFor(live.doc)
      const time = (edge === 'in' ? initialStart : initialEnd) + dx / pxPerSec
      if (edge === 'in') {
        const maxIn = Math.max(0, Math.min(liveRange.end, liveDuration) - min)
        const next = clamp(time, 0, maxIn)
        live.applyTransient({ type: 'setSequenceRange', sequenceIn: next })
      } else {
        const minOut = Math.min(liveRange.start, liveDuration - min)
        if (minOut < 0) return
        const next = clamp(time, minOut + min, liveDuration)
        live.applyTransient({ type: 'setSequenceRange', sequenceOut: next })
      }
    }

    function onUp(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      detach()
      if (moved) {
        const activeToken = tokenRef.current
        tokenRef.current = null
        if (ownsTransient(activeToken)) useEditorStore.getState().commitTransient()
      }
    }

    function onCancel(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return
      detach()
      if (moved) {
        const activeToken = tokenRef.current
        tokenRef.current = null
        if (ownsTransient(activeToken)) useEditorStore.getState().cancelTransient()
      }
    }

    function detach() {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      detachRef.current = null
      dragScaleRef.current = null
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    detachRef.current = detach
  }

  function nudge(edge: 'in' | 'out', direction: -1 | 1, frames: number) {
    const live = useEditorStore.getState()
    const min = sequenceRangeMin(live.doc)
    const liveRange = sequenceRangeFor(live.doc)
    const liveDuration = docDuration(live.doc)
    const delta = (direction * frames) / live.doc.project.fps
    if (edge === 'in') {
      const maxIn = Math.max(0, Math.min(liveRange.end, liveDuration) - min)
      const next = clamp(liveRange.start + delta, 0, maxIn)
      if (Math.abs(next - liveRange.start) < 1e-9) return
      live.apply({ type: 'setSequenceRange', sequenceIn: next })
    } else {
      const minOut = Math.min(liveRange.start, liveDuration - min)
      if (minOut < 0) return
      const next = clamp(liveRange.end + delta, minOut + min, liveDuration)
      if (Math.abs(next - liveRange.end) < 1e-9) return
      live.apply({ type: 'setSequenceRange', sequenceOut: next })
    }
  }

  /** Keyboard path for the bar body: slide both marks, preserving the length. */
  function moveRange(direction: -1 | 1, frames: number) {
    const live = useEditorStore.getState()
    const liveRange = sequenceRangeFor(live.doc)
    const liveDuration = docDuration(live.doc)
    const length = liveRange.end - liveRange.start
    const maxStart = Math.max(0, liveDuration - length)
    if (maxStart <= 1e-9) return
    const delta = (direction * frames) / live.doc.project.fps
    const nextStart = clamp(liveRange.start + delta, 0, maxStart)
    if (Math.abs(nextStart - liveRange.start) < 1e-9) return
    live.apply({
      type: 'setSequenceRange',
      sequenceIn: nextStart,
      sequenceOut: nextStart + length,
    })
  }

  if (!active) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {endX > startX && (
        <button
          type="button"
          data-testid="sequence-range-body"
          aria-label="Move sequence work area"
          title="Drag to move the work area"
          className="pointer-events-auto absolute bottom-0 h-3.5 touch-none cursor-grab overflow-hidden bg-transparent active:cursor-grabbing"
          style={{ left: startX, width: endX - startX }}
          onPointerDown={(e) => beginPointerDrag(e, 'move')}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            e.stopPropagation()
            moveRange(e.key === 'ArrowRight' ? 1 : -1, e.shiftKey ? 5 : 1)
          }}
        >
          <span
            data-testid="sequence-range-band"
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-2.5 rounded-sm border border-rose-300/70 bg-rose-500/30"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0.5 flex h-1.5 items-center justify-center gap-[3px]"
          >
            <span className="h-full w-px bg-rose-100/80" />
            <span className="h-full w-px bg-rose-100/80" />
            <span className="h-full w-px bg-rose-100/80" />
          </span>
        </button>
      )}
      <button
        type="button"
        data-testid="sequence-range-out"
        data-range-time={range.end}
        aria-label="Sequence Out"
        title={`Sequence Out ${range.end.toFixed(2)}s`}
        className="pointer-events-auto absolute bottom-0 h-3.5 touch-none cursor-ew-resize bg-transparent"
        style={{ left: endX - HANDLE_VISUAL_WIDTH / 2, width: HANDLE_HIT_WIDTH }}
        onPointerDown={(e) => beginPointerDrag(e, 'out')}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          e.stopPropagation()
          nudge('out', e.key === 'ArrowRight' ? 1 : -1, e.shiftKey ? 5 : 1)
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 h-full w-2 rounded-sm border border-rose-300/80 bg-rose-500/40 shadow-sm"
        />
      </button>
      <button
        type="button"
        data-testid="sequence-range-in"
        data-range-time={range.start}
        aria-label="Sequence In"
        title={`Sequence In ${range.start.toFixed(2)}s`}
        className="pointer-events-auto absolute bottom-0 h-3.5 touch-none cursor-ew-resize bg-transparent"
        style={{
          left: startX - (HANDLE_HIT_WIDTH - HANDLE_VISUAL_WIDTH / 2),
          width: HANDLE_HIT_WIDTH,
        }}
        onPointerDown={(e) => beginPointerDrag(e, 'in')}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          e.stopPropagation()
          nudge('in', e.key === 'ArrowRight' ? 1 : -1, e.shiftKey ? 5 : 1)
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-2 rounded-sm border border-rose-300/80 bg-rose-500/40 shadow-sm"
        />
      </button>
    </div>
  )
}
