'use client'

import { useEffect } from 'react'
import { commandsToPlaceSource } from '@/lib/editor/actions'
import { activeSequenceDuration, activeTracks } from '@/lib/editor/factories'
import { markerSelectionExists } from '@/lib/editor/markers'
import {
  placementRefusalMessage,
  sourceRangeFor,
  sourceRangeInvalid,
  SOURCE_RANGE_MESSAGE,
} from '@/lib/editor/sequence-ops'
import { toast } from '@/hooks/use-toast'
import { FRAME_STEPS } from '@/lib/editor/constants'
import { playbackRef } from '@/lib/editor/playback/engine-ref'
import { executeAction, type ExecutorActionId } from '@/lib/editor/action-executor'
import { createActionContext } from './action-context'
import { useEditorStore } from '@/lib/editor/store'
import { useCaptionDialogStore } from '@/lib/editor/caption-dialog-store'
import { UI_EVENTS } from '@/lib/editor/ui-contracts'
import { isAutomationGestureLive } from './gesture-state'
import { bindingForCombo, comboFromEvent, isAcceleratedTimelineStep } from '@/lib/editor/shortcuts'
import { currentShortcutBindings, isShortcutCaptureActive } from '@/lib/editor/shortcut-store'

/**
 * Global keyboard dispatch (0.37.0 rewrote the fixed table into a registry).
 *
 * Every physical combo resolves through `shortcuts.ts` to one binding id; the
 * switch below owns the context gates (typing, focused buttons, selection
 * emptiness, source-vs-sequence marks). The registry is remappable, but the
 * behavior of each id is fixed here. Aliases such as D / Ctrl+Shift+/ and
 * Ctrl+Z / Ctrl+Shift+Z are part of the binding's combo set.
 *
 * A remap dialog sets `captureActive`, which suspends this listener before any
 * dispatch so rebinding Ctrl+Z cannot also undo the project.
 */
export function useEditorKeyboard(onSave: () => void, enabled = true): void {
  useEffect(() => {
    // The shell mounts behind the boot veil so the strip exit has something to
    // reveal. A window listener ignores `inert`, so nothing may be attached
    // until the handoff completes, or Ctrl+S and friends fire while the user
    // still sees LOADING.
    if (!enabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      // A focused control that already consumed the key (radiogroup arrows, a
      // dialog's own shortcut) must not also drive the editor.
      if (e.defaultPrevented) return
      // A modal Radix dialog owns the keyboard. Its buttons are not input-like,
      // so Delete, a tool key, or Ctrl+Z would otherwise edit the document
      // behind the overlay. This covers every dialog, including future ones.
      if (typeof document !== 'undefined' && document.querySelector('[role="dialog"]')) return
      // The caption setup dialog is modal. Its Radix controls still receive
      // their keys, but editor shortcuts must not edit audio or timing behind
      // the overlay while a mix is being transcribed.
      if (useCaptionDialogStore.getState().open) return
      // The remap dialog's capture listener owns every key while it is open.
      if (isShortcutCaptureActive()) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }

      const combo = comboFromEvent(e)
      if (!combo) return
      const binding = bindingForCombo(currentShortcutBindings(), combo)
      if (!binding) return

      // Escape during a live gesture deliberately keeps native behavior (for
      // example, leaving fullscreen); every other bound chord is ours, so a
      // remap such as Ctrl+P cannot also open the browser's print dialog.
      if (binding.id === 'timeline.escape' && combo === 'escape') {
        if (isAutomationGestureLive()) return
        e.preventDefault()
        const live = useEditorStore.getState()
        live.setActiveTool('select')
        live.selectMarker(null)
        return
      }
      // Space is the native activation key for a focused control, regardless
      // of which editor action is bound to Space. Let the control own it.
      if (
        (combo === 'space' || combo === 'shift+space') &&
        target instanceof HTMLElement &&
        target.closest('button, [role="button"], [role="menuitem"], [role="menuitemcheckbox"]')
      ) {
        return
      }
      const store = useEditorStore.getState()
      const { doc, playhead, selections, selection, selectedMarker } = store
      // Multi-selection source of truth; falls back to the primary id.
      const selectedIds = selections.length > 0 ? selections : selection ? [selection] : []
      const primaryId = selectedIds[0] ?? null

      // Cut and Copy keep the browser's native action when there is nothing to
      // act on, so Ctrl+C still copies selected page text. Every other bound
      // chord is ours (a remap such as Ctrl+P must not open print), so prevent
      // the default after the selection is known.
      if ((binding.id === 'clip.cut' || binding.id === 'clip.copy') && selectedIds.length === 0) {
        return
      }
      e.preventDefault()

      /** One executor call; returns the outcome so callers can toast or branch. */
      const run = (action: ExecutorActionId) => {
        try {
          const outcome = executeAction(action, createActionContext({ saveProject: onSave }))
          if (outcome.commands) {
            const applied = store.apply(outcome.commands, outcome.label)
            if (applied && outcome.successToast) toast({ title: outcome.successToast })
          }
          return outcome
        } catch (error) {
          toast({
            title: 'Action failed',
            description: error instanceof Error ? error.message : String(error),
            variant: 'destructive',
          })
          return { handled: true, commands: null }
        }
      }

      // A live gesture owns the tool. Switching mid-drag would change the
      // toolbar under a gesture whose closures still run the old tool, and the
      // 0.15.0 contract says Escape does not cancel a live gesture.
      const switchTool = (tool: 'select' | 'razor' | 'ripple' | 'slip' | 'pen') => {
        if (isAutomationGestureLive()) return
        store.setActiveTool(tool)
      }

      switch (binding.id) {
        case 'edit.undo':
          run('edit.undo')
          return
        case 'edit.redo':
          run('edit.redo')
          return
        case 'file.saveProject':
          run('file.saveProject')
          return
        case 'edit.selectAll':
          run('edit.selectAll')
          return
        case 'edit.deselectAll':
          run('edit.deselectAll')
          return
        case 'clip.cut':
          run('clip.cut')
          return
        case 'clip.copy':
          run('clip.copy')
          return
        case 'clip.paste':
          run('clip.paste')
          return
        case 'clip.split':
          // Premiere "Add Edit": split the selection at the playhead. With
          // nothing selected, split every clip on every track the playhead crosses.
          run('clip.split')
          return
        case 'keyboard.linkToggle':
          // Premiere toggle: linked selection unlinks; ≥2 separate clips link.
          run('keyboard.linkToggle')
          return
        case 'marker.previous':
          run('marker.previous')
          return
        case 'marker.next':
          run('marker.next')
          return
        case 'clip.duplicate':
          if (selectedIds.length === 0) return
          run('clip.duplicate')
          return
        case 'clip.delete':
        case 'clip.rippleDelete': {
          // A LIVE selected marker owns Delete; clips otherwise. A stale marker
          // selection is dropped, then the ordinary Shift-aware clip branch
          // runs, so a dangling selection never eats the key.
          if (selectedMarker) {
            if (markerSelectionExists(doc, selectedMarker)) {
              run('keyboard.delete')
              return
            }
            store.selectMarker(null)
          }
          if (selectedIds.length === 0) return
          run(binding.id === 'clip.rippleDelete' ? 'clip.rippleDelete' : 'clip.delete')
          return
        }
        case 'marker.add':
          run('marker.add')
          return
        case 'clip.toggleMute':
          if (!primaryId) return
          run('clip.toggleMute')
          return
        case 'audio.gain':
          // The dialog lives in the MenuBar; an app event keeps this hook
          // component-free.
          window.dispatchEvent(new CustomEvent(UI_EVENTS.AUDIO_GAIN))
          return
        case 'graphics.newText':
          run('graphics.newText')
          return
        case 'view.toggleSnap':
          run('view.toggleSnap')
          return
        case 'tool.select':
          switchTool('select')
          return
        case 'tool.razor':
          switchTool('razor')
          return
        case 'tool.ripple':
          switchTool('ripple')
          return
        case 'tool.slip':
          switchTool('slip')
          return
        case 'tool.pen':
          switchTool('pen')
          return
        case 'timeline.escape':
          if (isAutomationGestureLive()) return
          store.setActiveTool('select')
          store.selectMarker(null)
          return
        case 'transport.toggle':
          // The focused-control Space guard above already let native
          // activation win; another chord bound to play/pause dispatches.
          playbackRef.current?.toggle()
          return
        case 'transport.stopReverse':
        case 'transport.stop':
          // Reverse playback is not supported in the browser engine: J stops,
          // exactly like K (Premiere's shuttle without reverse).
          if (store.playing) playbackRef.current?.pause()
          return
        case 'transport.play':
          if (!store.playing) playbackRef.current?.play()
          return
        case 'sequence.markIn':
        case 'sequence.markOut': {
          const markIn = binding.id === 'sequence.markIn'
          // Only the plain I/O aliases mark a loaded source. A rebound chord
          // (Ctrl+U) and Shift+I always target the root sequence, so a loaded
          // source cannot hide the sequence marks.
          const sourceAlias = markIn ? 'i' : 'o'
          if (combo !== sourceAlias || !store.sourceAssetId) {
            if (store.activeSequencePath.length > 0) return
            run(markIn ? 'sequence.markIn' : 'sequence.markOut')
            return
          }
          if (markIn) store.markSourceIn()
          else store.markSourceOut()
          return
        }
        case 'source.placeInsert':
        case 'source.placeOverwrite': {
          // Three-point editing: place the marked span (or the whole asset) at
          // the sequence playhead. `,` inserts, `.` overwrites. Independent of
          // the sticky drop-mode toggle, like Premiere's defaults.
          const source = store.sourceAssetId
            ? doc.media.find((m) => m.id === store.sourceAssetId)
            : undefined
          if (!source) return
          const range = sourceRangeFor(source, store.sourceIn, store.sourceOut)
          if (sourceRangeInvalid(range)) {
            toast({
              title: 'Cannot place source',
              description: SOURCE_RANGE_MESSAGE,
              variant: 'destructive',
            })
            return
          }
          const outcome = commandsToPlaceSource(
            doc,
            source,
            playhead,
            binding.id === 'source.placeInsert' ? 'insert' : 'overwrite',
            range,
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
        case 'timeline.stepBack':
          playbackRef.current?.stepFrames(
            isAcceleratedTimelineStep(binding.id, combo) ? -FRAME_STEPS : -1,
          )
          return
        case 'timeline.stepForward':
          playbackRef.current?.stepFrames(
            isAcceleratedTimelineStep(binding.id, combo) ? FRAME_STEPS : 1,
          )
          return
        case 'timeline.prevEdit': {
          const point = nearestEditPoint(doc, playhead, 'prev', store.activeSequencePath)
          if (point !== null) playbackRef.current?.seek(point)
          return
        }
        case 'timeline.nextEdit': {
          const point = nearestEditPoint(doc, playhead, 'next', store.activeSequencePath)
          if (point !== null) playbackRef.current?.seek(point)
          return
        }
        case 'timeline.start':
          playbackRef.current?.seek(0)
          return
        case 'timeline.end':
          playbackRef.current?.seek(activeSequenceDuration(doc, store.activeSequencePath))
          return
        case 'view.zoomIn':
          run('view.zoomIn')
          return
        case 'view.zoomOut':
          run('view.zoomOut')
          return
        case 'view.zoomFit':
          run('view.zoomFit')
          return
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled, onSave])
}

/**
 * Previous/next edit point (Premiere ↑/↓): the nearest clip boundary across
 * ALL tracks, strictly before/after the playhead (null when none).
 */
function nearestEditPoint(
  doc: ReturnType<typeof useEditorStore.getState>['doc'],
  playhead: number,
  dir: 'prev' | 'next',
  activeSequencePath: readonly string[] = [],
): number | null {
  const EPS = 1e-3
  let best: number | null = null
  for (const track of activeTracks(doc, activeSequencePath)) {
    for (const c of track.clips) {
      for (const boundary of [c.start, c.start + c.duration]) {
        if (dir === 'next' ? boundary > playhead + EPS : boundary < playhead - EPS) {
          if (best === null || (dir === 'next' ? boundary < best : boundary > best)) best = boundary
        }
      }
    }
  }
  return best
}
