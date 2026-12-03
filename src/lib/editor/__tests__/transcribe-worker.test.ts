// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The transcription worker's protocol, single-threaded WASM selection, the
 * prepare mode, and progress aggregation. The model is always mocked; no test
 * downloads bytes or touches a GPU.
 */

const state = vi.hoisted(() => ({
  env: {
    allowLocalModels: true,
    allowRemoteModels: false,
    useBrowserCache: false,
    backends: {
      onnx: {
        wasm: {
          numThreads: 4,
          wasmPaths: 'https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/' as unknown,
        },
      },
    },
  },
  pipelineCalls: [] as { task: string; model: string; options: Record<string, unknown> }[],
  inference: [] as { audio: Float32Array; options: Record<string, unknown> }[],
  pipelineImpl: null as null | ((options: Record<string, unknown>) => Promise<unknown>),
  transcriber: null as null | ((audio: Float32Array, options: Record<string, unknown>) => unknown),
}))

vi.mock('@huggingface/transformers', () => ({
  env: state.env,
  pipeline: async (
    task: string,
    model: string,
    options: Record<string, unknown>,
  ): Promise<unknown> => {
    state.pipelineCalls.push({ task, model, options })
    if (state.pipelineImpl) return state.pipelineImpl(options)
    return state.transcriber
  },
}))

import {
  handlePrepare,
  handleTranscribe,
  MAX_TRANSCRIBE_SAMPLES,
  type TranscribeMessage,
} from '../media/transcribe-worker'
import {
  CAPTION_CACHE_NAME,
  CAPTION_MODEL_FILES,
  CAPTION_MODEL_ID,
  CAPTION_MODEL_REVISION,
} from '../caption-generation'

const posted: TranscribeMessage[] = []

const audio = () => new Float32Array(16_000)

const MODEL_BASE = `https://huggingface.co/${CAPTION_MODEL_ID}/resolve/${CAPTION_MODEL_REVISION}/`
const COMPLETE_CACHE = CAPTION_MODEL_FILES.map((file) => MODEL_BASE + file)

function stubCache(urls: string[]): void {
  vi.stubGlobal('caches', {
    has: async (name: string) => name === CAPTION_CACHE_NAME,
    open: async () => ({
      match: async (url: string) => (urls.includes(url) ? {} : undefined),
    }),
    delete: async () => true,
  })
}

async function run(overrides: Record<string, unknown> = {}): Promise<void> {
  await handleTranscribe({
    type: 'transcribe',
    audio: audio(),
    sampleRate: 16_000,
    language: 'english',
    modelId: 'onnx-community/whisper-base_timestamped',
    ...overrides,
  } as never)
}

async function prepare(overrides: Record<string, unknown> = {}): Promise<void> {
  await handlePrepare({
    type: 'prepare',
    modelId: 'onnx-community/whisper-base_timestamped',
    ...overrides,
  } as never)
}

beforeEach(() => {
  posted.length = 0
  state.pipelineCalls.length = 0
  state.inference.length = 0
  state.pipelineImpl = null
  state.transcriber = (input, options) => {
    state.inference.push({ audio: input, options })
    return { text: ' hello', chunks: [{ text: ' hello', timestamp: [0, 1] }] }
  }
  state.env.allowLocalModels = true
  state.env.allowRemoteModels = false
  state.env.useBrowserCache = false
  state.env.backends.onnx.wasm.numThreads = 4
  state.env.backends.onnx.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/'
  Object.defineProperty(self, 'postMessage', {
    configurable: true,
    value: (message: TranscribeMessage) => {
      posted.push(message)
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('transcribe worker input validation', () => {
  it('rejects missing, non-Float32, empty, and zero-length audio without loading the model', async () => {
    await run({ audio: null })
    await run({ audio: 'audio' })
    await run({ audio: new Float32Array(0) })
    expect(posted).toEqual([
      { type: 'error', code: 'empty', message: 'No audio reached the speech recognizer.' },
      { type: 'error', code: 'empty', message: 'No audio reached the speech recognizer.' },
      { type: 'error', code: 'empty', message: 'No audio reached the speech recognizer.' },
    ])
    expect(state.pipelineCalls).toHaveLength(0)
  })

  it('requires an explicit curated language before loading the model', async () => {
    await run({ language: null })
    await run({ language: '' })
    await run({ language: 'fr' })
    expect(posted.map((message) => message.type === 'error' && message.code)).toEqual([
      'invalid-language',
      'invalid-language',
      'invalid-language',
    ])
    expect(state.pipelineCalls).toHaveLength(0)
  })

  it('rejects a non-16 kHz sample rate and an unknown model', async () => {
    await run({ sampleRate: 48_000 })
    await run({ modelId: 'other/model' })
    await prepare({ modelId: 'other/model' })
    expect(posted.map((message) => message.type === 'error' && message.code)).toEqual([
      'empty',
      'model',
      'model',
    ])
    expect(state.pipelineCalls).toHaveLength(0)

    const original = globalThis.WebAssembly
    vi.stubGlobal('WebAssembly', undefined)
    try {
      const before = posted.length
      await run()
      await prepare()
      expect(
        posted.slice(before).map((message) => message.type === 'error' && message.code),
      ).toEqual(['unsupported', 'unsupported'])
    } finally {
      vi.stubGlobal('WebAssembly', original)
    }
    expect(state.pipelineCalls).toHaveLength(0)
  })

  it('rejects audio over the 30-minute sample count before loading the model', async () => {
    const oversized = new Proxy(new Float32Array(1), {
      get(target, prop) {
        if (prop === 'length') return MAX_TRANSCRIBE_SAMPLES + 1
        return Reflect.get(target, prop)
      },
      getPrototypeOf() {
        return Float32Array.prototype
      },
    })
    await run({ audio: oversized })
    expect(posted).toEqual([
      {
        type: 'error',
        code: 'runtime',
        message: 'Caption audio is too long. Use a sequence of 30 minutes or less.',
      },
    ])
    expect(state.pipelineCalls).toHaveLength(0)
  })
})

describe('transcribe worker WASM configuration', () => {
  it('loads single-threaded WASM with self-hosted paths and passes the result through', async () => {
    await run({ language: 'french' })
    expect(state.pipelineCalls).toHaveLength(1)
    const call = state.pipelineCalls[0]!
    expect(call.task).toBe('automatic-speech-recognition')
    expect(call.model).toBe('onnx-community/whisper-base_timestamped')
    expect(call.options).toMatchObject({
      device: 'wasm',
      revision: '608c49e61301901684bc36cac8f74b95ff6b5a8e',
      dtype: 'q8',
    })
    expect(state.env.allowLocalModels).toBe(false)
    expect(state.env.allowRemoteModels).toBe(true)
    expect(state.env.useBrowserCache).toBe(true)
    expect(state.env.backends.onnx.wasm.numThreads).toBe(1)
    expect(state.env.backends.onnx.wasm.wasmPaths).toBe('/ort/')
    expect(state.inference).toHaveLength(1)
    expect(state.inference[0]!.options).toMatchObject({
      language: 'french',
      return_timestamps: 'word',
      chunk_length_s: 30,
    })
    expect(posted.map((message) => message.type)).toEqual(['progress', 'result'])
    expect(posted[0]).toMatchObject({ type: 'progress', phase: 'warmup', progress: 1 })
    expect(posted[1]).toMatchObject({
      type: 'result',
      result: { text: ' hello', chunks: [{ text: ' hello', timestamp: [0, 1] }] },
    })
  })
})

describe('caption setup prepare mode', () => {
  it('loads the model, reports progress, and posts ready without running inference', async () => {
    stubCache(COMPLETE_CACHE)
    state.pipelineImpl = async (options) => {
      const progress = options.progress_callback as (info: Record<string, unknown>) => void
      progress({ status: 'progress', file: 'encoder.onnx', loaded: 10, total: 100 })
      return state.transcriber
    }
    await prepare()
    expect(state.pipelineCalls).toHaveLength(1)
    expect(state.inference).toHaveLength(0)
    expect(posted.map((message) => message.type)).toEqual(['progress', 'ready'])
    expect(posted[0]).toMatchObject({
      type: 'progress',
      phase: 'download',
      loaded: 10,
      file: 'encoder.onnx',
    })
    expect(posted[0]!.type === 'progress' && posted[0]!.total).toBeUndefined()
    expect(posted[1]).toEqual({ type: 'ready' })
  })

  it('does not report ready when the cache is incomplete', async () => {
    stubCache([])
    state.pipelineImpl = async () => state.transcriber
    await prepare()
    expect(posted).toEqual([
      {
        type: 'error',
        code: 'model',
        message:
          'The speech-to-text files could not be saved in the browser. Free some space and try again.',
      },
    ])
  })

  it('reports a storage failure during setup', async () => {
    state.pipelineImpl = async () => {
      throw new Error('QuotaExceededError: storage is full')
    }
    await prepare()
    expect(posted[posted.length - 1]).toMatchObject({
      type: 'error',
      code: 'model',
      message:
        'Browser storage is full or unavailable, so the speech-to-text file could not be saved. Free some space and try again.',
    })
  })
})

describe('transcribe worker progress and errors', () => {
  it('aggregates downloaded bytes without claiming a total when the aggregate stream is absent', async () => {
    state.pipelineImpl = async (options) => {
      const progress = options.progress_callback as (info: Record<string, unknown>) => void
      progress({ status: 'progress', file: 'encoder.onnx', loaded: 10, total: 100 })
      progress({ status: 'progress', file: 'encoder.onnx', loaded: 20, total: 100 })
      progress({ status: 'progress', file: 'decoder.onnx', loaded: 5, total: 50 })
      progress({ status: 'progress', file: 'tokenizer.json', loaded: 2 })
      return state.transcriber
    }
    await run()
    const downloads = posted.filter(
      (message): message is Extract<TranscribeMessage, { type: 'progress' }> =>
        message.type === 'progress' && message.phase === 'download',
    )
    expect(downloads.map((message) => message.loaded)).toEqual([10, 20, 25, 27])
    for (const message of downloads) {
      expect(message.total).toBeUndefined()
      expect(message.progress).toBeUndefined()
    }
  })

  it('uses the complete progress_total denominator, so config.json cannot report 100%', async () => {
    state.pipelineImpl = async (options) => {
      const progress = options.progress_callback as (info: Record<string, unknown>) => void
      progress({ status: 'progress_total', name: 'config.json', loaded: 1_000, total: 100_000 })
      progress({ status: 'progress', file: 'config.json', loaded: 1_000, total: 1_000 })
      progress({ status: 'progress_total', name: 'encoder.onnx', loaded: 5_000, total: 100_000 })
      progress({ status: 'progress', file: 'encoder.onnx', loaded: 5_000, total: 99_000 })
      return state.transcriber
    }
    await run()
    const downloads = posted.filter(
      (message): message is Extract<TranscribeMessage, { type: 'progress' }> =>
        message.type === 'progress' && message.phase === 'download',
    )
    expect(downloads).toHaveLength(2)
    expect(downloads[0]).toMatchObject({
      loaded: 1_000,
      total: 100_000,
      progress: 0.01,
      file: 'config.json',
    })
    expect(downloads[1]).toMatchObject({
      loaded: 5_000,
      total: 100_000,
      progress: 0.05,
      file: 'encoder.onnx',
    })
    expect(downloads.some((message) => message.progress === 1)).toBe(false)
  })

  it('maps load and inference failures to safe codes and messages', async () => {
    state.pipelineImpl = async () => {
      throw new Error('QuotaExceededError: storage is full')
    }
    await run()
    expect(posted[posted.length - 1]).toMatchObject({
      type: 'error',
      code: 'model',
      message:
        'Browser storage is full or unavailable, so the speech-to-text file could not be saved. Free some space and try again.',
    })

    posted.length = 0
    state.pipelineImpl = async () => {
      throw new Error('no available backend found')
    }
    await run()
    expect(posted[posted.length - 1]).toMatchObject({
      type: 'error',
      code: 'runtime',
      message: 'The speech-to-text setup could not start.',
    })

    posted.length = 0
    state.pipelineImpl = null
    state.transcriber = () => {
      throw new Error('inference blew up')
    }
    await run()
    expect(posted[posted.length - 1]).toMatchObject({
      type: 'error',
      code: 'runtime',
      message: 'Transcription failed. Try again, or use a shorter sequence.',
    })
  })
})

describe('transcribe worker module boundary', () => {
  it('imports no editor store, React, or direct audio fetch', () => {
    const source = readFileSync(resolve(__dirname, '..', 'media', 'transcribe-worker.ts'), 'utf8')
    expect(source).not.toContain('@/lib/editor/store')
    expect(source).not.toContain("from 'react'")
    expect(source).not.toMatch(/\bfetch\s*\(/)
  })
})
