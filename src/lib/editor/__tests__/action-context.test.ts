// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const toastMock = vi.hoisted(() => vi.fn())
const io = vi.hoisted(() => ({
  openProjectFromPicker: vi.fn(),
  pickFiles: vi.fn(),
  importMediaFiles: vi.fn(),
}))
const still = vi.hoisted(() => ({ render: vi.fn(), download: vi.fn() }))

vi.mock('@/hooks/use-toast', () => ({ toast: toastMock }))
vi.mock('@/lib/editor/media/freeze-frame', () => ({ renderFreezeFrame: still.render }))
vi.mock('@/lib/editor/export/mp4', () => ({ downloadBlob: still.download }))
vi.mock('@/lib/editor/project-io', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/editor/project-io')>()
  return {
    ...actual,
    downloadProjectJSON: vi.fn(),
    importMediaFiles: io.importMediaFiles,
    installProject: vi.fn(),
    openProjectFromPicker: io.openProjectFromPicker,
    pickFiles: io.pickFiles,
  }
})

import { createActionContext, exportStillFrameAtPlayhead } from '@/hooks/editor/action-context'
import { createDoc } from '../factories'
import { useEditorStore } from '../store'

/**
 * The browser-bound action context owns File > Open and File > Import. A
 * rejected picker or import must surface a destructive toast instead of
 * becoming an unhandled rejection.
 */
describe('action-context picker failures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports an open-project picker rejection', async () => {
    io.openProjectFromPicker.mockRejectedValueOnce(new Error('picker exploded'))
    createActionContext().openProject()
    await vi.waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith({
        title: 'Open project failed',
        description: 'picker exploded',
        variant: 'destructive',
      }),
    )
  })

  it('reports failures from the full import chain', async () => {
    io.pickFiles.mockRejectedValueOnce(new Error('picker exploded'))
    createActionContext().importMedia()
    await vi.waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith({
        title: 'Import media failed',
        description: 'picker exploded',
        variant: 'destructive',
      }),
    )

    toastMock.mockClear()
    io.pickFiles.mockResolvedValueOnce([new File(['x'], 'a.mp4')])
    io.importMediaFiles.mockRejectedValueOnce(new Error('import exploded'))
    createActionContext().importMedia()
    await vi.waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith({
        title: 'Import media failed',
        description: 'import exploded',
        variant: 'destructive',
      }),
    )
  })
})

describe('export still frame context', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorStore.setState({
      doc: createDoc(),
      docRevision: 0,
      activeSequencePath: [],
      playhead: 0,
      projectEpoch: 0,
    })
  })

  it('refuses when the document changes during the render', async () => {
    still.render.mockImplementationOnce(async () => {
      const current = useEditorStore.getState()
      useEditorStore.setState({
        doc: {
          ...current.doc,
          project: { ...current.doc.project, name: 'Changed during render' },
        },
        docRevision: current.docRevision + 1,
      })
      return new File(['png'], 'still.png', { type: 'image/png' })
    })
    await exportStillFrameAtPlayhead()
    expect(still.download).not.toHaveBeenCalled()
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Export Still Frame failed',
        description: 'The project changed while the frame rendered.',
        variant: 'destructive',
      }),
    )
  })
})
