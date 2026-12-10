/**
 * WebVTT codec (0.8.9 serializer, 0.37.0 parser): escape, timestamp, document
 * helpers, and a pure decoder behind the captions Import and Download VTT
 * buttons. Keep it browser-free, like the SRT codec; collection, ordering, and
 * range checks stay in `srt.ts`.
 *
 * The decoder maps only WHOLE-CUE bold and italic to the text clip flags.
 * Partial styling, voice/class spans, ruby, underline, inline timestamps, and
 * cue positioning settings are stripped: this editor's text model has no rich
 * text. Partial styling and cue settings are reported as separate counts.
 */
import { MIN_CLIP_DURATION } from './constants'
import { compareSrtCues, MAX_SRT_TIME_SECONDS, type SrtCue } from './srt'

export interface VttCue extends SrtCue {
  /** Whole-cue `<b>` emphasis, explicit false when absent. */
  bold?: boolean
  /** Whole-cue `<i>` emphasis, explicit false when absent. */
  italic?: boolean
}

export interface VttParseResult {
  cues: VttCue[]
  /** Malformed cues only; NOTE/STYLE/REGION blocks are not cues. */
  dropped: number
  /** Cues whose partial inline styling was stripped (counted once per cue). */
  partialStyleDrops: number
  /** Cues whose positioning settings were ignored (counted once per cue). */
  cueSettingsDropped: number
}

/**
 * Escape cue text per the WebVTT spec: ampersands first, then angle
 * brackets, so the timestamp arrow becomes `--&gt;` losslessly and no
 * literal `-->` survives in payload text. Single-pass: already-escaped
 * input is escaped again, rendering its characters unchanged.
 */
export function escapeVttText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Format integer milliseconds as `HH:MM:SS.mmm` (no float math). */
function formatTimestampVtt(ms: number): string {
  const hours = Math.floor(ms / 3600000)
  const minutes = Math.floor((ms % 3600000) / 60000)
  const seconds = Math.floor((ms % 60000) / 1000)
  const millis = ms % 1000
  const pad = (v: number, len: number) => String(v).padStart(len, '0')
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}.${pad(millis, 3)}`
}

/**
 * Normalize cue text for a WebVTT payload: CR and CRLF to LF, runs of two or
 * more newlines collapsed to one, leading and trailing newline runs
 * trimmed. A blank line terminates a VTT cue, so no blank run may pass
 * through; the export path already trims via the collector, and this
 * mirrors that defense for direct input.
 */
function normalizeVttText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/^\n+|\n+$/g, '')
}

/** The supported timestamp bound in milliseconds. */
const MAX_MS = MAX_SRT_TIME_SECONDS * 1000
/** Cues must last at least the engine minimum: 0.1 s in milliseconds. */
const MIN_CUE_MS = MIN_CLIP_DURATION * 1000

/**
 * Parse one WebVTT timestamp (`MM:SS.mmm` or `HH:MM:SS.mmm`) to integer
 * milliseconds, or null when malformed. Minutes and seconds accept one or two
 * digits so a sloppy file parses instead of dropping; output stays canonical
 * two-digit.
 */
function parseVttTimestamp(raw: string): number | null {
  const parts = raw.trim().split(':')
  if (parts.length !== 2 && parts.length !== 3) return null
  const secondsPart = parts[parts.length - 1]!
  const secondsMatch = /^(\d{1,2})\.(\d{3})$/.exec(secondsPart)
  if (!secondsMatch) return null
  const seconds = Number(secondsMatch[1])
  const millis = Number(secondsMatch[2])
  if (seconds >= 60) return null
  let hours = 0
  let minutes: number
  const hoursRaw = parts.length === 3 ? parts[0]! : ''
  const minutesRaw = parts.length === 2 ? parts[0]! : parts[1]!
  // Number() accepts +1, 1e2, and 0x10; a timestamp component is digits only.
  if (parts.length === 3) {
    if (!/^\d+$/.test(hoursRaw)) return null
    hours = Number(hoursRaw)
  }
  if (!/^\d+$/.test(minutesRaw)) return null
  minutes = Number(minutesRaw)
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || minutes >= 60) return null
  const total = ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis
  return Math.round(total)
}

/**
 * Parse one cue timing line: `start --> end` plus optional settings. The end
 * stops at whitespace; anything after it is a cue setting (positioning,
 * alignment, region), which the decoder reports rather than applies.
 */
function parseTimingLine(
  line: string,
): { startMs: number; endMs: number; settings: string[] } | null {
  if (line.split('-->').length !== 2) return null
  const [rawStart, rawEnd] = line.split('-->')
  const startMs = parseVttTimestamp(rawStart)
  if (startMs === null) return null
  const endParts = rawEnd.trim().split(/\s+/).filter(Boolean)
  const endToken = endParts[0]
  // `00:01.000 -->` leaves no end token. Refuse the cue instead of passing
  // undefined into the timestamp parser, which would throw and lose the file.
  if (endToken === undefined) return null
  const endMs = parseVttTimestamp(endToken)
  if (endMs === null) return null
  return { startMs, endMs, settings: endParts.slice(1) }
}

/** True for a block the decoder owns but that is not a cue. */
function isMetadataBlock(firstLine: string): boolean {
  const line = firstLine.trim()
  // WEBVTT is the document header, consumed once before the block loop. A
  // later `WEBVTT-intro` line is an ordinary cue identifier, not a header.
  if (line === 'NOTE' || line.startsWith('NOTE ') || line.startsWith('NOTE\t')) return true
  return line === 'STYLE' || line === 'REGION'
}

/**
 * STYLE and REGION normally name metadata blocks, but the grammar also allows
 * either as an ordinary cue identifier. The second line decides: a valid
 * timing line makes the block a cue, and only a real metadata block is skipped.
 */
function isTimedMetadataIdentifier(firstLine: string): boolean {
  const line = firstLine.trim()
  return line === 'STYLE' || line === 'REGION'
}

/** Decode entities in already-tag-stripped text; unknown entities survive. */
function decodeVttEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#X[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g,
    (whole, body: string) => {
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const code = Number.parseInt(body.slice(2), 16)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole
      }
      if (body.startsWith('#')) {
        const code = Number.parseInt(body.slice(1), 10)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : whole
      }
      switch (body) {
        case 'amp':
          return '&'
        case 'lt':
          return '<'
        case 'gt':
          return '>'
        case 'quot':
          return '"'
        case 'apos':
          return "'"
        case 'nbsp':
          return '\u00a0'
        case 'lrm':
          return '\u200e'
        case 'rlm':
          return '\u200f'
        default:
          return whole
      }
    },
  )
}

/** Tags that represent inline styling (their removal is a partial style drop). */
const STYLE_TAG_RE = /^<\/?(?:b|i|u|ruby|rt|font|c|v|lang)(?:[.\s][^>]*)?>$/i
/** Inline timestamps are timing data, not styling. */
const INLINE_TIMESTAMP_RE = /^<\d{1,2}:\d{2}(?::\d{2})?\.\d{3}>$/
const INLINE_TIMESTAMP_GLOBAL_RE = /<\d{1,2}:\d{2}(?::\d{2})?\.\d{3}>/g

/**
 * Strip one left-to-right pass of raw `<...>` tags. Entities are decoded
 * AFTER the scan, so an escaped `&lt;i&gt;` stays literal text instead of
 * becoming markup and being deleted.
 */
function stripVttTags(raw: string): { text: string; partialStyle: boolean } {
  let text = ''
  let partialStyle = false
  let index = 0
  while (index < raw.length) {
    const open = raw.indexOf('<', index)
    if (open === -1) {
      text += raw.slice(index)
      break
    }
    text += raw.slice(index, open)
    const close = raw.indexOf('>', open + 1)
    if (close === -1) {
      text += raw.slice(open)
      break
    }
    const tag = raw.slice(open, close + 1)
    // The wrapper tags were already consumed by `unwrapEmphasis`; any tag
    // left here is partial and is dropped. Inline timestamps are not styling.
    if (!INLINE_TIMESTAMP_RE.test(tag) && STYLE_TAG_RE.test(tag)) partialStyle = true
    index = close + 1
  }
  return { text: decodeVttEntities(text), partialStyle }
}

/**
 * Next matching tag in a linear scan. The old global-regex form let an
 * unterminated `<b ` run `[^\>]*` to the end of the cue at every start, which
 * is quadratic on a hostile file. Locating `>` with `indexOf` first makes each
 * candidate O(1) and the whole scan O(n). The body cannot contain `>`, so the
 * simple tag parser below has no ambiguous tail to backtrack over.
 */
function nextTag(
  raw: string,
  tag: string,
  from: number,
): { index: number; end: number; closing: boolean } | null {
  let cursor = from
  while (cursor < raw.length) {
    const open = raw.indexOf('<', cursor)
    if (open === -1) return null
    const close = raw.indexOf('>', open + 1)
    // No closing bracket after this `<` means no later tag can close either.
    if (close === -1) return null
    // A stray `<` must not consume the first `>` when a real tag starts inside
    // that span. Check every `<` before the cached `>`, then skip the whole
    // span. Each character is visited once, so the scan stays linear.
    let candidate = open
    while (candidate !== -1 && candidate < close) {
      let index = candidate + 1
      const closing = raw.charCodeAt(index) === 47 // '/'
      if (closing) index += 1
      // The tag names are one to four characters, so slicing just the name
      // keeps the candidate check O(1) without copying the whole body.
      if (raw.slice(index, index + tag.length).toLowerCase() === tag) {
        index += tag.length
        if (index === close || raw[index] === '.' || /\s/.test(raw[index]!)) {
          return { index: candidate, end: close + 1, closing }
        }
      }
      candidate = raw.indexOf('<', candidate + 1)
    }
    cursor = close + 1
  }
  return null
}

/**
 * Remove whole-cue `<b>`/`<i>` wrappers (nested in either order) and report
 * which flags they set. Only a wrapper that covers the ENTIRE cue counts;
 * partial emphasis stays a style drop. Returns the inner body.
 */
function unwrapTag(raw: string, tag: 'b' | 'i'): string | null {
  // A whole-cue wrapper may carry a class or annotation on its opening tag
  // (`<i class="foreignphrase">` or `<i.foreignphrase>`). The closing tag has
  // no attributes, and both ends must match the same wrapper.
  const first = nextTag(raw, tag, 0)
  if (!first || first.index !== 0 || first.closing) return null
  let depth = 1
  let cursor = first.end
  while (true) {
    const match = nextTag(raw, tag, cursor)
    if (!match) return null
    if (match.closing) depth -= 1
    else depth += 1
    if (depth === 0) {
      // The outer wrapper must close at the very end. `<b>a</b> b</b>` is
      // partial emphasis, not a whole-cue wrapper.
      return match.end === raw.length ? raw.slice(first.end, match.index) : null
    }
    cursor = match.end
  }
}

/**
 * Remove a whole-cue voice, class, or language container. These wrappers carry
 * no emphasis of their own, but emphasis inside them can still cover the whole
 * cue. Returning the container's inner body lets the emphasis check see it,
 * while the caller keeps the container itself as a partial-style drop.
 */
function unwrapContainer(raw: string): string | null {
  const text = raw.trim()
  const opening = /^<(v|c|lang)(?:[.\s][^>]*)?>/i.exec(text)
  if (!opening) return null
  const tag = opening[1]!.toLowerCase()
  let depth = 1
  let cursor = opening[0].length
  let sawClosing = false
  while (true) {
    const match = nextTag(text, tag, cursor)
    if (!match) break
    if (match.closing) {
      depth -= 1
      sawClosing = true
    } else depth += 1
    if (depth === 0) {
      return match.end === text.length ? text.slice(opening[0].length, match.index) : null
    }
    cursor = match.end
  }
  // A voice, class, or language span may be closed implicitly at the end of
  // the cue. With no closing tag at all, the whole remaining text is the
  // container body; emphasis inside it still covers the whole cue.
  return sawClosing ? null : text.slice(opening[0].length)
}

function unwrapEmphasis(raw: string): {
  body: string
  bold: boolean
  italic: boolean
  containerStyle: boolean
} {
  let body = raw.trim()
  let bold = false
  let italic = false
  let containerStyle = false
  // A safe processing bound: deeply nested wrappers still unwrap in a few
  // passes, while a hostile cue cannot make the parser rescan the whole body
  // once per wrapper. Anything left over is stripped as partial styling.
  for (let pass = 0; pass < 32; pass += 1) {
    const containerBody = unwrapContainer(body)
    if (containerBody !== null) {
      containerStyle = true
      body = containerBody.trim()
      continue
    }
    const boldBody = unwrapTag(body, 'b')
    if (boldBody !== null) {
      bold = true
      body = boldBody.trim()
      continue
    }
    const italicBody = unwrapTag(body, 'i')
    if (italicBody !== null) {
      italic = true
      body = italicBody.trim()
      continue
    }
    break
  }
  return { body, bold, italic, containerStyle }
}

/**
 * Parse WebVTT text into cues. Malformed cues (no timing, inverted or
 * negative times, out-of-range values, blank text, sub-minimum durations) are
 * skipped and counted in `dropped`. Header metadata, NOTE, STYLE, and REGION
 * blocks are skipped without counting. Cues come back start-ordered with the
 * shared SRT ordering.
 */
export function parseVtt(input: string): VttParseResult {
  const cues: VttCue[] = []
  let dropped = 0
  let partialStyleDrops = 0
  let cueSettingsDropped = 0
  const normalized = input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  // Only a truly empty line ends a cue block. A line holding spaces is cue
  // text, not a separator.
  const blocks = normalized.split(/\n\n+/)
  // Consume the document header only at the start. A later cue identifier may
  // itself start with WEBVTT (for example WEBVTT-intro).
  if (blocks.length > 0 && blocks[0]!.split('\n')[0]!.trim().startsWith('WEBVTT')) {
    blocks.shift()
  }
  for (const block of blocks) {
    const lines = block.split('\n')
    const firstLine = lines[0]!
    if (isMetadataBlock(firstLine)) {
      // STYLE or REGION may itself be a cue identifier; a valid second-line
      // timing proves this block is a cue, not a metadata section.
      const timedIdentifier =
        isTimedMetadataIdentifier(firstLine) &&
        lines.length > 1 &&
        parseTimingLine(lines[1]!) !== null
      if (!timedIdentifier) continue
    }
    if (block.trim() === '') continue
    let timing = parseTimingLine(firstLine)
    let cursor = 0
    if (timing === null && lines.length > 1) {
      // Any non-timing first line is a cue identifier; only the second line
      // may carry the timing.
      timing = parseTimingLine(lines[1]!)
      if (timing !== null) cursor = 1
    }
    if (timing === null) {
      dropped += 1
      continue
    }
    const { startMs, endMs, settings } = timing
    const rawText = lines
      .slice(cursor + 1)
      .join('\n')
      .trim()
    // Inline timestamps carry timing, not visible styling. Remove them before
    // the whole-cue wrapper check so a timestamp inside or before a bold span
    // does not hide the wrapper; stripVttTags would remove them later anyway.
    const emphasisBody = rawText.replace(INLINE_TIMESTAMP_GLOBAL_RE, '')
    const { body, bold, italic, containerStyle } = unwrapEmphasis(emphasisBody)
    const { text, partialStyle } = stripVttTags(body)
    const trimmed = text.trim()
    if (
      startMs < 0 ||
      endMs <= startMs ||
      endMs - startMs < MIN_CUE_MS ||
      startMs > MAX_MS ||
      endMs > MAX_MS ||
      trimmed === ''
    ) {
      dropped += 1
      continue
    }
    if (partialStyle || containerStyle) partialStyleDrops += 1
    if (settings.length > 0) cueSettingsDropped += 1
    cues.push({ startMs, endMs, text: trimmed, bold, italic })
  }
  cues.sort(compareSrtCues)
  return { cues, dropped, partialStyleDrops, cueSettingsDropped }
}

/**
 * Serialize cues to WebVTT: `WEBVTT` header plus blank line, then cues in
 * emitted order separated by single blank lines, no sequence numbers.
 * Blank-text cues are dropped (mirroring the SRT export skip); an end
 * before start clamps to start + 1 ms. Valid input only: the export path
 * filters through `collectCaptionCues` first.
 */
export function serializeVtt(cues: SrtCue[]): string {
  let out = 'WEBVTT\n\n'
  for (const cue of cues) {
    const text = normalizeVttText(cue.text)
    if (text.trim() === '') continue
    const endMs = Math.max(cue.endMs, cue.startMs + 1)
    out += `${formatTimestampVtt(cue.startMs)} --> ${formatTimestampVtt(endMs)}\n${escapeVttText(text)}\n\n`
  }
  return out
}
