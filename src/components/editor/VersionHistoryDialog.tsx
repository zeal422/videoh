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
import {
  clearSnapshots,
  deleteSnapshot,
  listSnapshots,
  readSnapshot,
  recordSnapshot,
  type SnapshotListRecord,
  type SnapshotRecord,
} from '@/lib/editor/autosave-history-store'
import {
  bumpProjectGeneration,
  currentProjectToken,
  isCurrentProjectLoad,
  openProjectFile,
} from '@/lib/editor/project-io'
import { projectFileName, parseSerializedDoc } from '@/lib/editor/serialization'
import { stableDocForRender, useEditorStore } from '@/lib/editor/store'

function snapshotLabel(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `Snapshot ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(
    now.getHours(),
  )}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
}

function snapshotDescription(record: SnapshotListRecord): string {
  const date = new Date(record.savedAt)
  const size = `${Math.max(1, Math.round(record.bytes / 1024))} KB`
  return `${date.toLocaleString()} · ${record.reason} · ${size}`
}

/**
 * File > Version History (0.37.0): automatic snapshots plus Snapshot now.
 * Restore goes through the one open path, so validation, media rehydration,
 * claims, fonts, the project lock, and the shared dirty confirmation all run.
 * The dialog never calls replaceDoc directly.
 */
export function VersionHistoryDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const projectId = useEditorStore((s) => s.doc.project.id)
  const documentId = useEditorStore((s) => s.doc.project.documentId ?? s.doc.project.id)
  const [snapshots, setSnapshots] = React.useState<{
    projectId: string
    documentId: string
    rows: SnapshotListRecord[]
  }>({ projectId: '', documentId: '', rows: [] })
  const [busy, setBusy] = React.useState<
    Array<{ token: number; projectId: string; documentId: string }>
  >([])
  const [confirmClear, setConfirmClear] = React.useState<{
    projectId: string
    documentId: string
  } | null>(null)
  const requestRef = React.useRef(0)
  const operationRef = React.useRef(0)
  const beginBusy = React.useCallback(() => {
    const token = ++operationRef.current
    const live = useEditorStore.getState().doc.project
    setBusy((current) => [
      ...current,
      { token, projectId: live.id, documentId: live.documentId ?? live.id },
    ])
    return token
  }, [])
  const endBusy = React.useCallback((token: number) => {
    setBusy((current) => current.filter((entry) => entry.token !== token))
  }, [])
  const busyHere = busy.some(
    (entry) => entry.projectId === projectId && entry.documentId === documentId,
  )

  const refresh = React.useCallback(async () => {
    // A stale completion or a stale caller must not take the request slot away
    // from the document the user is looking at now.
    const live = useEditorStore.getState().doc.project
    const liveDocumentId = live.documentId ?? live.id
    if (live.id !== projectId || liveDocumentId !== documentId) return
    const request = ++requestRef.current
    const target = projectId
    // A project or document install, or a newer read, owns the dialog now.
    const stillCurrent = () => {
      const current = useEditorStore.getState().doc.project
      const currentDocumentId = current.documentId ?? current.id
      return (
        request === requestRef.current && current.id === target && currentDocumentId === documentId
      )
    }
    try {
      const rows = await listSnapshots(target, documentId)
      if (stillCurrent()) {
        setSnapshots({ projectId: target, documentId, rows })
      }
    } catch (error) {
      // A failure from a superseded document must not toast into the active one.
      if (stillCurrent()) {
        toast({
          title: 'Could not read version history',
          description: error instanceof Error ? error.message : String(error),
          variant: 'destructive',
        })
      }
    }
  }, [projectId, documentId])
  const rows =
    snapshots.projectId === projectId && snapshots.documentId === documentId ? snapshots.rows : []

  React.useEffect(() => {
    if (!open) {
      queueMicrotask(() => setConfirmClear(null))
      return
    }
    // The async load sets state after its await; the lint rule is conservative.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh()
  }, [open, refresh])

  // A confirmation belongs to the document that showed it. An install or a
  // same-id replacement must not let it clear the new document's history.
  React.useEffect(() => {
    queueMicrotask(() => setConfirmClear(null))
  }, [projectId, documentId])

  const takeSnapshot = async () => {
    const operation = beginBusy()
    const state = useEditorStore.getState()
    const revision = state.docRevision
    try {
      const id = await recordSnapshot({
        // A live drag's transient frame is not committed state. Capture the
        // pre-gesture base, matching the explicit save and bundle paths.
        doc: stableDocForRender(state.doc),
        projectEpoch: state.projectEpoch,
        name: snapshotLabel(),
        reason: 'snapshot',
      })
      if (id) {
        // A manual snapshot is an explicit save point: clear dirty only when
        // no edit landed while the record was written.
        state.markSaved(revision)
        toast({ title: 'Snapshot saved' })
      } else {
        toast({
          title: 'Snapshot was not saved',
          description: 'This project is too large for the version history budget.',
          variant: 'destructive',
        })
      }
      await refresh()
    } catch (error) {
      toast({
        title: 'Could not save the snapshot',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    } finally {
      endBusy(operation)
    }
  }

  const restore = async (record: SnapshotListRecord) => {
    // Capture the active identity before the read. The project can be
    // replaced while the IndexedDB read is pending; a stale Restore must not
    // install this dialog's snapshot under the replacement project.
    const live = useEditorStore.getState()
    const startProjectId = live.doc.project.id
    const startDocumentId = live.doc.project.documentId ?? startProjectId
    const before = currentProjectToken()
    // Match ordinary rows exactly. A project-id legacy row may belong to the
    // derived document id the open path installed; its payload proves that
    // after the read, the same rule listing uses.
    const listedDocumentId = record.documentId ?? record.projectId
    const legacyRow = listedDocumentId === record.projectId
    const derivedLegacyMatch = legacyRow && startDocumentId.startsWith('doc_legacy_')
    if (record.projectId !== startProjectId) return
    if (listedDocumentId !== startDocumentId && !derivedLegacyMatch) return
    const operation = beginBusy()
    try {
      // A restore is a project load request too. Reserve the generation before
      // the read so a newer New Project or Open started while it is pending
      // wins, instead of being invalidated when this older restore opens.
      const restoreLoad = bumpProjectGeneration()
      const identityChanged = () => {
        const current = useEditorStore.getState()
        const currentDocumentId = current.doc.project.documentId ?? current.doc.project.id
        return (
          current.doc.project.id !== startProjectId ||
          currentDocumentId !== startDocumentId ||
          current.projectEpoch !== before.epoch ||
          !isCurrentProjectLoad(restoreLoad)
        )
      }
      let stored: SnapshotRecord | null
      try {
        stored = await readSnapshot(record.id)
      } catch (error) {
        // A read failure belongs to the project that started the restore.
        if (identityChanged()) return
        throw error
      }
      if (identityChanged()) return
      if (!stored) throw new Error('This saved version can no longer be read')
      if (stored.projectId !== record.projectId) {
        throw new Error('This saved version belongs to another project')
      }
      const storedDocumentId = stored.documentId ?? stored.projectId
      if (storedDocumentId !== listedDocumentId) {
        throw new Error('This saved version belongs to another project')
      }
      if (derivedLegacyMatch && listedDocumentId !== startDocumentId) {
        let payloadDocumentId: string | undefined
        try {
          payloadDocumentId = parseSerializedDoc(stored.json).doc.project.documentId
        } catch {
          throw new Error('This saved version can no longer be read')
        }
        if (payloadDocumentId !== startDocumentId) {
          throw new Error('This saved version belongs to another project')
        }
      }
      const file = new File([stored.json], projectFileName(stored.name), {
        type: 'application/json',
      })
      await openProjectFile(file)
      const after = currentProjectToken()
      // A canceled dirty confirmation leaves the token unchanged; a real
      // restore (or another install) changes it. Only close on a real change.
      if (after.projectId !== before.projectId || after.epoch !== before.epoch) {
        onOpenChange(false)
      }
    } catch (error) {
      toast({
        title: 'Restore failed',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    } finally {
      endBusy(operation)
    }
  }

  const remove = async (record: SnapshotListRecord) => {
    try {
      await deleteSnapshot(record.id)
      await refresh()
    } catch (error) {
      toast({
        title: 'Could not delete the snapshot',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  const clear = async () => {
    const target = confirmClear
    setConfirmClear(null)
    // Re-read the live identity: the install may have landed since the click
    // that armed the confirmation. Only the document the user confirmed may
    // be cleared.
    const live = useEditorStore.getState().doc.project
    const liveDocumentId = live.documentId ?? live.id
    if (!target || target.projectId !== live.id || target.documentId !== liveDocumentId) {
      return
    }
    try {
      await clearSnapshots(target.projectId, target.documentId)
      await refresh()
    } catch (error) {
      toast({
        title: 'Could not clear the version history',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[80vh] overflow-y-auto sm:max-w-lg"
        data-testid="version-history-dialog"
      >
        <DialogHeader>
          <DialogTitle>Version History</DialogTitle>
          <DialogDescription>
            Automatic checkpoints every five minutes while the project changes, plus every save,
            install, and manual snapshot. Restoring opens the snapshot as a project and records it
            in Recent Projects.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between">
          <Button
            size="sm"
            variant="secondary"
            disabled={busyHere}
            data-testid="version-snapshot-now"
            onClick={() => void takeSnapshot()}
          >
            Snapshot now
          </Button>
          {confirmClear ? (
            <span className="flex items-center gap-1">
              <span className="text-destructive text-[10px]" role="alert">
                Delete every saved version for this project?
              </span>
              <Button
                size="sm"
                variant="destructive"
                data-testid="version-clear-confirm"
                disabled={busyHere}
                onClick={() => void clear()}
              >
                Clear all
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmClear(null)}>
                Cancel
              </Button>
            </span>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={busyHere || rows.length === 0}
              onClick={() => setConfirmClear({ projectId, documentId })}
            >
              Clear all
            </Button>
          )}
        </div>
        {rows.length === 0 ? (
          <p className="text-muted-foreground py-4 text-xs" data-testid="version-history-empty">
            No snapshots for this project yet.
          </p>
        ) : (
          <ul className="space-y-1" data-testid="version-history-list">
            {rows.map((record) => (
              <li
                key={record.id}
                className="flex items-center gap-2 rounded border border-border px-2 py-1"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs">{record.name}</span>
                  <span className="text-muted-foreground block text-[10px]">
                    {snapshotDescription(record)}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[10px]"
                  disabled={busyHere}
                  data-testid={`version-restore-${record.id}`}
                  onClick={() => void restore(record)}
                >
                  Restore
                </Button>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-destructive text-[10px] underline"
                  aria-label={`Delete snapshot ${record.name}`}
                  onClick={() => void remove(record)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
