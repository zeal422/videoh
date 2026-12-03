// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CAPTION_CACHE_NAME,
  CAPTION_HASH_CACHE_NAME,
  CAPTION_MODEL_FILES,
  CAPTION_MODEL_ID,
  CAPTION_MODEL_REVISION,
} from '../caption-generation'
import { hasCaptionEngineCache, removeCaptionEngineCache } from '../media/caption-cache'

const BASE = `https://huggingface.co/${CAPTION_MODEL_ID}/resolve/${CAPTION_MODEL_REVISION}/`
const COMPLETE = CAPTION_MODEL_FILES.map((file) => BASE + file)

function fakeCaches(urls: string[], options: { has?: boolean; failDelete?: boolean } = {}) {
  return {
    has: vi.fn(async (name: string) => (options.has ?? true) && name === CAPTION_CACHE_NAME),
    open: vi.fn(async () => ({
      match: async (url: string) => (urls.includes(url) ? {} : undefined),
    })),
    delete: vi.fn(async () => {
      if (options.failDelete) throw new Error('blocked')
      return true
    }),
  }
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('caption cache readiness', () => {
  it('is false without Cache Storage', async () => {
    vi.stubGlobal('caches', undefined)
    expect(await hasCaptionEngineCache()).toBe(false)
  })

  it('is false when the cache does not exist', async () => {
    vi.stubGlobal('caches', fakeCaches([], { has: false }))
    expect(await hasCaptionEngineCache()).toBe(false)
  })

  it('is false for a partial cache or a different revision', async () => {
    vi.stubGlobal('caches', fakeCaches(COMPLETE.slice(0, -1)))
    expect(await hasCaptionEngineCache()).toBe(false)

    vi.stubGlobal(
      'caches',
      fakeCaches(COMPLETE.map((url) => url.replace(CAPTION_MODEL_REVISION, 'main'))),
    )
    expect(await hasCaptionEngineCache()).toBe(false)
  })

  it('is true only when every pinned q8 file is cached', async () => {
    vi.stubGlobal('caches', fakeCaches(COMPLETE))
    expect(await hasCaptionEngineCache()).toBe(true)
  })
})

describe('caption cache removal', () => {
  it('deletes the model and hash caches', async () => {
    const fake = fakeCaches(COMPLETE)
    vi.stubGlobal('caches', fake)
    expect(await removeCaptionEngineCache()).toBe(true)
    expect(fake.delete).toHaveBeenCalledWith(CAPTION_CACHE_NAME)
    expect(fake.delete).toHaveBeenCalledWith(CAPTION_HASH_CACHE_NAME)
  })

  it('reports a blocked delete and a missing Cache Storage', async () => {
    vi.stubGlobal('caches', fakeCaches(COMPLETE, { failDelete: true }))
    expect(await removeCaptionEngineCache()).toBe(false)

    vi.stubGlobal('caches', undefined)
    expect(await removeCaptionEngineCache()).toBe(false)
  })
})
