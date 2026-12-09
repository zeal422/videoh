// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const recordSnapshotMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/editor/autosave-history-store', () => ({
  recordSnapshot: recordSnapshotMock,
}))

import { useAutosaveHistory } from '@/hooks/editor/useAutosaveHistory'
import { createDoc } from '../factories'
import { useEditorStore } from '../store'

const FIVE_MINUTES = 5 * 60 * 1000
const RETRY = 30 * 1000

beforeEach(() => {
  vi.useFakeTimers()
  useEditorStore.setState(useEditorStore.getInitialState())
  recordSnapshotMock.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useAutosaveHistory retry', () => {
  it('retries a failed checkpoint without another edit, bounded', async () => {
    recordSnapshotMock.mockRejectedValue(new Error('IndexedDB aborted'))
    renderHook(() => useAutosaveHistory())
    act(() => useEditorStore.setState({ doc: createDoc() }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIVE_MINUTES)
    })
    expect(recordSnapshotMock).toHaveBeenCalledTimes(1)

    for (let attempt = 2; attempt <= 3; attempt += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RETRY)
      })
      expect(recordSnapshotMock).toHaveBeenCalledTimes(attempt)
    }

    // The retry budget is bounded; no edit means no fourth attempt.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY)
    })
    expect(recordSnapshotMock).toHaveBeenCalledTimes(3)
  })

  it('records the edit that arrived while the initial write was pending, after it rejects', async () => {
    let rejectFirst!: (error: Error) => void
    const firstWrite = new Promise<string | null>((_resolve, reject) => {
      rejectFirst = reject
    })
    recordSnapshotMock.mockReturnValueOnce(firstWrite).mockResolvedValue('snap')
    const first = createDoc()
    renderHook(() => useAutosaveHistory())
    act(() => useEditorStore.setState({ doc: first }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIVE_MINUTES)
    })
    expect(recordSnapshotMock.mock.calls[0]?.[0].doc).toBe(first)

    const second = createDoc()
    second.project.name = 'Edited while the write was pending'
    act(() => useEditorStore.setState({ doc: second }))

    await act(async () => {
      rejectFirst(new Error('IndexedDB aborted'))
      await Promise.resolve()
    })
    // The edit scheduled its own checkpoint before the rejection landed; its
    // five-minute flush must record the newer doc, not the failed one.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIVE_MINUTES)
    })
    expect(recordSnapshotMock).toHaveBeenCalledTimes(2)
    expect(recordSnapshotMock.mock.calls[1]?.[0].doc).toBe(second)
  })

  it('records the edit that arrived while the initial write was pending, after it resolves', async () => {
    let resolveFirst!: (id: string | null) => void
    const firstWrite = new Promise<string | null>((resolve) => {
      resolveFirst = resolve
    })
    recordSnapshotMock.mockReturnValueOnce(firstWrite).mockResolvedValue('snap')
    const first = createDoc()
    renderHook(() => useAutosaveHistory())
    act(() => useEditorStore.setState({ doc: first }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIVE_MINUTES)
    })
    expect(recordSnapshotMock.mock.calls[0]?.[0].doc).toBe(first)

    const second = createDoc()
    second.project.name = 'Edited while the write was pending'
    act(() => useEditorStore.setState({ doc: second }))
    await act(async () => {
      resolveFirst('snap')
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIVE_MINUTES)
    })
    expect(recordSnapshotMock).toHaveBeenCalledTimes(2)
    expect(recordSnapshotMock.mock.calls[1]?.[0].doc).toBe(second)
  })

  it('retries with the document that arrived while the failed write was pending', async () => {
    recordSnapshotMock.mockRejectedValue(new Error('IndexedDB aborted'))
    const first = createDoc()
    renderHook(() => useAutosaveHistory())
    act(() => useEditorStore.setState({ doc: first }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FIVE_MINUTES)
    })
    expect(recordSnapshotMock.mock.calls[0]?.[0].doc).toBe(first)

    const second = createDoc()
    second.project.name = 'Edited while pending'
    act(() => useEditorStore.setState({ doc: second }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY)
    })
    expect(recordSnapshotMock).toHaveBeenCalledTimes(2)
    expect(recordSnapshotMock.mock.calls[1]?.[0].doc).toBe(second)
  })
})
