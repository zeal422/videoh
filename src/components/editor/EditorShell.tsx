'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import type { ImperativePanelGroupHandle, ImperativePanelHandle } from 'react-resizable-panels'

import { Button } from '@/components/ui/button'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { PanelShell } from './PanelShell'
import { ColorFilterDefs } from './ColorFilterDefs'
import { MenuBar } from './MenuBar'
import { Toolbar } from './Toolbar'
import { MediaBin } from './MediaBin'
import { PreviewPanel } from './PreviewPanel'
import { SourcePanel } from './SourcePanel'
import { InspectorPanel } from './InspectorPanel'
import { TimelinePanel } from './timeline/TimelinePanel'
import { MarkerDialog } from './timeline/MarkerDialog'
import { CaptionGenerationDialog } from './CaptionGenerationDialog'
import { StatusBar } from './StatusBar'
import { ExportDialog } from './ExportDialog'
import { ReleaseNotesModal } from './ReleaseNotesModal'
import { ConfirmDialog } from './ConfirmDialog'
import { CURRENT_VERSION } from '@/lib/releases'
import { useEditorKeyboard } from '@/hooks/editor/useEditorKeyboard'
import { useAutosaveHistory } from '@/hooks/editor/useAutosaveHistory'
import { useIsMobile } from '@/hooks/use-mobile'
import { refreshPausedPreview } from '@/lib/editor/playback/preview'
import { playbackRef } from '@/lib/editor/playback/engine-ref'
import {
  activeTransientPointerId,
  isTransientActive,
  useEditorStore,
  useStableDoc,
} from '@/lib/editor/store'
import {
  createResetTracker,
  isExpectedPanelLayout,
  PANEL_BOUNDS,
  RESET_GROUP_SPECS,
  type ExpectedPanelSlot,
  type PanelId,
  type ResetGroupId,
  type ResetTracker,
} from '@/lib/editor/workspace'
import { useWorkspaceStore } from '@/lib/editor/workspace-store'
import {
  clearAutosave,
  hasPendingInstall,
  initAutosave,
  initAutosaveCoordination,
  readValidAutosave,
} from '@/lib/editor/persistence'
import { activateProjectFonts } from '@/lib/editor/media/font-store'
import {
  downloadProjectJSON,
  ensureProjectLock,
  releaseProjectLock,
  restoreAutosaveProject,
  setDirtyConfirmHandler,
  DirtyConfirmError,
  type DirtyConfirmRequest,
} from '@/lib/editor/project-io'
import { disposeAll, syncFilmstrips } from '@/lib/editor/media/filmstrip-cache'
import { toast } from '@/hooks/use-toast'

const CAPTIONS_WORKSPACE_MEDIA_SIZE = 40

/**
 * App shell — Premiere-style workspace layout:
 *
 *   menubar (top) · toolbar · [ (media | source | preview | inspector) over timeline ] · status bar
 *
 * Desktop (≥768px): every region is a resizable panel
 * (react-resizable-panels). Sizes persist to localStorage; the Window menu
 * and each panel header menu show/hide panels; double-clicking a resize handle
 * resets its neighbor. The inspector shares the top row, so the timeline spans
 * the full width below it. Captions live in the Media panel's tab strip, not in
 * the bottom row. Mobile: fixed stacked layout (panels fall back to
 * their pre-workspace form). The status bar acts as the always-pinned footer of
 * the application.
 */
export function EditorShell({ interactive = true }: { interactive?: boolean } = {}) {
  const [exportOpen, setExportOpen] = useState(false)
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false)
  const [dirtyConfirm, setDirtyConfirm] = useState<DirtyConfirmRequest | null>(null)
  const dirtyConfirmResolve = useRef<((ok: boolean) => void) | null>(null)
  // False until the mount effect finished the autosave discovery; the greeting
  // effect holds back until this flips (see the scan comment below).
  const [autosaveScanned, setAutosaveScanned] = useState(false)
  const isMobile = useIsMobile()
  const doc = useStableDoc()
  const pendingRestore = useEditorStore((s) => s.pendingRestore)
  const autosavePaused = useEditorStore((s) => s.autosavePaused)
  const autosaveStatus = useEditorStore((s) => s.autosaveStatus)
  const lockNotice = useEditorStore((s) => s.lockNotice)
  const hidden = useWorkspaceStore((s) => s.hidden)
  const sizes = useWorkspaceStore((s) => s.sizes)
  const setSize = useWorkspaceStore((s) => s.setSize)
  const resetWorkspace = useWorkspaceStore((s) => s.resetWorkspace)
  const upperRowPanelCount =
    Number(!hidden.media) + Number(!hidden.source) + Number(!hidden.preview)
  const showUpperRow = !hidden.media || !hidden.preview || !hidden.source
  const showUpperArea = showUpperRow || !hidden.inspector
  const showBottomArea = !hidden.timeline

  // Imperative handles for "double-click handle → reset neighbor to default".
  const panelRefs = useRef<Partial<Record<PanelId, ImperativePanelHandle | null>>>({})
  // The bottom row is a bare panel (no PanelShell chrome), so it carries its
  // own ref: resetting the bottom height targets the row, while sizes.timeline
  // keeps that row's vertical share.
  const bottomPanelRef = useRef<ImperativePanelHandle | null>(null)
  // Group refs feed the reset tracker's post-issue `getLayout()` reads, which
  // count an already-default layout that emits no onLayout change.
  const upperGroupRef = useRef<ImperativePanelGroupHandle | null>(null)
  const topRowGroupRef = useRef<ImperativePanelGroupHandle | null>(null)
  const verticalGroupRef = useRef<ImperativePanelGroupHandle | null>(null)
  const resetWriteRef = useRef(false)
  // A Captions workspace apply persists the Media 40 share first and then
  // resizes the mounted panel. While that is in flight the observer must not
  // persist an intermediate layout (a Source hide or a Media remount).
  const captionsWorkspaceRef = useRef(false)
  const captionsWorkspaceFrameRef = useRef<number | null>(null)

  const registerRef = useCallback((id: PanelId, ref: ImperativePanelHandle | null) => {
    panelRefs.current[id] = ref
  }, [])

  const cancelCaptionsWorkspace = useCallback(() => {
    if (captionsWorkspaceFrameRef.current !== null) {
      cancelAnimationFrame(captionsWorkspaceFrameRef.current)
      captionsWorkspaceFrameRef.current = null
    }
    captionsWorkspaceRef.current = false
  }, [])

  const issueResetResizes = useCallback((groups: ResetGroupId[]) => {
    const wanted = new Set(groups)
    if (wanted.has('upper') && (upperGroupRef.current?.getLayout().length ?? 0) >= 2) {
      panelRefs.current.media?.resize(PANEL_BOUNDS.media.default)
      panelRefs.current.source?.resize(PANEL_BOUNDS.source.default)
    }
    if (wanted.has('top') && (topRowGroupRef.current?.getLayout().length ?? 0) === 2) {
      panelRefs.current.inspector?.resize(PANEL_BOUNDS.inspector.default)
    }
    if (wanted.has('vertical') && (verticalGroupRef.current?.getLayout().length ?? 0) === 2) {
      bottomPanelRef.current?.resize(PANEL_BOUNDS.timeline.default)
    }
  }, [])

  const readResetLayouts = useCallback(
    (): Partial<Record<ResetGroupId, number[]>> => ({
      upper: upperGroupRef.current?.getLayout(),
      top: topRowGroupRef.current?.getLayout(),
      vertical: verticalGroupRef.current?.getLayout(),
    }),
    [],
  )

  const resetTrackerRef = useRef<ResetTracker | null>(null)

  // Create the tracker in an effect: its hooks read the panel refs, and those
  // reads must stay outside render.
  useEffect(() => {
    const tracker = createResetTracker({
      groups: RESET_GROUP_SPECS,
      hooks: { issueResizes: issueResetResizes, readLayouts: readResetLayouts },
      scheduleFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (handle) => cancelAnimationFrame(handle),
      scheduleTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      cancelTimer: (handle) => window.clearTimeout(handle),
    })
    resetTrackerRef.current = tracker

    // A user hide/show supersedes a pending reset. The reset's own store write
    // is guarded so it does not cancel its own token.
    const unsubscribe = useWorkspaceStore.subscribe((state, previous) => {
      if (state.hidden === previous.hidden) return
      if (resetWriteRef.current) return
      tracker.cancel()
    })
    return () => {
      unsubscribe()
      // Cancel on unmount: its timer and frame must not touch refs from a dead
      // tree.
      tracker.cancel()
      cancelCaptionsWorkspace()
      resetTrackerRef.current = null
    }
  }, [cancelCaptionsWorkspace, issueResetResizes, readResetLayouts])

  const resetPanel = useCallback(
    (id: PanelId) => {
      const bounds = PANEL_BOUNDS[id as keyof typeof PANEL_BOUNDS]
      if (!bounds) return
      if (id === 'timeline') return
      if ((id === 'media' || id === 'source') && upperRowPanelCount < 2) return
      if (id === 'inspector' && (!showUpperRow || hidden.inspector)) return
      panelRefs.current[id]?.resize(bounds.default)
    },
    [hidden.inspector, showUpperRow, upperRowPanelCount],
  )

  const resetBottomRow = useCallback(() => {
    if (!showUpperArea || !showBottomArea) return
    bottomPanelRef.current?.resize(PANEL_BOUNDS.timeline.default)
  }, [showBottomArea, showUpperArea])

  const cancelPendingReset = useCallback(() => resetTrackerRef.current?.cancel(), [])

  /** Window › Reset Workspace Layout: persist defaults, then let the tracker
   *  apply them to the live panels and wait for a post-issue layout per group. */
  const handleResetLayout = useCallback(() => {
    cancelCaptionsWorkspace()
    resetWriteRef.current = true
    try {
      resetWorkspace()
    } finally {
      resetWriteRef.current = false
    }
    resetTrackerRef.current?.begin()
  }, [cancelCaptionsWorkspace, resetWorkspace])

  // Layout observers. Only persist while the measured panel is actually
  // rendered — otherwise group indices shift and would store the wrong panel.
  const handleTopRowLayout = useCallback(
    (layout: number[]) => {
      const token = resetTrackerRef.current?.pendingToken() ?? null
      if (token !== null) {
        resetTrackerRef.current?.noteLayout(token, 'top', layout)
        return
      }
      const expectedLength = showUpperRow ? 2 : 1
      const entries: ExpectedPanelSlot[] = showUpperRow
        ? [{ index: 1, bounds: PANEL_BOUNDS.inspector }]
        : []
      if (!isExpectedPanelLayout(layout, expectedLength, entries)) return
      if (showUpperRow) setSize('inspector', layout[1])
    },
    [setSize, showUpperRow],
  )

  const handleTimelineLayout = useCallback(
    (layout: number[]) => {
      const token = resetTrackerRef.current?.pendingToken() ?? null
      if (token !== null) {
        resetTrackerRef.current?.noteLayout(token, 'vertical', layout)
        return
      }
      const bothRows = showUpperArea && showBottomArea
      const entries: ExpectedPanelSlot[] = bothRows
        ? [{ index: 1, bounds: PANEL_BOUNDS.timeline }]
        : []
      if (!isExpectedPanelLayout(layout, bothRows ? 2 : 1, entries)) return
      if (bothRows) setSize('timeline', layout[1])
    },
    [setSize, showBottomArea, showUpperArea],
  )

  const handleUpperRowLayout = useCallback(
    (layout: number[]) => {
      const token = resetTrackerRef.current?.pendingToken() ?? null
      if (token !== null) {
        resetTrackerRef.current?.noteLayout(token, 'upper', layout)
        return
      }
      // The Captions workspace writes Media 40 and then resizes the mounted
      // panel; an intermediate remount or hide must not overwrite that share.
      if (captionsWorkspaceRef.current) return
      // Without the preview's auto remainder the fixed panels normalize to the
      // full row, and a lone panel is forced to fill it. Neither value is the
      // user's chosen width, so persist nothing while the preview is hidden.
      if (hidden.preview) return
      const entries: ExpectedPanelSlot[] = []
      if (!hidden.media) entries.push({ index: 0, bounds: PANEL_BOUNDS.media })
      if (!hidden.source) {
        entries.push({ index: hidden.media ? 0 : 1, bounds: PANEL_BOUNDS.source })
      }
      if (!isExpectedPanelLayout(layout, upperRowPanelCount, entries)) return
      if (!hidden.media) setSize('media', layout[0])
      if (!hidden.source) setSize('source', layout[hidden.media ? 0 : 1])
    },
    [hidden.media, hidden.preview, hidden.source, setSize, upperRowPanelCount],
  )

  /** Window › Captions Workspace: widen Media, hide Source, select Captions. */
  const handleCaptionsWorkspace = useCallback(() => {
    resetTrackerRef.current?.cancel()
    cancelCaptionsWorkspace()
    captionsWorkspaceRef.current = true
    const workspace = useWorkspaceStore.getState()
    // A hidden Media panel mounts from the persisted 40 share; resizing a
    // handle from the old group would target a panel it no longer contains.
    const mediaWasHidden = workspace.hidden.media
    workspace.setHidden('source', true)
    workspace.showCaptionsTab()
    workspace.setSize('media', CAPTIONS_WORKSPACE_MEDIA_SIZE)
    captionsWorkspaceFrameRef.current = requestAnimationFrame(() => {
      captionsWorkspaceFrameRef.current = null
      if (!captionsWorkspaceRef.current) return
      const current = useWorkspaceStore.getState()
      if (current.libraryTab !== 'captions' || current.hidden.media || mediaWasHidden) {
        captionsWorkspaceRef.current = false
        return
      }
      try {
        panelRefs.current.media?.resize(CAPTIONS_WORKSPACE_MEDIA_SIZE)
      } catch {
        // The group can still be rebuilding from a just-hidden sibling. The
        // persisted 40 is already in the store and applies on the next mount.
      }
      captionsWorkspaceRef.current = false
    })
  }, [cancelCaptionsWorkspace])

  // One dirty-replace dialog for every install path. The bridge resolves the
  // waiting install entry point; an unmount refuses any pending replacement.
  const settleDirtyConfirm = useCallback((ok: boolean) => {
    const resolve = dirtyConfirmResolve.current
    dirtyConfirmResolve.current = null
    setDirtyConfirm(null)
    resolve?.(ok)
  }, [])

  useEffect(() => {
    setDirtyConfirmHandler(
      (request) =>
        new Promise<boolean>((resolve) => {
          // A second request cannot overlap: the first install owns the slot.
          dirtyConfirmResolve.current?.(false)
          dirtyConfirmResolve.current = resolve
          setDirtyConfirm(request)
        }),
    )
    return () => {
      setDirtyConfirmHandler(null)
      dirtyConfirmResolve.current?.(false)
      dirtyConfirmResolve.current = null
    }
  }, [])

  // The initial doc never routes through installProject, so it must announce
  // itself here: without the shared hold, another tab could clean this
  // project's stored bytes while this tab is the one importing them.
  useEffect(() => {
    void ensureProjectLock(useEditorStore.getState().doc)
    // The initial doc never routes through installProject either: make its
    // (usually empty) font set the active one so a first upload can commit.
    // Repaint once the faces land: the monitor would otherwise keep the frame
    // it painted with the fallback metrics.
    void activateProjectFonts(useEditorStore.getState().doc).then(refreshPausedPreview)
    return () => releaseProjectLock()
  }, [])

  // A paused tab cannot autosave, a failed autosave has not reached the shared
  // slot, and a pending install has not finished saving either. An edit during
  // the retry interval moves the status back to pending while the install is
  // still owed, so check the obligation at unload time rather than only at
  // mount. The store's `dirty` flag is deliberately NOT consulted here: it
  // gates replacing the document, while autosave is the tab-close safety net.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!autosavePaused && autosaveStatus !== 'error' && !hasPendingInstall()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [autosavePaused, autosaveStatus])

  // Autosave lifecycle: subscribe once; check for a restorable session on mount.
  useEffect(() => {
    const stopCoordination = initAutosaveCoordination()
    const unsubscribe = initAutosave()
    const saved = readValidAutosave()
    if (saved) useEditorStore.getState().setPendingRestore(saved)
    // Effect order is not a memory barrier: the greeting effect below shares
    // this commit and would read its stale pendingRestore (null) closure,
    // greeting over a discovered restore before the banner ever renders. Flip
    // the scan flag in a microtask so the greeting re-runs AFTER the scan with
    // fresh state (a microtask also keeps the cascading-render lint happy).
    queueMicrotask(() => setAutosaveScanned(true))

    // Safety net: commit any dangling POINTER-owned drag gesture (e.g. pointer
    // released outside the clip after capture loss) so history never stays
    // open. A focus-owned gesture (Inspector text or color editing) has no
    // pointer, and a click inside that field must not split the edit: it stays
    // open for typing and ends on blur. Pointer-scoped: a pointerup from a
    // DIFFERENT pointer than the one that started the live gesture must not end
    // it (multi-touch); pointerless events (blur) always apply.
    const commitDangling = (ev?: PointerEvent) => {
      const owner = activeTransientPointerId()
      if (ev && (owner === null || ev.pointerId !== owner)) return
      useEditorStore.getState().commitTransient()
    }
    // One function object for add + remove: two inline closures would never
    // match, so the blur listener would leak past the unmount.
    const onBlur = () => commitDangling()
    window.addEventListener('pointerup', commitDangling)
    window.addEventListener('blur', onBlur)
    return () => {
      stopCoordination()
      unsubscribe()
      window.removeEventListener('pointerup', commitDangling)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Every doc change runs removed-clip cleanup synchronously, playing or
  // paused: a delete followed immediately by undo must be observed between
  // commits, and `refreshPausedPreview` is skipped during pointer drags.
  useEffect(() => {
    return useEditorStore.subscribe((state, previous) => {
      if (state.doc !== previous.doc) playbackRef.current?.noteDocChanged(state.doc)
    })
  }, [])

  // When the doc changes while paused, refresh the preview frame. A pointer-owned
  // drag frame (0.18.0) only moves clips; seeking on every one of them was a
  // large part of the drag cost. A pointerless gesture (a slider or a focus-held
  // text/color edit) DOES change the picture, so it refreshes live. The
  // commit/cancel that follows still ends the gesture.
  useEffect(() => {
    if (isTransientActive() && activeTransientPointerId() !== null) return
    refreshPausedPreview()
  }, [doc])

  // One lock refusal message, from any dispatch path (0.14.0). The command
  // layer is the authority; the store records the refusal instead of throwing
  // so a keyboard repeat or a slider commit reports it here exactly once.
  useEffect(() => {
    if (!lockNotice) return
    toast({
      title: 'Track locked',
      description: lockNotice.message,
      variant: 'destructive',
    })
  }, [lockNotice])

  // Filmstrip asset lifecycle: the store update that installs a project,
  // removes media, or relinks a file runs this BEFORE React re-renders, so a
  // stale strip or hidden element cannot survive into the new render. The
  // first sync only seeds the project identity: it must not dispose requests
  // the just-mounted clips already queued.
  useEffect(() => {
    const sync = (state: ReturnType<typeof useEditorStore.getState>) => {
      syncFilmstrips(state.doc.media, state.doc.project.id)
    }
    sync(useEditorStore.getState())
    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (
        state.doc.media !== previous.doc.media ||
        state.doc.project.id !== previous.doc.project.id
      )
        sync(state)
    })
    return () => {
      unsubscribe()
      disposeAll()
    }
  }, [])

  // Welcome: once per new version, AFTER the autosave scan finished AND the
  // restore prompt resolved, so two dialogs never stack. The restore banner is
  // inline (not a dialog), but the same one-decision-at-a-time rule applies:
  // while it waits, the release notes hold back; the moment it is gone
  // (restored, discarded, or never there), a version the user has not been
  // greeted with opens the modal once and is recorded. Help > What's new opens
  // the same modal any time. The boot gate holds it too: the dialog portals
  // outside the inert rack, so opening it early would move focus into a
  // control hidden behind the veil.
  useEffect(() => {
    if (!interactive || !autosaveScanned || pendingRestore) return
    let seen: string | null = null
    try {
      seen = window.localStorage.getItem('releases:lastSeen')
    } catch {
      /* private mode: greet every visit rather than crash */
    }
    if (seen === CURRENT_VERSION) return
    // Defer the setState out of the effect body: opening synchronously inside
    // the effect trips the cascading-render lint rule, and a microtask keeps
    // the greeting one paint later without observable difference.
    queueMicrotask(() => setReleaseNotesOpen(true))
    try {
      window.localStorage.setItem('releases:lastSeen', CURRENT_VERSION)
    } catch {
      /* storage unavailable: the greeting just repeats, harmless */
    }
  }, [interactive, pendingRestore, autosaveScanned])

  const handleSave = useCallback(() => {
    // The save path claims this copy's stored media before it writes a file;
    // a refused claim downloads nothing and reports why.
    void downloadProjectJSON()
      .then((filename) => toast({ title: 'Project saved', description: `${filename} downloaded` }))
      .catch((error: unknown) =>
        toast({
          title: 'Save failed',
          description: error instanceof Error ? error.message : String(error),
          variant: 'destructive',
        }),
      )
  }, [])

  useEditorKeyboard(handleSave, interactive)
  useAutosaveHistory()

  const restoreAutosave = async () => {
    // Read the current restore at click time: the banner's render closure
    // can be stale if the store cleared or replaced it.
    const restore = useEditorStore.getState().pendingRestore
    if (!restore) return
    try {
      // Rehydrate stored media, then install once through the shared path. A
      // superseded restore (a project open landed first, or the user pressed
      // Discard while this ran) installs nothing.
      const restored = await restoreAutosaveProject(
        restore,
        () => useEditorStore.getState().pendingRestore === restore,
      )
      if (!restored) return
      const { doc, warnings } = restored
      const remaining = doc.media.filter((asset) => asset.missing).length
      const description = [
        remaining > 0
          ? `${remaining} media file(s) need relinking.`
          : doc.media.length > 0
            ? `All ${doc.media.length} media file(s) are back online.`
            : undefined,
        ...warnings,
      ]
        .filter(Boolean)
        .join(' ')
      toast({
        title: 'Session restored',
        description: description || undefined,
      })
    } catch (error) {
      if (error instanceof DirtyConfirmError) {
        // The slot and the banner are still valid; keep them so the user can
        // retry instead of discarding the recovery copy on a dialog failure.
        toast({ title: 'Restore failed', description: error.message, variant: 'destructive' })
        return
      }
      toast({ title: 'Restore failed', variant: 'destructive' })
      void clearAutosave(restore.raw)
      useEditorStore.getState().clearPendingRestore()
    }
  }

  const discardAutosave = () => {
    // Read the banner's source before clearing it: the slot can be replaced by
    // another tab's import between the click and the clear.
    const restore = useEditorStore.getState().pendingRestore
    // Clear the request first: an in-flight Restore that is still rehydrating
    // sees it disappear and installs nothing.
    useEditorStore.getState().clearPendingRestore()
    void clearAutosave(restore?.raw)
  }

  return (
    /* Theme lives on <html> (layout.tsx) so Radix portals — menubar dropdowns,
       dialogs, selects, toasts — inherit the dark tokens too, not just this div. */
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
      {/* Temperature/tint grades live in one hidden svg: both render paths
          reference these filter ids as url(#...) inside ctx.filter. */}
      <ColorFilterDefs />
      <MenuBar
        onOpenExport={() => setExportOpen(true)}
        onResetLayout={handleResetLayout}
        onCaptionsWorkspace={handleCaptionsWorkspace}
        onOpenReleaseNotes={() => setReleaseNotesOpen(true)}
      />
      <Toolbar onOpenExport={() => setExportOpen(true)} />

      {autosavePaused && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200"
        >
          <span>
            A project was imported in another tab. Reload to continue editing this project.
          </span>
          <Button
            size="sm"
            variant="secondary"
            className="h-6 gap-1 px-2 text-xs"
            onClick={() => window.location.reload()}
          >
            Reload
          </Button>
        </div>
      )}

      {pendingRestore && !autosavePaused && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 border-b bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200"
        >
          <span>Found an autosaved session from your last visit.</span>
          <span className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              className="h-6 gap-1 px-2 text-xs"
              onClick={() => void restoreAutosave()}
            >
              <RotateCcw className="size-3" /> Restore
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 gap-1 px-2 text-xs"
              onClick={discardAutosave}
            >
              <X className="size-3" /> Discard
            </Button>
          </span>
        </div>
      )}

      {isMobile ? (
        <CompactLayout />
      ) : !showUpperArea && !showBottomArea ? (
        <div
          data-testid="workspace-empty"
          className="text-muted-foreground flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
        >
          <p className="text-sm font-medium">No panels are open</p>
          <p className="text-xs">
            Open a panel from the Window menu or use Reset Workspace Layout.
          </p>
        </div>
      ) : (
        /* Root: top row (workspace | inspector) over the timeline row. The
           inspector shares the top row, so the timeline spans the full width
           below it. Captions live in the Media panel's tab strip. */
        <ResizablePanelGroup
          direction="vertical"
          ref={verticalGroupRef}
          className="min-h-0 flex-1"
          onLayout={handleTimelineLayout}
        >
          {showUpperArea && (
            <ResizablePanel key="upper" id="panel-upper" order={1} className="min-h-0">
              <ResizablePanelGroup
                direction="horizontal"
                ref={topRowGroupRef}
                className="min-h-0"
                onLayout={handleTopRowLayout}
              >
                {/* Workspace column: the upper row (media | source | preview).
                    The inspector's width comes out of this row, not the timeline
                    below. */}
                {showUpperRow && (
                  <ResizablePanel
                    key="workspace"
                    id="panel-workspace"
                    order={1}
                    className="min-h-0 min-w-0"
                  >
                    <ResizablePanelGroup
                      // The library keeps the previous layout array when the
                      // auto-sized preview panel unmounts. Hiding it after
                      // Hiding it after Media closed left a stale 3-panel layout
                      // and crashed in callPanelCallbacks ("Panel data not found
                      // for index 2") at the battery's short viewport. Remount on
                      // the preview flag only, so the layout is rebuilt from the
                      // persisted default sizes; Media/Source hides keep the group
                      // mounted.
                      key={`upper-${Number(!hidden.preview)}`}
                      ref={upperGroupRef}
                      direction="horizontal"
                      className="min-h-0"
                      onLayout={handleUpperRowLayout}
                    >
                      {!hidden.media && (
                        <Fragment key="media">
                          <PanelShell
                            id="media"
                            title="Media"
                            order={1}
                            minSize={PANEL_BOUNDS.media.min}
                            maxSize={PANEL_BOUNDS.media.max}
                            defaultSize={sizes.media}
                            registerRef={registerRef}
                            className="bg-card"
                          >
                            <MediaBin heading={false} className="min-h-0 flex-1" />
                          </PanelShell>
                          {(!hidden.source || !hidden.preview) && (
                            <HandleWithReset
                              ariaLabel="Resize media panel (double-click to reset)"
                              onReset={() => resetPanel('media')}
                              onGestureStart={cancelPendingReset}
                            />
                          )}
                        </Fragment>
                      )}
                      {!hidden.source && (
                        <PanelShell
                          key="source"
                          id="source"
                          title="Source Monitor"
                          order={2}
                          minSize={PANEL_BOUNDS.source.min}
                          maxSize={PANEL_BOUNDS.source.max}
                          defaultSize={sizes.source}
                          registerRef={registerRef}
                          className="bg-card"
                        >
                          <SourcePanel className="flex-1" />
                        </PanelShell>
                      )}
                      {!hidden.source && !hidden.preview && (
                        <HandleWithReset
                          key="source-handle"
                          ariaLabel="Resize source panel (double-click to reset)"
                          onReset={() => resetPanel('source')}
                          onGestureStart={cancelPendingReset}
                        />
                      )}
                      {!hidden.preview && (
                        <PanelShell
                          key="preview"
                          id="preview"
                          title="Program Monitor"
                          order={3}
                          minSize={0}
                          registerRef={registerRef}
                        >
                          <PreviewPanel />
                        </PanelShell>
                      )}
                    </ResizablePanelGroup>
                  </ResizablePanel>
                )}

                {showUpperRow && !hidden.inspector && (
                  <HandleWithReset
                    key="inspector-handle"
                    ariaLabel="Resize inspector panel (double-click to reset)"
                    onReset={() => resetPanel('inspector')}
                    onGestureStart={cancelPendingReset}
                  />
                )}
                {!hidden.inspector && (
                  <PanelShell
                    key="inspector"
                    id="inspector"
                    title="Inspector"
                    order={2}
                    minSize={PANEL_BOUNDS.inspector.min}
                    maxSize={PANEL_BOUNDS.inspector.max}
                    defaultSize={sizes.inspector}
                    registerRef={registerRef}
                    className="bg-card"
                  >
                    <InspectorPanel className="flex-1" />
                  </PanelShell>
                )}
              </ResizablePanelGroup>
            </ResizablePanel>
          )}

          {showBottomArea && (
            <Fragment key="bottom">
              {showUpperArea && (
                <HandleWithReset
                  key="vertical-handle"
                  ariaLabel="Resize timeline panel (double-click to reset)"
                  onReset={resetBottomRow}
                  onGestureStart={cancelPendingReset}
                />
              )}
              <ResizablePanel
                id="panel-bottom"
                order={2}
                ref={bottomPanelRef}
                minSize={PANEL_BOUNDS.timeline.min}
                maxSize={showUpperArea ? PANEL_BOUNDS.timeline.max : undefined}
                defaultSize={sizes.timeline}
                className="min-h-0"
              >
                {/* Bottom row: the timeline alone spans the full width. The
                    caption cue list lives in the Media panel's tab strip, so
                    sizes.timeline still means this group's vertical share. */}
                <ResizablePanelGroup direction="horizontal" className="min-h-0">
                  {!hidden.timeline && (
                    <PanelShell
                      key="timeline"
                      id="timeline"
                      title="Timeline"
                      order={1}
                      minSize={PANEL_BOUNDS.timeline.min}
                      registerRef={registerRef}
                    >
                      <TimelinePanel />
                    </PanelShell>
                  )}
                </ResizablePanelGroup>
              </ResizablePanel>
            </Fragment>
          )}
        </ResizablePanelGroup>
      )}

      <StatusBar />
      <MarkerDialog />
      <CaptionGenerationDialog />
      <ExportDialog open={exportOpen} onOpenChange={setExportOpen} />
      <ReleaseNotesModal open={releaseNotesOpen} onOpenChange={setReleaseNotesOpen} />
      <ConfirmDialog
        open={dirtyConfirm !== null}
        title={dirtyConfirm?.title ?? 'Discard unsaved changes?'}
        description={dirtyConfirm?.description}
        confirmLabel={dirtyConfirm?.confirmLabel ?? 'Replace'}
        onConfirm={() => settleDirtyConfirm(true)}
        onOpenChange={(open) => {
          if (!open) settleDirtyConfirm(false)
        }}
      />
    </div>
  )
}

/**
 * Fixed (pre-workspace) stacked layout for small screens: media bin hidden
 * below md, inspector hidden below lg, timeline at a fixed fraction.
 */
function CompactLayout() {
  return (
    <>
      <div className="flex min-h-0 flex-1">
        <MediaBin className="hidden w-60 shrink-0 border-r md:flex" />
        <PreviewPanel />
        <InspectorPanel className="hidden w-80 shrink-0 border-l lg:flex" />
      </div>
      <div className="flex h-[38vh] min-h-[220px] shrink-0 flex-col border-t">
        <TimelinePanel />
      </div>
    </>
  )
}

/** Resize handle with the double-click-to-reset affordance. */
function HandleWithReset({
  ariaLabel,
  onReset,
  onGestureStart,
}: {
  ariaLabel: string
  onReset: () => void
  onGestureStart?: () => void
}) {
  return (
    <ResizableHandle
      aria-label={ariaLabel}
      title={ariaLabel}
      onDoubleClick={onReset}
      onPointerDown={onGestureStart}
      onKeyDown={onGestureStart}
      className="w-1.5 after:w-1.5 data-[panel-group-direction=vertical]:h-1.5 data-[panel-group-direction=vertical]:after:h-1.5"
    />
  )
}

export default EditorShell
