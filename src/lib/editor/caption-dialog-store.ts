import { create } from 'zustand'

/**
 * UI state for the caption setup dialog. Kept outside `Doc` because opening a
 * dialog is not undoable project state. The request counter lets a second
 * menu click reset an already-open dialog to setup.
 */
export interface CaptionDialogState {
  open: boolean
  request: number
  openDialog: () => void
  closeDialog: () => void
}

export const useCaptionDialogStore = create<CaptionDialogState>((set) => ({
  open: false,
  request: 0,
  openDialog: () => set((state) => ({ open: true, request: state.request + 1 })),
  closeDialog: () => set({ open: false }),
}))
