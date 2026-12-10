'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  Download,
  FileAudio,
  FileImage,
  FileVideo,
  Folder,
  FolderPlus,
  Gauge,
  HardDrive,
  Import,
  Link2,
  Loader2,
  Mic,
  Monitor,
  Plus,
  Star,
  Trash2,
  Video,
} from 'lucide-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { RecordingDialog } from '@/components/editor/RecordingDialog'
import { MediaFoldersDialog } from '@/components/editor/MediaFoldersDialog'
import { ProjectItemsPanel } from '@/components/editor/ProjectItemsPanel'
import { SequenceBrowser } from '@/components/editor/SequenceBrowser'
import { CaptionsPanel } from '@/components/editor/CaptionsPanel'
import { MixerPanel } from '@/components/editor/MixerPanel'
import { HistoryPanel } from '@/components/editor/HistoryPanel'
import { MarkerListPanel } from '@/components/editor/MarkerListPanel'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StorageDialog } from '@/components/editor/StorageDialog'
import { toast } from '@/hooks/use-toast'

import { importFile } from '@/lib/editor/media/probe'
import { downloadBlob } from '@/lib/editor/export/mp4'
import { storeMediaAsset } from '@/lib/editor/media/persist'
import { buildProxy, dropProxy } from '@/lib/editor/media/proxies'
import type { RecordingKind } from '@/lib/editor/media/recorder'
import { shouldProxy } from '@/lib/editor/proxy'
import { commandsToAddMedia } from '@/lib/editor/actions'
import { activeSequenceDuration } from '@/lib/editor/factories'
import type { EditorCommand } from '@/lib/editor/commands'
import {
  defaultMediaQuery,
  filterAndSortMedia,
  folderForAsset,
  type MediaQuery,
} from '@/lib/editor/media-library'
import {
  currentProjectToken,
  importMediaFiles,
  isProjectTokenCurrent,
  relinkPatchFor,
} from '@/lib/editor/project-io'
import { useEditorStore } from '@/lib/editor/store'
import { useWorkspaceStore } from '@/lib/editor/workspace-store'
import { LIBRARY_TABS, type LibraryTab } from '@/lib/editor/workspace'
import type { MediaAsset, MediaFolder } from '@/lib/editor/types'
import { cn } from '@/lib/utils'

/** Left panel: media assets (import, relink, remove, drag onto the timeline). */
export function MediaBin(props: { className?: string; heading?: boolean }) {
  const projectEpoch = useEditorStore((state) => state.projectEpoch)
  return <MediaBinContent key={projectEpoch} {...props} />
}

function MediaBinContent({ className, heading = true }: { className?: string; heading?: boolean }) {
  const doc = useEditorStore((s) => s.doc)
  const media = doc.media
  const folders = doc.project.mediaFolders
  const sourceAssetId = useEditorStore((s) => s.sourceAssetId)
  const setSourceAsset = useEditorStore((s) => s.setSourceAsset)
  const [importing, setImporting] = useState(0)
  const [storageOpen, setStorageOpen] = useState(false)
  const [foldersOpen, setFoldersOpen] = useState(false)
  const [recordKind, setRecordKind] = useState<RecordingKind | null>(null)
  const [query, setQuery] = useState<MediaQuery>(defaultMediaQuery)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const visibleMedia = useMemo(() => filterAndSortMedia(doc, query), [doc, query])

  // A folder deleted in this project must not leave the Media tab filtered to
  // an id that no longer exists. A project replacement remounts the content
  // through the projectEpoch key above, so only the in-project deletion needs
  // this render-time adjustment.
  const folderSignature = JSON.stringify((folders ?? []).map((folder) => [folder.id, folder.name]))
  const [seenFolderSignature, setSeenFolderSignature] = useState(folderSignature)
  if (seenFolderSignature !== folderSignature) {
    setSeenFolderSignature(folderSignature)
    if (
      typeof query.folderId === 'string' &&
      !(folders ?? []).some((folder) => folder.id === query.folderId)
    ) {
      setQuery((current) => ({ ...current, folderId: undefined }))
    }
  }

  const updateQuery = (patch: Partial<MediaQuery>) => {
    setQuery((current) => ({ ...current, ...patch }))
  }

  const runCommand = (command: EditorCommand): boolean => {
    try {
      return useEditorStore.getState().apply(command)
    } catch (error) {
      toast({
        title: 'Could not update media',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
      return false
    }
  }

  const importFiles = useCallback(async (files: FileList | File[]) => {
    setImporting((n) => n + 1)
    try {
      await importMediaFiles(files)
    } finally {
      setImporting((n) => n - 1)
    }
  }, [])

  const quickAdd = (asset: MediaAsset) => {
    const store = useEditorStore.getState()
    const commands = commandsToAddMedia(
      store.doc,
      asset,
      activeSequenceDuration(store.doc, store.activeSequencePath),
      undefined,
      store.untargetedTracks,
      store.activeSequencePath[store.activeSequencePath.length - 1],
    )
    if (!commands) return
    store.apply(commands)
  }

  const removeAsset = (asset: MediaAsset) => {
    try {
      if (!useEditorStore.getState().apply({ type: 'removeMediaAsset', mediaId: asset.id })) return
      // The remove succeeded: the proxy's bytes belong to a gone asset.
      dropProxy(asset.id)
    } catch (error) {
      toast({
        title: 'Could not remove media',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  const toggleFavorite = (asset: MediaAsset) => {
    runCommand({
      type: 'setMediaFavorite',
      mediaId: asset.id,
      favorite: asset.favorite !== true,
    })
  }

  const setFolder = (asset: MediaAsset, folderId: string | null) => {
    runCommand({ type: 'setMediaFolder', mediaId: asset.id, folderId })
  }

  const relink = async (asset: MediaAsset, file: File) => {
    const token = currentProjectToken()
    let fresh: MediaAsset | null = null
    /** True only once the doc takes the probed asset. */
    let attached = false
    try {
      fresh = await importFile(file)
      if (!isProjectTokenCurrent(token)) return
      // Store the replacement before the doc names its hash. A session-only
      // relink clears the hash, so a reload cannot name bytes we do not have.
      const stored = await storeMediaAsset(token.projectId, fresh)
      if (!isProjectTokenCurrent(token)) return
      if (stored.warning) {
        toast({
          title: 'Media is session-only',
          description: stored.warning,
          variant: 'destructive',
        })
      }
      const applied = useEditorStore.getState().apply({
        type: 'relinkMedia',
        mediaId: asset.id,
        patch: relinkPatchFor(stored.asset, stored.stored),
      })
      if (!applied) return
      attached = true
      // The source bytes changed, so any proxy built for the old file is stale.
      dropProxy(asset.id)
      toast({ title: 'Media relinked', description: asset.name })
    } catch (error) {
      if (!isProjectTokenCurrent(token)) return
      toast({
        title: 'Relink failed',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    } finally {
      // A refused relink (a locked track, a replaced project) leaves the probed
      // bytes owned by nobody; release their object URL with them.
      if (fresh && !attached) URL.revokeObjectURL(fresh.url)
    }
  }

  const mediaTabRef = useRef<HTMLButtonElement>(null)
  const projectTabRef = useRef<HTMLButtonElement>(null)
  const captionsTabRef = useRef<HTMLButtonElement>(null)
  const mixerTabRef = useRef<HTMLButtonElement>(null)
  const historyTabRef = useRef<HTMLButtonElement>(null)
  const markersTabRef = useRef<HTMLButtonElement>(null)
  const libraryTab = useWorkspaceStore((s) => s.libraryTab)
  const setLibraryTab = useWorkspaceStore((s) => s.setLibraryTab)

  const focusTab = (next: LibraryTab) => {
    const ref =
      next === 'media'
        ? mediaTabRef
        : next === 'project'
          ? projectTabRef
          : next === 'captions'
            ? captionsTabRef
            : next === 'mixer'
              ? mixerTabRef
              : next === 'history'
                ? historyTabRef
                : markersTabRef
    ref.current?.focus()
  }

  const activateTab = (next: LibraryTab, focus = false) => {
    setLibraryTab(next)
    if (focus) focusTab(next)
  }

  // A native tablist: arrows move focus and activate (automatic activation),
  // Home/End jump to the ends, and the roving tabIndex keeps one tab stop.
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Home') {
      e.preventDefault()
      activateTab(LIBRARY_TABS[0]!, true)
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      activateTab(LIBRARY_TABS[LIBRARY_TABS.length - 1]!, true)
      return
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const index = LIBRARY_TABS.indexOf(libraryTab)
    const step = e.key === 'ArrowRight' ? 1 : -1
    const next = LIBRARY_TABS[(index + step + LIBRARY_TABS.length) % LIBRARY_TABS.length]!
    activateTab(next, true)
  }

  return (
    <aside
      aria-label="Media bin"
      className={cn('flex min-h-0 flex-col bg-card', className)}
      onDragOver={(e) => {
        // Suppress the browser's file-navigation default on every tab; only
        // the Media tab treats the drop as an import.
        e.preventDefault()
        if (libraryTab === 'media') e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(e) => {
        e.preventDefault()
        if (libraryTab !== 'media') return
        if (e.dataTransfer.files.length) void importFiles(e.dataTransfer.files)
      }}
    >
      <div
        role="tablist"
        aria-label="Library tabs"
        className="flex items-center gap-1 overflow-x-auto px-2 pt-2"
        onKeyDown={onTabKeyDown}
      >
        <Button
          ref={mediaTabRef}
          type="button"
          role="tab"
          id="media-bin-tab-media"
          aria-selected={libraryTab === 'media'}
          aria-controls="media-bin-panel-media"
          tabIndex={libraryTab === 'media' ? 0 : -1}
          size="sm"
          variant={libraryTab === 'media' ? 'secondary' : 'ghost'}
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => activateTab('media')}
        >
          Media
        </Button>
        <Button
          ref={projectTabRef}
          type="button"
          role="tab"
          id="media-bin-tab-project"
          aria-selected={libraryTab === 'project'}
          aria-controls="media-bin-panel-project"
          tabIndex={libraryTab === 'project' ? 0 : -1}
          size="sm"
          variant={libraryTab === 'project' ? 'secondary' : 'ghost'}
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => activateTab('project')}
        >
          Project
        </Button>
        <Button
          ref={captionsTabRef}
          type="button"
          role="tab"
          id="media-bin-tab-captions"
          aria-selected={libraryTab === 'captions'}
          aria-controls="media-bin-panel-captions"
          tabIndex={libraryTab === 'captions' ? 0 : -1}
          size="sm"
          variant={libraryTab === 'captions' ? 'secondary' : 'ghost'}
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => activateTab('captions')}
        >
          Captions
        </Button>
        <Button
          ref={mixerTabRef}
          type="button"
          role="tab"
          id="media-bin-tab-mixer"
          aria-selected={libraryTab === 'mixer'}
          aria-controls="media-bin-panel-mixer"
          tabIndex={libraryTab === 'mixer' ? 0 : -1}
          size="sm"
          variant={libraryTab === 'mixer' ? 'secondary' : 'ghost'}
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => activateTab('mixer')}
        >
          Mixer
        </Button>
        <Button
          ref={historyTabRef}
          type="button"
          role="tab"
          id="media-bin-tab-history"
          aria-selected={libraryTab === 'history'}
          aria-controls="media-bin-panel-history"
          tabIndex={libraryTab === 'history' ? 0 : -1}
          size="sm"
          variant={libraryTab === 'history' ? 'secondary' : 'ghost'}
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => activateTab('history')}
        >
          History
        </Button>
        <Button
          ref={markersTabRef}
          type="button"
          role="tab"
          id="media-bin-tab-markers"
          aria-selected={libraryTab === 'markers'}
          aria-controls="media-bin-panel-markers"
          tabIndex={libraryTab === 'markers' ? 0 : -1}
          size="sm"
          variant={libraryTab === 'markers' ? 'secondary' : 'ghost'}
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => activateTab('markers')}
        >
          Markers
        </Button>
      </div>

      <div
        role="tabpanel"
        id="media-bin-panel-media"
        aria-labelledby="media-bin-tab-media"
        hidden={libraryTab !== 'media'}
        className={cn('min-h-0 flex-1 flex-col', libraryTab === 'media' ? 'flex' : 'hidden')}
      >
        <div
          className={cn('flex items-center justify-between gap-2 px-3 py-2', heading && 'border-b')}
        >
          {heading && <h2 className="text-sm font-semibold">Media</h2>}
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1.5"
              aria-label="Project storage"
              title="Project storage"
              data-testid="media-storage"
              onClick={() => setStorageOpen(true)}
            >
              <HardDrive className="size-3.5" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1"
                  aria-label="Record"
                  title="Record"
                  data-testid="media-record"
                >
                  <Mic className="size-3.5" />
                  <ChevronDown className="size-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem
                  data-testid="record-voiceover"
                  onSelect={() => setRecordKind('voiceover')}
                >
                  <Mic className="size-3.5" />
                  Voiceover
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="record-screen"
                  onSelect={() => setRecordKind('screen')}
                >
                  <Monitor className="size-3.5" />
                  Screen
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="record-camera"
                  onSelect={() => setRecordKind('camera')}
                >
                  <Video className="size-3.5" />
                  Camera
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              size="sm"
              variant="secondary"
              className="h-7 gap-1.5"
              onClick={() => fileInputRef.current?.click()}
            >
              {importing > 0 ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Import className="size-3.5" />
              )}
              Import
            </Button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/*,audio/*,image/*"
            className="hidden"
            aria-hidden="true"
            onChange={(e) => {
              if (e.target.files?.length) void importFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </div>

        <div className="shrink-0 border-b px-3 py-2" data-testid="media-toolbar">
          <Input
            aria-label="Search media"
            data-testid="media-search"
            value={query.search}
            placeholder="Search media"
            className="h-7 text-xs"
            onChange={(event) => updateQuery({ search: event.target.value })}
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <select
              aria-label="Media kind"
              data-testid="media-kind-filter"
              value={query.kind}
              onChange={(event) => updateQuery({ kind: event.target.value as MediaQuery['kind'] })}
              className="h-7 rounded-md border border-input bg-background px-1 text-xs text-foreground"
            >
              <option value="all">All kinds</option>
              <option value="video">Video</option>
              <option value="audio">Audio</option>
              <option value="image">Images</option>
            </select>
            <select
              aria-label="Media usage"
              data-testid="media-usage-filter"
              value={query.usage}
              onChange={(event) =>
                updateQuery({ usage: event.target.value as MediaQuery['usage'] })
              }
              className="h-7 rounded-md border border-input bg-background px-1 text-xs text-foreground"
            >
              <option value="all">All usage</option>
              <option value="used">Used</option>
              <option value="unused">Unused</option>
            </select>
            <select
              aria-label="Media duration"
              data-testid="media-duration-filter"
              value={query.duration}
              onChange={(event) =>
                updateQuery({ duration: event.target.value as MediaQuery['duration'] })
              }
              className="h-7 rounded-md border border-input bg-background px-1 text-xs text-foreground"
            >
              <option value="all">All durations</option>
              <option value="short">Short</option>
              <option value="medium">Medium</option>
              <option value="long">Long</option>
            </select>
            <select
              aria-label="Sort media"
              data-testid="media-sort"
              value={query.sort}
              onChange={(event) => updateQuery({ sort: event.target.value as MediaQuery['sort'] })}
              className="h-7 rounded-md border border-input bg-background px-1 text-xs text-foreground"
            >
              <option value="dateAdded">Date added</option>
              <option value="name">Name</option>
              <option value="duration">Duration</option>
            </select>
            <Button
              type="button"
              size="sm"
              variant={query.favoritesOnly ? 'secondary' : 'ghost'}
              className="h-7 gap-1 px-2 text-xs"
              aria-pressed={query.favoritesOnly}
              data-testid="media-favorites"
              onClick={() => updateQuery({ favoritesOnly: !query.favoritesOnly })}
            >
              <Star
                className={cn('size-3.5', query.favoritesOnly && 'fill-current text-amber-400')}
              />
              Favorites
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-xs"
              data-testid="media-new-folder"
              aria-haspopup="dialog"
              onClick={() => setFoldersOpen(true)}
            >
              <FolderPlus className="size-3.5" />
              New folder
            </Button>
          </div>
          <div
            className="mt-1.5 flex gap-1 overflow-x-auto pb-0.5"
            role="group"
            aria-label="Media folders"
          >
            <Button
              type="button"
              size="sm"
              variant={query.folderId === undefined ? 'secondary' : 'ghost'}
              className="h-6 shrink-0 px-2 text-[10px]"
              aria-pressed={query.folderId === undefined}
              data-testid="media-folder-all"
              onClick={() => updateQuery({ folderId: undefined })}
            >
              All
            </Button>
            <Button
              type="button"
              size="sm"
              variant={query.folderId === null ? 'secondary' : 'ghost'}
              className="h-6 shrink-0 px-2 text-[10px]"
              aria-pressed={query.folderId === null}
              data-testid="media-folder-unfiled"
              onClick={() => updateQuery({ folderId: null })}
            >
              Unfiled
            </Button>
            {(folders ?? []).map((folder) => (
              <Button
                key={folder.id}
                type="button"
                size="sm"
                variant={query.folderId === folder.id ? 'secondary' : 'ghost'}
                className="h-6 shrink-0 px-2 text-[10px]"
                aria-pressed={query.folderId === folder.id}
                data-testid={`media-folder-chip-${folder.id}`}
                onClick={() => updateQuery({ folderId: folder.id })}
              >
                {folder.name}
              </Button>
            ))}
          </div>
        </div>

        <StorageDialog open={storageOpen} onOpenChange={setStorageOpen} />
        <MediaFoldersDialog open={foldersOpen} onOpenChange={setFoldersOpen} />
        <RecordingDialog
          open={recordKind !== null}
          kind={recordKind}
          onOpenChange={(next) => {
            if (!next) setRecordKind(null)
          }}
        />

        <div className="editor-scroll mt-2 min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 pb-3">
          {media.length === 0 && (
            <div className="mt-6 rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
              <p className="font-medium">No media yet</p>
              <p className="mt-1 leading-relaxed">
                Import video, audio, or image files, then drag assets onto the timeline.
              </p>
            </div>
          )}
          {media.length > 0 && visibleMedia.length === 0 && (
            <div
              data-testid="media-no-matches"
              className="mt-6 rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground"
            >
              <p className="font-medium">No media matches these filters</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-2"
                data-testid="media-clear-filters"
                onClick={() => setQuery(defaultMediaQuery())}
              >
                Clear filters
              </Button>
            </div>
          )}
          {visibleMedia.map((asset) => (
            <MediaItem
              key={asset.id}
              asset={asset}
              selected={asset.id === sourceAssetId}
              folderName={folderForAsset(doc, asset)?.name}
              folders={folders ?? []}
              onSelect={() => setSourceAsset(asset.id)}
              onQuickAdd={() => quickAdd(asset)}
              onRemove={() => removeAsset(asset)}
              onRelink={(file) => void relink(asset, file)}
              onToggleFavorite={() => toggleFavorite(asset)}
              onSetFolder={(folderId) => setFolder(asset, folderId)}
            />
          ))}
        </div>
      </div>

      <div
        role="tabpanel"
        id="media-bin-panel-project"
        aria-labelledby="media-bin-tab-project"
        hidden={libraryTab !== 'project'}
        className={cn('min-h-0 flex-1 flex-col', libraryTab === 'project' ? 'flex' : 'hidden')}
      >
        <div className="editor-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3 pt-2">
          <SequenceBrowser />
          <ProjectItemsPanel />
        </div>
      </div>

      <div
        role="tabpanel"
        id="media-bin-panel-captions"
        aria-labelledby="media-bin-tab-captions"
        hidden={libraryTab !== 'captions'}
        className={cn('min-h-0 flex-1 flex-col', libraryTab === 'captions' ? 'flex' : 'hidden')}
      >
        <div id="panel-captions" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <CaptionsPanel />
        </div>
      </div>

      <div
        role="tabpanel"
        id="media-bin-panel-mixer"
        aria-labelledby="media-bin-tab-mixer"
        hidden={libraryTab !== 'mixer'}
        className={cn('min-h-0 flex-1 flex-col', libraryTab === 'mixer' ? 'flex' : 'hidden')}
      >
        {libraryTab === 'mixer' ? <MixerPanel /> : null}
      </div>

      <div
        role="tabpanel"
        id="media-bin-panel-history"
        aria-labelledby="media-bin-tab-history"
        hidden={libraryTab !== 'history'}
        className={cn('min-h-0 flex-1 flex-col', libraryTab === 'history' ? 'flex' : 'hidden')}
      >
        {libraryTab === 'history' ? <HistoryPanel /> : null}
      </div>

      <div
        role="tabpanel"
        id="media-bin-panel-markers"
        aria-labelledby="media-bin-tab-markers"
        hidden={libraryTab !== 'markers'}
        className={cn('min-h-0 flex-1 flex-col', libraryTab === 'markers' ? 'flex' : 'hidden')}
      >
        <MarkerListPanel active={libraryTab === 'markers'} />
      </div>
    </aside>
  )
}

function MediaItem({
  asset,
  selected,
  folderName,
  folders,
  onSelect,
  onQuickAdd,
  onRemove,
  onRelink,
  onToggleFavorite,
  onSetFolder,
}: {
  asset: MediaAsset
  /** True when this asset is the Source monitor's selection. */
  selected: boolean
  folderName?: string
  folders: MediaFolder[]
  onSelect: () => void
  onQuickAdd: () => void
  onRemove: () => void
  onRelink: (file: File) => void
  onToggleFavorite: () => void
  onSetFolder: (folderId: string | null) => void
}) {
  const KindIcon =
    asset.kind === 'video' ? FileVideo : asset.kind === 'audio' ? FileAudio : FileImage
  const relinkInputRef = useRef<HTMLInputElement>(null)
  const proxy = useEditorStore((s) => s.proxyByAssetId[asset.id])
  // A proxy can only be built from a live source file: an offline (restored)
  // heavy asset qualifies by size but has nothing to transcode.
  const canProxy = shouldProxy(asset) && !!asset.file
  // Bytes the browser could not store exist only in this session. Offer a copy
  // before a reload drops them, since a recording has no on-disk original.
  const sourceFile = asset.file
  const canDownload = !!sourceFile && !asset.contentHash

  return (
    <div
      className={cn(
        'group flex cursor-grab items-center gap-2 rounded-md border bg-background/60 p-2 transition-colors hover:bg-accent/60 active:cursor-grabbing',
        asset.missing && 'border-amber-500/40 bg-amber-500/5',
        // Selection ring mirrors the timeline's rose selection ring.
        selected && 'border-rose-400/70 bg-rose-500/10 ring-1 ring-rose-400/60',
      )}
      data-testid={`media-item-${asset.id}`}
      data-selected={selected}
      aria-pressed={selected}
      onClick={onSelect}
      draggable={!asset.missing}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-media-id', asset.id)
        // The kind rides as a dedicated TYPE (not a value): dragover may read
        // the type list but never the values, and the timeline's drop
        // indicator needs the kind to preview the track it would create.
        e.dataTransfer.setData(`application/x-media-kind-${asset.kind}`, '1')
        e.dataTransfer.effectAllowed = 'copy'
      }}
    >
      <div className="flex h-10 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
        {asset.thumbnail ? (
          <img src={asset.thumbnail} alt="" className="size-full object-cover" />
        ) : (
          <KindIcon className="size-5 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1">
          <p className="truncate text-xs font-medium" title={asset.name}>
            {asset.name}
          </p>
          <button
            type="button"
            aria-label={asset.favorite ? `Unfavorite ${asset.name}` : `Favorite ${asset.name}`}
            title={asset.favorite ? `Unfavorite ${asset.name}` : `Favorite ${asset.name}`}
            aria-pressed={asset.favorite === true}
            draggable={false}
            onClick={(event) => {
              event.stopPropagation()
              onToggleFavorite()
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onDragStart={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            className={cn(
              'shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground',
              asset.favorite && 'text-amber-400',
            )}
          >
            <Star className={cn('size-3', asset.favorite && 'fill-current')} />
          </button>
        </div>
        <div className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
          <span className="uppercase">{asset.kind}</span>
          <span aria-hidden>·</span>
          {asset.missing ? (
            <span className="text-amber-500">offline</span>
          ) : (
            <span>
              {asset.kind === 'image'
                ? `${asset.width}×${asset.height}`
                : `${asset.duration.toFixed(1)}s`}
            </span>
          )}
          {folderName && (
            <>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate">{folderName}</span>
            </>
          )}
          {proxy?.status === 'ready' && <span className="text-emerald-500">proxy</span>}
          {proxy?.status === 'building' && <span>proxy…</span>}
          {proxy?.status === 'failed' && <span className="text-destructive">proxy failed</span>}
        </div>
      </div>
      <div className="flex shrink-0 flex-col gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Folder for ${asset.name}`}
              title={`Folder for ${asset.name}`}
              aria-haspopup="menu"
              draggable={false}
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
              onDragStart={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Folder className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onSelect={() => onSetFolder(null)}>
              Unfiled
              {!asset.folderId && (
                <span className="ml-auto text-[10px] text-muted-foreground">Current</span>
              )}
            </DropdownMenuItem>
            {folders.map((folder) => (
              <DropdownMenuItem key={folder.id} onSelect={() => onSetFolder(folder.id)}>
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                {asset.folderId === folder.id && (
                  <span className="ml-auto text-[10px] text-muted-foreground">Current</span>
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {asset.missing ? (
          <IconMiniButton label="Relink media file" onClick={() => relinkInputRef.current?.click()}>
            <Link2 className="size-3.5" />
          </IconMiniButton>
        ) : (
          <IconMiniButton label="Add to timeline" onClick={onQuickAdd}>
            <Plus className="size-3.5" />
          </IconMiniButton>
        )}
        <IconMiniButton label="Remove from bin" onClick={onRemove}>
          <Trash2 className="size-3.5" />
        </IconMiniButton>
        {canDownload && sourceFile && (
          <IconMiniButton
            label="Download a copy"
            onClick={() => downloadBlob(sourceFile, asset.name)}
          >
            <Download className="size-3.5" />
          </IconMiniButton>
        )}
        {canProxy && proxy?.status !== 'building' && proxy?.status !== 'ready' && (
          <IconMiniButton label="Build proxy" onClick={() => void buildProxy(asset)}>
            <Gauge className="size-3.5" />
          </IconMiniButton>
        )}
      </div>
      <input
        ref={relinkInputRef}
        type="file"
        accept={asset.kind === 'video' ? 'video/*' : asset.kind === 'audio' ? 'audio/*' : 'image/*'}
        className="hidden"
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) onRelink(file)
          e.target.value = ''
        }}
      />
    </div>
  )
}

function IconMiniButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      draggable={false}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onDragStart={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      {children}
    </button>
  )
}
