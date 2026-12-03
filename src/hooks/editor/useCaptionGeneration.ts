'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import {
  CAPTION_MAX_AUDIO_SECONDS,
  CAPTION_MODEL_ID,
  captionImportPayload,
  cuesFromTranscript,
  resolveCaptionLanguage,
} from '@/lib/editor/caption-generation'
import { EditorCommandError } from '@/lib/editor/commands'
import { docDuration } from '@/lib/editor/factories'
import type { TranscribeMessage } from '@/lib/editor/media/transcribe-worker'
import { hasCaptionEngineCache, removeCaptionEngineCache } from '@/lib/editor/media/caption-cache'
import { useEditorStore } from '@/lib/editor/store'
import type { Doc } from '@/lib/editor/types'

export type CaptionGenerationPhase =
  | 'idle'
  | 'setup'
  | 'preparing'
  | 'downloading'
  | 'transcribing'
  | 'adding'
  | 'done'
  | 'no-speech'
  | 'error'
  | 'cancelled'

export type CaptionGenerationErrorCode =
  | 'unsupported'
  | 'model'
  | 'runtime'
  | 'empty'
  | 'no-audio'
  | 'empty-sequence'
  | 'too-long'
  | 'invalid-language'
  | 'stale'
  | 'apply'

export interface CaptionGenerationError {
  code: CaptionGenerationErrorCode
  message: string
}

export interface CaptionGenerationState {
  phase: CaptionGenerationPhase
  language: string
  progress: { loaded?: number; total?: number; file?: string } | null
  error: CaptionGenerationError | null
  cueCount: number
  /** The pinned speech-to-text files are already in the browser cache. */
  engineReady: boolean
  /** The cache check has resolved at least once. */
  engineChecked: boolean
}

const ACTIVE_PHASES = new Set<CaptionGenerationPhase>([
  'preparing',
  'downloading',
  'transcribing',
  'adding',
])

function initialState(): CaptionGenerationState {
  return {
    phase: 'idle',
    language: 'english',
    progress: null,
    error: null,
    cueCount: 0,
    engineReady: false,
    engineChecked: false,
  }
}

/** Average every channel into a new mono buffer; never a view into the mix. */
function downmix(buffer: AudioBuffer): Float32Array {
  const length = buffer.length
  const out = new Float32Array(length)
  const channels = buffer.numberOfChannels
  if (channels <= 0 || length === 0) return out
  if (channels === 1) {
    out.set(buffer.getChannelData(0).subarray(0, length))
    return out
  }
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel)
    for (let index = 0; index < length; index++) out[index] = (out[index] ?? 0) + (data[index] ?? 0)
  }
  for (let index = 0; index < length; index++) out[index] = (out[index] ?? 0) / channels
  return out
}

/**
 * The caption generation state machine. It owns the 16 kHz mix, one worker at
 * a time, the first-run setup download, cancellation, project/path staleness
 * checks, and the single `importCaptions` dispatch.
 */
export function useCaptionGeneration() {
  const [state, setState] = useState<CaptionGenerationState>(initialState)
  const phaseRef = useRef<CaptionGenerationPhase>('idle')
  const modeRef = useRef<'prepare' | 'transcribe'>('transcribe')
  const mountedRef = useRef(true)
  const runIdRef = useRef(0)
  const cacheCheckIdRef = useRef(0)
  const workerRef = useRef<Worker | null>(null)
  const languageRef = useRef<string>('english')
  const projectIdRef = useRef<string | null>(null)
  const projectEpochRef = useRef(0)
  const durationRef = useRef(0)
  const docRef = useRef<Doc | null>(null)
  const lastAudioRef = useRef<Float32Array | null>(null)

  useEffect(() => {
    const runs = runIdRef
    mountedRef.current = true
    const check = ++cacheCheckIdRef.current
    void hasCaptionEngineCache().then((ready) => {
      if (!mountedRef.current || cacheCheckIdRef.current !== check) return
      setState((previous) => ({ ...previous, engineReady: ready, engineChecked: true }))
    })
    return () => {
      mountedRef.current = false
      runs.current++
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [])

  const update = useCallback((patch: Partial<CaptionGenerationState>) => {
    if (!mountedRef.current) return
    if (patch.phase) phaseRef.current = patch.phase
    setState((previous) => ({ ...previous, ...patch }))
  }, [])

  /** Re-read the browser cache when the dialog opens or setup needs rechecking. */
  const checkEngine = useCallback(() => {
    const check = ++cacheCheckIdRef.current
    void hasCaptionEngineCache().then((ready) => {
      if (!mountedRef.current || cacheCheckIdRef.current !== check) return
      update({ engineReady: ready, engineChecked: true })
    })
  }, [update])

  const terminateWorker = useCallback(() => {
    workerRef.current?.terminate()
    workerRef.current = null
  }, [])

  const fail = useCallback(
    (code: CaptionGenerationErrorCode, message: string) => {
      runIdRef.current++
      terminateWorker()
      update({ phase: 'error', error: { code, message }, progress: null })
    },
    [terminateWorker, update],
  )

  const receive = useCallback(
    (run: number, worker: Worker, raw: unknown) => {
      if (runIdRef.current !== run || workerRef.current !== worker) return
      if (typeof raw !== 'object' || raw === null) return
      const message = raw as TranscribeMessage

      if (message.type === 'progress') {
        const preparing = modeRef.current === 'prepare'
        const phase: CaptionGenerationPhase = preparing
          ? 'downloading'
          : message.phase === 'download'
            ? phaseRef.current === 'transcribing'
              ? 'transcribing'
              : 'downloading'
            : 'transcribing'
        update({
          phase,
          ...(message.phase === 'download'
            ? {
                progress: {
                  ...(typeof message.loaded === 'number' ? { loaded: message.loaded } : {}),
                  ...(typeof message.total === 'number' ? { total: message.total } : {}),
                  ...(typeof message.file === 'string' ? { file: message.file } : {}),
                },
              }
            : {}),
        })
        return
      }

      if (message.type === 'ready') {
        terminateWorker()
        update({
          phase: 'setup',
          progress: null,
          error: null,
          engineReady: true,
          engineChecked: true,
        })
        return
      }

      if (message.type === 'error') {
        fail(
          message.code,
          message.code === 'empty'
            ? 'No audio reached the transcriber. Try a sequence with audible dialogue.'
            : message.code === 'unsupported'
              ? message.message ||
                'This browser does not provide the APIs caption generation needs.'
              : message.code === 'runtime'
                ? 'The speech-to-text setup failed. Try again, or use a shorter sequence.'
                : message.message || 'The speech-to-text file could not be downloaded.',
        )
        // A runtime failure can happen after the download completed, so the
        // next open should not offer the download again if the cache is there.
        // The check owns the state only until a newer operation starts.
        checkEngine()
        return
      }

      if (message.type !== 'result') return
      const live = useEditorStore.getState()
      if (
        live.projectEpoch !== projectEpochRef.current ||
        live.doc.project.id !== projectIdRef.current ||
        live.activeSequencePath.length > 0
      ) {
        fail('stale', 'Caption generation was cancelled because the sequence changed.')
        return
      }
      const capturedDuration = durationRef.current
      const currentDuration = docDuration(live.doc)
      const cues = cuesFromTranscript(message.result, capturedDuration)
      if (cues.length === 0) {
        // An empty result is still a transcript. Reject it when the document
        // changed during the mix instead of reporting no speech for stale audio.
        if (live.doc !== docRef.current) {
          fail('stale', 'Caption generation was cancelled because the sequence changed.')
          return
        }
        terminateWorker()
        update({ phase: 'no-speech', progress: null })
        checkEngine()
        return
      }
      const last = cues[cues.length - 1]!
      if (!Number.isFinite(currentDuration) || last.endMs > Math.round(currentDuration * 1000)) {
        fail('stale', 'Caption generation was dropped because the sequence was shortened.')
        return
      }
      // An audio edit can leave the duration unchanged, so the mix that produced
      // this result may no longer describe the live document.
      if (live.doc !== docRef.current) {
        fail('stale', 'Caption generation was cancelled because the sequence changed.')
        return
      }

      update({ phase: 'adding' })
      try {
        const applied = useEditorStore.getState().apply({
          type: 'importCaptions',
          cues: captionImportPayload(cues),
        })
        if (!applied) {
          fail('apply', 'Could not add the generated captions.')
          return
        }
      } catch (error) {
        if (error instanceof EditorCommandError) {
          fail('apply', 'Could not add the generated captions.')
          return
        }
        // Programming errors still escape for reporting, but the phase must
        // leave `adding` first or the dialog is stuck with a dead worker.
        fail('apply', 'Could not add the generated captions.')
        throw error
      }
      terminateWorker()
      update({
        phase: 'done',
        cueCount: cues.length,
        progress: null,
      })
      // The transcript is valid even when the cache write failed. Re-read the
      // cache so the next run does not claim readiness it does not have.
      checkEngine()
    },
    [checkEngine, fail, terminateWorker, update],
  )

  const startPrepareWorker = useCallback(
    (run: number) => {
      terminateWorker()
      try {
        const worker = new Worker(
          new URL('../../lib/editor/media/transcribe-worker.ts', import.meta.url),
          { type: 'module' },
        )
        workerRef.current = worker
        worker.onmessage = (event: MessageEvent) => receive(run, worker, event.data)
        worker.onerror = () => {
          if (runIdRef.current !== run || workerRef.current !== worker) return
          fail('runtime', 'The caption setup stopped unexpectedly. Try again.')
        }
        worker.onmessageerror = () => {
          if (runIdRef.current !== run || workerRef.current !== worker) return
          fail('runtime', 'The caption setup sent an unreadable message. Try again.')
        }
        worker.postMessage({ type: 'prepare', modelId: CAPTION_MODEL_ID })
      } catch {
        fail('runtime', 'The caption setup could not start. Try again.')
      }
    },
    [fail, receive, terminateWorker],
  )

  const startWorker = useCallback(
    (run: number) => {
      terminateWorker()
      try {
        const worker = new Worker(
          new URL('../../lib/editor/media/transcribe-worker.ts', import.meta.url),
          { type: 'module' },
        )
        workerRef.current = worker
        worker.onmessage = (event: MessageEvent) => receive(run, worker, event.data)
        worker.onerror = () => {
          if (runIdRef.current !== run || workerRef.current !== worker) return
          fail('runtime', 'The speech worker stopped unexpectedly. Try again.')
        }
        worker.onmessageerror = () => {
          if (runIdRef.current !== run || workerRef.current !== worker) return
          fail('runtime', 'The speech worker sent an unreadable message. Try again.')
        }
        const audio = lastAudioRef.current
        if (!audio) {
          fail('runtime', 'The prepared caption audio was lost. Try again.')
          return
        }
        worker.postMessage(
          {
            type: 'transcribe',
            audio,
            sampleRate: 16_000,
            language: languageRef.current,
            modelId: CAPTION_MODEL_ID,
          },
          [audio.buffer],
        )
      } catch {
        fail('runtime', 'The caption worker could not start. Try again.')
      } finally {
        // Release the prepared mix whether construction or postMessage failed.
        lastAudioRef.current = null
      }
    },
    [fail, receive, terminateWorker],
  )

  const prepare = useCallback(() => {
    if (ACTIVE_PHASES.has(phaseRef.current)) return
    // Record the attempted operation before validation so retry() repeats a
    // failed setup instead of guessing from the previous run.
    modeRef.current = 'prepare'
    const store = useEditorStore.getState()
    const doc = store.doc
    if (typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') {
      fail('unsupported', 'This browser cannot run on-device caption generation.')
      return
    }
    if (store.activeSequencePath.length > 0) {
      fail('stale', 'Open the main sequence to generate captions.')
      return
    }
    const duration = docDuration(doc)
    if (!Number.isFinite(duration) || duration <= 0) {
      fail('empty-sequence', 'The sequence is empty. Add media before generating captions.')
      return
    }
    if (duration > CAPTION_MAX_AUDIO_SECONDS) {
      fail('too-long', 'Caption generation is limited to sequences of 30 minutes or less.')
      return
    }
    cacheCheckIdRef.current++
    const run = ++runIdRef.current
    update({ phase: 'downloading', progress: null, error: null, cueCount: 0 })
    startPrepareWorker(run)
  }, [fail, startPrepareWorker, update])

  const generate = useCallback(() => {
    if (ACTIVE_PHASES.has(phaseRef.current)) return
    // Record the attempted operation before validation so retry() repeats a
    // failed generation instead of guessing from the previous run.
    modeRef.current = 'transcribe'
    const requested = resolveCaptionLanguage(languageRef.current)
    if (requested === undefined) {
      fail('invalid-language', 'Choose a supported caption language.')
      return
    }
    const store = useEditorStore.getState()
    const doc = store.doc
    if (typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') {
      fail('unsupported', 'This browser cannot run on-device caption generation.')
      return
    }
    if (store.activeSequencePath.length > 0) {
      fail('stale', 'Open the main sequence to generate captions.')
      return
    }
    const duration = docDuration(doc)
    if (!Number.isFinite(duration) || duration <= 0) {
      fail('empty-sequence', 'The sequence is empty. Add media before generating captions.')
      return
    }
    if (duration > CAPTION_MAX_AUDIO_SECONDS) {
      fail('too-long', 'Caption generation is limited to sequences of 30 minutes or less.')
      return
    }

    cacheCheckIdRef.current++
    const run = ++runIdRef.current
    projectIdRef.current = doc.project.id
    projectEpochRef.current = store.projectEpoch
    durationRef.current = duration
    docRef.current = doc
    languageRef.current = requested
    update({
      phase: 'preparing',
      progress: null,
      error: null,
      cueCount: 0,
    })

    void (async () => {
      let buffer: AudioBuffer | null
      try {
        const { renderAudioMix } = await import('@/lib/editor/export/mp4')
        if (runIdRef.current !== run) return
        buffer = await renderAudioMix(doc, duration, {
          sampleRate: 16_000,
          numberOfChannels: 1,
        })
      } catch {
        if (runIdRef.current !== run) return
        fail('runtime', 'The sequence audio could not be prepared. Try again.')
        return
      }
      if (runIdRef.current !== run) return
      if (!buffer || buffer.length === 0) {
        fail('no-audio', 'No audible audio in this sequence. Add audio or unmute a track.')
        return
      }
      const mono = downmix(buffer)
      if (mono.length === 0) {
        fail('no-audio', 'No audible audio in this sequence. Add audio or unmute a track.')
        return
      }
      lastAudioRef.current = mono
      startWorker(run)
    })()
  }, [fail, startWorker, update])

  const cancel = useCallback(() => {
    runIdRef.current++
    terminateWorker()
    update({ phase: 'cancelled', progress: null, error: null })
  }, [terminateWorker, update])

  const open = useCallback(() => {
    if (ACTIVE_PHASES.has(phaseRef.current)) return
    languageRef.current = state.language
    update({
      phase: 'setup',
      progress: null,
      error: null,
      cueCount: 0,
      language: state.language,
      engineReady: state.engineReady,
      engineChecked: state.engineChecked,
    })
  }, [update, state.language, state.engineReady, state.engineChecked])

  const close = useCallback(() => {
    if (ACTIVE_PHASES.has(phaseRef.current)) {
      cancel()
      return
    }
    update({ phase: 'idle', progress: null, error: null, cueCount: 0 })
  }, [cancel, update])

  const retry = useCallback(() => {
    if (ACTIVE_PHASES.has(phaseRef.current)) return
    // A failed first-run setup must not silently become a transcription.
    if (modeRef.current === 'prepare') prepare()
    else generate()
  }, [generate, prepare])

  const removeEngine = useCallback(async () => {
    if (ACTIVE_PHASES.has(phaseRef.current)) cancel()
    // A generation started while the cache delete is pending owns the state;
    // this older operation must not reset it when it finishes. A cache check
    // already in flight also belongs to the older state.
    cacheCheckIdRef.current++
    const removal = ++runIdRef.current
    const removed = await removeCaptionEngineCache()
    if (!mountedRef.current) return removed
    if (!removed) {
      // A newer generation owns the state; do not publish this older removal.
      if (runIdRef.current !== removal) return false
      // The removal owns the recovery read. Invalidate checks that started
      // while the delete was pending before reading what survived.
      const recoveryCheck = ++cacheCheckIdRef.current
      const ready = await hasCaptionEngineCache()
      if (
        !mountedRef.current ||
        cacheCheckIdRef.current !== recoveryCheck ||
        runIdRef.current !== removal
      ) {
        return false
      }
      update({ engineReady: ready, engineChecked: true })
      return false
    }
    if (runIdRef.current !== removal) return removed
    // A successful delete also invalidates any readiness read still in flight.
    cacheCheckIdRef.current++
    update({
      ...initialState(),
      language: languageRef.current,
      engineChecked: true,
    })
    return true
  }, [cancel, update])

  const setLanguage = useCallback(
    (language: string) => {
      if (ACTIVE_PHASES.has(phaseRef.current)) return
      languageRef.current = language
      update({ language })
    },
    [update],
  )

  return {
    state,
    isBusy: ACTIVE_PHASES.has(state.phase),
    open,
    close,
    prepare,
    generate,
    retry,
    cancel,
    removeEngine,
    checkEngine,
    setLanguage,
  }
}
