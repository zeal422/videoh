'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from '@/hooks/use-toast'
import { useIsMobile } from '@/hooks/use-mobile'

import { NamedSlider } from '@/components/editor/NamedSlider'
import { AppearanceDialog } from '@/components/editor/AppearanceDialog'
import { ReplaceClipDialog } from '@/components/editor/ReplaceClipDialog'
import { RecentProjectsDialog } from '@/components/editor/RecentProjectsDialog'
import { VersionHistoryDialog } from '@/components/editor/VersionHistoryDialog'
import { StickerPicker } from '@/components/editor/StickerPicker'
import { BrandKitPanel } from '@/components/editor/BrandKitPanel'
import { TemplateGallery } from '@/components/editor/TemplateGallery'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CheckIcon, Maximize2, Minimize2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger,
} from '@/components/ui/menubar'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import {
  audibleClipId,
  anySelectionLinked,
  canLinkClips,
  canSplitAllAt,
  canSplitAnySelectedAt,
  linkedAudioTwin,
} from '@/lib/editor/links'
import { canReplaceClipSelection, EditorCommandError } from '@/lib/editor/commands'
import { activeSequenceDuration, activeTracks, findClip } from '@/lib/editor/factories'
import { sequenceRangeActive, sequenceRangeMin } from '@/lib/editor/sequence-range'
import { cn } from '@/lib/utils'
import { GAIN_MAX, GAIN_MIN } from '@/lib/editor/constants'
import { buildMenus, type MenuActionId, type MenuContext } from '@/lib/editor/menus'
import { CURRENT_VERSION } from '@/lib/releases'
import { hasNavigableMarkers, markerSelectionExists } from '@/lib/editor/markers'
import { canCloseGaps, canJoinClips } from '@/lib/editor/timeline-edit-plan'
import { canFreezeFrame, canExportStillFrame } from '@/lib/editor/freeze-plan'
import { useCaptionDialogStore } from '@/lib/editor/caption-dialog-store'
import { PANEL_BOUNDS, PANEL_IDS } from '@/lib/editor/workspace'
import { useWorkspaceStore } from '@/lib/editor/workspace-store'
import { useEditorStore, useStableDoc } from '@/lib/editor/store'
import { UI_EVENTS } from '@/lib/editor/ui-contracts'
import { executeAction } from '@/lib/editor/action-executor'
import {
  menuShortcutMap,
  formatCombo,
  comboFromEvent,
  MOUSE_SHORTCUT_ROWS,
  replacePrimaryCombo,
  SHORTCUT_SCOPES,
} from '@/lib/editor/shortcuts'
import { isMacPlatform, useShortcutStore } from '@/lib/editor/shortcut-store'
import { createActionContext } from '@/hooks/editor/action-context'
import { hasClipboardContent } from '@/lib/editor/clipboard'
import {
  discardPendingBundleExport,
  exportProjectBundle,
  type BundleExportOutcome,
} from '@/lib/editor/project-io'

/**
 * Application menu bar (Premiere Pro–style): File · Edit · Clip · Sequence ·
 * Marker · Graphics · View · Window · Help.
 *
 * The structure lives in `menus.ts` (pure + unit-tested); this component only
 * maps action ids to real editor operations. Items whose precondition is not
 * met render disabled — there are no dead menu entries.
 */
/** The `sequenceId` field an addTrack command needs for the active sequence. */
function activeSequenceField(path: readonly string[]): { sequenceId?: string } {
  const id = path[path.length - 1]
  return id ? { sequenceId: id } : {}
}

/** Keydown keys that are only modifiers; capture keeps waiting for a real key. */
const MODIFIER_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'OS',
  'Super',
  'Hyper',
  'Fn',
  'FnLock',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Symbol',
  'SymbolLock',
])

/** Page fullscreen is a browser API, not editor state; the event is the truth. */
function subscribeFullscreen(onChange: () => void) {
  document.addEventListener('fullscreenchange', onChange)
  return () => document.removeEventListener('fullscreenchange', onChange)
}

function getFullscreenSnapshot() {
  return Boolean(document.fullscreenElement)
}

function getServerFullscreenSnapshot() {
  return false
}

export function MenuBar({
  onOpenExport,
  onResetLayout,
  onCaptionsWorkspace,
  onOpenReleaseNotes,
}: {
  onOpenExport: () => void
  /** Full reset: clears the workspace store AND imperatively resizes the live
   * panels (mounted panels never re-read defaultSize on their own). */
  onResetLayout: () => void
  /** One-shot captions layout: Media 40, Source hidden, Captions selected. */
  onCaptionsWorkspace: () => void
  /** Opens the shell's single ReleaseNotesModal. One instance lives in
   * EditorShell so the auto-open greeting and the menu entry share it. */
  onOpenReleaseNotes: () => void
}) {
  const past = useEditorStore((s) => s.past)
  const future = useEditorStore((s) => s.future)
  const selections = useEditorStore((s) => s.selections)
  const selectedMarker = useEditorStore((s) => s.selectedMarker)
  const playhead = useEditorStore((s) => s.playhead)
  const snapEnabled = useEditorStore((s) => s.snapEnabled)
  const proxiesEnabled = useEditorStore((s) => s.proxiesEnabled)
  const pxPerSec = useEditorStore((s) => s.pxPerSec)
  const doc = useStableDoc()
  const activeSequencePath = useEditorStore((s) => s.activeSequencePath)

  const panelHidden = useWorkspaceStore((s) => s.hidden)
  const isMobile = useIsMobile()
  const sizes = useWorkspaceStore((s) => s.sizes)
  const libraryTab = useWorkspaceStore((s) => s.libraryTab)
  const toggleHidden = useWorkspaceStore((s) => s.toggleHidden)
  const shortcutBindings = useShortcutStore((s) => s.resolved)
  const isMac = useMemo(() => isMacPlatform(), [])
  const shortcutDisplay = useMemo(
    () => menuShortcutMap(shortcutBindings, isMac),
    [shortcutBindings, isMac],
  )

  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [replaceClipOpen, setReplaceClipOpen] = useState(false)
  const [replaceClipTarget, setReplaceClipTarget] = useState<string | null>(null)
  const [recentProjectsOpen, setRecentProjectsOpen] = useState(false)
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [gainOpen, setGainOpen] = useState(false)
  const [stickersOpen, setStickersOpen] = useState(false)
  const [brandKitOpen, setBrandKitOpen] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [gainValue, setGainValue] = useState(1)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const [bundleFonts, setBundleFonts] = useState<string[] | null>(null)
  const [settingsDraft, setSettingsDraft] = useState({ name: '', width: '', height: '', fps: '' })

  const isFullscreen = useSyncExternalStore(
    subscribeFullscreen,
    getFullscreenSnapshot,
    getServerFullscreenSnapshot,
  )
  const pendingRef = useRef(false)

  const selectedClip = useMemo(
    () => (selections[0] ? findClip(doc, selections[0])?.clip : undefined),
    [doc, selections],
  )

  // Both timeline commands decide availability through the shared predicates
  // (plan plus lock gate), so a clickable row can never be refused and a
  // refused batch can never look available.
  const selectedTrackId = useMemo(
    () => (selections[0] ? findClip(doc, selections[0])?.track.id : undefined),
    [doc, selections],
  )
  const selectedTrackIds = useMemo(() => {
    const ids = new Set<string>()
    for (const id of selections) {
      const trackId = findClip(doc, id)?.track.id
      if (trackId) ids.add(trackId)
    }
    return ids
  }, [doc, selections])
  const closeGapsAvailable = useMemo(
    () => !!selectedTrackId && canCloseGaps(doc, selectedTrackId),
    [doc, selectedTrackId],
  )
  const joinClipsAvailable = useMemo(() => canJoinClips(doc, selections), [doc, selections])
  // Freezing scans the active sequence for a visible, online clip. It depends
  // on the playhead, so it follows a scrub; the scan is a plain lane/clip walk.
  const freezeFrameAvailable = useMemo(
    () => canFreezeFrame(doc, activeSequencePath, playhead),
    [doc, activeSequencePath, playhead],
  )
  const exportStillFrameAvailable = useMemo(
    () => canExportStillFrame(doc, activeSequencePath, playhead),
    [doc, activeSequencePath, playhead],
  )

  const allClipIds = useMemo(
    () => activeTracks(doc, activeSequencePath).flatMap((t) => t.clips.map((c) => c.id)),
    [doc, activeSequencePath],
  )

  // The doc identity is stable during playback (only `playhead` changes), and
  // this component re-renders on every frame through its playhead subscription:
  // without the memo, a full clip-and-marker walk plus a sort would run per
  // animation frame while playing. "Navigable" is the same predicate marker
  // navigation uses, so a marker past the sequence end does not light up a
  // jump that cannot happen.
  const hasMarkers = useMemo(
    () => hasNavigableMarkers(doc, activeSequencePath),
    [doc, activeSequencePath],
  )

  const ctx: MenuContext = {
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    hasSelection: selections.length > 0,
    selectionCount: selections.length,
    hasClips: allClipIds.length > 0,
    canSplit:
      selections.length > 0
        ? canSplitAnySelectedAt(doc, selections, playhead)
        : canSplitAllAt(doc, playhead, activeSequencePath),
    // Text clips have no audio track; every media clip does.
    selectionHasAudio: !!selectedClip && selectedClip.mediaId !== undefined,
    // Mute state lives on the audio side of a linked pair.
    selectionMuted:
      !!selectedClip && !!(linkedAudioTwin(doc, selectedClip)?.muted ?? selectedClip.muted),
    canPaste: hasClipboardContent(),
    selectionLinked: selections.length > 0 && anySelectionLinked(doc, selections),
    canLink: canLinkClips(doc, selections),
    canCloseGaps: closeGapsAvailable,
    canJoinClips: joinClipsAvailable,
    canFreezeFrame: freezeFrameAvailable,
    canExportStillFrame: exportStillFrameAvailable,
    canReplaceClip: canReplaceClipSelection(doc, selections),
    canCreateCompound: selections.length > 0,
    canGroupTracks: selectedTrackIds.size >= 2,
    hasMarkers,
    hasSelectedMarker: !!selectedMarker && markerSelectionExists(doc, selectedMarker),
    canAddMarker: selections.length > 0 || activeSequencePath.length === 0,
    hasSequenceRange: activeSequencePath.length === 0 && sequenceRangeActive(doc),
    canMarkSequenceRange:
      activeSequencePath.length === 0 &&
      activeSequenceDuration(doc, activeSequencePath) >= sequenceRangeMin(doc),
    snapEnabled,
    proxiesEnabled,
    panelHidden,
    libraryTab,
    shortcuts: shortcutDisplay,
    isMobile,
    workspaceDirty:
      PANEL_IDS.some((id) => panelHidden[id]) ||
      libraryTab !== 'media' ||
      sizes.media !== PANEL_BOUNDS.media.default ||
      sizes.source !== PANEL_BOUNDS.source.default ||
      sizes.inspector !== PANEL_BOUNDS.inspector.default ||
      sizes.timeline !== PANEL_BOUNDS.timeline.default,
  }

  const showError = useCallback((error: unknown) => {
    toast({
      title: 'Action failed',
      description: error instanceof Error ? error.message : String(error),
      variant: 'destructive',
    })
  }, [])

  const handleBundleOutcome = useCallback((outcome: BundleExportOutcome) => {
    if (outcome.status === 'cancelled') return
    if (outcome.status === 'needs-font-confirmation') {
      setBundleFonts(outcome.fonts)
      return
    }
    toast({
      title: 'Project bundle saved',
      description: [outcome.filename, outcome.warning].filter(Boolean).join(' '),
    })
  }, [])

  const exportBundle = useCallback(() => {
    void exportProjectBundle().then(handleBundleOutcome).catch(showError)
  }, [handleBundleOutcome, showError])

  const confirmBundleExport = useCallback(() => {
    setBundleFonts(null)
    void exportProjectBundle({ confirmMissingFonts: true })
      .then(handleBundleOutcome)
      .catch(showError)
  }, [handleBundleOutcome, showError])

  const toggleFullscreen = async () => {
    if (pendingRef.current) return
    pendingRef.current = true
    try {
      if (document.fullscreenElement) {
        if (typeof document.exitFullscreen !== 'function') {
          throw new Error('Exit full screen is not available in this browser.')
        }
        await document.exitFullscreen()
      } else {
        if (typeof document.documentElement.requestFullscreen !== 'function') {
          throw new Error('Full screen is not available in this browser.')
        }
        await document.documentElement.requestFullscreen()
      }
    } catch (error) {
      showError(error)
    } finally {
      pendingRef.current = false
    }
  }

  const openGainDialog = useCallback(() => {
    const state = useEditorStore.getState()
    const sel = state.selections[0] ?? state.selection
    const clip = sel ? findClip(state.doc, sel)?.clip : undefined
    // Gain lives on the audio side of a linked pair — edit that one.
    const audibleId = sel ? audibleClipId(state.doc, sel) : null
    const audible = audibleId ? findClip(state.doc, audibleId)?.clip : undefined
    setGainValue(audible?.gain ?? clip?.gain ?? 1)
    setGainOpen(true)
  }, [])

  // A save destination chosen for a font confirmation belongs to this mounted
  // menu. Navigating away must not let a later export reuse that stale handle.
  useEffect(() => () => discardPendingBundleExport(), [])

  // Premiere G: Audio Gain. The keyboard hook dispatches an app event so the
  // dialog (owned here) can be opened without coupling the hook to React.
  useEffect(() => {
    window.addEventListener(UI_EVENTS.AUDIO_GAIN, openGainDialog)
    return () => window.removeEventListener(UI_EVENTS.AUDIO_GAIN, openGainDialog)
  }, [openGainDialog])

  // The ClipView context menu dispatches this event so the dialog stays owned
  // by this component, like Audio Gain.
  useEffect(() => {
    const openReplace = (event: Event) => {
      const target = (event as CustomEvent<{ clipId?: string }>).detail?.clipId ?? null
      setReplaceClipTarget(target)
      setReplaceClipOpen(true)
    }
    window.addEventListener(UI_EVENTS.REPLACE_CLIP, openReplace)
    return () => window.removeEventListener(UI_EVENTS.REPLACE_CLIP, openReplace)
  }, [])

  // Sequence > Sequence Settings: Premiere-style dialog over the shared
  // project settings (sequences carry no settings of their own). Draft lives
  // in local state; OK commits one undoable command, Cancel discards.
  const openSettingsDialog = useCallback(() => {
    const { doc } = useEditorStore.getState()
    setSettingsDraft({
      name: doc.project.name,
      width: String(doc.project.width),
      height: String(doc.project.height),
      fps: String(doc.project.fps),
    })
    setSettingsOpen(true)
  }, [])

  const saveSettingsDialog = useCallback(() => {
    const store = useEditorStore.getState()
    const current = store.doc.project
    const patch: Partial<Pick<typeof current, 'name' | 'width' | 'height' | 'fps'>> = {}
    const name = settingsDraft.name.trim()
    if (name && name !== current.name) patch.name = name
    const widthRaw = settingsDraft.width.trim()
    const width = Number(widthRaw)
    if (widthRaw !== '' && Number.isFinite(width) && Math.round(width) !== current.width)
      patch.width = width
    const heightRaw = settingsDraft.height.trim()
    const height = Number(heightRaw)
    if (heightRaw !== '' && Number.isFinite(height) && Math.round(height) !== current.height)
      patch.height = height
    const fpsRaw = settingsDraft.fps.trim()
    const fps = Number(fpsRaw)
    if (fpsRaw !== '' && Number.isFinite(fps) && Math.round(fps) !== current.fps) patch.fps = fps
    setSettingsOpen(false)
    if (Object.keys(patch).length === 0) return
    store.apply({ type: 'setProjectSettings', patch })
    toast({ title: 'Sequence settings updated' })
  }, [settingsDraft])

  const execute = useCallback(
    (action: MenuActionId) => {
      const store = useEditorStore.getState()
      try {
        // Policy-free actions run through one executor; only dialogs, panel
        // toggles, and help rows stay in this component.
        const outcome = executeAction(
          action,
          createActionContext({
            openExport: onOpenExport,
            openGain: openGainDialog,
            exportBundle,
          }),
        )
        if (outcome.handled) {
          if (outcome.commands) {
            const applied = store.apply(outcome.commands, outcome.label)
            if (applied && outcome.successToast) toast({ title: outcome.successToast })
          }
          return
        }

        switch (action) {
          case 'clip.replaceSource':
            setReplaceClipTarget(null)
            setReplaceClipOpen(true)
            break
          case 'file.recentProjects':
            setRecentProjectsOpen(true)
            break
          case 'file.versionHistory':
            setVersionHistoryOpen(true)
            break
          case 'sequence.generateCaptions':
            useCaptionDialogStore.getState().openDialog()
            break
          case 'sequence.settings':
            openSettingsDialog()
            break
          case 'view.appearance':
            setAppearanceOpen(true)
            break
          case 'graphics.stickers':
            setStickersOpen(true)
            break
          case 'graphics.brandKit':
            setBrandKitOpen(true)
            break
          case 'graphics.templates':
            setTemplatesOpen(true)
            break

          case 'window.toggleMedia':
            toggleHidden('media')
            break
          case 'window.togglePreview':
            toggleHidden('preview')
            break
          case 'window.toggleSource':
            toggleHidden('source')
            break
          case 'window.toggleInspector':
            toggleHidden('inspector')
            break
          case 'window.toggleTimeline':
            toggleHidden('timeline')
            break
          case 'window.toggleCaptions': {
            const workspace = useWorkspaceStore.getState()
            if (!workspace.hidden.media && workspace.libraryTab === 'captions') {
              workspace.setLibraryTab('media')
            } else {
              workspace.showCaptionsTab()
            }
            break
          }
          case 'window.captionsWorkspace':
            onCaptionsWorkspace()
            toast({ title: 'Captions workspace' })
            break
          case 'window.resetLayout':
            onResetLayout()
            toast({ title: 'Workspace layout reset' })
            break

          case 'help.releaseNotes':
            onOpenReleaseNotes()
            break
          case 'help.shortcuts':
            setShortcutsOpen(true)
            break
          case 'help.analytics':
            window.open('/privacy#analytics-settings', '_blank', 'noopener,noreferrer')
            break
          case 'help.about':
            setAboutOpen(true)
            break
          default:
            // The executor owns every other MenuActionId. A new id that is
            // neither delegated nor handled here fails loudly instead of
            // becoming a silent no-op.
            throw new Error(`Unhandled menu action: ${String(action)}`)
        }
      } catch (error) {
        if (error instanceof EditorCommandError) {
          showError(error)
        } else {
          throw error
        }
      }
    },
    [
      onOpenExport,
      onOpenReleaseNotes,
      onResetLayout,
      onCaptionsWorkspace,
      openGainDialog,
      openSettingsDialog,
      exportBundle,
      showError,
      toggleHidden,
    ],
  )

  const menus = buildMenus(ctx)
  return (
    <>
      <div className="bg-card flex h-8 w-full max-w-full items-center">
        <a
          href="/"
          data-testid="editor-wordmark"
          aria-label="videoh home"
          className="text-foreground hover:text-foreground/80 hidden h-8 shrink-0 items-center px-2 text-sm font-semibold tracking-tight no-underline md:inline-flex"
        >
          videoh
        </a>
        <Menubar
          role="menubar"
          aria-label="Application menu"
          className="h-8 min-w-0 flex-1 overflow-x-auto overflow-y-hidden rounded-none border-b border-x-0 border-t-0 bg-transparent px-1 py-0 shadow-none"
        >
          {menus.map((menu) => (
            <MenubarMenu key={menu.spec.id}>
              <MenubarTrigger
                className="h-7 shrink-0 px-2.5 text-[13px]"
                data-testid={menu.spec.id === 'window' ? 'menubar-window' : undefined}
              >
                {menu.spec.label}
              </MenubarTrigger>
              <MenubarContent>
                {menu.items.map((item) =>
                  item.spec.kind === 'separator' ? (
                    <MenubarSeparator key={item.spec.id} />
                  ) : item.spec.kind === 'checkbox' ? (
                    // Checkbox rows render as plain rows so every menu stays
                    // flush left: the checked state shows as a glyph after the
                    // label instead of a reserved tick slot that indents Mute.
                    <MenubarItem
                      key={item.spec.id}
                      role="menuitemcheckbox"
                      aria-checked={item.checked}
                      disabled={!item.enabled}
                      onSelect={() => item.spec.action && execute(item.spec.action)}
                    >
                      {item.spec.label}
                      {item.checked && <CheckIcon className="text-muted-foreground size-4" />}
                      {item.spec.shortcut && (
                        <MenubarShortcut>{item.spec.shortcut}</MenubarShortcut>
                      )}
                    </MenubarItem>
                  ) : (
                    <MenubarItem
                      key={item.spec.id}
                      disabled={!item.enabled}
                      onSelect={() => item.spec.action && execute(item.spec.action)}
                      className={cn(
                        item.spec.tinted &&
                          // Release-notes row: light emerald at rest, deeper when
                          // highlighted. The /focus classes also override the
                          // primitive's focus:bg-accent via tailwind-merge, so the
                          // highlight stays green instead of switching to the
                          // neutral accent.
                          'bg-emerald-500/15 focus:bg-emerald-500/25 focus:text-emerald-50',
                      )}
                    >
                      {item.spec.label}
                      {item.spec.shortcut && (
                        <MenubarShortcut>{item.spec.shortcut}</MenubarShortcut>
                      )}
                    </MenubarItem>
                  ),
                )}
              </MenubarContent>
            </MenubarMenu>
          ))}
        </Menubar>

        <div
          data-testid="menubar-right"
          className="flex h-8 shrink-0 items-center gap-2 border-b pr-3"
        >
          <Button
            type="button"
            size="sm"
            className="h-5 gap-1 px-2 text-[10px] leading-none focus-visible:ring-2 has-[>svg]:px-2"
            data-testid="menubar-fullscreen"
            onClick={() => void toggleFullscreen()}
          >
            {isFullscreen ? (
              <Minimize2 className="size-3" data-testid="fullscreen-exit-icon" aria-hidden="true" />
            ) : (
              <Maximize2
                className="size-3"
                data-testid="fullscreen-enter-icon"
                aria-hidden="true"
              />
            )}
            {isFullscreen ? 'Exit full screen' : 'Full screen'}
          </Button>
          {/* Running version, static muted label at the right edge. The value
              comes from releases.ts, the same version-locked source as the
              welcome modal, so it cannot drift from package.json. */}
          <span
            data-testid="menubar-version"
            className="text-muted-foreground text-[11px] tabular-nums"
          >
            v{CURRENT_VERSION}
          </span>
        </div>
      </div>

      <AudioGainDialog
        open={gainOpen}
        onOpenChange={setGainOpen}
        value={gainValue}
        onValueChange={setGainValue}
      />
      <SequenceSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        draft={settingsDraft}
        onDraftChange={setSettingsDraft}
        onSave={saveSettingsDialog}
      />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <ReplaceClipDialog
        open={replaceClipOpen}
        clipId={replaceClipTarget}
        onOpenChange={(next) => {
          setReplaceClipOpen(next)
          if (!next) setReplaceClipTarget(null)
        }}
      />
      <RecentProjectsDialog open={recentProjectsOpen} onOpenChange={setRecentProjectsOpen} />
      <VersionHistoryDialog open={versionHistoryOpen} onOpenChange={setVersionHistoryOpen} />
      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
      <Dialog
        open={bundleFonts !== null}
        onOpenChange={(open) => {
          if (!open) {
            setBundleFonts(null)
            discardPendingBundleExport()
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Some fonts are missing</DialogTitle>
            <DialogDescription>
              {bundleFonts?.join(', ')} {bundleFonts?.length === 1 ? 'is' : 'are'} not stored in
              this browser. The bundle will fall back to Arial for any text that uses{' '}
              {bundleFonts?.length === 1 ? 'it' : 'them'}.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setBundleFonts(null)
                discardPendingBundleExport()
              }}
            >
              Cancel
            </Button>
            <Button onClick={confirmBundleExport}>Export anyway</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <StickerPicker open={stickersOpen} onOpenChange={setStickersOpen} />
      <BrandKitPanel open={brandKitOpen} onOpenChange={setBrandKitOpen} />
      <TemplateGallery open={templatesOpen} onOpenChange={setTemplatesOpen} />
      {appearanceOpen && <AppearanceDialog open onOpenChange={setAppearanceOpen} />}
    </>
  )
}

/** Clip > Audio Gain… — commit-on-release slider so drags create one undo step. */
function AudioGainDialog({
  open,
  onOpenChange,
  value,
  onValueChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  value: number
  onValueChange: (value: number) => void
}) {
  const dbLabel =
    value <= 0 ? '−∞ dB (silent)' : `${value === 1 ? '0' : (20 * Math.log10(value)).toFixed(1)} dB`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Audio Gain</DialogTitle>
          <DialogDescription>Adjust the loudness of the selected clip.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="text-center text-sm font-medium tabular-nums">
            {Math.round(value * 100)}% <span className="text-muted-foreground">({dbLabel})</span>
          </div>
          <NamedSlider
            aria-label="Clip audio gain"
            min={GAIN_MIN}
            max={GAIN_MAX}
            step={0.05}
            value={[value]}
            onValueChange={([v]) => onValueChange(v)}
            onValueCommit={([v]) => {
              const store = useEditorStore.getState()
              if (!store.selection) return
              // Route gain to the audio side of a linked pair.
              store.apply({
                type: 'setClipGain',
                clipId: audibleClipId(store.doc, store.selection),
                gain: v,
              })
            }}
          />
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Sequence Settings aspect shortcuts. They set the canvas only. */
const ASPECT_PRESETS = [
  { id: '16:9', label: '16:9 (1920 × 1080)', width: 1920, height: 1080 },
  { id: '9:16', label: '9:16 (1080 × 1920)', width: 1080, height: 1920 },
  { id: '1:1', label: '1:1 (1080 × 1080)', width: 1080, height: 1080 },
  { id: '4:5', label: '4:5 (1080 × 1350)', width: 1080, height: 1350 },
  { id: '4:3', label: '4:3 (1440 × 1080)', width: 1440, height: 1080 },
  { id: '21:9', label: '21:9 (2560 × 1080)', width: 2560, height: 1080 },
] as const

/** Sequence > Sequence Settings… — Premiere-style modal over the shared
 * project settings (frame size, frame rate, name). Draft edits stay local;
 * OK commits a single undoable `setProjectSettings`, Cancel discards. */
function SequenceSettingsDialog({
  open,
  onOpenChange,
  draft,
  onDraftChange,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  draft: { name: string; width: string; height: string; fps: string }
  onDraftChange: (draft: { name: string; width: string; height: string; fps: string }) => void
  onSave: () => void
}) {
  const presetId =
    ASPECT_PRESETS.find(
      (preset) => String(preset.width) === draft.width && String(preset.height) === draft.height,
    )?.id ?? 'custom'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Sequence Settings</DialogTitle>
          <DialogDescription>
            Frame size and frame rate apply to the whole project.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3 py-2"
          onSubmit={(e) => {
            e.preventDefault()
            onSave()
          }}
        >
          <div>
            <Label className="text-xs" htmlFor="sequence-settings-name">
              Name
            </Label>
            <Input
              id="sequence-settings-name"
              className="mt-1 h-8 text-xs"
              value={draft.name}
              onChange={(e) => onDraftChange({ ...draft, name: e.target.value })}
            />
          </div>
          <div>
            <Label className="text-xs" htmlFor="sequence-settings-aspect">
              Aspect ratio
            </Label>
            <Select
              value={presetId}
              onValueChange={(value) => {
                const preset = ASPECT_PRESETS.find((p) => p.id === value)
                if (preset) {
                  onDraftChange({
                    ...draft,
                    width: String(preset.width),
                    height: String(preset.height),
                  })
                }
              }}
            >
              <SelectTrigger
                id="sequence-settings-aspect"
                className="mt-1 h-8 text-xs"
                aria-label="Aspect ratio preset"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="custom" disabled>
                  Custom
                </SelectItem>
                {ASPECT_PRESETS.map((preset) => (
                  <SelectItem key={preset.id} value={preset.id}>
                    {preset.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              Presets set the canvas size only. Clip positions are absolute, so existing clips do
              not move or scale when the frame changes.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs" htmlFor="sequence-settings-width">
                Width (px)
              </Label>
              <Input
                id="sequence-settings-width"
                type="number"
                className="mt-1 h-8 text-xs"
                value={draft.width}
                min={64}
                max={3840}
                step={2}
                onChange={(e) => onDraftChange({ ...draft, width: e.target.value })}
              />
            </div>
            <div>
              <Label className="text-xs" htmlFor="sequence-settings-height">
                Height (px)
              </Label>
              <Input
                id="sequence-settings-height"
                type="number"
                className="mt-1 h-8 text-xs"
                value={draft.height}
                min={64}
                max={2160}
                step={2}
                onChange={(e) => onDraftChange({ ...draft, height: e.target.value })}
              />
            </div>
          </div>
          <div>
            <Label className="text-xs" htmlFor="sequence-settings-fps">
              Frame rate (fps)
            </Label>
            <Input
              id="sequence-settings-fps"
              type="number"
              className="mt-1 h-8 text-xs tabular-nums"
              value={draft.fps}
              min={1}
              max={60}
              step={1}
              onChange={(e) => onDraftChange({ ...draft, fps: e.target.value })}
            />
          </div>
          <DialogFooter>
            <Button variant="secondary" type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">OK</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Help > Keyboard Shortcuts (0.37.0): the live registry, grouped by scope.
 * Clicking Change suspends the global dispatcher and captures the next combo;
 * a conflict is refused and names the current owner. Mouse chords stay a
 * static reference section and are not remappable.
 */
function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const bindings = useShortcutStore((s) => s.resolved)
  const overrides = useShortcutStore((s) => s.overrides)
  const setCombos = useShortcutStore((s) => s.setCombos)
  const resetBinding = useShortcutStore((s) => s.resetBinding)
  const resetAll = useShortcutStore((s) => s.resetAll)
  const setCaptureActive = useShortcutStore((s) => s.setCaptureActive)
  const [capturing, setCapturing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const isMac = useMemo(() => isMacPlatform(), [])

  const closeDialog = () => {
    setCapturing(null)
    setError(null)
    setCaptureActive(false)
    onOpenChange(false)
  }

  useEffect(() => {
    if (open) return
    // A programmatic close bypasses the dialog callback; drop any hidden
    // capture state so a reopened dialog never resumes listening.
    queueMicrotask(() => {
      setCapturing(null)
      setError(null)
      setCaptureActive(false)
    })
  }, [open, setCaptureActive])

  useEffect(() => {
    if (!capturing || !open) return
    setCaptureActive(true)
    const onKey = (event: KeyboardEvent) => {
      // Capture phase + stopPropagation: the global dispatcher never sees the
      // chord being assigned.
      event.preventDefault()
      event.stopPropagation()
      if (
        event.key === 'Escape' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        setCapturing(null)
        setError(null)
        return
      }
      const combo = comboFromEvent(event)
      if (!combo) {
        // Waiting for the rest of a modifier-only chord. Any other key we
        // cannot name is a refusal, not silence.
        if (!MODIFIER_KEYS.has(event.key)) {
          setError('That key combination cannot be used')
        }
        return
      }
      const binding = bindings.find((candidate) => candidate.id === capturing)
      if (!binding) return
      const nextCombos = replacePrimaryCombo(binding, combo)
      const result = setCombos(capturing, nextCombos)
      if (!result.ok) {
        setError(result.reason)
        return
      }
      setError(null)
      setCapturing(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      setCaptureActive(false)
    }
  }, [capturing, open, bindings, setCombos, setCaptureActive])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeDialog()
        else onOpenChange(true)
      }}
    >
      <DialogContent
        className="max-h-[80vh] overflow-y-auto sm:max-w-xl"
        data-testid="shortcuts-dialog"
      >
        <DialogHeader>
          <DialogTitle>Keyboard Shortcuts</DialogTitle>
          <DialogDescription>
            Every row is remappable. Shortcuts are ignored while typing in text fields. A conflict
            is refused and names the shortcut that already owns the keys.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="text-destructive text-xs" role="alert" data-testid="shortcut-conflict">
            {error}
          </p>
        ) : null}
        <div className="space-y-3">
          {SHORTCUT_SCOPES.map((scope) => {
            const scoped = bindings.filter((binding) => binding.scope === scope.id)
            if (scoped.length === 0) return null
            return (
              <section key={scope.id}>
                <h3 className="text-muted-foreground mb-1 text-[10px] font-semibold uppercase tracking-wide">
                  {scope.label}
                </h3>
                <ul className="divide-y" data-testid={`shortcuts-${scope.id}`}>
                  {scoped.map((binding) => (
                    <li
                      key={binding.id}
                      className="flex items-center gap-2 py-1.5 text-xs"
                      data-testid={`shortcut-row-${binding.id}`}
                    >
                      <span className="min-w-0 flex-1 truncate">{binding.label}</span>
                      <span className="font-mono text-[11px] whitespace-nowrap" aria-live="polite">
                        {capturing === binding.id
                          ? 'Press keys…'
                          : binding.combos.map((combo) => formatCombo(combo, isMac)).join(' / ')}
                      </span>
                      {capturing === binding.id ? (
                        <span
                          className="text-muted-foreground text-[9px] whitespace-nowrap"
                          data-testid="shortcut-capture-hint"
                        >
                          Esc cancels
                        </span>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-1.5 text-[10px]"
                        aria-label={`Change ${binding.label}`}
                        onClick={() => {
                          setCapturing(binding.id)
                          setError(null)
                          // Suspend the global dispatcher in the click itself,
                          // before the capture effect attaches. A chord that
                          // arrives in that gap must not undo the project.
                          setCaptureActive(true)
                        }}
                      >
                        Change
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-1.5 text-[10px]"
                        aria-label={`Reset ${binding.label}`}
                        disabled={!overrides[binding.id]}
                        onClick={() => {
                          const result = resetBinding(binding.id)
                          if (!result.ok) setError(result.reason)
                          else setError(null)
                        }}
                      >
                        Reset
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
        <div className="border-t pt-2">
          <h3 className="text-muted-foreground mb-1 text-[10px] font-semibold uppercase tracking-wide">
            Mouse
          </h3>
          <dl className="divide-y">
            {MOUSE_SHORTCUT_ROWS.map((row) => (
              <div key={row.keys} className="flex items-center justify-between gap-4 py-1 text-xs">
                <dt className="text-muted-foreground">{row.action}</dt>
                <dd className="font-mono whitespace-nowrap">{row.keys}</dd>
              </div>
            ))}
          </dl>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={resetAll}>
            Reset all
          </Button>
          <Button variant="secondary" onClick={closeDialog}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AboutDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>videoh</DialogTitle>
          <DialogDescription>Pre-1.0 · video editing in your browser</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p>
            Edit on a multi-track timeline. Import media, arrange clips, add transitions and text,
            mix audio, and export an MP4. Your files stay on your device.
          </p>
          <p className="text-muted-foreground">
            Timeline{' '}
            {activeSequenceDuration(
              useEditorStore.getState().doc,
              useEditorStore.getState().activeSequencePath,
            ).toFixed(1)}
            s · {PANEL_IDS.length} workspace panels
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
