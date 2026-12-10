'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { HardDrive, Loader2, ShieldCheck, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { toast } from '@/hooks/use-toast'

import { collectReferencedHashes } from '@/lib/editor/media-cleanup-plan'
import {
  clearUnreadableSnapshots,
  listSnapshotMediaHashes,
} from '@/lib/editor/autosave-history-store'
import {
  deleteUnreadableRecentProject,
  listRecentProjectMediaHashes,
  recentProjectReferenceStatus,
} from '@/lib/editor/recent-projects-store'
import {
  clearAllProjectMedia,
  cleanUnusedMedia,
  listUnusedMedia,
  type MediaCleanRefusal,
} from '@/lib/editor/media/persist'
import {
  estimateMediaStore,
  isMediaStoreSupported,
  isStoragePersistent,
  projectMediaUsage,
  requestPersistentStorage,
} from '@/lib/editor/media/media-store'
import { hasPendingInstall, readAutosave } from '@/lib/editor/persistence'
import { currentProjectLock } from '@/lib/editor/project-io'
import { useEditorStore } from '@/lib/editor/store'

/**
 * Durable-media controls (0.23.0): storage usage, persistent-storage request,
 * Clean Unused Media, and the destructive Clear All. Both destructive actions
 * require a confirmation step, and Clear All names that saved copies lose their
 * media. The dialog never deletes a hash the live doc, either history stack, the
 * autosave slot, or a claim shard still reaches.
 */

type Phase = 'ready' | 'confirm-clean' | 'confirm-clear' | 'working'

const SNAPSHOT_SCAN_FAILED =
  'Saved versions could not be read, so stored media cannot be deleted safely.'
const SNAPSHOT_SCANNING = 'Checking saved versions before cleanup...'
const RECENT_COPY_SCAN_FAILED = 'The retained recent copy could not be checked. Retry to continue.'
const RECENT_COPY_SCANNING = 'Checking the retained recent copy before cleanup...'
const RECENT_COPY_UNREADABLE =
  'The retained recent copy for this project cannot be read. It blocks cleanup until it is removed.'

const REFUSALS: Record<MediaCleanRefusal, string> = {
  unsupported: 'Stored media is unavailable in this browser.',
  activity: 'Wait for the current import to finish, then try again.',
  pending:
    'The imported project has not finished saving, so stored media cannot be cleaned safely. Keep this tab open. Editing the project starts a new save attempt if the automatic retries have stopped.',
  unclaimed:
    'This project opened without a saved-copy record. A save clears this only when it references or claims every stored asset; otherwise use Clear All Stored Media.',
  claims:
    'The saved-copy records are missing or unreadable, so stored media and fonts cannot be deleted safely.',
  busy: 'Another tab has this project open. Close it, then try again.',
  changed: 'The open project changed before the clean ran, so nothing was deleted.',
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`
  return `${bytes} B`
}

export function StorageDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const doc = useEditorStore((s) => s.doc)
  const cleanReason = useEditorStore((s) => s.mediaCleanBlockReason)
  const cleanBlocked = cleanReason !== null
  const blockedMessage =
    cleanReason === 'claims-missing'
      ? 'This project lost its saved-copy records. Use Clear All Stored Media, then save and clean again.'
      : cleanReason === 'storage-unavailable'
        ? REFUSALS.unsupported
        : REFUSALS.unclaimed
  const [phase, setPhase] = useState<Phase>('ready')
  const [supported, setSupported] = useState(true)
  const [projectBytes, setProjectBytes] = useState(0)
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null)
  const [persistent, setPersistent] = useState(false)
  const [candidates, setCandidates] = useState(0)
  const [candidateBytes, setCandidateBytes] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [snapshotReadyKey, setSnapshotReadyKey] = useState<string | null>(null)
  const [snapshotFailedKey, setSnapshotFailedKey] = useState<string | null>(null)
  const [recentCopy, setRecentCopy] = useState<{
    key: string
    status: 'ready' | 'unreadable' | 'failed'
  } | null>(null)
  /** The project whose destructive action the user is confirming. */
  const [confirmedProjectId, setConfirmedProjectId] = useState<string | null>(null)
  /** Orders refresh passes so a stale one cannot publish after a newer one. */
  const refreshRequest = useRef(0)
  /** Identifies the open visit; a close or identity change retires its scans. */
  const scanVisit = useRef(0)
  /** Orders recent-copy preflights so an older read cannot overwrite a retry. */
  const recentScanVisit = useRef(0)

  // Read the live store inside the callback, not at render: clean re-reads
  // references after every await, and a doc edited while the dialog is open
  // must not be judged by an older render's snapshot.
  const projectId = doc.project.id
  const snapshotHashes = useRef<Set<string>>(new Set())
  const referenced = useCallback(() => {
    const state = useEditorStore.getState()
    // A clean is scoped to the project that opened the dialog. If another
    // project was installed, return no references; the cleaner's identity
    // recheck refuses the delete instead of using another project's set.
    if (state.doc.project.id !== projectId) return new Set<string>()
    const hashes = collectReferencedHashes({
      doc: state.doc,
      past: state.past,
      future: state.future,
      autosave: readAutosave(),
    })
    // A retained snapshot can restore a doc whose media the live doc and the
    // history stacks no longer reference. Protect those hashes too, or a clean
    // can leave a restorable version with missing media.
    for (const hash of snapshotHashes.current) hashes.add(hash)
    return hashes
  }, [projectId])

  const documentId = doc.project.documentId ?? projectId
  const snapshotKey = `${projectId}:${documentId}`
  const snapshotsReady = snapshotReadyKey === snapshotKey
  const snapshotsFailed = snapshotFailedKey === snapshotKey
  const recentCopyReady = recentCopy?.key === snapshotKey && recentCopy.status === 'ready'
  const recentCopyUnreadable = recentCopy?.key === snapshotKey && recentCopy.status === 'unreadable'
  const recentCopyFailed = recentCopy?.key === snapshotKey && recentCopy.status === 'failed'
  const recentCopyChecking = !recentCopyReady && !recentCopyUnreadable && !recentCopyFailed
  const scanBlockedMessage = snapshotsFailed
    ? SNAPSHOT_SCAN_FAILED
    : recentCopyFailed
      ? RECENT_COPY_SCAN_FAILED
      : recentCopyUnreadable
        ? RECENT_COPY_UNREADABLE
        : !snapshotsReady
          ? SNAPSHOT_SCANNING
          : recentCopyChecking
            ? RECENT_COPY_SCANNING
            : null

  // Cleanup is project-scoped, and retention keeps all snapshots for a
  // projectId, including same-id replacement documents. Protect every
  // retained snapshot, not just the document currently shown in the dialog.
  const scanSnapshotHashes = useCallback(async (targetProjectId: string) => {
    // The store helper parses each payload and derives the reference set from
    // it. It throws on any unreadable row, so a partial reference set blocks
    // cleanup instead of deleting protected media.
    return new Set(await listSnapshotMediaHashes(targetProjectId))
  }, [])

  const scanRecentCopy = useCallback(
    (targetProjectId: string, key: string, isCurrent: () => boolean) => {
      const recentVisit = ++recentScanVisit.current
      void recentProjectReferenceStatus(targetProjectId)
        .then((status) => {
          if (!isCurrent() || recentVisit !== recentScanVisit.current) return
          setRecentCopy({ key, status: status === 'unreadable' ? 'unreadable' : 'ready' })
        })
        .catch(() => {
          if (!isCurrent() || recentVisit !== recentScanVisit.current) return
          setRecentCopy({ key, status: 'failed' })
        })
    },
    [],
  )

  useEffect(() => {
    scanVisit.current += 1
    const visit = scanVisit.current
    if (!open) {
      snapshotHashes.current = new Set()
      // A reopen must not trust the previous scan while its refresh is in
      // flight. Clear the readiness key on the next microtask, after this
      // effect's synchronous body.
      queueMicrotask(() => {
        setSnapshotReadyKey(null)
        setSnapshotFailedKey(null)
        setRecentCopy(null)
      })
      return
    }
    let cancelled = false
    const key = `${projectId}:${documentId}`
    const isCurrent = () => !cancelled && visit === scanVisit.current
    void scanSnapshotHashes(projectId)
      .then((hashes) => {
        if (!isCurrent()) return
        snapshotHashes.current = hashes
        setSnapshotReadyKey(key)
        setSnapshotFailedKey(null)
      })
      .catch(() => {
        if (!isCurrent()) return
        snapshotHashes.current = new Set()
        setSnapshotReadyKey(null)
        setSnapshotFailedKey(key)
      })
    scanRecentCopy(projectId, key, isCurrent)
    return () => {
      cancelled = true
    }
  }, [open, projectId, documentId, scanSnapshotHashes, scanRecentCopy])

  const refresh = useCallback(async () => {
    const projectId = doc.project.id
    const request = ++refreshRequest.current
    // A project installed while the reads are in flight owns the dialog now.
    // Publishing this pass would show the old project's usage and candidates
    // under the new project's name, or arm its confirmations with stale data.
    const isCurrent = () =>
      refreshRequest.current === request && useEditorStore.getState().doc.project.id === projectId
    const supportedNow = isMediaStoreSupported()
    setSupported(supportedNow)
    if (!supportedNow) {
      setProjectBytes(0)
      setEstimate(null)
      setPersistent(false)
      setCandidates(0)
      setCandidateBytes(0)
      setNotice(REFUSALS.unsupported)
      return
    }
    try {
      // Usage powers Clear All, which does not depend on the snapshot scan.
      // Load it even when saved versions cannot be read, so a scan failure
      // does not disable the documented recovery path for a claims block.
      const usage = await projectMediaUsage(projectId)
      if (!isCurrent()) return
      setProjectBytes(usage)
      const currentEstimate = await estimateMediaStore()
      if (!isCurrent()) return
      setEstimate(currentEstimate)
      setPersistent(await isStoragePersistent())
      if (!isCurrent()) return
      if (scanBlockedMessage) {
        setCandidates(0)
        setCandidateBytes(0)
        setNotice(scanBlockedMessage)
        return
      }
      const listing = await listUnusedMedia(projectId, referenced())
      if (!isCurrent()) return
      setCandidates(listing.candidates.length)
      setCandidateBytes(listing.reclaimed)
      setNotice(listing.blocked ? REFUSALS.claims : null)
    } catch {
      // An unreadable store is not "nothing to clean": fail closed.
      if (!isCurrent()) return
      setCandidates(0)
      setCandidateBytes(0)
      setNotice(REFUSALS.claims)
    }
  }, [doc, referenced, scanBlockedMessage])

  // Data loads when the dialog opens; phase lifecycle lives in the effects
  // below so this one only synchronizes with the store.
  useEffect(() => {
    if (!open) return
    // Deferred out of the effect body: the lint rule treats a setState-capable
    // caller invoked synchronously here as a cascading render.
    queueMicrotask(() => void refresh())
  }, [open, refresh])

  // The parent can close the dialog without going through onOpenChange. Reset
  // on every open or identity change too, so a reopen never resumes an armed
  // confirmation and a replacement document does not inherit the old phase.
  useEffect(() => {
    queueMicrotask(() => {
      setPhase('ready')
      setConfirmedProjectId(null)
    })
  }, [open, projectId, documentId])

  const persistedBytes = estimate?.usage ?? projectBytes

  const runClean = async () => {
    // Read the target at click time: the confirmation and the dialog's render
    // may both be older than a project that was installed in between.
    const projectId = useEditorStore.getState().doc.project.id
    if (scanBlockedMessage) {
      toast({
        title: 'Clean Unused Media is unavailable',
        description: scanBlockedMessage,
        variant: 'destructive',
      })
      setPhase('ready')
      setConfirmedProjectId(null)
      return
    }
    if (confirmedProjectId !== projectId) {
      setPhase('ready')
      setConfirmedProjectId(null)
      return
    }
    setPhase('working')
    try {
      // A checkpoint can land between the dialog's initial scan and this
      // click. Re-scan right before the delete so its media is protected too.
      let freshHashes: Set<string>
      const visit = scanVisit.current
      try {
        freshHashes = await scanSnapshotHashes(projectId)
      } catch {
        // A close, reopen, or identity change owns the dialog now. Its newer
        // scan must not be marked failed or have its hashes cleared by this
        // older visit's rejection.
        if (visit !== scanVisit.current || useEditorStore.getState().doc.project.id !== projectId) {
          setPhase('ready')
          setConfirmedProjectId(null)
          return
        }
        snapshotHashes.current = new Set()
        setSnapshotReadyKey(null)
        setSnapshotFailedKey(snapshotKey)
        toast({
          title: 'Clean Unused Media is unavailable',
          description: SNAPSHOT_SCAN_FAILED,
          variant: 'destructive',
        })
        setPhase('ready')
        setConfirmedProjectId(null)
        return
      }
      if (useEditorStore.getState().doc.project.id !== projectId) {
        setPhase('ready')
        setConfirmedProjectId(null)
        return
      }
      snapshotHashes.current = freshHashes
      const outcome = await cleanUnusedMedia({
        projectId,
        lock: currentProjectLock(),
        cleanBlocked: useEditorStore.getState().mediaCleanBlockReason !== null,
        pendingInstall: hasPendingInstall,
        referenced: async () => {
          const hashes = referenced()
          // The close effect clears the shared ref. Keep the confirmation-time
          // scan alive through the await, and read once more inside the
          // cleaner's exclusion for a checkpoint written after that scan.
          for (const hash of freshHashes) hashes.add(hash)
          const latest = await scanSnapshotHashes(projectId)
          for (const hash of latest) hashes.add(hash)
          // An edit can reference a stored hash while the snapshot scan is
          // pending. Re-read the live references after the await so the keep
          // set includes it; a project change makes this empty and the
          // cleaner's identity recheck refuses the delete.
          for (const hash of referenced()) hashes.add(hash)
          // A retained Recent Projects copy is openable from the same project
          // directory. Keep its media too, or a clean can break that copy.
          for (const hash of await listRecentProjectMediaHashes(projectId)) hashes.add(hash)
          // That scan is the last await before the cleaner freezes the set. An
          // edit can reference an already-stored hash while it runs, so read
          // the live references once more after it settles.
          for (const hash of referenced()) hashes.add(hash)
          return hashes
        },
        isProjectCurrent: () => useEditorStore.getState().doc.project.id === projectId,
      })
      if (outcome.status === 'ran') {
        const count = outcome.report.deleted.length
        toast({
          title:
            count > 0 ? `Reclaimed ${formatBytes(outcome.report.reclaimed)}` : 'Nothing to clean',
          description:
            count > 0
              ? `${count} unused stored file${count === 1 ? '' : 's'} removed from this project's storage.${outcome.report.warning ? ` ${outcome.report.warning}` : ''}`
              : `Every stored media or font file is still referenced.${outcome.report.warning ? ` ${outcome.report.warning}` : ''}`,
        })
      } else {
        toast({
          title: 'Clean Unused Media is unavailable',
          description: REFUSALS[outcome.status],
          variant: 'destructive',
        })
      }
    } catch (error) {
      // A store failure must leave the controls usable, not stuck on working.
      toast({
        title: 'Clean Unused Media failed',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    } finally {
      setPhase('ready')
      setConfirmedProjectId(null)
      await refresh()
    }
  }

  const removeUnreadable = async () => {
    const live = useEditorStore.getState()
    const projectId = live.doc.project.id
    const documentId = live.doc.project.documentId ?? projectId
    const key = `${projectId}:${documentId}`
    const visit = ++scanVisit.current
    const isCurrent = () => {
      const current = useEditorStore.getState()
      return (
        visit === scanVisit.current &&
        current.doc.project.id === projectId &&
        (current.doc.project.documentId ?? current.doc.project.id) === documentId
      )
    }
    setPhase('working')
    try {
      const removed = await clearUnreadableSnapshots(projectId)
      const hashes = await scanSnapshotHashes(projectId)
      if (!isCurrent()) return
      snapshotHashes.current = hashes
      setSnapshotReadyKey(key)
      setSnapshotFailedKey(null)
      // The removal's visit token retired the dialog's in-flight preflight.
      // Restart it, or Clean would stay on "Checking the retained recent
      // copy" with no control until the dialog is reopened.
      scanRecentCopy(projectId, key, isCurrent)
      toast({
        title:
          removed > 0
            ? `Removed ${removed} unreadable version${removed === 1 ? '' : 's'}`
            : 'No unreadable versions',
        description:
          removed > 0
            ? 'Clean Unused Media is available again.'
            : 'The saved versions can be read now.',
      })
    } catch (error) {
      if (isCurrent()) {
        setSnapshotReadyKey(null)
        setSnapshotFailedKey(key)
        toast({
          title: 'Could not remove unreadable versions',
          description: error instanceof Error ? error.message : String(error),
          variant: 'destructive',
        })
      }
    } finally {
      // A close, reopen, or identity change retires this visit. Its completion
      // must not reset a newer removal's working phase.
      if (isCurrent()) setPhase('ready')
    }
  }

  const retryRecentCopy = () => {
    const live = useEditorStore.getState()
    const projectId = live.doc.project.id
    const documentId = live.doc.project.documentId ?? projectId
    const key = `${projectId}:${documentId}`
    const visit = scanVisit.current
    setRecentCopy(null)
    scanRecentCopy(projectId, key, () => visit === scanVisit.current)
  }

  const removeUnreadableRecentCopy = async () => {
    const live = useEditorStore.getState()
    const projectId = live.doc.project.id
    const documentId = live.doc.project.documentId ?? projectId
    const key = `${projectId}:${documentId}`
    const visit = scanVisit.current
    const isCurrent = () => {
      const current = useEditorStore.getState()
      return (
        visit === scanVisit.current &&
        current.doc.project.id === projectId &&
        (current.doc.project.documentId ?? current.doc.project.id) === documentId
      )
    }
    setPhase('working')
    try {
      const outcome = await deleteUnreadableRecentProject(projectId)
      if (!isCurrent()) return
      // The helper re-read and revalidated the row inside the same write
      // transaction, so its outcome is the post-delete reference state.
      setRecentCopy({ key, status: 'ready' })
      toast({
        title:
          outcome === 'deleted'
            ? 'Removed the unreadable recent copy'
            : outcome === 'readable'
              ? 'The recent copy can be read now'
              : 'No recent copy to remove',
        description:
          outcome === 'deleted'
            ? 'Clean Unused Media is available again.'
            : outcome === 'readable'
              ? 'No unreadable copy was removed.'
              : 'The retained copy is already gone.',
      })
    } catch (error) {
      if (isCurrent()) {
        setRecentCopy({ key, status: 'failed' })
        toast({
          title: 'Could not remove the unreadable recent copy',
          description: error instanceof Error ? error.message : String(error),
          variant: 'destructive',
        })
      }
    } finally {
      if (isCurrent()) setPhase('ready')
    }
  }

  const requestKeep = async () => {
    const granted = await requestPersistentStorage()
    setPersistent(granted)
    toast({
      title: granted ? 'Storage will be kept' : 'Storage request declined',
      description: granted
        ? 'The browser will keep this project media on this device.'
        : 'Your browser decides. Keeping the original files is the safe fallback.',
    })
  }

  const runClearAll = async () => {
    const projectId = useEditorStore.getState().doc.project.id
    if (confirmedProjectId !== projectId) {
      setPhase('ready')
      setConfirmedProjectId(null)
      return
    }
    setPhase('working')
    try {
      const outcome = await clearAllProjectMedia({
        projectId,
        lock: currentProjectLock(),
      })
      if (outcome.status === 'busy' || outcome.status === 'unsupported') {
        toast({
          title: 'Clear All Stored Media is unavailable',
          description: REFUSALS[outcome.status],
          variant: 'destructive',
        })
        return
      }
      const result = outcome.result
      toast({
        title: result.deleted > 0 ? `Cleared ${formatBytes(result.reclaimed)}` : 'Nothing to clear',
        description:
          result.deleted > 0
            ? 'Every asset becomes offline on reload until you relink it. Saved copies of this project lose their media.'
            : 'No stored media or fonts were found for this project.',
      })
    } catch (error) {
      toast({
        title: 'Clear All Stored Media failed',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    } finally {
      setPhase('ready')
      setConfirmedProjectId(null)
      await refresh()
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Every transition starts from a clean slate: a close never leaves an
        // armed confirmation behind, and a reopen never resumes one.
        setPhase('ready')
        setConfirmedProjectId(null)
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md" data-testid="storage-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HardDrive className="size-4" />
            Project storage
          </DialogTitle>
          <DialogDescription>
            Imported media is kept on this device so it survives a reload. Clearing site data
            removes it.
          </DialogDescription>
        </DialogHeader>

        {!supported ? (
          <p className="text-sm text-muted-foreground">
            This browser cannot store media. Imports stay usable for this session only, and need
            relinking after a reload.
          </p>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5" data-testid="storage-usage">
              <div className="flex items-baseline justify-between text-sm">
                <span>This project</span>
                <span className="tabular-nums text-muted-foreground">
                  {formatBytes(projectBytes)}
                </span>
              </div>
              {estimate && estimate.quota > 0 && (
                <>
                  <Progress value={Math.min(100, (persistedBytes / estimate.quota) * 100)} />
                  <p className="text-xs text-muted-foreground">
                    {formatBytes(persistedBytes)} used of {formatBytes(estimate.quota)} available on
                    this device.
                  </p>
                </>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 rounded-md border p-2">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-sm font-medium">
                  <ShieldCheck className="size-4 text-muted-foreground" />
                  {persistent
                    ? 'Media is kept on this device'
                    : 'Let the browser evict this media?'}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {persistent
                    ? 'The browser will not clear this storage to reclaim space.'
                    : 'Ask the browser to keep this storage instead of clearing it under pressure.'}
                </p>
              </div>
              {!persistent && (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="storage-persist"
                  onClick={() => void requestKeep()}
                >
                  Keep media
                </Button>
              )}
            </div>

            <div className="space-y-2 rounded-md border p-2">
              <p className="text-sm font-medium">Clean Unused Media</p>
              <p className="text-xs text-muted-foreground">
                {cleanBlocked
                  ? blockedMessage
                  : notice
                    ? notice
                    : candidates > 0
                      ? `${candidates} unreferenced file${candidates === 1 ? '' : 's'} (${formatBytes(candidateBytes)}). Nothing you can undo, reopen, or saved copy still references is touched.`
                      : 'Every stored file is reachable from this project, its history, or a saved copy.'}
              </p>
              {phase === 'confirm-clean' && confirmedProjectId === doc.project.id ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    data-testid="storage-clean-confirm"
                    onClick={() => void runClean()}
                  >
                    Delete {candidates} file{candidates === 1 ? '' : 's'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPhase('ready')
                      setConfirmedProjectId(null)
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="storage-clean"
                  disabled={
                    phase === 'working' ||
                    candidates === 0 ||
                    cleanBlocked ||
                    !snapshotsReady ||
                    snapshotsFailed ||
                    !recentCopyReady
                  }
                  onClick={() => {
                    setConfirmedProjectId(doc.project.id)
                    setPhase('confirm-clean')
                  }}
                >
                  {phase === 'working' ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  Clean Unused Media
                </Button>
              )}
              {snapshotsFailed ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="storage-remove-unreadable"
                    disabled={phase === 'working'}
                    onClick={() => void removeUnreadable()}
                  >
                    Delete unreadable versions
                  </Button>
                  <span className="text-muted-foreground text-xs">
                    Unreadable versions are permanently deleted. Readable versions are kept.
                  </span>
                </div>
              ) : null}
              {recentCopyUnreadable ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="storage-remove-recent-copy"
                    disabled={phase === 'working'}
                    onClick={() => void removeUnreadableRecentCopy()}
                  >
                    Delete unreadable recent copy
                  </Button>
                  <span className="text-muted-foreground text-xs">
                    This permanently deletes the unreadable recent copy. Other recent projects are
                    kept.
                  </span>
                </div>
              ) : null}
              {recentCopyFailed ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="storage-retry-recent-copy"
                    disabled={phase === 'working'}
                    onClick={() => retryRecentCopy()}
                  >
                    Retry
                  </Button>
                  <span className="text-muted-foreground text-xs">
                    The recent copy could not be checked. Retry to continue.
                  </span>
                </div>
              ) : null}
            </div>

            <div className="space-y-2 rounded-md border border-destructive/40 p-2">
              <p className="text-sm font-medium">Clear All Stored Media</p>
              <p className="text-xs text-muted-foreground">
                Removes every stored file for this project, including stored media and fonts in use.
                Every asset becomes offline on reload, and every saved copy of this project loses
                its media and fonts until they are relinked. The current project bundle covers only
                this document: export it first, and keep the original media and font files for any
                other saved copies that use this project&apos;s storage.
              </p>
              {phase === 'confirm-clear' && confirmedProjectId === doc.project.id ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="destructive"
                    data-testid="storage-clear-confirm"
                    onClick={() => void runClearAll()}
                  >
                    Clear everything
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPhase('ready')
                      setConfirmedProjectId(null)
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="destructive"
                  data-testid="storage-clear"
                  disabled={phase === 'working' || projectBytes === 0}
                  onClick={() => {
                    setConfirmedProjectId(doc.project.id)
                    setPhase('confirm-clear')
                  }}
                >
                  <Trash2 className="size-3.5" />
                  Clear All Stored Media
                </Button>
              )}
            </div>
          </div>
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
