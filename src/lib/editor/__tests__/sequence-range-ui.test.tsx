// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { SequenceRange } from '@/components/editor/timeline/SequenceRange'
import { useEditorKeyboard } from '@/hooks/editor/useEditorKeyboard'
import { createClip, createDoc, createMediaAsset } from '@/lib/editor/factories'
import { useEditorStore } from '@/lib/editor/store'
import { installBrowserMocks, type MockHarness } from './mocks/browser-mocks'

let h: MockHarness

function rangeDoc() {
  const doc = createDoc()
  const asset = createMediaAsset({ id: 'ma', kind: 'video', name: 'a.mp4', duration: 10 })
  doc.media = [asset]
  doc.project.tracks[0]!.clips = [
    createClip({ id: 'c1', mediaId: 'ma', start: 0, duration: 10, inPoint: 0 }),
  ]
  return doc
}

function Harness() {
  useEditorKeyboard(() => {})
  return <SequenceRange pxPerSec={100} />
}

beforeEach(() => {
  h = installBrowserMocks()
  document.body.innerHTML = ''
  useEditorStore.setState(useEditorStore.getInitialState())
})

afterEach(() => {
  cleanup()
  h.uninstall()
})

describe('sequence range ruler UI (0.33.0)', () => {
  it('shows the full-sequence work area before any mark exists', () => {
    useEditorStore.setState({ doc: rangeDoc() })
    render(<SequenceRange pxPerSec={100} />)
    expect(screen.getByTestId('sequence-range-band')).toBeInTheDocument()
    expect(screen.getByTestId('sequence-range-body')).toBeInTheDocument()
    expect(screen.getByTestId('sequence-range-in')).toHaveAttribute('data-range-time', '0')
    expect(screen.getByTestId('sequence-range-out')).toHaveAttribute('data-range-time', '10')
  })

  it('does not create marks or undo history when the full-sequence bar is dragged', () => {
    useEditorStore.setState({ doc: rangeDoc() })
    const before = useEditorStore.getState().past.length
    render(<SequenceRange pxPerSec={100} />)

    const body = screen.getByTestId('sequence-range-body')
    fireEvent.pointerDown(body, { button: 0, clientX: 200, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 400, pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })

    const state = useEditorStore.getState()
    expect(state.doc.project.sequenceIn).toBeUndefined()
    expect(state.doc.project.sequenceOut).toBeUndefined()
    expect(state.past.length).toBe(before)

    // The keyboard path is a no-op too: a full bar has nowhere to slide.
    fireEvent.keyDown(body, { key: 'ArrowRight' })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeUndefined()
    expect(useEditorStore.getState().doc.project.sequenceOut).toBeUndefined()
    expect(useEditorStore.getState().past.length).toBe(before)
  })

  it('slides the whole work area from the bar body with one undo entry', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    const before = useEditorStore.getState().past.length
    render(<SequenceRange pxPerSec={100} />)

    const body = screen.getByTestId('sequence-range-body')
    fireEvent.pointerDown(body, { button: 0, clientX: 200, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 250, pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })

    const state = useEditorStore.getState()
    expect(state.doc.project.sequenceIn).toBeCloseTo(1.5)
    expect(state.doc.project.sequenceOut).toBeCloseTo(5.5)
    expect(state.past.length).toBe(before + 1)
  })

  it('clamps a body slide at the sequence start and keeps the range length', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    render(<SequenceRange pxPerSec={100} />)

    const body = screen.getByTestId('sequence-range-body')
    fireEvent.pointerDown(body, { button: 0, clientX: 200, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: -800, pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })

    const state = useEditorStore.getState()
    expect(state.doc.project.sequenceIn).toBe(0)
    expect(state.doc.project.sequenceOut).toBe(4)

    // Sliding left from the sequence start is a no-op, not a negative mark.
    fireEvent.keyDown(body, { key: 'ArrowLeft' })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBe(0)
    expect(useEditorStore.getState().doc.project.sequenceOut).toBe(4)
  })

  it('moves the whole range from the bar keyboard path', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    render(<SequenceRange pxPerSec={100} />)
    const frame = 1 / doc.project.fps

    const body = screen.getByTestId('sequence-range-body')
    fireEvent.keyDown(body, { key: 'ArrowRight' })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1 + frame)
    expect(useEditorStore.getState().doc.project.sequenceOut).toBeCloseTo(5 + frame)

    fireEvent.keyDown(body, { key: 'ArrowLeft', shiftKey: true })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1 + frame - 5 * frame)
    expect(useEditorStore.getState().doc.project.sequenceOut).toBeCloseTo(5 + frame - 5 * frame)
  })

  it('creates marks when either default handle is dragged', () => {
    useEditorStore.setState({ doc: rangeDoc() })
    const before = useEditorStore.getState().past.length
    render(<SequenceRange pxPerSec={100} />)

    const inHandle = screen.getByTestId('sequence-range-in')
    fireEvent.pointerDown(inHandle, { button: 0, clientX: 0, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 100, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 100, pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1)

    const outHandle = screen.getByTestId('sequence-range-out')
    fireEvent.pointerDown(outHandle, { button: 0, clientX: 1000, pointerId: 2 })
    fireEvent.pointerMove(window, { clientX: 800, pointerId: 2 })
    fireEvent.pointerUp(window, { clientX: 800, pointerId: 2 })
    expect(useEditorStore.getState().doc.project.sequenceOut).toBeCloseTo(8)
    expect(useEditorStore.getState().past.length).toBe(before + 2)
  })

  it('renders the band and both handles from the persisted range', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    render(<SequenceRange pxPerSec={100} />)
    expect(screen.getByTestId('sequence-range-band')).toBeInTheDocument()
    expect(screen.getByTestId('sequence-range-in')).toHaveAttribute('data-range-time', '1')
    expect(screen.getByTestId('sequence-range-out')).toHaveAttribute('data-range-time', '5')
  })

  it('hides the range in a child sequence', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc, activeSequencePath: ['seq1'] })
    render(<SequenceRange pxPerSec={100} />)
    expect(screen.queryByTestId('sequence-range-in')).not.toBeInTheDocument()
  })

  it('drags the In handle through one transient undo entry', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    render(<SequenceRange pxPerSec={100} />)
    const before = useEditorStore.getState().past.length
    const handle = screen.getByTestId('sequence-range-in')
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 150, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 150, pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1.5)
    expect(useEditorStore.getState().past.length).toBe(before + 1)
  })

  it('cancels a drag when the timeline zoom changes', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    const before = useEditorStore.getState().past.length
    const { rerender } = render(<SequenceRange pxPerSec={100} />)
    const handle = screen.getByTestId('sequence-range-in')
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 150, pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1.5)

    rerender(<SequenceRange pxPerSec={200} />)
    fireEvent.pointerMove(window, { clientX: 160, pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBe(1)
    expect(useEditorStore.getState().past.length).toBe(before)
    fireEvent.pointerUp(window, { pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBe(1)
  })

  it('cancels a zoomed drag that is released without another move', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    const before = useEditorStore.getState().past.length
    const { rerender } = render(<SequenceRange pxPerSec={100} />)
    const handle = screen.getByTestId('sequence-range-in')
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 150, pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1.5)

    // No pointermove after the zoom: the release must still cancel rather than
    // commit the transient captured at the old scale.
    rerender(<SequenceRange pxPerSec={200} />)
    fireEvent.pointerUp(window, { pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBe(1)
    expect(useEditorStore.getState().past.length).toBe(before)
  })

  it('cancels a drag on pointercancel', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    render(<SequenceRange pxPerSec={100} />)
    const handle = screen.getByTestId('sequence-range-in')
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 150, pointerId: 1 })
    fireEvent.pointerCancel(window, { pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBe(1)
  })

  it('routes plain I/O to the source and Shift+I/O to the sequence', () => {
    const doc = rangeDoc()
    useEditorStore.setState({
      doc,
      playhead: 3,
      sourceAssetId: 'ma',
      sourcePlayhead: 2,
    })
    render(<Harness />)

    fireEvent.keyDown(window, { key: 'i' })
    expect(useEditorStore.getState().sourceIn).toBe(2)
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeUndefined()

    fireEvent.keyDown(window, { key: 'I', shiftKey: true })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBe(3)
    expect(useEditorStore.getState().sourceIn).toBe(2)

    fireEvent.keyDown(window, { key: 'O', shiftKey: true })
    expect(useEditorStore.getState().doc.project.sequenceOut).toBeCloseTo(3 + 1 / 30)
  })

  it('marks the sequence with plain I/O when no source is loaded', () => {
    useEditorStore.setState({ doc: rangeDoc(), playhead: 3 })
    render(<Harness />)
    fireEvent.keyDown(window, { key: 'i' })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBe(3)
    fireEvent.keyDown(window, { key: 'o' })
    expect(useEditorStore.getState().doc.project.sequenceOut).toBeCloseTo(3 + 1 / 30)
  })

  it('nudges a focused handle with the arrow keys', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    render(<SequenceRange pxPerSec={100} />)
    const handle = screen.getByTestId('sequence-range-in')
    handle.focus()
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1 + 1 / 30)
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1 - 4 / 30)
  })

  it('does not apply a pending drag to a newly installed project', () => {
    const first = rangeDoc()
    first.project.sequenceIn = 1
    first.project.sequenceOut = 5
    useEditorStore.setState({ doc: first })
    render(<SequenceRange pxPerSec={100} />)
    const handle = screen.getByTestId('sequence-range-out')
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 })

    const second = rangeDoc()
    second.project.sequenceOut = 8
    act(() => {
      useEditorStore.getState().replaceDoc(second)
    })
    fireEvent.pointerMove(window, { clientX: 150, pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceOut).toBe(8)
  })

  it('measures a body drag against the ruler when the timeline scrolls', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    render(
      <div data-ruler data-testid="ruler-shell" className="relative">
        <SequenceRange pxPerSec={100} />
      </div>,
    )
    const ruler = screen.getByTestId('ruler-shell')
    let left = 0
    ruler.getBoundingClientRect = () =>
      ({ left, top: 0, bottom: 0, right: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect
    const body = screen.getByTestId('sequence-range-body')

    fireEvent.pointerDown(body, { button: 0, clientX: 200, pointerId: 1 })
    left = -40
    fireEvent.pointerMove(window, { clientX: 208, pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })

    // 8px pointer movement plus 40px of scroll at 100px/s = 0.48s.
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1.48)
    expect(useEditorStore.getState().doc.project.sequenceOut).toBeCloseTo(5.48)
  })

  it('ignores a second pointer while a handle drag is live', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    const before = useEditorStore.getState().past.length
    render(<SequenceRange pxPerSec={100} />)

    const inHandle = screen.getByTestId('sequence-range-in')
    const outHandle = screen.getByTestId('sequence-range-out')
    fireEvent.pointerDown(inHandle, { button: 0, clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 150, pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceIn).toBeCloseTo(1.5)

    // A second finger on the other handle must not cancel the first gesture.
    fireEvent.pointerDown(outHandle, { button: 0, clientX: 500, pointerId: 2 })
    fireEvent.pointerMove(window, { clientX: 200, pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })

    const state = useEditorStore.getState()
    expect(state.doc.project.sequenceIn).toBeCloseTo(2)
    expect(state.doc.project.sequenceOut).toBeCloseTo(5)
    expect(state.past.length).toBe(before + 1)
  })

  it('retires a pending handle drag when the range hides', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 1
    doc.project.sequenceOut = 5
    useEditorStore.setState({ doc })
    const before = useEditorStore.getState().past.length
    render(<SequenceRange pxPerSec={100} />)

    const outHandle = screen.getByTestId('sequence-range-out')
    fireEvent.pointerDown(outHandle, { button: 0, clientX: 500, pointerId: 1 })
    act(() => {
      useEditorStore.setState({ activeSequencePath: ['seq1'] })
    })
    expect(screen.queryByTestId('sequence-range-in')).not.toBeInTheDocument()

    fireEvent.pointerMove(window, { clientX: 550, pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })
    expect(useEditorStore.getState().doc.project.sequenceOut).toBe(5)
    expect(useEditorStore.getState().past.length).toBe(before)
  })

  it('keeps both minimum-range handles reachable with outward hit targets', () => {
    const doc = rangeDoc()
    doc.project.sequenceIn = 0
    doc.project.sequenceOut = 1 / doc.project.fps
    useEditorStore.setState({ doc })
    render(<SequenceRange pxPerSec={100} />)

    const inHandle = screen.getByTestId('sequence-range-in')
    const outHandle = screen.getByTestId('sequence-range-out')
    // A 16px hit target keeps the 8px visual cap at the mark while the
    // extension points away from the other handle.
    expect(inHandle.style.width).toBe('16px')
    expect(outHandle.style.width).toBe('16px')
    expect(parseFloat(inHandle.style.left)).toBeCloseTo(-12)
    expect(parseFloat(outHandle.style.left)).toBeCloseTo((1 / doc.project.fps) * 100 - 4)
    // The In is painted after the Out, so the clipped start cap stays on top.
    expect(outHandle.compareDocumentPosition(inHandle) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(inHandle.querySelector('span')?.className).toContain('w-2')
    expect(outHandle.querySelector('span')?.className).toContain('w-2')
  })
})
