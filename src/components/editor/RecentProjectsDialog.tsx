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
  clearRecentProjects,
  deleteRecentProject,
  listRecentProjects,
  readRecentProject,
  type RecentProjectSummary,
} from '@/lib/editor/recent-projects-store'
import { currentProjectToken, openProjectFile } from '@/lib/editor/project-io'
import { projectFileName } from '@/lib/editor/serialization'

/**
 * File > Recent Projects (0.37.0): the ten newest saved projects, held as
 * metadata and read one at a time on open. Opening goes through the one open
 * path, which validates, rehydrates stored media, and asks the shared dirty
 * confirmation. This dialog never confirms a second time.
 */
export function RecentProjectsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [projects, setProjects] = React.useState<RecentProjectSummary[]>([])
  const [busy, setBusy] = React.useState(false)
  const [confirmClear, setConfirmClear] = React.useState(false)
  const requestRef = React.useRef(0)

  const refresh = React.useCallback(async () => {
    const request = ++requestRef.current
    try {
      const rows = await listRecentProjects()
      // A newer read (a reopen, remove, or clear) owns the list now; an older
      // completion must not overwrite it.
      if (request === requestRef.current) setProjects(rows)
    } catch (error) {
      toast({
        title: 'Could not read recent projects',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }, [])

  React.useEffect(() => {
    if (!open) {
      queueMicrotask(() => setConfirmClear(false))
      return
    }
    // The async load sets state after its await; the lint rule is conservative.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh()
  }, [open, refresh])

  const openProject = async (record: RecentProjectSummary) => {
    setBusy(true)
    try {
      const stored = await readRecentProject(record.projectId)
      const file = new File([stored.json], projectFileName(stored.name), {
        type: 'application/json',
      })
      const before = currentProjectToken()
      await openProjectFile(file)
      const after = currentProjectToken()
      if (after.projectId !== before.projectId || after.epoch !== before.epoch) {
        onOpenChange(false)
      }
    } catch (error) {
      toast({
        title: 'Open failed',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (record: RecentProjectSummary) => {
    try {
      await deleteRecentProject(record.projectId)
      await refresh()
    } catch (error) {
      toast({
        title: 'Could not remove the recent project',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  const clear = async () => {
    setConfirmClear(false)
    try {
      await clearRecentProjects()
      await refresh()
    } catch (error) {
      toast({
        title: 'Could not clear recent projects',
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[80vh] overflow-y-auto sm:max-w-lg"
        data-testid="recent-projects-dialog"
      >
        <DialogHeader>
          <DialogTitle>Recent Projects</DialogTitle>
          <DialogDescription>
            The ten newest saved projects. Opening one uses its stored copy; media that is no longer
            stored asks to be relinked.
          </DialogDescription>
        </DialogHeader>
        {projects.length === 0 ? (
          <p className="text-muted-foreground py-4 text-xs" data-testid="recent-projects-empty">
            No recent projects yet. Save a project to add it here.
          </p>
        ) : (
          <ul className="space-y-1" data-testid="recent-projects-list">
            {projects.map((record) => (
              <li
                key={record.projectId}
                className="flex items-center gap-2 rounded border border-border px-2 py-1"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs">{record.name}</span>
                  <span className="text-muted-foreground block text-[10px]">
                    {new Date(record.updatedAt).toLocaleString()}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[10px]"
                  disabled={busy}
                  data-testid={`recent-open-${record.projectId}`}
                  onClick={() => void openProject(record)}
                >
                  Open
                </Button>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-destructive text-[10px] underline"
                  aria-label={`Remove ${record.name}`}
                  onClick={() => void remove(record)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          {confirmClear ? (
            <>
              <p className="text-destructive w-full text-[11px]" role="alert">
                Clear every saved recent copy in this browser? Downloaded project files are not
                affected.
              </p>
              <Button
                variant="destructive"
                data-testid="recent-clear-confirm"
                disabled={busy}
                onClick={() => void clear()}
              >
                Clear all
              </Button>
              <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                disabled={busy || projects.length === 0}
                onClick={() => setConfirmClear(true)}
              >
                Clear all
              </Button>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
