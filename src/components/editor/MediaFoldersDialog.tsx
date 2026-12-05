'use client'

import { useState } from 'react'
import { FolderPlus, Pencil, Trash2 } from 'lucide-react'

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
import type { EditorCommand } from '@/lib/editor/commands'
import { MEDIA_FOLDER_NAME_MAX, MEDIA_FOLDERS_MAX } from '@/lib/editor/constants'
import { uid } from '@/lib/editor/factories'
import { useEditorStore } from '@/lib/editor/store'

export function MediaFoldersDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const doc = useEditorStore((state) => state.doc)
  const apply = useEditorStore((state) => state.apply)
  const folders = doc.project.mediaFolders ?? []
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const capReached = folders.length >= MEDIA_FOLDERS_MAX

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setNewName('')
      setEditingId(null)
      setDeletingId(null)
      setError(null)
    }
    onOpenChange(next)
  }

  const run = (command: EditorCommand): boolean => {
    try {
      const applied = apply(command)
      if (applied) setError(null)
      return applied
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
      return false
    }
  }

  const createFolder = () => {
    const name = newName.trim()
    if (!name) {
      setError('Enter a folder name.')
      return
    }
    if (run({ type: 'addMediaFolder', folder: { id: uid('folder'), name } })) setNewName('')
  }

  const startRename = (id: string, name: string) => {
    setEditingId(id)
    setEditingName(name)
    setDeletingId(null)
    setError(null)
  }

  const saveRename = () => {
    if (!editingId) return
    if (run({ type: 'renameMediaFolder', folderId: editingId, name: editingName })) {
      setEditingId(null)
    }
  }

  const confirmDelete = (id: string) => {
    if (run({ type: 'removeMediaFolder', folderId: id })) setDeletingId(null)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-testid="media-folders-dialog">
        <DialogHeader>
          <DialogTitle>Media folders</DialogTitle>
          <DialogDescription>
            Create, rename, or delete flat folders. Deleting a folder unfiles its assets and never
            deletes media.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="new-media-folder">New folder</Label>
          <div className="flex gap-2">
            <Input
              id="new-media-folder"
              value={newName}
              maxLength={MEDIA_FOLDER_NAME_MAX}
              placeholder="Folder name"
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  createFolder()
                }
              }}
            />
            <Button
              type="button"
              className="shrink-0 gap-1.5"
              disabled={capReached}
              onClick={createFolder}
            >
              <FolderPlus className="size-4" />
              Create folder
            </Button>
          </div>
          {capReached && (
            <p className="text-xs text-muted-foreground">
              Folder limit reached ({MEDIA_FOLDERS_MAX}).
            </p>
          )}
        </div>

        {error && (
          <p role="alert" className="rounded-md border border-destructive/40 p-2 text-xs">
            {error}
          </p>
        )}

        {folders.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
            No folders yet.
          </p>
        ) : (
          <ul className="max-h-72 space-y-1.5 overflow-y-auto" aria-label="Media folders">
            {folders.map((folder) => (
              <li
                key={folder.id}
                className="rounded-md border bg-background/60 p-2"
                data-testid={`media-folder-${folder.id}`}
              >
                {editingId === folder.id ? (
                  <div className="space-y-1.5">
                    <Label htmlFor={`rename-media-folder-${folder.id}`}>Rename {folder.name}</Label>
                    <div className="flex gap-2">
                      <Input
                        id={`rename-media-folder-${folder.id}`}
                        value={editingName}
                        maxLength={MEDIA_FOLDER_NAME_MAX}
                        onChange={(event) => setEditingName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            saveRename()
                          }
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            setEditingId(null)
                          }
                        }}
                      />
                      <Button type="button" size="sm" onClick={saveRename}>
                        Save
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">
                      {folder.name}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Rename ${folder.name}`}
                      onClick={() => startRename(folder.id, folder.name)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${folder.name}`}
                      onClick={() => {
                        setDeletingId(folder.id)
                        setEditingId(null)
                        setError(null)
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                )}
                {deletingId === folder.id && (
                  <div className="mt-2 space-y-2 rounded-md border border-destructive/40 p-2">
                    <p className="text-xs">
                      Delete "{folder.name}"? Assets in it will be unfiled, not deleted.
                    </p>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        aria-label={`Confirm delete ${folder.name}`}
                        onClick={() => confirmDelete(folder.id)}
                      >
                        Delete folder
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setDeletingId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
