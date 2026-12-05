'use client'

import { useMemo, useState } from 'react'
import { Copy, FolderTree, Pencil, Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { toast } from '@/hooks/use-toast'
import { commandsToCreateCompoundClip } from '@/lib/editor/actions'
import { EditorCommandError } from '@/lib/editor/commands'
import { MIN_CLIP_DURATION, SEQUENCE_NAME_MAX } from '@/lib/editor/constants'
import { activeSequenceId, findClip, findSequence, sequenceTracks } from '@/lib/editor/factories'
import {
  planSequenceDuplicate,
  sequenceBrowserRows,
  type SequenceBrowserRow,
} from '@/lib/editor/sequence-browser'
import { useEditorStore } from '@/lib/editor/store'
import { formatTime } from '@/lib/editor/time'

export function SequenceBrowser() {
  const doc = useEditorStore((state) => state.doc)
  const selections = useEditorStore((state) => state.selections)
  const activeSequencePath = useEditorStore((state) => state.activeSequencePath)
  const playhead = useEditorStore((state) => state.playhead)
  const apply = useEditorStore((state) => state.apply)
  const setActiveSequencePath = useEditorStore((state) => state.setActiveSequencePath)
  const rows = useMemo(() => sequenceBrowserRows(doc), [doc])
  const activeId = activeSequenceId(activeSequencePath)
  const ownerTracks = activeId ? (findSequence(doc, activeId)?.tracks ?? []) : doc.project.tracks
  const ownerHasVideo = ownerTracks.some((track) => track.kind === 'video')
  const [renameId, setRenameId] = useState<string | null>(null)
  const [renameName, setRenameName] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  // Keep the ids in state and derive the rows from the live doc, so a project
  // edit cannot leave an open dialog describing a stale path.
  const renameRow = renameId ? (rows.find((row) => row.id === renameId) ?? null) : null
  const deleteRow = deleteId ? (rows.find((row) => row.id === deleteId) ?? null) : null

  const selected = selections
    .map((id) => findClip(doc, id))
    .filter((found): found is NonNullable<typeof found> => found !== undefined)
  let newReason: string | null = null
  if (selected.length === 0) {
    newReason = 'Select at least one clip to create a sequence.'
  } else {
    const owner = selected[0].sequenceId
    if (selected.some((found) => found.sequenceId !== owner)) {
      newReason = 'The selection spans more than one sequence.'
    } else if (!sequenceTracks(doc, owner).some((track) => track.kind === 'video')) {
      newReason = 'The owning sequence has no video lane.'
    } else {
      const minStart = Math.min(...selected.map((found) => found.clip.start))
      const maxEnd = Math.max(...selected.map((found) => found.clip.start + found.clip.duration))
      if (!(maxEnd - minStart >= MIN_CLIP_DURATION)) {
        newReason = 'The selection is too short.'
      }
    }
  }

  const createFromSelection = () => {
    const commands = commandsToCreateCompoundClip(doc, selections)
    if (!commands) {
      toast({ title: 'Could not create sequence', description: newReason ?? 'Invalid selection.' })
      return
    }
    try {
      apply(commands)
    } catch (thrown) {
      if (thrown instanceof EditorCommandError) {
        toast({ title: 'Could not create sequence', description: thrown.message })
      } else {
        throw thrown
      }
    }
  }

  const duplicate = (row: SequenceBrowserRow) => {
    const plan = planSequenceDuplicate(doc, row.id, activeId, playhead)
    if ('error' in plan) {
      toast({ title: 'Could not duplicate sequence', description: plan.error })
      return
    }
    try {
      if (!apply(plan.commands)) return
      setActiveSequencePath([...activeSequencePath, plan.sequence.id])
    } catch (thrown) {
      if (thrown instanceof EditorCommandError) {
        toast({ title: 'Could not duplicate sequence', description: thrown.message })
      } else {
        throw thrown
      }
    }
  }

  const openRename = (row: SequenceBrowserRow) => {
    setRenameId(row.id)
    setRenameName(row.name)
    setRenameError(null)
  }

  const commitRename = () => {
    if (!renameRow) return
    try {
      if (
        apply({
          type: 'renameSequence',
          sequenceId: renameRow.id,
          name: renameName,
        })
      ) {
        setRenameId(null)
      }
    } catch (thrown) {
      setRenameError(thrown instanceof Error ? thrown.message : String(thrown))
    }
  }

  const confirmDelete = () => {
    if (!deleteRow) return
    try {
      if (apply({ type: 'removeSequence', sequenceId: deleteRow.id })) setDeleteId(null)
    } catch (thrown) {
      toast({
        title: 'Could not delete sequence',
        description: thrown instanceof Error ? thrown.message : String(thrown),
        variant: 'destructive',
      })
    }
  }

  return (
    <section className="space-y-2" aria-label="Sequences" data-testid="sequence-browser">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold">
          <FolderTree className="size-3.5" aria-hidden="true" />
          Sequences
        </h3>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-7 gap-1 px-2 text-xs"
          data-testid="sequence-new"
          disabled={newReason !== null}
          title={newReason ?? 'Create a compound sequence from the selection'}
          onClick={createFromSelection}
        >
          <Plus className="size-3.5" />
          New from selection
        </Button>
      </div>
      {newReason && <p className="text-[10px] text-muted-foreground">{newReason}</p>}

      {rows.length === 0 ? (
        <p
          data-testid="sequence-browser-empty"
          className="rounded-lg border border-dashed p-3 text-center text-xs text-muted-foreground"
        >
          No sequences yet. Select clips and create one from the selection.
        </p>
      ) : (
        <ul className="space-y-1.5" aria-label="Sequence list">
          {rows.map((row) => {
            const current =
              activeSequencePath.length === row.pathIds.length &&
              activeSequencePath.every((id, index) => id === row.pathIds[index])
            const duplicateReason = !row.reachable
              ? 'Unused sequences cannot be duplicated.'
              : !ownerHasVideo
                ? 'The open sequence has no video lane.'
                : null
            const deleteReason =
              row.containerCount > 0
                ? `Referenced by ${row.containerCount} container${row.containerCount === 1 ? '' : 's'}.`
                : null
            return (
              <li
                key={row.id}
                data-testid={`sequence-row-${row.id}`}
                className="rounded-md border bg-background/60 p-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium" title={row.name}>
                      {row.name}
                    </span>
                    {current && (
                      <span className="rounded bg-rose-500/15 px-1 py-0.5 text-[10px] text-rose-500">
                        Current
                      </span>
                    )}
                    {!row.reachable && (
                      <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                        Unused
                      </span>
                    )}
                  </div>
                  <p
                    className="mt-0.5 truncate text-[10px] text-muted-foreground"
                    title={row.pathLabel}
                  >
                    {row.pathLabel}
                  </p>
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    {row.trackCount} track{row.trackCount === 1 ? '' : 's'} ·{' '}
                    {formatTime(row.duration)} · {row.containerCount} container
                    {row.containerCount === 1 ? '' : 's'}
                  </p>
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[10px]"
                    aria-label={`Open ${row.pathLabel}`}
                    disabled={!row.reachable || current}
                    onClick={() => setActiveSequencePath(row.pathIds)}
                  >
                    Open
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-[10px]"
                    aria-label={`Rename ${row.pathLabel}`}
                    disabled={!row.reachable}
                    title={row.reachable ? undefined : 'Unused sequences cannot be renamed.'}
                    onClick={() => openRename(row)}
                  >
                    <Pencil className="size-3" />
                    Rename
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-[10px]"
                    aria-label={`Duplicate ${row.pathLabel}`}
                    disabled={duplicateReason !== null}
                    title={duplicateReason ?? undefined}
                    onClick={() => duplicate(row)}
                  >
                    <Copy className="size-3" />
                    Duplicate
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-[10px]"
                    aria-label={`Delete ${row.pathLabel}`}
                    disabled={deleteReason !== null}
                    title={deleteReason ?? undefined}
                    onClick={() => setDeleteId(row.id)}
                  >
                    <Trash2 className="size-3" />
                    Delete
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <Dialog
        open={renameRow !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRenameId(null)
          }
        }}
      >
        <DialogContent data-testid="sequence-rename-dialog">
          <DialogHeader>
            <DialogTitle>Rename sequence</DialogTitle>
            <DialogDescription>{renameRow ? renameRow.pathLabel : ''}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="sequence-rename-name">Sequence name</Label>
            <Input
              id="sequence-rename-name"
              value={renameName}
              maxLength={SEQUENCE_NAME_MAX}
              aria-invalid={renameError !== null}
              aria-describedby={renameError ? 'sequence-rename-error' : undefined}
              onChange={(event) => setRenameName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitRename()
                }
              }}
            />
            {renameError && (
              <p id="sequence-rename-error" role="alert" className="text-xs text-destructive">
                {renameError}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRenameId(null)}>
              Cancel
            </Button>
            <Button type="button" onClick={commitRename}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteRow !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteId(null)
        }}
      >
        <DialogContent data-testid="sequence-delete-dialog">
          <DialogHeader>
            <DialogTitle>Delete sequence?</DialogTitle>
            <DialogDescription>
              Delete {deleteRow ? `"${deleteRow.pathLabel}"` : 'this sequence'}? This removes the
              sequence and its clips. Root-unreachable sequences will also be pruned.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteId(null)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" onClick={confirmDelete}>
              Delete sequence
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
