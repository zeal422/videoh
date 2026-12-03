'use client'

import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from '@/hooks/use-toast'
import { useCaptionGeneration } from '@/hooks/editor/useCaptionGeneration'
import {
  CAPTION_LANGUAGES,
  CAPTION_MAX_AUDIO_SECONDS,
  CAPTION_MODEL_BYTES,
} from '@/lib/editor/caption-generation'
import { useCaptionDialogStore } from '@/lib/editor/caption-dialog-store'
import { docDuration } from '@/lib/editor/factories'
import { useEditorStore } from '@/lib/editor/store'
import { useWorkspaceStore } from '@/lib/editor/workspace-store'

/** A browser capability the caption worker cannot run without. */
export function captionSupportReason(): string | null {
  if (typeof WebAssembly === 'undefined') {
    return 'This browser cannot compile WebAssembly, which on-device captions need.'
  }
  if (typeof Worker === 'undefined') {
    return 'This browser cannot run the caption worker.'
  }
  return null
}

/** First-run transfer figures are decimal MB, matching the measured total. */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  return `${Math.round(bytes / 1_000_000)} MB`
}

/** Elapsed seconds mount with the transcribing state, so no reset effect is needed. */
function TranscribingStatus() {
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000)))
    }, 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <>
      <p>Transcribing on this device… {elapsedSeconds}s</p>
      <p className="text-muted-foreground text-xs">Longer videos can take a while.</p>
      <Progress aria-label="Transcription progress" value={0} className="animate-pulse" />
    </>
  )
}

/**
 * The one caption setup and generation dialog. Mounted in the editor shell so
 * it opens whether the Captions panel is visible, closed, or absent on the
 * compact layout. The panel is the cue list, not a requirement for the dialog.
 */
export function CaptionGenerationDialog() {
  const open = useCaptionDialogStore((s) => s.open)
  const request = useCaptionDialogStore((s) => s.request)
  const closeDialog = useCaptionDialogStore((s) => s.closeDialog)
  const generation = useCaptionGeneration()
  const generationRef = useRef(generation)
  useEffect(() => {
    generationRef.current = generation
  })
  const [removeOpen, setRemoveOpen] = useState(false)
  const [removing, setRemoving] = useState(false)

  const activeSequencePath = useEditorStore((s) => s.activeSequencePath)
  const sequenceDuration = useEditorStore((s) => docDuration(s.doc))
  const supportReason = captionSupportReason()
  const blockedReason =
    activeSequencePath.length > 0
      ? 'Open the main sequence to generate captions.'
      : !Number.isFinite(sequenceDuration) || sequenceDuration <= 0
        ? 'Add media to the sequence before generating captions.'
        : sequenceDuration > CAPTION_MAX_AUDIO_SECONDS
          ? 'Caption generation is limited to sequences of 30 minutes or less.'
          : supportReason

  const phase = generation.state.phase
  const engineReady = generation.state.engineReady
  const engineChecked = generation.state.engineChecked
  const phaseIsSetup = phase === 'setup' || phase === 'idle'
  const showChecking = phaseIsSetup && !engineChecked
  const showSetupPrompt = phaseIsSetup && engineChecked && !engineReady
  const showReady = phaseIsSetup && engineChecked && engineReady

  useEffect(() => {
    if (!open) return
    generationRef.current.open()
    generationRef.current.checkEngine()
    useWorkspaceStore.getState().setHidden('captions', false)
  }, [open, request])

  useEffect(() => {
    if (phase === 'done') {
      toast({
        title: `Added ${generation.state.cueCount} caption cue${generation.state.cueCount === 1 ? '' : 's'}`,
      })
      closeDialog()
      return
    }
    if (phase === 'cancelled') {
      closeDialog()
      return
    }
    if (phase !== 'error') return
    if (generation.state.error?.code === 'apply') {
      toast({ title: 'Could not add the generated captions', variant: 'destructive' })
    } else if (generation.state.error?.code === 'stale') {
      toast({ title: generation.state.error.message, variant: 'destructive' })
    }
  }, [
    phase,
    generation.state.cueCount,
    generation.state.error?.code,
    generation.state.error?.message,
    closeDialog,
  ])

  const handleOpenChange = (next: boolean) => {
    if (next) return
    generation.close()
    closeDialog()
  }

  const handleNotNow = () => {
    toast({
      title: 'Automatic captions are off. You can still add captions manually or import an SRT.',
    })
    handleOpenChange(false)
  }

  const handleRemove = async () => {
    setRemoving(true)
    const removed = await generation.removeEngine()
    setRemoving(false)
    setRemoveOpen(false)
    if (!removed) {
      toast({
        title: 'Could not remove the speech-to-text file. Clear site data in your browser.',
        variant: 'destructive',
      })
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          data-testid="captions-generate-dialog"
          className="max-h-[85vh] overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle>
              {showSetupPrompt ? 'Set up on-device captions' : 'Generate Captions'}
            </DialogTitle>
            <DialogDescription>
              {showSetupPrompt
                ? 'Captions are made on your device. Your audio never leaves this tab.'
                : 'Transcription runs on this device. Audio never leaves the browser.'}
            </DialogDescription>
          </DialogHeader>

          <div aria-live="polite" className="min-h-0 space-y-3 text-sm">
            {showChecking ? (
              <p className="text-muted-foreground text-xs">Checking captions setup…</p>
            ) : null}

            {showSetupPrompt ? (
              <>
                <p className="font-medium">One-time download: {formatBytes(CAPTION_MODEL_BYTES)}</p>
                <p className="text-muted-foreground text-xs">
                  The speech-to-text file is too large to include in the app for everyone, so it
                  downloads only when you choose captions.
                </p>
                <p className="text-muted-foreground text-xs">
                  It is stored in your browser cache. Not installed as an app. Remove it anytime.
                </p>
                <p className="text-muted-foreground text-xs">No account. No subscription.</p>
                <p className="text-muted-foreground text-xs">
                  Without it, automatic captions cannot run. You can still add captions manually or
                  import an SRT.
                </p>
                {blockedReason ? (
                  <p className="text-muted-foreground text-xs">{blockedReason}</p>
                ) : null}
              </>
            ) : null}

            {showReady ? (
              <>
                <p className="font-medium">Captions ready</p>
                <p className="text-muted-foreground text-xs">
                  {formatBytes(CAPTION_MODEL_BYTES)} first run. The model files are cached in your
                  browser.
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="caption-language">Language</Label>
                  <Select
                    value={generation.state.language}
                    onValueChange={generation.setLanguage}
                    disabled={generation.isBusy}
                  >
                    <SelectTrigger id="caption-language" aria-label="Caption language">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CAPTION_LANGUAGES.map((language) => (
                        <SelectItem key={language.code} value={language.code}>
                          {language.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {blockedReason ? (
                  <p className="text-muted-foreground text-xs">{blockedReason}</p>
                ) : null}
              </>
            ) : null}

            {phase === 'preparing' ? <p>Preparing the sequence audio…</p> : null}
            {phase === 'downloading' ? (
              <>
                <p>Downloading the speech-to-text file…</p>
                <Progress
                  aria-label="Speech-to-text download progress"
                  value={
                    generation.state.progress?.total && generation.state.progress.total > 0
                      ? Math.round(
                          (100 * (generation.state.progress.loaded ?? 0)) /
                            generation.state.progress.total,
                        )
                      : 0
                  }
                  className={generation.state.progress?.total ? undefined : 'animate-pulse'}
                />
                {generation.state.progress?.total ? (
                  <p className="text-muted-foreground text-xs tabular-nums">
                    {formatBytes(generation.state.progress.loaded ?? 0)} of{' '}
                    {formatBytes(generation.state.progress.total)}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    {formatBytes(generation.state.progress?.loaded ?? 0)} downloaded
                  </p>
                )}
              </>
            ) : null}
            {phase === 'transcribing' ? <TranscribingStatus /> : null}
            {phase === 'adding' ? <p>Adding caption cues…</p> : null}
            {phase === 'no-speech' ? (
              <p>No speech detected in this sequence. Try a sequence with dialogue or narration.</p>
            ) : null}
            {phase === 'error' && generation.state.error ? (
              <p>{generation.state.error.message}</p>
            ) : null}
          </div>

          <DialogFooter>
            {showChecking ? (
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                Close
              </Button>
            ) : null}
            {showSetupPrompt ? (
              <>
                <Button variant="outline" onClick={handleNotNow}>
                  Not now
                </Button>
                <Button onClick={generation.prepare} disabled={blockedReason !== null}>
                  Download and set up
                </Button>
              </>
            ) : null}
            {showReady ? (
              <>
                <Button variant="outline" onClick={() => setRemoveOpen(true)}>
                  Remove speech-to-text
                </Button>
                <Button
                  onClick={generation.generate}
                  disabled={blockedReason !== null || generation.isBusy}
                >
                  Generate captions
                </Button>
              </>
            ) : null}
            {['preparing', 'downloading', 'transcribing', 'adding'].includes(phase) ? (
              <Button variant="outline" onClick={generation.cancel}>
                Cancel
              </Button>
            ) : null}
            {phase === 'error' ? (
              <>
                <Button variant="outline" onClick={() => handleOpenChange(false)}>
                  Close
                </Button>
                <Button onClick={generation.retry}>Try again</Button>
              </>
            ) : null}
            {phase === 'no-speech' ? (
              <>
                <Button variant="outline" onClick={() => handleOpenChange(false)}>
                  Close
                </Button>
                <Button onClick={generation.retry}>Try again</Button>
              </>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <DialogContent data-testid="captions-remove-dialog">
          <DialogHeader>
            <DialogTitle>Remove speech-to-text?</DialogTitle>
            <DialogDescription>
              This deletes the cached model files from your browser. You can download them again
              next time. Manual captions and SRT are not affected.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveOpen(false)} disabled={removing}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleRemove} disabled={removing}>
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
