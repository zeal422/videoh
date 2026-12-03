/// <reference lib="webworker" />

/**
 * transcribe-worker.ts: the module worker behind caption generation.
 *
 * Loads the pinned Whisper model with Transformers.js on the single-threaded
 * WASM path, validates the incoming audio, and posts raw model output back for
 * the pure parser. The worker never reads the editor store and never builds
 * cues; the main thread owns both.
 *
 * `prepare` loads the model into the browser cache without touching audio, so
 * the setup dialog can finish before the user generates a single cue.
 */

import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'

import {
  CAPTION_MODEL_ID,
  CAPTION_MODEL_REVISION,
  resolveCaptionLanguage,
} from '../caption-generation'
import { hasCaptionEngineCache } from './caption-cache'

export interface PrepareRequest {
  type: 'prepare'
  modelId: string
}

export interface TranscribeRequest {
  type: 'transcribe'
  audio: Float32Array
  sampleRate: number
  language: string
  modelId: string
}

export type TranscribeMessage =
  | {
      type: 'progress'
      phase: 'download' | 'warmup'
      loaded?: number
      total?: number
      progress?: number
      file?: string
    }
  | { type: 'ready' }
  | { type: 'result'; result: unknown }
  | {
      type: 'error'
      code: 'unsupported' | 'model' | 'runtime' | 'empty' | 'invalid-language'
      message: string
    }

/** 30 minutes at 16 kHz, matching the hook's sequence cap. */
export const MAX_TRANSCRIBE_SAMPLES = 28_800_000

interface ProgressInfo {
  status?: string
  file?: string
  name?: string
  loaded?: number
  total?: number
}

const scope = self as unknown as DedicatedWorkerGlobalScope

/** Cumulative fallback byte tracking when the aggregate stream is absent. */
const progressByFile = new Map<string, number>()
let highestProgress = 0
/** The complete-denominator stream Transformers.js emits when metadata loads. */
let aggregateProgress: { loaded: number; total: number } | null = null

function post(message: TranscribeMessage): void {
  scope.postMessage(message)
}

function safeMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/\s+/g, ' ').trim().slice(0, 200)
}

function classifyLoadError(error: unknown): 'model' | 'runtime' {
  const message = safeMessage(error)
  if (/quota|storage|indexeddb|cache/i.test(message)) return 'model'
  if (/backend|wasm|onnx|execution|session/i.test(message)) return 'runtime'
  return 'model'
}

function reportProgress(info: ProgressInfo): void {
  if (!info || typeof info !== 'object') return
  // Transformers.js prefetches every expected file's size and emits an
  // aggregate `progress_total` event with that complete denominator before
  // forwarding each per-file `progress` event. Use only the aggregate stream
  // when it exists so a small config file cannot report 100% while the model
  // weights are still downloading. Fall back to per-file totals only when the
  // metadata prefetch failed and no aggregate stream was installed.
  if (info.status === 'progress_total') {
    const loaded =
      typeof info.loaded === 'number' && Number.isFinite(info.loaded) ? Math.max(0, info.loaded) : 0
    const total =
      typeof info.total === 'number' && Number.isFinite(info.total) ? Math.max(0, info.total) : 0
    if (total > 0) {
      aggregateProgress = { loaded, total }
      highestProgress = Math.max(highestProgress, Math.min(1, loaded / total))
      post({
        type: 'progress',
        phase: 'download',
        loaded,
        total,
        progress: highestProgress,
        ...(typeof info.name === 'string' ? { file: info.name } : {}),
      })
    }
    return
  }
  if (info.status !== 'progress') return
  // Counting both streams would double the bytes. Once the aggregate stream
  // is present, the per-file event that follows it must not be counted again.
  if (aggregateProgress) return
  const file = typeof info.file === 'string' ? info.file : (info.name ?? 'file')
  const loaded =
    typeof info.loaded === 'number' && Number.isFinite(info.loaded) ? Math.max(0, info.loaded) : 0
  progressByFile.set(file, Math.max(progressByFile.get(file) ?? 0, loaded))

  let sumLoaded = 0
  for (const bytes of progressByFile.values()) sumLoaded += bytes
  // Without the aggregate wrapper the complete file list is unknown, so report
  // downloaded bytes only and leave the bar indeterminate. A per-file total
  // here would claim 100% when the first small file finishes.
  post({ type: 'progress', phase: 'download', loaded: sumLoaded, file })
}

function configureRuntime(): void {
  env.allowLocalModels = false
  env.allowRemoteModels = true
  env.useBrowserCache = true
  // The captions flow adds no COOP/COEP headers, so the WASM backend is
  // single-threaded. The pinned runtime defaults its factory to a CDN the
  // production policy blocks; self-hosted files keep every load same-origin.
  const wasm = env.backends.onnx.wasm
  if (wasm) {
    wasm.numThreads = 1
    wasm.wasmPaths = '/ort/'
  }
}

function resetTransferAccounting(): void {
  progressByFile.clear()
  highestProgress = 0
  aggregateProgress = null
}

function postUnsupported(): boolean {
  if (typeof WebAssembly !== 'undefined') return false
  post({
    type: 'error',
    code: 'unsupported',
    message: 'This browser cannot compile WebAssembly, which caption generation needs.',
  })
  return true
}

function postLoadError(error: unknown): void {
  const storage = /quota|storage|indexeddb|cache/i.test(safeMessage(error))
  const code = storage ? 'model' : classifyLoadError(error)
  post({
    type: 'error',
    code,
    message: storage
      ? 'Browser storage is full or unavailable, so the speech-to-text file could not be saved. Free some space and try again.'
      : code === 'model'
        ? 'The speech-to-text file could not be downloaded. Check your connection and try again.'
        : 'The speech-to-text setup could not start.',
  })
}

async function loadPipeline(): Promise<AutomaticSpeechRecognitionPipeline> {
  resetTransferAccounting()
  configureRuntime()
  return pipeline('automatic-speech-recognition', CAPTION_MODEL_ID, {
    device: 'wasm',
    revision: CAPTION_MODEL_REVISION,
    dtype: 'q8',
    progress_callback: reportProgress,
  })
}

/**
 * Load the model once and report readiness. The setup dialog uses this so the
 * first download is separate from the first transcription. The cache persists
 * across workers, so the next run loads without a download.
 */
export async function handlePrepare(request: PrepareRequest): Promise<void> {
  if (!request || typeof request !== 'object' || request.type !== 'prepare') return
  if (request.modelId !== CAPTION_MODEL_ID) {
    post({ type: 'error', code: 'model', message: 'Unknown caption model.' })
    return
  }
  if (postUnsupported()) return
  try {
    await loadPipeline()
    // Transformers.js can suppress a cache-open or cache-put failure and still
    // resolve the pipeline from memory. Only report setup complete when the
    // pinned files are actually persisted for the next run.
    if (!(await hasCaptionEngineCache())) {
      post({
        type: 'error',
        code: 'model',
        message:
          'The speech-to-text files could not be saved in the browser. Free some space and try again.',
      })
      return
    }
    post({ type: 'ready' })
  } catch (error) {
    postLoadError(error)
  }
}

/**
 * Run one transcription. Exported for the worker test; the worker itself calls
 * it from `onmessage`. The audio buffer arrives transferred from the hook.
 */
export async function handleTranscribe(request: TranscribeRequest): Promise<void> {
  if (!request || typeof request !== 'object' || request.type !== 'transcribe') return
  if (!(request.audio instanceof Float32Array) || request.audio.length === 0) {
    post({
      type: 'error',
      code: 'empty',
      message: 'No audio reached the speech recognizer.',
    })
    return
  }
  if (request.sampleRate !== 16_000) {
    post({
      type: 'error',
      code: 'empty',
      message: 'Caption audio must be 16 kHz mono.',
    })
    return
  }
  // The hook caps the sequence at 30 minutes. Re-check at the worker boundary
  // so a direct caller cannot allocate an unbounded inference buffer.
  if (request.audio.length > MAX_TRANSCRIBE_SAMPLES) {
    post({
      type: 'error',
      code: 'runtime',
      message: 'Caption audio is too long. Use a sequence of 30 minutes or less.',
    })
    return
  }
  if (request.modelId !== CAPTION_MODEL_ID) {
    post({ type: 'error', code: 'model', message: 'Unknown caption model.' })
    return
  }
  // The pinned runtime defaults an absent language to English. Require an
  // explicit curated language so a missing value cannot silently transcribe
  // non-English audio as English.
  if (
    typeof request.language !== 'string' ||
    resolveCaptionLanguage(request.language) !== request.language
  ) {
    post({
      type: 'error',
      code: 'invalid-language',
      message: 'Choose a supported caption language.',
    })
    return
  }
  if (postUnsupported()) return

  let transcriber: AutomaticSpeechRecognitionPipeline
  try {
    transcriber = await loadPipeline()
  } catch (error) {
    postLoadError(error)
    return
  }

  try {
    post({ type: 'progress', phase: 'warmup', progress: 1 })
    const result = await transcriber(request.audio, {
      language: request.language,
      return_timestamps: 'word',
      chunk_length_s: 30,
    })
    post({ type: 'result', result })
  } catch {
    post({
      type: 'error',
      code: 'runtime',
      message: 'Transcription failed. Try again, or use a shorter sequence.',
    })
  }
}

scope.onmessage = (event: MessageEvent<PrepareRequest | TranscribeRequest>) => {
  const request = event.data
  if (request?.type === 'prepare') void handlePrepare(request)
  else void handleTranscribe(request)
}
