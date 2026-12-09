'use client'

import { useCallback, useMemo } from 'react'
import { create } from 'zustand'

import {
  DEFAULT_SHORTCUTS,
  findShortcutConflict,
  formatCombo,
  normalizeCombo,
  resolveShortcuts,
  sanitizeShortcutOverrides,
  type ShortcutBinding,
  type ShortcutConflict,
} from './shortcuts'

const STORAGE_KEY = 'web-video-editor:shortcuts:v1'

export type ShortcutMutation =
  { ok: true } | { ok: false; reason: string; conflict?: ShortcutConflict }

export interface ShortcutStore {
  /** Stored overrides by binding id. */
  overrides: Record<string, string[]>
  /** Defaults plus overrides, ready for dispatch and display. */
  resolved: ShortcutBinding[]
  /**
   * True while the dialog captures a key. The global keydown handler checks
   * this before dispatch, so pressing Ctrl+Z to rebind Undo cannot also undo.
   */
  captureActive: boolean
  setCaptureActive: (active: boolean) => void
  setCombos: (id: string, combos: string[]) => ShortcutMutation
  resetBinding: (id: string) => ShortcutMutation
  resetAll: () => void
}

function readOverrides(): Record<string, string[]> {
  try {
    // A privacy sandbox can expose localStorage as a throwing getter; keep
    // both the feature check and the read inside the guard.
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    return sanitizeShortcutOverrides(JSON.parse(raw))
  } catch {
    return {}
  }
}

function persistOverrides(overrides: Record<string, string[]>): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
  } catch {
    // A read-only or full store loses only the customization; the in-memory
    // overrides remain active for this session.
  }
}

const initialOverrides = readOverrides()

export const useShortcutStore = create<ShortcutStore>((set, get) => ({
  overrides: initialOverrides,
  resolved: resolveShortcuts(initialOverrides),
  captureActive: false,

  setCaptureActive: (captureActive) => set({ captureActive }),

  setCombos: (id, combos) => {
    const binding = get().resolved.find((candidate) => candidate.id === id)
    if (!binding) return { ok: false, reason: 'Unknown shortcut' }
    const normalized: string[] = []
    for (const combo of combos) {
      const value = normalizeCombo(combo)
      if (!value) return { ok: false, reason: 'That key combination cannot be used' }
      if (!normalized.includes(value)) normalized.push(value)
    }
    if (normalized.length === 0) return { ok: false, reason: 'Choose a key combination' }
    const conflict = findShortcutConflict(get().resolved, normalized, id)
    if (conflict) {
      return {
        ok: false,
        reason: `${formatCombo(conflict.combo, isMacPlatform())} is already used by ${conflict.label}`,
        conflict,
      }
    }
    const overrides = { ...get().overrides, [id]: normalized }
    persistOverrides(overrides)
    set({ overrides, resolved: resolveShortcuts(overrides) })
    return { ok: true }
  },

  resetBinding: (id) => {
    if (!get().resolved.some((candidate) => candidate.id === id)) {
      return { ok: false, reason: 'Unknown shortcut' }
    }
    const overrides = { ...get().overrides }
    delete overrides[id]
    const resolved = resolveShortcuts(overrides)
    const restored = resolved.find((candidate) => candidate.id === id)!
    const conflict = findShortcutConflict(resolved, restored.combos, id)
    if (conflict) {
      return {
        ok: false,
        reason: `${formatCombo(conflict.combo, isMacPlatform())} is already used by ${conflict.label}`,
        conflict,
      }
    }
    persistOverrides(overrides)
    set({ overrides, resolved })
    return { ok: true }
  },

  resetAll: () => {
    persistOverrides({})
    set({ overrides: {}, resolved: resolveShortcuts({}) })
  },
}))

/** True on macOS, for display formatting. Browser-bound by design. */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)
}

/** Raw access for the keyboard hook (outside a React render). */
export function currentShortcutBindings(): ShortcutBinding[] {
  return useShortcutStore.getState().resolved
}

/** True while the remap dialog owns key capture. */
export function isShortcutCaptureActive(): boolean {
  return useShortcutStore.getState().captureActive
}

/** The default binding list (used by the dialog's reset-all copy and tests). */
export const SHORTCUT_DEFAULTS = DEFAULT_SHORTCUTS

/**
 * The one display helper every non-menu surface uses (Toolbar labels, the
 * ClipView context menu, Inspector hints). It subscribes to the resolved
 * registry, so a remap updates all three instead of leaving stale copies.
 */
export function useShortcutDisplay(): (bindingId: string) => string {
  const bindings = useShortcutStore((state) => state.resolved)
  const isMac = useMemo(() => isMacPlatform(), [])
  return useCallback(
    (bindingId: string) => {
      const binding = bindings.find((candidate) => candidate.id === bindingId)
      if (!binding || binding.combos.length === 0) return ''
      return formatCombo(binding.combos[0]!, isMac)
    },
    [bindings, isMac],
  )
}
