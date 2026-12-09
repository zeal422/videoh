'use client'

import * as React from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'
import { EditorCommandError, planReplaceClip, replaceClipGroupFor } from '@/lib/editor/commands'
import { findMedia } from '@/lib/editor/factories'
import { useEditorStore } from '@/lib/editor/store'
import { clipGroupTracks, findLockedTrack, trackLockMessage } from '@/lib/editor/tracks'
import type { MediaAsset } from '@/lib/editor/types'

/**
 * Replace Clip (0.37.0): swap one clip's source, or a whole linked group's
 * source, while preserving every other property. The dialog resolves the
 * complete link group from the clicked clip (or the primary selection for the
 * top-level Clip menu), so replacing one half of an A/V pair never leaves the
 * other pointing at the old source. The command re-validates the group, roles,
 * locks, source bounds, and transitions.
 */
export function ReplaceClipDialog({
  open,
  clipId,
  onOpenChange,
}: {
  open: boolean
  /** Clicked clip from the context menu; the primary selection when absent. */
  clipId?: string | null
  onOpenChange: (open: boolean) => void
}) {
  const doc = useEditorStore((s) => s.doc)
  const selections = useEditorStore((s) => s.selections)
  const primary = clipId ?? selections[0]
  const group = React.useMemo(
    () => (primary ? replaceClipGroupFor(doc, primary) : null),
    [doc, primary],
  )
  const groupIds = React.useMemo(() => group?.map((clip) => clip.id) ?? [], [group])
  const lockedTrack = React.useMemo(
    () => (group ? findLockedTrack(clipGroupTracks(doc, groupIds)) : undefined),
    [doc, group, groupIds],
  )
  const groupSources = group
    ? [...new Set(group.map((clip) => clip.mediaId).filter((id): id is string => !!id))]
    : []
  const multipleSources = groupSources.length > 1
  const current = groupSources.length === 1 ? findMedia(doc, groupSources[0]) : undefined
  const assets = React.useMemo(() => {
    if (!open || !group) return []
    return doc.media.filter((asset) => planReplaceClip(doc, groupIds, asset.id).ok)
  }, [doc, group, groupIds, open])
  const [override, setOverride] = React.useState<string | null>(null)
  // The parent can close the dialog by flipping `open` directly (menu close,
  // navigation), bypassing onOpenChange. Reset here so a reopen never starts
  // with the previous visit's source selection.
  React.useEffect(() => {
    if (!open) queueMicrotask(() => setOverride(null))
  }, [open])
  const preferred = multipleSources
    ? undefined
    : current && assets.some((asset) => asset.id === current.id)
      ? current.id
      : assets[0]?.id
  const mediaId = override && assets.some((asset) => asset.id === override) ? override : preferred
  const chosen = mediaId ? assets.find((asset) => asset.id === mediaId) : undefined
  const plan = chosen ? planReplaceClip(doc, groupIds, chosen.id) : null

  const apply = () => {
    if (!plan?.ok || !chosen) return
    const store = useEditorStore.getState()
    try {
      const applied = store.apply({
        type: 'replaceClipSource',
        clipIds: groupIds,
        mediaId: chosen.id,
      })
      if (!applied) return
      toast({ title: 'Clip source replaced' })
      onOpenChange(false)
    } catch (error) {
      if (error instanceof EditorCommandError) {
        toast({
          title: 'Could not replace the clip',
          description: error.message,
          variant: 'destructive',
        })
      } else {
        throw error
      }
    }
  }

  const reason = !group
    ? 'Select a media clip or a linked group to replace.'
    : lockedTrack
      ? trackLockMessage(lockedTrack)
      : assets.length === 0
        ? 'No source in this project can supply every role of this clip.'
        : !chosen
          ? 'Choose a source clip.'
          : plan && !plan.ok
            ? plan.reason
            : null

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setOverride(null)
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Replace Clip</DialogTitle>
          <DialogDescription>
            {group
              ? `Replacing ${group.length === 1 ? 'this clip' : `this ${group.length}-clip linked group`}. Effects, keyframes, markers, transforms, opacity, and blend are preserved; only the source and trim window change.`
              : 'Select a media clip first.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="text-muted-foreground text-xs">
            Current source:{' '}
            <span className="text-foreground">
              {multipleSources ? 'Multiple sources' : (current?.name ?? 'None')}
            </span>
          </div>
          <ul
            className="editor-scroll max-h-64 space-y-1 overflow-y-auto"
            data-testid="replace-clip-assets"
          >
            {assets.map((asset) => (
              <li key={asset.id}>
                <AssetRow
                  asset={asset}
                  selected={asset.id === mediaId}
                  onSelect={() => setOverride(asset.id)}
                />
              </li>
            ))}
          </ul>
          {reason ? (
            <p className="text-destructive text-xs" data-testid="replace-clip-reason">
              {reason}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!plan?.ok || !chosen || lockedTrack !== undefined} onClick={apply}>
            Replace
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AssetRow({
  asset,
  selected,
  onSelect,
}: {
  asset: MediaAsset
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-testid={`replace-clip-asset-${asset.id}`}
      className={`flex w-full items-center justify-between gap-2 rounded border px-2 py-1 text-left text-xs ${
        selected ? 'border-primary bg-primary/10' : 'border-border'
      }`}
      onClick={onSelect}
    >
      <span className="truncate">{asset.name}</span>
      <span className="text-muted-foreground shrink-0 uppercase">{asset.kind}</span>
    </button>
  )
}
