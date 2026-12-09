'use client'

import { useEffect } from 'react'

import { recordSnapshot } from '@/lib/editor/autosave-history-store'
import { isTransientActive, useEditorStore } from '@/lib/editor/store'

const CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000
/** A flush that lands during a drag retries instead of spinning. */
const RETRY_MS = 30 * 1000
/** A storage failure retries a bounded number of times without another edit. */
const RETRY_LIMIT = 3

/**
 * Periodic version-history checkpoints (0.37.0): at most one snapshot every
 * five minutes while the document changes. A transient gesture is skipped (its
 * frames are not committed state); the commit produces another doc change and
 * schedules the checkpoint again. Manual saves and installs record their own.
 */
export function useAutosaveHistory(): void {
  useEffect(() => {
    let lastCheckpoint = Date.now()
    let changed = false
    let failures = 0
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const schedule = (wait: number) => {
      if (timer !== null) return
      timer = setTimeout(flush, Math.max(0, wait))
    }

    const flush = () => {
      timer = null
      if (!changed) return
      const state = useEditorStore.getState()
      if (isTransientActive() || state.pendingRestore) {
        schedule(RETRY_MS)
        return
      }
      changed = false
      lastCheckpoint = Date.now()
      void recordSnapshot({
        doc: state.doc,
        projectEpoch: state.projectEpoch,
        name: state.doc.project.name,
        reason: 'checkpoint',
      })
        .then((id) => {
          // null is a permanent size refusal, not a transient write failure.
          if (id !== null) failures = 0
        })
        .catch(() => {
          if (disposed) return
          failures += 1
          // Keep the pending change: a failed checkpoint must not silently
          // wait for an edit that may never come. Changes that arrive during
          // the write set `changed` and schedule their own flush.
          changed = true
          if (failures < RETRY_LIMIT) schedule(RETRY_MS)
        })
    }

    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.doc === previous.doc) return
      changed = true
      failures = 0
      schedule(lastCheckpoint + CHECKPOINT_INTERVAL_MS - Date.now())
    })
    return () => {
      disposed = true
      unsubscribe()
      if (timer !== null) clearTimeout(timer)
    }
  }, [])
}
