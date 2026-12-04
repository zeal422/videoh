// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  CaptionGenerationDialog,
  captionSupportReason,
} from '@/components/editor/CaptionGenerationDialog'
import { CaptionsPanel } from '@/components/editor/CaptionsPanel'
import { useCaptionGeneration } from '@/hooks/editor/useCaptionGeneration'
import { toast } from '@/hooks/use-toast'
import { createClip, createDoc } from '@/lib/editor/factories'
import { useCaptionDialogStore } from '@/lib/editor/caption-dialog-store'
import { useEditorStore } from '@/lib/editor/store'
import { useWorkspaceStore } from '@/lib/editor/workspace-store'
import { defaultWorkspace } from '@/lib/editor/workspace'
import type { CaptionGenerationState } from '@/hooks/editor/useCaptionGeneration'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'

vi.mock('@/hooks/editor/useCaptionGeneration', () => ({
  useCaptionGeneration: vi.fn(),
}))

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }))

vi.mock('@/lib/editor/export/mp4', () => ({ downloadBlob: vi.fn() }))

const hookMock = vi.mocked(useCaptionGeneration)
const toastMock = vi.mocked(toast)

function state(overrides: Partial<CaptionGenerationState> = {}): CaptionGenerationState {
  return {
    phase: 'setup',
    language: 'english',
    progress: null,
    error: null,
    cueCount: 0,
    engineReady: false,
    engineChecked: true,
    ...overrides,
  }
}

function hook(overrides: Partial<CaptionGenerationState> = {}) {
  const value = {
    state: state(overrides),
    isBusy: false,
    open: vi.fn(),
    close: vi.fn(),
    prepare: vi.fn(),
    generate: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    removeEngine: vi.fn().mockResolvedValue(true),
    checkEngine: vi.fn(),
    setLanguage: vi.fn(),
  }
  hookMock.mockReturnValue(value)
  return value
}

function docWithClip(duration = 4) {
  const doc = createDoc()
  doc.project.tracks[0]!.clips.push(createClip({ id: 'clip', start: 0, duration }))
  return doc
}

function openDialogStore() {
  useCaptionDialogStore.setState({ open: true, request: 1 })
}

let harness: MockHarness
const initialWorkspace = useWorkspaceStore.getInitialState()

beforeEach(() => {
  harness = installBrowserMocks()
  useEditorStore.setState(useEditorStore.getInitialState(), true)
  useEditorStore.getState().replaceDoc(docWithClip())
  useWorkspaceStore.setState(initialWorkspace, true)
  useCaptionDialogStore.setState({ open: false, request: 0 })
  vi.stubGlobal('Worker', class {})
  hookMock.mockReset()
  toastMock.mockReset()
  hook()
})

afterEach(() => {
  cleanup()
  harness.uninstall()
  vi.restoreAllMocks()
})

describe('captions panel entry', () => {
  it('opens the dialog from the panel button', () => {
    render(<CaptionsPanel />)
    fireEvent.click(screen.getByTestId('captions-generate'))
    expect(useCaptionDialogStore.getState().open).toBe(true)
  })

  it('mentions Generate Captions in the empty state', () => {
    render(<CaptionsPanel />)
    expect(screen.getByText(/Generate them from the sequence audio/)).toBeInTheDocument()
  })
})

describe('caption setup dialog', () => {
  it('reveals the Media panel on the Captions tab when it opens', () => {
    useWorkspaceStore.setState({
      hidden: { ...defaultWorkspace().hidden, media: true },
      libraryTab: 'project',
    })
    openDialogStore()
    render(<CaptionGenerationDialog />)
    expect(useWorkspaceStore.getState().hidden.media).toBe(false)
    expect(useWorkspaceStore.getState().libraryTab).toBe('captions')
  })

  it('renders the plain setup prompt with the measured size and privacy copy', () => {
    openDialogStore()
    render(<CaptionGenerationDialog />)
    const dialog = screen.getByTestId('captions-generate-dialog')
    expect(within(dialog).getByText('Set up on-device captions')).toBeInTheDocument()
    expect(within(dialog).getByText(/One-time download: 107 MB/)).toBeInTheDocument()
    expect(
      within(dialog).getByText(/too large to include in the app for everyone/),
    ).toBeInTheDocument()
    expect(within(dialog).getByText(/stored in your browser cache/i)).toBeInTheDocument()
    expect(within(dialog).getByText(/Not installed as an app/)).toBeInTheDocument()
    expect(within(dialog).getByText(/No account\. No subscription\./)).toBeInTheDocument()
    expect(
      within(dialog).getByText(/Without it, automatic captions cannot run/),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Download and set up' })).toBeEnabled()
    expect(within(dialog).queryAllByRole('spinbutton')).toHaveLength(0)
  })

  it('downloads on the setup action and explains the missing browser capability', () => {
    const generation = hook()
    openDialogStore()
    render(<CaptionGenerationDialog />)
    fireEvent.click(screen.getByRole('button', { name: 'Download and set up' }))
    expect(generation.prepare).toHaveBeenCalled()

    const original = globalThis.WebAssembly
    vi.stubGlobal('WebAssembly', undefined)
    expect(captionSupportReason()).toMatch(/WebAssembly/)
    cleanup()
    openDialogStore()
    render(<CaptionGenerationDialog />)
    expect(screen.getByText(/cannot compile WebAssembly/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download and set up' })).toBeDisabled()
    vi.stubGlobal('WebAssembly', original)
  })

  it('closes without changing anything on Not now', () => {
    const generation = hook()
    openDialogStore()
    render(<CaptionGenerationDialog />)
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(generation.close).toHaveBeenCalled()
    expect(useCaptionDialogStore.getState().open).toBe(false)
    expect(toastMock).toHaveBeenCalledWith({
      title: 'Automatic captions are off. You can still add captions manually or import an SRT.',
    })
  })

  it('renders the ready state and opens the language picker', () => {
    const generation = hook({ engineReady: true })
    openDialogStore()
    render(<CaptionGenerationDialog />)
    const dialog = screen.getByTestId('captions-generate-dialog')
    expect(within(dialog).getByText('Captions ready')).toBeInTheDocument()
    expect(within(dialog).getByText(/107 MB first run/)).toBeInTheDocument()
    expect(within(dialog).getByText(/model files are cached in your browser/)).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Caption language')).toHaveTextContent('English')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate captions' }))
    expect(generation.generate).toHaveBeenCalled()
  })

  it('confirms removal and calls the engine removal', async () => {
    const generation = hook({ engineReady: true })
    openDialogStore()
    render(<CaptionGenerationDialog />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove speech-to-text' }))
    const removeDialog = screen.getByTestId('captions-remove-dialog')
    expect(within(removeDialog).getByText(/deletes the cached model files/)).toBeInTheDocument()
    fireEvent.click(within(removeDialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(generation.removeEngine).toHaveBeenCalled())
  })

  it('renders download, transcribing, error, and no-speech states with accessible controls', () => {
    let generation = hook({
      phase: 'downloading',
      progress: { loaded: 50_000_000, total: 106_556_271, file: 'encoder.onnx' },
    })
    openDialogStore()
    const { rerender } = render(<CaptionGenerationDialog />)
    let dialog = screen.getByTestId('captions-generate-dialog')
    expect(within(dialog).getByLabelText('Speech-to-text download progress')).toBeInTheDocument()
    expect(within(dialog).getByText(/50 MB of 107 MB/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(generation.cancel).toHaveBeenCalled()

    generation = hook({ phase: 'transcribing' })
    rerender(<CaptionGenerationDialog />)
    dialog = screen.getByTestId('captions-generate-dialog')
    expect(within(dialog).getByText(/Longer videos can take a while/)).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Transcription progress')).toBeInTheDocument()

    generation = hook({
      phase: 'error',
      error: { code: 'runtime', message: 'The speech-to-text setup failed. Try again.' },
    })
    rerender(<CaptionGenerationDialog />)
    dialog = screen.getByTestId('captions-generate-dialog')
    expect(within(dialog).getByText(/speech-to-text setup failed/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))
    expect(generation.retry).toHaveBeenCalled()

    generation = hook({ phase: 'no-speech' })
    rerender(<CaptionGenerationDialog />)
    dialog = screen.getByTestId('captions-generate-dialog')
    expect(
      within(dialog).getByText(
        'No speech detected in this sequence. Try a sequence with dialogue or narration.',
      ),
    ).toBeInTheDocument()
  })

  it('toasts the cue count and closes when generation completes', async () => {
    hook({ phase: 'done', cueCount: 3, engineReady: true })
    openDialogStore()
    render(<CaptionGenerationDialog />)
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith({ title: 'Added 3 caption cues' }))
    expect(useCaptionDialogStore.getState().open).toBe(false)
  })

  it('keeps the panel out of the compact layout but mounts the dialog at the shell root', () => {
    const source = readFileSync(
      resolve(__dirname, '..', '..', '..', 'components', 'editor', 'EditorShell.tsx'),
      'utf8',
    )
    const compact = source.slice(source.indexOf('function CompactLayout'))
    expect(compact).not.toContain('CaptionsPanel')
    expect(source).toContain('<CaptionGenerationDialog />')
  })
})
