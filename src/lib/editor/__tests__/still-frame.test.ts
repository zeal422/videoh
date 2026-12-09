import { describe, expect, it, vi } from 'vitest'
import { createClip, createDoc, createMediaAsset, createTrack } from '../factories'
import { renderFreezeFrame } from '../media/freeze-frame'
import {
  canExportStillFrame,
  planFreezeFrame,
  planStillFrame,
  stillFrameFileName,
} from '../freeze-plan'
import type { Doc } from '../types'

function docWithOfflineClip(): Doc {
  const doc = createDoc()
  const asset = createMediaAsset({
    kind: 'video',
    name: 'missing.mp4',
    duration: 10,
    url: '',
  })
  asset.missing = true
  const track = createTrack('video', 1, {
    clips: [createClip({ id: 'c1', mediaId: asset.id, start: 0, duration: 3 })],
  })
  doc.media = [asset]
  doc.project.tracks = [track]
  return doc
}

describe('planStillFrame (0.37.0)', () => {
  it('allows an empty frame while Freeze Frame keeps refusing it', () => {
    const doc = createDoc()
    expect(planFreezeFrame(doc, [], 1)).toEqual({ ok: false, reason: 'empty' })
    expect(planStillFrame(doc, [], 1)).toEqual({ ok: true })
    expect(canExportStillFrame(doc, [], 1)).toBe(true)
  })

  it('refuses a non-finite time', () => {
    expect(planStillFrame(createDoc(), [], Number.NaN)).toEqual({ ok: false, reason: 'empty' })
    expect(planStillFrame(createDoc(), [], Number.POSITIVE_INFINITY)).toEqual({
      ok: false,
      reason: 'empty',
    })
  })

  it('refuses a missing active sequence', () => {
    expect(planStillFrame(createDoc(), ['missing'], 1)).toEqual({
      ok: false,
      reason: 'no-sequence',
    })
  })

  it('refuses a visible offline source', () => {
    expect(planStillFrame(docWithOfflineClip(), [], 1)).toEqual({ ok: false, reason: 'offline' })
  })
})

describe('stillFrameFileName', () => {
  it('strips Windows-hostile characters and colons', () => {
    const name = stillFrameFileName('A/B: C?', 61.5)
    expect(name).toBe('AB-C-1-01.5.png')
    expect(name).not.toMatch(/[:/\\?*"<>|]/)
  })
})

describe('opaque still output', () => {
  it('fills the PNG canvas black before drawing the composite and encoding it', async () => {
    const operations: string[] = []
    const contextOptions: Array<{ alpha?: boolean } | undefined> = []
    const makeContext = (alpha: boolean) =>
      new Proxy(
        {},
        {
          get(_target, property) {
            return (...args: unknown[]) => {
              operations.push(
                `${alpha ? 'png' : 'render'}:${String(property)}(${args.map(String).join(',')})`,
              )
            }
          },
          set(_target, property, value) {
            operations.push(`${alpha ? 'png' : 'render'}:set:${String(property)}=${String(value)}`)
            return true
          },
        },
      )
    const makeCanvas = () => ({
      width: 0,
      height: 0,
      getContext(_type: string, options?: { alpha?: boolean }) {
        contextOptions.push(options)
        return makeContext(options?.alpha === false)
      },
      toBlob(callback: (blob: Blob | null) => void, type?: string) {
        operations.push(`toBlob:${type}`)
        callback(new Blob(['png'], { type: 'image/png' }))
      },
    })
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        expect(tag).toBe('canvas')
        return makeCanvas()
      },
    })
    try {
      const file = await renderFreezeFrame(createDoc(), [], 1)
      const fill = operations.indexOf('png:set:fillStyle=#000000')
      const rect = operations.indexOf('png:fillRect(0,0,1920,1080)')
      const composite = operations.findIndex((entry) => entry.startsWith('png:drawImage('))
      const encode = operations.indexOf('toBlob:image/png')
      expect(fill).toBeGreaterThan(-1)
      expect(rect).toBeGreaterThan(fill)
      expect(composite).toBeGreaterThan(rect)
      expect(encode).toBeGreaterThan(composite)
      // The encode surface is opaque; the composited frame may keep alpha.
      expect(contextOptions).toEqual([{ alpha: true }, { alpha: false }])
      expect(file.type).toBe('image/png')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
