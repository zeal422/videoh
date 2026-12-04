'use client'

import { create } from 'zustand'

import {
  defaultWorkspace,
  loadWorkspace,
  saveWorkspace,
  withHidden,
  withKeyframeGraphHeight,
  withLibraryTab,
  withSize,
  type LibraryTab,
  type PanelId,
  type PanelSizeId,
  type WorkspaceState,
} from './workspace'
import type { KeyframeProperty } from './types'

/**
 * UI-side workspace store (panel sizes / visibility).
 *
 * Backed by the pure `workspace.ts` functions; every mutation is persisted to
 * localStorage (sizes are debounced because the layout engine reports many
 * intermediate values while the user drags a handle).
 */

interface WorkspaceStoreState extends WorkspaceState {
  setHidden: (id: PanelId, hidden: boolean) => void
  toggleHidden: (id: PanelId) => void
  setSize: (id: PanelSizeId, size: number) => void
  setLibraryTab: (tab: LibraryTab) => void
  /** Reveal the Media panel on the Captions tab (Generate Captions entry). */
  showCaptionsTab: () => void
  setKeyframeGraphHeight: (property: KeyframeProperty, height: number) => void
  resetWorkspace: () => void
}

let sizeDebounce: ReturnType<typeof setTimeout> | null = null

function getPreferredStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (typeof window === 'undefined') return null
  // Reading the getter can throw when storage is blocked (privacy mode, a
  // sandboxed frame). The workspace then falls back to its in-memory defaults.
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export const useWorkspaceStore = create<WorkspaceStoreState>((set, get) => {
  // Safe on the server too — loadWorkspace(null) returns defaults there.
  const initial = loadWorkspace(typeof window === 'undefined' ? null : getPreferredStorage())

  const persist = (state: WorkspaceState) => {
    // An immediate write supersedes any pending size debounce: the timer holds
    // a snapshot from before this change and would otherwise overwrite it 300ms
    // later (the keyframe graph height was the visible case).
    if (sizeDebounce) {
      clearTimeout(sizeDebounce)
      sizeDebounce = null
    }
    saveWorkspace(state, getPreferredStorage())
  }

  return {
    ...initial,

    setHidden: (id, hidden) => {
      if (get().hidden[id] === hidden) return
      const next = withHidden(get(), id, hidden)
      set(next)
      persist(next)
    },

    toggleHidden: (id) => {
      get().setHidden(id, !get().hidden[id])
    },

    setSize: (id, size) => {
      const next = withSize(get(), id, size)
      if (next === get()) return
      set(next)
      // Sizes stream in continuously while dragging — debounce the writes.
      if (sizeDebounce) clearTimeout(sizeDebounce)
      sizeDebounce = setTimeout(() => {
        sizeDebounce = null
        persist(next)
      }, 300)
    },

    setLibraryTab: (tab) => {
      const next = withLibraryTab(get(), tab)
      if (next === get()) return
      set(next)
      persist(next)
    },

    showCaptionsTab: () => {
      const current = get()
      if (current.libraryTab === 'captions' && !current.hidden.media) return
      const next = withHidden(withLibraryTab(current, 'captions'), 'media', false)
      set(next)
      persist(next)
    },

    setKeyframeGraphHeight: (property, height) => {
      const next = withKeyframeGraphHeight(get(), property, height)
      if (next === get()) return
      set(next)
      persist(next)
    },

    resetWorkspace: () => {
      const next = defaultWorkspace()
      set(next)
      persist(next)
    },
  }
})
