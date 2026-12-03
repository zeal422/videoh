/**
 * Auto-caption pipeline (0.32.0): turn a Whisper word-timestamp result into
 * ordinary `SrtCue`s. Pure and browser-free, so the whole module runs in
 * Vitest's Node environment.
 *
 * The worker returns untrusted model output. Every chunk, timestamp, and text
 * value is validated here before a cue can reach `importCaptions`; the
 * command layer remains the final trust boundary.
 */
import { MAX_SRT_TIME_SECONDS, type SrtCue } from './srt'

/** A word with a resolved span, ready for the cue builder. */
export interface TranscriptWord {
  text: string
  start: number
  end: number
  /** True when the source chunk had leading whitespace. */
  spaceBefore: boolean
}

export interface CaptionCueOptions {
  maxCharsPerLine?: number
  maxLines?: number
  maxDuration?: number
  minDuration?: number
  pauseBreak?: number
}

/** The longest sequence the caption mix may render (30 minutes). */
export const CAPTION_MAX_AUDIO_SECONDS = 30 * 60

/** Upper bound on parsed words, so a hostile result cannot exhaust memory. */
export const MAX_TRANSCRIPT_WORDS = 20_000

/** Upper bound on emitted cues; overflow coalesces, never truncates. */
export const MAX_CAPTION_CUES = 2_000

/** A single model chunk is a phrase or a segment, never a whole transcript. */
const MAX_CHUNK_CHARS = 4_000

/** The minimum cue length the command layer accepts, in seconds. */
const MIN_CUE_SECONDS = 0.1

/** Pinned model and revision. A moving branch would change the bytes silently. */
export const CAPTION_MODEL_ID = 'onnx-community/whisper-base_timestamped'
export const CAPTION_MODEL_REVISION = '608c49e61301901684bc36cac8f74b95ff6b5a8e'

/**
 * Complete first-run transfer total measured in Phase 0 for the single WASM
 * q8 path: the cached model files plus the self-hosted asyncify runtime pair
 * fetched from `/ort/`.
 */
export const CAPTION_MODEL_BYTES = 106_556_271

/** The model files the q8 pipeline needs before cached inference can start. */
export const CAPTION_MODEL_FILES = [
  'config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'generation_config.json',
  'onnx/encoder_model_quantized.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
] as const

/** Browser caches Transformers.js uses for the model files and their hashes. */
export const CAPTION_CACHE_NAME = 'transformers-cache'
export const CAPTION_HASH_CACHE_NAME = 'experimental_transformers-hash-cache'

/**
 * Curated Whisper languages. `code` is the lower-case English name the
 * installed 4.3.2 build accepts, not an ISO code; one canonical form keeps the
 * runtime contract and the tests aligned.
 */
export const CAPTION_LANGUAGES = [
  { code: 'english', label: 'English' },
  { code: 'spanish', label: 'Spanish' },
  { code: 'french', label: 'French' },
  { code: 'german', label: 'German' },
  { code: 'portuguese', label: 'Portuguese' },
  { code: 'italian', label: 'Italian' },
  { code: 'japanese', label: 'Japanese' },
  { code: 'korean', label: 'Korean' },
  { code: 'chinese', label: 'Chinese' },
  { code: 'hindi', label: 'Hindi' },
  { code: 'arabic', label: 'Arabic' },
  { code: 'russian', label: 'Russian' },
] as const

/**
 * Resolve a requested language code. Returns the code for a known language and
 * `undefined` for anything else (an ISO code, mixed case, or an unknown name).
 * The pinned runtime defaults an absent language to English, so Auto is not
 * offered; the hook refuses `undefined` before the worker starts.
 */
export function resolveCaptionLanguage(code: string): string | undefined {
  for (const language of CAPTION_LANGUAGES) {
    if (language.code === code) return language.code
  }
  return undefined
}

const SPECIAL_TOKEN_RE = /<\|[^|]*\|>/g
const BLANK_AUDIO_RE = /\[BLANK_AUDIO\]/gi
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/g
const WS_RE = /\s+/g
const SENTENCE_END_RE = /[.!?\u3002\uFF01\uFF1F]$/

function cleanText(raw: string): string {
  return raw
    .replace(SPECIAL_TOKEN_RE, ' ')
    .replace(BLANK_AUDIO_RE, ' ')
    .replace(CONTROL_RE, ' ')
    .replace(WS_RE, ' ')
    .trim()
}

function endsSentence(text: string): boolean {
  return SENTENCE_END_RE.test(text)
}

interface RawChunk {
  start: number
  end: number | null
  text: string
  spaceBefore: boolean
}

interface MutableWord {
  text: string
  start: number
  end: number
  spaceBefore: boolean
}

/**
 * Split one chunk into words. A word chunk stays one word; a segment chunk
 * distributes its span proportionally by character count, keeping punctuation
 * attached and spaces only where the raw text had them.
 */
function splitChunk(chunk: RawChunk): MutableWord[] {
  const pieces = chunk.text.split(WS_RE).filter((piece) => piece.length > 0)
  const start = chunk.start
  const end = chunk.end!
  const span = end - start
  if (pieces.length === 1) {
    return [{ text: pieces[0]!, start, end, spaceBefore: chunk.spaceBefore }]
  }
  const totalChars = pieces.reduce((sum, piece) => sum + piece.length, 0)
  const words: MutableWord[] = []
  let consumed = 0
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]!
    const before = consumed
    consumed += piece.length
    const wordStart = start + (span * before) / totalChars
    const wordEnd = start + (span * consumed) / totalChars
    const clampedStart = Math.min(Math.max(wordStart, start), end)
    const clampedEnd = Math.min(Math.max(wordEnd, clampedStart), end)
    // A hostile subnormal span can round a distributed word to zero duration.
    // The parser contract drops a word with no positive span after clamping.
    if (clampedEnd <= clampedStart) continue
    words.push({
      text: piece,
      start: clampedStart,
      end: clampedEnd,
      spaceBefore: index === 0 ? chunk.spaceBefore : true,
    })
  }
  return words
}

/** Sort, deduplicate, and merge overlapping words. Never mutates the input. */
function normalizeWords(words: readonly MutableWord[]): TranscriptWord[] {
  const sorted = words
    .map((word) => ({ ...word }))
    .sort(
      (a, b) =>
        a.start - b.start || a.end - b.end || (a.text === b.text ? 0 : a.text < b.text ? -1 : 1),
    )
  const out: MutableWord[] = []
  const seen = new Set<string>()
  for (const word of sorted) {
    const key = `${word.start}\u0000${word.end}\u0000${word.text}`
    if (seen.has(key)) continue
    seen.add(key)
    const previous = out[out.length - 1]
    if (previous && word.start < previous.end) {
      const separator = word.spaceBefore ? ' ' : ''
      previous.text += separator + word.text
      previous.end = Math.max(previous.end, word.end)
      continue
    }
    out.push(word)
  }
  return out.slice(0, MAX_TRANSCRIPT_WORDS)
}

/**
 * Parse a raw Whisper result into ordered words clamped into the sequence.
 * Anything malformed, non-finite, negative, inverted, zero-length, blank, or
 * out of range is dropped. An open `[start, null]` end is resolved after
 * sorting against the next accepted start, a 6-second cap, and the duration.
 */
export function parseTranscriptChunks(result: unknown, duration: number): TranscriptWord[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  if (typeof result !== 'object' || result === null) return []
  const chunks = (result as { chunks?: unknown }).chunks
  if (!Array.isArray(chunks)) return []

  const raw: RawChunk[] = []
  for (const chunk of chunks) {
    if (typeof chunk !== 'object' || chunk === null) continue
    const { text, timestamp } = chunk as { text?: unknown; timestamp?: unknown }
    if (typeof text !== 'string') continue
    if (!Array.isArray(timestamp) || timestamp.length !== 2) continue
    const rawStart = timestamp[0]
    const rawEnd = timestamp[1]
    if (typeof rawStart !== 'number' || !Number.isFinite(rawStart)) continue
    if (rawEnd !== null && (typeof rawEnd !== 'number' || !Number.isFinite(rawEnd))) continue
    if (rawStart < 0 || rawStart >= duration) continue
    if (rawEnd !== null && (rawEnd < 0 || rawEnd <= rawStart)) continue
    const cleaned = cleanText(text)
    if (cleaned === '' || cleaned.length > MAX_CHUNK_CHARS) continue
    if (raw.length >= MAX_TRANSCRIPT_WORDS) break
    const start = Math.min(rawStart, duration)
    const end = rawEnd === null ? null : Math.min(rawEnd, duration)
    raw.push({
      start,
      end,
      text: cleaned,
      spaceBefore: /^\s/.test(text),
    })
  }

  // Null ends are resolved against the next accepted chunk in start order.
  raw.sort((a, b) => a.start - b.start || (a.end ?? Infinity) - (b.end ?? Infinity))
  for (let index = 0; index < raw.length; index++) {
    const chunk = raw[index]!
    if (chunk.end !== null) continue
    const nextStart = raw[index + 1]?.start ?? null
    const cap = chunk.start + 6
    chunk.end = Math.min(nextStart === null ? cap : Math.min(nextStart, cap), duration)
    if (!(chunk.end > chunk.start)) chunk.end = null
  }

  const words: MutableWord[] = []
  for (const chunk of raw) {
    if (chunk.end === null) continue
    // A segment can expand into many words; stop before a hostile result can
    // build millions of them. normalizeWords still enforces the exact cap.
    if (words.length >= MAX_TRANSCRIPT_WORDS) break
    words.push(...splitChunk({ ...chunk, end: chunk.end }))
  }
  return normalizeWords(words)
}

function positiveNumber(value: number | undefined, fallback: number, floor: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= floor ? value : fallback
}

function positiveInteger(value: number | undefined, fallback: number, floor: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= floor
    ? Math.floor(value)
    : fallback
}

interface CueDraft {
  start: number
  end: number
  lines: string[]
  text: string
  /** Whether the cue's first word carried leading whitespace. */
  firstSpaceBefore: boolean
}

/** Add one word to the current line, wrapping once; null means a third line. */
function placeWord(
  lines: string[],
  word: TranscriptWord,
  maxChars: number,
  maxLines: number,
): string[] | null {
  const next = lines.slice()
  const last = next.length - 1
  const current = next[last]!
  const separator = word.spaceBefore && current.length > 0 ? ' ' : ''
  if (current.length === 0 || current.length + separator.length + word.text.length <= maxChars) {
    next[last] = current + separator + word.text
    return next
  }
  if (next.length >= maxLines) return null
  next.push(word.text)
  return next
}

/** Merge cue b into a, keeping every word and the documented precedence. */
function mergeDrafts(a: CueDraft, b: CueDraft): CueDraft {
  const separator = b.firstSpaceBefore ? ' ' : ''
  return {
    start: a.start,
    end: Math.max(a.end, b.end),
    lines: [...a.lines, ...b.lines],
    text: a.text + separator + b.text,
    firstSpaceBefore: a.firstSpaceBefore,
  }
}

/** Coalesce down to the cue cap by repeatedly merging the shortest pair. */
function coalesceCues(cues: CueDraft[]): CueDraft[] {
  if (cues.length <= MAX_CAPTION_CUES) return cues
  const out = cues.slice()
  while (out.length > MAX_CAPTION_CUES) {
    let bestIndex = 0
    let bestSpan = Infinity
    for (let index = 0; index < out.length - 1; index++) {
      const span = out[index + 1]!.end - out[index]!.start
      if (span < bestSpan) {
        bestSpan = span
        bestIndex = index
      }
    }
    const merged = mergeDrafts(out[bestIndex]!, out[bestIndex + 1]!)
    out.splice(bestIndex, 2, merged)
  }
  return out
}

/**
 * Group words greedily into cue drafts, keeping the first word's boundary
 * spacing so a later merge does not invent a space.
 */
function buildCaptionDrafts(
  words: readonly TranscriptWord[],
  options: CaptionCueOptions = {},
): CueDraft[] {
  const maxChars = positiveInteger(options.maxCharsPerLine, 42, 1)
  const maxLines = positiveInteger(options.maxLines, 2, 1)
  const maxDuration = positiveNumber(options.maxDuration, 6, MIN_CUE_SECONDS)
  const minDuration = positiveNumber(options.minDuration, 1, 0)
  const pauseBreak = positiveNumber(options.pauseBreak, 0.8, 0)

  // Re-validate here: the builder is exported, so it cannot assume the parser
  // ran. Copy the words so the caller's array and objects stay untouched.
  const safe = normalizeWords(
    words
      .filter(
        (word): word is MutableWord =>
          typeof word === 'object' &&
          word !== null &&
          typeof word.text === 'string' &&
          word.text.trim() !== '' &&
          Number.isFinite(word.start) &&
          Number.isFinite(word.end) &&
          word.start >= 0 &&
          word.end > word.start,
      )
      .map((word) => ({
        text: word.text.trim(),
        start: word.start,
        end: word.end,
        spaceBefore: word.spaceBefore === true,
      })),
  )
  if (safe.length === 0) return []

  const drafts: CueDraft[] = []
  let current: TranscriptWord[] = []
  let lines: string[] = ['']

  const flush = (end: number) => {
    const first = current[0]!
    const text = lines
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0)
      .join('\n')
    drafts.push({
      start: first.start,
      end,
      lines: lines.map((line) => line.trimEnd()).filter((line) => line.length > 0),
      text,
      firstSpaceBefore: first.spaceBefore,
    })
    current = []
    lines = ['']
  }

  for (const word of safe) {
    if (current.length === 0) {
      current = [word]
      lines = [word.text]
      continue
    }
    const previous = current[current.length - 1]!
    const pause = word.start - previous.end >= pauseBreak
    const sentence = endsSentence(previous.text)
    const placed = placeWord(lines, word, maxChars, maxLines)
    const overflow = placed === null
    const durationOverflow = word.end - current[0]!.start > maxDuration
    if (pause || sentence || overflow || durationOverflow) {
      flush(previous.end)
      current = [word]
      lines = [word.text]
      continue
    }
    current.push(word)
    lines = placed!
  }
  flush(current[current.length - 1]!.end)

  // Enforce order, the max-duration cap, and a minimum span without losing
  // text. Correcting in seconds keeps the millisecond conversion exact; the
  // epsilon keeps a floating 0.1-second span from reading as 0.099999...
  const epsilon = 1e-9
  const bounded: CueDraft[] = drafts.map((cue) => {
    const start = Math.max(0, cue.start)
    const end = Math.min(cue.end, start + maxDuration)
    return { ...cue, start, end }
  })

  const adjusted: CueDraft[] = []
  for (let index = 0; index < bounded.length; index++) {
    const cue = bounded[index]!
    const previous = adjusted[adjusted.length - 1]
    if (previous) cue.start = Math.max(cue.start, previous.end)
    const nextStart = bounded[index + 1]?.start ?? Infinity
    const target = Math.min(
      cue.start + Math.max(minDuration, MIN_CUE_SECONDS),
      cue.start + maxDuration,
      nextStart,
    )
    if (target > cue.end) cue.end = target
    // The duration cap can leave a residual short cue when speech is dense.
    // Merge it forward, or prepend it to the next cue, rather than emitting a
    // cue the command layer would refuse. Text is never dropped.
    if (cue.end - cue.start + epsilon < MIN_CUE_SECONDS) {
      const next = bounded[index + 1]
      const gap = previous ? cue.start - previous.end : Infinity
      // A short cue after a real pause belongs with the next cue, not
      // stretched across the silence at the end of the previous one.
      if (next && (!previous || gap >= pauseBreak)) {
        bounded[index + 1] = {
          ...next,
          start: Math.min(next.start, cue.start),
          text: cue.text + (next.firstSpaceBefore ? ' ' : '') + next.text,
          lines: [...cue.lines, ...next.lines],
          firstSpaceBefore: cue.firstSpaceBefore,
        }
      } else if (previous) {
        adjusted[adjusted.length - 1] = mergeDrafts(previous, cue)
      }
      continue
    }
    adjusted.push(cue)
  }

  return coalesceCues(adjusted)
}

/** Convert one draft into the integer-millisecond cue the command layer takes. */
function cueToSrt(cue: CueDraft, maxMs = MAX_SRT_TIME_SECONDS * 1000): SrtCue {
  const startMs = Math.min(Math.max(0, Math.round(cue.start * 1000)), maxMs)
  const endMs = Math.min(Math.max(startMs + 1, Math.round(cue.end * 1000)), maxMs)
  return { startMs, endMs, text: cue.text.trim() }
}

/**
 * Group words greedily into readable cues: at most two lines of
 * `maxCharsPerLine`, breaking on sentences, pauses, overflow, and
 * `maxDuration`. The 2,000-cue cap coalesces; it never truncates text.
 */
export function buildCaptionCues(
  words: readonly TranscriptWord[],
  options: CaptionCueOptions = {},
): SrtCue[] {
  return buildCaptionDrafts(words, options).map((cue) => cueToSrt(cue))
}

/** Compose the parser and builder for a raw worker result. */
export function cuesFromTranscript(
  result: unknown,
  duration: number,
  options: CaptionCueOptions = {},
): SrtCue[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  const maxMs = Math.min(Math.round(duration * 1000), MAX_SRT_TIME_SECONDS * 1000)
  const drafts = buildCaptionDrafts(parseTranscriptChunks(result, duration), options)
  const out: SrtCue[] = []
  for (const draft of drafts) {
    const timed = cueToSrt(draft, maxMs)
    if (timed.startMs >= maxMs) continue
    if (timed.endMs - timed.startMs < 100) {
      const previous = out[out.length - 1]
      const shiftedStart = Math.max(0, timed.endMs - 100)
      // Keep a separate 100 ms cue when there is room; merging a fragment
      // near the sequence end would otherwise stretch the previous cue across
      // a long silent gap.
      if (previous && shiftedStart < previous.endMs) {
        previous.text += (draft.firstSpaceBefore ? ' ' : '') + timed.text
        previous.endMs = Math.max(previous.endMs, timed.endMs)
      } else if (timed.endMs >= 100) {
        out.push({ startMs: shiftedStart, endMs: timed.endMs, text: timed.text })
      }
      continue
    }
    out.push(timed)
  }
  return out
}

/** Map integer-millisecond cues to the seconds payload `importCaptions` takes. */
export function captionImportPayload(
  cues: readonly SrtCue[],
): { start: number; duration: number; text: string }[] {
  return cues.map((cue) => ({
    start: cue.startMs / 1000,
    duration: (cue.endMs - cue.startMs) / 1000,
    text: cue.text,
  }))
}
