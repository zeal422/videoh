// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const toastMock = vi.hoisted(() => vi.fn())
const listPresetsMock = vi.hoisted(() => vi.fn())
const savePresetMock = vi.hoisted(() => vi.fn())
const updatePresetMock = vi.hoisted(() => vi.fn())
const deletePresetMock = vi.hoisted(() => vi.fn())

vi.mock('@/hooks/use-toast', () => ({ toast: toastMock }))
vi.mock('@/lib/editor/effect-preset-store', () => ({
  listEffectPresets: listPresetsMock,
  saveEffectPreset: savePresetMock,
  updateEffectPreset: updatePresetMock,
  deleteEffectPreset: deletePresetMock,
}))

import { AppliedEffectsSection } from '@/components/editor/effect-controls/AppliedEffectsSection'
import { EffectControlsPanel } from '@/components/editor/effect-controls/EffectControlsPanel'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'
import { useEditorStore } from '../store'
import type { EffectPreset } from '../effect-presets'
import type { Clip, Doc } from '../types'

let h: MockHarness

beforeEach(() => {
  h = installBrowserMocks()
  // Radix Select probes pointer capture on the event target; jsdom lacks it.
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => undefined
  Element.prototype.releasePointerCapture = () => undefined
  Element.prototype.scrollIntoView = () => undefined
  useEditorStore.setState(useEditorStore.getInitialState())
  listPresetsMock.mockResolvedValue([])
  toastMock.mockReset()
  updatePresetMock.mockResolvedValue(undefined)
  savePresetMock.mockResolvedValue(undefined)
  deletePresetMock.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  h.uninstall()
  vi.clearAllMocks()
})

function presetWith(
  entries: EffectPreset['entries'],
  matteSources: EffectPreset['matteSources'] = {},
): EffectPreset {
  return {
    id: 'preset-1',
    name: 'Matte preset',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    favorite: false,
    entries,
    matteSources,
  }
}

function preset(matteSources: EffectPreset['matteSources']): EffectPreset {
  return presetWith([{ id: 'm1', type: 'trackMatte', mode: 'luma' }], matteSources)
}

function matteDoc(): { doc: Doc; clip: Clip } {
  const doc = createDoc()
  const clip = createClip({ id: 'target', start: 0, duration: 2, inPoint: 0 })
  doc.project.tracks = [
    createTrack('video', 1, { id: 'top-a', name: 'Top A' }),
    createTrack('video', 1, { id: 'top-b', name: 'Top B' }),
    createTrack('video', 1, { id: 'v3', clips: [clip] }),
  ]
  useEditorStore.setState({ doc, playhead: 1, selection: clip.id, selections: [clip.id] })
  return { doc, clip }
}

describe('effect preset matte apply (0.37.0)', () => {
  it('installs the explicitly chosen eligible track from the UI map', async () => {
    listPresetsMock.mockResolvedValue([preset({ m1: { offset: 1 } })])
    const { clip } = matteDoc()
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByTestId('effect-preset-apply-preset-1'))
    expect(screen.getByTestId('effect-preset-confirm')).toBeEnabled()

    // The saved offset defaults to Top B; choose Top A instead.
    await user.click(screen.getByRole('combobox', { name: /Matte 1 source track/ }))
    await user.click(await screen.findByRole('option', { name: 'Top A' }))
    await user.click(screen.getByTestId('effect-preset-confirm'))

    const installed = useEditorStore
      .getState()
      .doc.project.tracks.find((track) => track.id === 'v3')!
      .clips.find((candidate) => candidate.id === 'target')!
      .effects?.find((entry) => entry.type === 'trackMatte')
    expect(installed).toMatchObject({ type: 'trackMatte', trackId: 'top-a' })
  })

  it('names each matte selector by its position and saved source', async () => {
    listPresetsMock.mockResolvedValue([
      presetWith(
        [
          { id: 'm1', type: 'trackMatte', mode: 'luma' },
          { id: 'm2', type: 'trackMatte', mode: 'luma' },
        ],
        { m1: { offset: 1 }, m2: { offset: 2 } },
      ),
    ])
    const { clip } = matteDoc()
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByTestId('effect-preset-apply-preset-1'))
    expect(
      screen.getByRole('combobox', { name: 'Matte 1 source track, offset 1' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('combobox', { name: 'Matte 2 source track, offset 2' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Matte 1 offset 1')).toBeInTheDocument()
    expect(screen.getByText('Matte 2 offset 2')).toBeInTheDocument()
  })

  it('refuses an unsupported preset on an adjustment layer before resolving mattes', async () => {
    listPresetsMock.mockResolvedValue([
      presetWith(
        [
          { id: 'm1', type: 'trackMatte', mode: 'luma' },
          { id: 'blur', type: 'motionBlur', shutter: 180 },
        ],
        { m1: { offset: 1 } },
      ),
    ])
    const doc = createDoc()
    const clip = createClip({
      id: 'adj',
      adjustment: true,
      start: 0,
      duration: 2,
      inPoint: 0,
    })
    // No eligible source track: if the allowlist check moved after matte
    // resolution, this fixture would take the missing-source path instead.
    doc.project.tracks = [createTrack('video', 1, { id: 'v2', clips: [clip] })]
    useEditorStore.setState({ doc, playhead: 1 })
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByTestId('effect-preset-apply-preset-1'))
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Preset cannot apply to an adjustment layer',
        description: expect.stringContaining('only support crop and chroma key'),
      }),
    )
    expect(screen.queryByTestId('effect-preset-mattes')).not.toBeInTheDocument()
  })

  it('keeps a crop-only preset available on an adjustment layer', async () => {
    listPresetsMock.mockResolvedValue([presetWith([{ id: 'crop1', type: 'crop', left: 10 }])])
    const doc = createDoc()
    const clip = createClip({
      id: 'adj',
      adjustment: true,
      start: 0,
      duration: 2,
      inPoint: 0,
    })
    doc.project.tracks = [createTrack('video', 1, { id: 'v2', clips: [clip] })]
    useEditorStore.setState({ doc, playhead: 1 })
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByTestId('effect-preset-apply-preset-1'))
    const confirm = screen.getByTestId('effect-preset-confirm')
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    await waitFor(() => {
      const installed = useEditorStore
        .getState()
        .doc.project.tracks.find((track) => track.id === 'v2')!
        .clips.find((candidate) => candidate.id === 'adj')!
      expect(installed.effects).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'crop', left: 10 })]),
      )
    })
  })

  it('requires a new choice when the selected track stops being eligible', async () => {
    listPresetsMock.mockResolvedValue([preset({ m1: { offset: 1 } })])
    const { doc, clip } = matteDoc()
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByTestId('effect-preset-apply-preset-1'))
    // The saved offset chose Top B; Top A is still an eligible alternative.
    expect(screen.getByTestId('effect-preset-confirm')).toBeEnabled()

    act(() => {
      const next = structuredClone(doc)
      next.project.tracks = next.project.tracks.filter((track) => track.id !== 'top-b')
      useEditorStore.setState({ doc: next })
    })
    await waitFor(() => expect(screen.getByTestId('effect-preset-confirm')).toBeDisabled())
    expect(screen.getByText('A chosen track is no longer above this clip.')).toBeInTheDocument()

    await user.click(screen.getByRole('combobox', { name: /Matte 1 source track/ }))
    await user.click(await screen.findByRole('option', { name: 'Top A' }))
    expect(screen.getByTestId('effect-preset-confirm')).toBeEnabled()
  })

  it('blocks confirmation when every eligible matte track disappears', async () => {
    listPresetsMock.mockResolvedValue([preset({ m1: { offset: 1 } })])
    const { doc, clip } = matteDoc()
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByTestId('effect-preset-apply-preset-1'))
    expect(screen.getByTestId('effect-preset-confirm')).toBeEnabled()

    act(() => {
      const next = structuredClone(doc)
      next.project.tracks = next.project.tracks.filter((track) => track.id === 'v3')
      useEditorStore.setState({ doc: next })
    })
    await waitFor(() => expect(screen.getByTestId('effect-preset-confirm')).toBeDisabled())
    expect(screen.getByText('No video or text track is above this clip.')).toBeInTheDocument()
  })
})

describe('effect preset project lifecycle (0.37.0)', () => {
  it('resets a pending chooser when the project is replaced with the same clip id', async () => {
    listPresetsMock.mockResolvedValue([preset({ m1: { offset: 1 } })])
    const doc = createDoc()
    const asset = createMediaAsset({
      kind: 'video',
      name: 'v.mp4',
      duration: 4,
      width: 640,
      height: 360,
      url: 'blob:v',
    })
    const clip = createClip({
      id: 'target',
      mediaId: asset.id,
      start: 0,
      duration: 2,
      inPoint: 0,
    })
    doc.media = [asset]
    doc.project.tracks = [
      createTrack('video', 1, { id: 'top', name: 'Top' }),
      createTrack('video', 1, { id: 'v1', clips: [clip] }),
    ]
    useEditorStore.setState({ doc, playhead: 1, selection: clip.id, selections: [clip.id] })
    render(<EffectControlsPanel clip={clip} trackKind="video" />)
    await screen.findByText('Matte preset')
    fireEvent.click(screen.getByTestId('effect-preset-apply-preset-1'))
    expect(screen.getByTestId('effect-preset-confirm')).toBeInTheDocument()
    act(() => {
      useEditorStore.setState({ projectEpoch: useEditorStore.getState().projectEpoch + 1 })
    })
    await waitFor(() =>
      expect(screen.queryByTestId('effect-preset-confirm')).not.toBeInTheDocument(),
    )
  })
})

describe('effect preset library state (0.37.0)', () => {
  it('shows a retry state when the initial read fails', async () => {
    listPresetsMock
      .mockRejectedValueOnce(new Error('the list is unreadable'))
      .mockResolvedValueOnce([preset({})])
    const { clip } = matteDoc()
    render(<AppliedEffectsSection clip={clip} />)
    await waitFor(() => expect(screen.getByTestId('effect-preset-load-error')).toBeInTheDocument())
    expect(screen.queryByText('No presets yet.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('effect-preset-retry'))
    await screen.findByText('Matte preset')
    expect(screen.queryByTestId('effect-preset-load-error')).not.toBeInTheDocument()
  })

  it('blocks duplicate saves while the first write is pending', async () => {
    let release!: () => void
    savePresetMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve
      }),
    )
    const { clip } = matteDoc()
    clip.effects = [{ id: 'c1', type: 'crop', left: 10 }]
    render(<AppliedEffectsSection clip={clip} />)
    fireEvent.change(screen.getByLabelText('Preset name'), { target: { value: 'Crop' } })
    const save = screen.getByTestId('effect-preset-save')
    fireEvent.click(save)
    fireEvent.click(save)
    expect(savePresetMock).toHaveBeenCalledTimes(1)
    expect(save).toBeDisabled()
    await act(async () => {
      release()
      await Promise.resolve()
    })
    await waitFor(() => expect(save).toBeEnabled())
  })

  it('removes a deleted preset and closes its chooser when refresh fails', async () => {
    listPresetsMock
      .mockResolvedValueOnce([preset({ m1: { offset: 1 } })])
      .mockRejectedValueOnce(new Error('the list is unreadable'))
    const { clip } = matteDoc()
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByTestId('effect-preset-apply-preset-1'))
    expect(screen.getByTestId('effect-preset-confirm')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete Matte preset' }))
    await waitFor(() => expect(screen.queryByText('Matte preset')).not.toBeInTheDocument())
    expect(screen.queryByTestId('effect-preset-confirm')).not.toBeInTheDocument()
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Could not read effect presets' }),
    )
  })

  it('publishes a renamed preset before a failed refresh', async () => {
    listPresetsMock.mockResolvedValue([preset({})])
    const { clip } = matteDoc()
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    listPresetsMock.mockRejectedValueOnce(new Error('the list is unreadable'))
    await user.click(screen.getByRole('button', { name: 'Rename Matte preset' }))
    const input = screen.getByRole('textbox', { name: 'Rename preset' })
    await user.clear(input)
    await user.type(input, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'OK' }))
    await screen.findByText('Renamed')
    expect(screen.queryByText('Matte preset')).not.toBeInTheDocument()
  })
})

describe('effect preset favorite (0.37.0)', () => {
  it('keeps the confirmed favorite state when the refresh fails', async () => {
    let release!: () => void
    updatePresetMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve
      }),
    )
    listPresetsMock
      .mockResolvedValueOnce([preset({})])
      .mockRejectedValueOnce(new Error('the preset list is unreadable'))
    const { clip } = matteDoc()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    fireEvent.click(screen.getByRole('button', { name: 'Favorite Matte preset' }))
    expect(updatePresetMock).toHaveBeenCalledTimes(1)
    await act(async () => {
      release()
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Unfavorite Matte preset' })).toBeInTheDocument(),
    )
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Could not read effect presets' }),
    )
  })

  it('does not close a newer rename session that shares the submitted text', async () => {
    let release!: () => void
    updatePresetMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve
      }),
    )
    listPresetsMock.mockResolvedValue([preset({})])
    const { clip } = matteDoc()
    const user = userEvent.setup()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    await user.click(screen.getByRole('button', { name: 'Rename Matte preset' }))
    const input = screen.getByRole('textbox', { name: 'Rename preset' })
    expect(input).toHaveValue('Matte preset')
    await user.click(screen.getByRole('button', { name: 'OK' }))
    expect(updatePresetMock).toHaveBeenCalledTimes(1)
    // Start the same rename again while the first write is pending. Its draft
    // matches the submitted text, so only a session token can tell them apart.
    await user.click(screen.getByRole('button', { name: 'Rename Matte preset' }))
    await act(async () => {
      release()
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Rename preset' })).toBeInTheDocument(),
    )
  })

  it('ignores a second click while the first favorite write is pending', async () => {
    let release!: () => void
    updatePresetMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve
      }),
    )
    listPresetsMock.mockResolvedValue([preset({})])
    const { clip } = matteDoc()
    render(<AppliedEffectsSection clip={clip} />)
    await screen.findByText('Matte preset')
    const favorite = screen.getByRole('button', { name: 'Favorite Matte preset' })
    fireEvent.click(favorite)
    fireEvent.click(favorite)
    expect(updatePresetMock).toHaveBeenCalledTimes(1)
    expect(updatePresetMock).toHaveBeenCalledWith('preset-1', { favorite: true })
    expect(favorite).toBeDisabled()
    await act(async () => {
      release()
      await Promise.resolve()
    })
    await waitFor(() => expect(favorite).toBeEnabled())
  })
})
