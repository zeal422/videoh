// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MediaBin } from '@/components/editor/MediaBin'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'
import { createClip, createDoc, createMediaAsset } from '../factories'
import { useEditorStore } from '../store'
import { useWorkspaceStore } from '../workspace-store'
import type { Doc, MediaAsset } from '../types'

let h: MockHarness
const initialWorkspace = useWorkspaceStore.getInitialState()

beforeEach(() => {
  h = installBrowserMocks()
  document.body.innerHTML = ''
  useEditorStore.setState(useEditorStore.getInitialState())
  useWorkspaceStore.setState(initialWorkspace, true)
})

afterEach(() => {
  cleanup()
  h.uninstall()
})

function media(partial: Partial<MediaAsset> & Pick<MediaAsset, 'id' | 'name'>): MediaAsset {
  return createMediaAsset({
    kind: 'video',
    duration: 5,
    url: `blob:${partial.id}`,
    ...partial,
  })
}

function libraryDoc(): Doc {
  const doc = createDoc()
  doc.project.id = 'p_library'
  doc.project.mediaFolders = [
    { id: 'f1', name: 'Interviews' },
    { id: 'f2', name: 'B-roll' },
  ]
  doc.media = [
    media({ id: 'm1', name: 'Alpha.mp4', duration: 5, folderId: 'f1', favorite: true }),
    media({ id: 'm2', name: 'beta.wav', kind: 'audio', duration: 20 }),
    media({ id: 'm3', name: 'gamma.png', kind: 'image', duration: 0, folderId: 'f2' }),
    media({
      id: 'm4',
      name: 'delta.mp4',
      duration: 70,
      width: 4000,
      height: 1000,
      file: new File(['big'], 'delta.mp4', { type: 'video/mp4' }),
    }),
    media({ id: 'm5', name: 'missing.mp4', duration: 10, missing: true, url: '' }),
  ]
  const root = doc.project.tracks.find((track) => track.kind === 'video')!
  root.clips = [createClip({ id: 'used', mediaId: 'm2', start: 0, duration: 2 })]
  return doc
}

function renderLibrary(doc = libraryDoc()) {
  useEditorStore.setState({ doc, past: [], future: [], sourceAssetId: null })
  render(<MediaBin />)
  return doc
}

function visibleIds(): string[] {
  return screen
    .getAllByTestId(/^media-item-/)
    .map((element) => element.getAttribute('data-testid')!.replace('media-item-', ''))
}

function resetFilters() {
  fireEvent.change(screen.getByTestId('media-search'), { target: { value: '' } })
  fireEvent.change(screen.getByTestId('media-kind-filter'), { target: { value: 'all' } })
  fireEvent.change(screen.getByTestId('media-usage-filter'), { target: { value: 'all' } })
  fireEvent.change(screen.getByTestId('media-duration-filter'), { target: { value: 'all' } })
  if (screen.getByTestId('media-favorites').getAttribute('aria-pressed') === 'true') {
    fireEvent.click(screen.getByTestId('media-favorites'))
  }
  fireEvent.click(screen.getByTestId('media-folder-all'))
}

describe('media toolbar', () => {
  it('searches with trimming, sorts by the fixed orders, and clears a no-match state', () => {
    renderLibrary()
    expect(visibleIds()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])

    const search = screen.getByTestId('media-search')
    fireEvent.change(search, { target: { value: '  ALPHA  ' } })
    expect(visibleIds()).toEqual(['m1'])

    fireEvent.change(search, { target: { value: '' } })
    fireEvent.change(screen.getByTestId('media-sort'), { target: { value: 'name' } })
    expect(visibleIds()).toEqual(['m1', 'm2', 'm4', 'm3', 'm5'])

    fireEvent.change(screen.getByTestId('media-sort'), { target: { value: 'duration' } })
    expect(visibleIds()).toEqual(['m4', 'm2', 'm5', 'm1', 'm3'])

    fireEvent.change(screen.getByTestId('media-sort'), { target: { value: 'dateAdded' } })
    expect(visibleIds()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])

    fireEvent.change(search, { target: { value: 'nothing' } })
    expect(screen.getByTestId('media-no-matches')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('media-clear-filters'))
    expect(visibleIds()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])
    expect(search).toHaveValue('')
  })

  it('filters kind, usage, duration, favorites and folder chips', () => {
    renderLibrary()
    fireEvent.change(screen.getByTestId('media-kind-filter'), { target: { value: 'audio' } })
    expect(visibleIds()).toEqual(['m2'])
    resetFilters()

    fireEvent.change(screen.getByTestId('media-usage-filter'), { target: { value: 'used' } })
    expect(visibleIds()).toEqual(['m2'])
    resetFilters()

    fireEvent.change(screen.getByTestId('media-duration-filter'), {
      target: { value: 'long' },
    })
    expect(visibleIds()).toEqual(['m4'])
    resetFilters()

    fireEvent.click(screen.getByTestId('media-favorites'))
    expect(visibleIds()).toEqual(['m1'])
    resetFilters()

    fireEvent.click(screen.getByTestId('media-folder-chip-f2'))
    expect(visibleIds()).toEqual(['m3'])
    expect(screen.getByTestId('media-folder-chip-f2')).toHaveAttribute('aria-pressed', 'true')
  })

  it('resets query state on projectEpoch and a same-id reinstall', async () => {
    const doc = renderLibrary()
    fireEvent.change(screen.getByTestId('media-search'), { target: { value: 'alpha' } })
    fireEvent.change(screen.getByTestId('media-kind-filter'), { target: { value: 'audio' } })
    expect(screen.getByTestId('media-no-matches')).toBeInTheDocument()

    act(() => useEditorStore.getState().replaceDoc(structuredClone(doc)))
    await waitFor(() => expect(screen.getByTestId('media-search')).toHaveValue(''))
    expect(screen.getByTestId('media-kind-filter')).toHaveValue('all')
    expect(screen.getByTestId('media-folder-all')).toHaveAttribute('aria-pressed', 'true')
  })

  it('resets a selected folder when a delete removes it', async () => {
    renderLibrary()
    fireEvent.click(screen.getByTestId('media-folder-chip-f1'))
    expect(screen.getByTestId('media-folder-chip-f1')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByTestId('media-new-folder'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete Interviews' }))
    expect(screen.getByText(/Assets in it will be unfiled, not deleted/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Interviews' }))

    await waitFor(() =>
      expect(screen.getByTestId('media-folder-all')).toHaveAttribute('aria-pressed', 'true'),
    )
    expect(visibleIds()).toHaveLength(5)
    expect(useEditorStore.getState().doc.media[0]!.folderId).toBeUndefined()
  })

  it('does not clear the Source monitor selection when filtering hides the asset', () => {
    const doc = libraryDoc()
    useEditorStore.setState({ doc, sourceAssetId: 'm1' })
    render(<MediaBin />)
    expect(screen.getByTestId('media-item-m1')).toHaveAttribute('data-selected', 'true')
    fireEvent.change(screen.getByTestId('media-search'), { target: { value: 'beta' } })
    expect(screen.queryByTestId('media-item-m1')).not.toBeInTheDocument()
    expect(useEditorStore.getState().sourceAssetId).toBe('m1')
  })

  it('locks the narrow-panel toolbar and list flex chain in source', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/editor/MediaBin.tsx'),
      'utf8',
    )
    expect(source).toContain('flex flex-wrap items-center gap-1')
    expect(source).toContain('overflow-x-auto pb-0.5')
    expect(source).toContain('min-h-0 flex-1 space-y-1.5 overflow-y-auto')
    expect(source).toContain('data-testid="media-toolbar"')
  })
})

describe('media row controls', () => {
  it('toggles a favorite with aria-pressed and does not select the row', () => {
    renderLibrary()
    const star = screen.getByRole('button', { name: 'Favorite beta.wav' })
    expect(star).toHaveAttribute('aria-pressed', 'false')
    expect(fireEvent.dragStart(star)).toBe(false)
    fireEvent.click(star)
    expect(useEditorStore.getState().doc.media.find((entry) => entry.id === 'm2')!.favorite).toBe(
      true,
    )
    expect(useEditorStore.getState().sourceAssetId).toBeNull()
    expect(screen.getByRole('button', { name: 'Unfavorite beta.wav' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('opens the folder menu with aria state, moves the asset, and does not select the row', async () => {
    renderLibrary()
    const user = userEvent.setup()
    const trigger = screen.getByRole('button', { name: 'Folder for beta.wav' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(fireEvent.dragStart(trigger)).toBe(false)
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(useEditorStore.getState().sourceAssetId).toBeNull()
    await user.click(await screen.findByRole('menuitem', { name: /B-roll/ }))
    expect(useEditorStore.getState().doc.media.find((entry) => entry.id === 'm2')!.folderId).toBe(
      'f2',
    )
  })

  it('keeps import, relink, remove, proxy, download and quick-add actions available', () => {
    renderLibrary()
    expect(screen.getByRole('button', { name: 'Import' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Relink media file' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Build proxy' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download a copy' })).toBeInTheDocument()
    expect(document.querySelectorAll('input[type="file"]').length).toBeGreaterThan(0)

    const quickAdd = screen.getAllByRole('button', { name: 'Add to timeline' })[0]!
    fireEvent.click(quickAdd)
    const before = useEditorStore
      .getState()
      .doc.project.tracks.find((track) => track.kind === 'video')!.clips.length
    expect(before).toBe(2)

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove from bin' })[0]!)
    expect(useEditorStore.getState().doc.media.some((entry) => entry.id === 'm1')).toBe(false)
  })
})

describe('media folders dialog', () => {
  it('creates, renames and deletes folders with labelled fields and alert errors', async () => {
    renderLibrary()
    fireEvent.click(screen.getByTestId('media-new-folder'))
    const input = screen.getByLabelText('New folder')
    fireEvent.change(input, { target: { value: 'New folder' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }))
    expect(useEditorStore.getState().doc.project.mediaFolders).toHaveLength(3)

    fireEvent.change(input, { target: { value: 'Interviews' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }))
    expect(screen.getByRole('alert')).toHaveTextContent('already exists')

    fireEvent.click(screen.getByRole('button', { name: 'Rename New folder' }))
    const rename = screen.getByLabelText('Rename New folder')
    fireEvent.change(rename, { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(
      useEditorStore.getState().doc.project.mediaFolders!.some((entry) => entry.name === 'Renamed'),
    ).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Delete Renamed' }))
    expect(screen.getByText(/Assets in it will be unfiled/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Renamed' }))
    expect(
      useEditorStore.getState().doc.project.mediaFolders!.some((entry) => entry.name === 'Renamed'),
    ).toBe(false)
    expect(screen.getByRole('button', { name: 'Create folder' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    fireEvent.click(screen.getByTestId('media-new-folder'))
    expect(screen.getByLabelText('New folder')).toHaveValue('')
  })

  it('shows the folder cap and disables creation at the limit', () => {
    const doc = libraryDoc()
    doc.project.mediaFolders = Array.from({ length: 100 }, (_, index) => ({
      id: `f${index}`,
      name: `Folder ${index}`,
    }))
    renderLibrary(doc)
    fireEvent.click(screen.getByTestId('media-new-folder'))
    expect(screen.getByText(/Folder limit reached \(100\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create folder' })).toBeDisabled()
  })

  it('exposes labels and pressed state for toolbar and row controls', () => {
    renderLibrary()
    expect(screen.getByRole('textbox', { name: 'Search media' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Media kind' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Media usage' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Media duration' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Sort media' })).toBeInTheDocument()
    expect(screen.getByTestId('media-favorites')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('media-folder-all')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Favorite beta.wav' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })
})
