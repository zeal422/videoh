import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  bumpProjectGeneration,
  confirmDirtyInstall,
  currentDocRevision,
  DirtyConfirmError,
  openBundleFile,
  openProjectFile,
  recheckDirtyInstall,
  restoreAutosaveProject,
  setDirtyConfirmHandler,
} from '../project-io'
import { createDoc } from '../factories'
import { serializeDoc } from '../serialization'
import { useEditorStore } from '../store'

const toastMock = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-toast', () => ({ toast: toastMock }))

afterEach(() => {
  setDirtyConfirmHandler(null)
  toastMock.mockClear()
})

describe('dirty install guard (0.37.0)', () => {
  it('lets a clean document proceed without a handler', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: false })
    await expect(confirmDirtyInstall('Open Project')).resolves.toBe(true)
  })

  it('fails closed for a dirty document when no dialog is hosted', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true })
    await expect(confirmDirtyInstall('Open Project')).rejects.toBeInstanceOf(DirtyConfirmError)
  })

  it('turns a rejected dialog into a typed error instead of a cancel', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true })
    setDirtyConfirmHandler(() => Promise.reject(new Error('dialog crashed')))
    await expect(confirmDirtyInstall('Open Project')).rejects.toMatchObject({
      name: 'DirtyConfirmError',
      message: expect.stringContaining('confirmation failed'),
    })
  })

  it.each([
    ['missing', () => setDirtyConfirmHandler(null)],
    ['rejecting', () => setDirtyConfirmHandler(() => Promise.reject(new Error('dialog crashed')))],
  ])('does not install after a %s confirmation and reports the failure', async (_label, arm) => {
    const before = createDoc()
    before.project.name = 'Before'
    useEditorStore.setState({ doc: before, dirty: true })
    const next = createDoc()
    next.project.name = 'Next'
    const file = new File([JSON.stringify(serializeDoc(next))], 'next.veproj.json')
    arm()
    await expect(openProjectFile(file)).resolves.toBeUndefined()
    expect(useEditorStore.getState().doc.project.id).toBe(before.project.id)
    expect(toastMock).toHaveBeenCalledWith({
      title: 'Load failed',
      description: expect.stringContaining('left unchanged'),
      variant: 'destructive',
    })
  })

  it('invalidates an older open when New Project bumps the generation', async () => {
    const before = createDoc()
    before.project.name = 'Before'
    useEditorStore.setState({ doc: before, dirty: true })
    let resolveConfirm!: (ok: boolean) => void
    setDirtyConfirmHandler(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve
        }),
    )
    const next = createDoc()
    next.project.name = 'Next'
    const pending = openProjectFile(
      new File([JSON.stringify(serializeDoc(next))], 'next.veproj.json'),
    )
    await vi.waitFor(() => expect(typeof resolveConfirm).toBe('function'))
    // New Project does this before its first await, so the older open can no
    // longer be current when its confirmation resolves.
    bumpProjectGeneration()
    resolveConfirm(true)
    await expect(pending).resolves.toBeUndefined()
    expect(useEditorStore.getState().doc.project.id).toBe(before.project.id)
    expect(toastMock).not.toHaveBeenCalled()
  })

  it('does not restore an autosave after a missing confirmation', async () => {
    const before = createDoc()
    useEditorStore.setState({ doc: before, dirty: true })
    await expect(restoreAutosaveProject({ doc: createDoc(), warnings: [] })).rejects.toBeInstanceOf(
      DirtyConfirmError,
    )
    expect(useEditorStore.getState().doc.project.id).toBe(before.project.id)
  })

  it('does not import a bundle after a missing confirmation', async () => {
    const before = createDoc()
    useEditorStore.setState({ doc: before, dirty: true })
    await expect(
      openBundleFile(new File(['not a zip'], 'next.vebundle.zip')),
    ).rejects.toBeInstanceOf(DirtyConfirmError)
    expect(useEditorStore.getState().doc.project.id).toBe(before.project.id)
  })

  it('asks the shared dialog and honors a refusal', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true })
    const handler = vi.fn(async () => false)
    setDirtyConfirmHandler(handler)
    await expect(confirmDirtyInstall('Open Project')).resolves.toBe(false)
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Open Project' }))
  })

  it('rechecks the revision and asks again only when the document changed', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true, docRevision: 4 })
    const handler = vi.fn(async () => true)
    setDirtyConfirmHandler(handler)
    await expect(recheckDirtyInstall('Open Project', 4)).resolves.toBe(4)
    expect(handler).not.toHaveBeenCalled()
    useEditorStore.setState({ docRevision: 5 })
    await expect(recheckDirtyInstall('Open Project', 4)).resolves.toBe(5)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(currentDocRevision()).toBe(5)
  })

  it('asks again when an edit lands while the first discard dialog is open', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true, docRevision: 4 })
    let calls = 0
    const handler = vi.fn(async () => {
      calls += 1
      if (calls === 1) useEditorStore.setState({ docRevision: 5 })
      return true
    })
    setDirtyConfirmHandler(handler)
    const revision = currentDocRevision()
    await expect(confirmDirtyInstall('Open Project')).resolves.toBe(true)
    // The caller rechecks after the first dialog. The edit made while it was
    // open means the install needs a second confirmation.
    await expect(recheckDirtyInstall('Open Project', revision)).resolves.toBe(5)
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('recheck honors a refused second confirmation', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true, docRevision: 5 })
    const handler = vi.fn(async () => false)
    setDirtyConfirmHandler(handler)
    await expect(recheckDirtyInstall('Open Project', 4)).resolves.toBeNull()
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('recheck proceeds without a dialog when the document is clean', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: false, docRevision: 5 })
    const handler = vi.fn(async () => false)
    setDirtyConfirmHandler(handler)
    await expect(recheckDirtyInstall('Open Project', 4)).resolves.toBe(5)
    expect(handler).not.toHaveBeenCalled()
  })

  it('recheck surfaces a missing dialog when the revision changed', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true, docRevision: 5 })
    await expect(recheckDirtyInstall('Open Project', 4)).rejects.toBeInstanceOf(DirtyConfirmError)
  })

  it('asks again when the revision changes while the confirmation is pending', async () => {
    useEditorStore.setState({ doc: createDoc(), dirty: true, docRevision: 5 })
    let calls = 0
    const handler = vi.fn(async () => {
      calls += 1
      if (calls === 1) useEditorStore.setState({ docRevision: 6 })
      return true
    })
    setDirtyConfirmHandler(handler)
    await expect(recheckDirtyInstall('Open Project', 4)).resolves.toBe(6)
    expect(handler).toHaveBeenCalledTimes(2)
  })
})
