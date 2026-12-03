import { describe, expect, it } from 'vitest'

import {
  CAPTION_LANGUAGES,
  CAPTION_MAX_AUDIO_SECONDS,
  CAPTION_MODEL_BYTES,
  MAX_CAPTION_CUES,
  MAX_TRANSCRIPT_WORDS,
  buildCaptionCues,
  captionImportPayload,
  cuesFromTranscript,
  parseTranscriptChunks,
  resolveCaptionLanguage,
  type TranscriptWord,
} from '../caption-generation'

const word = (text: string, start: number, end: number, spaceBefore = true): TranscriptWord => ({
  text,
  start,
  end,
  spaceBefore,
})

const chunk = (text: string, start: number | null, end: number | null) => ({
  text,
  timestamp: [start, end],
})

describe('parseTranscriptChunks', () => {
  it('rejects a result that is not an object with a chunks array', () => {
    for (const value of [null, undefined, 1, 'x', {}, { chunks: null }, { chunks: {} }]) {
      expect(parseTranscriptChunks(value, 10)).toEqual([])
    }
  })

  it('rejects a non-finite or non-positive duration', () => {
    const result = { chunks: [chunk(' hi', 0, 1)] }
    for (const duration of [Number.NaN, Infinity, 0, -1]) {
      expect(parseTranscriptChunks(result, duration)).toEqual([])
    }
  })

  it('parses valid words in start order and keeps leading-space metadata', () => {
    const result = {
      chunks: [chunk(' world', 0.4, 0.8), chunk(' Hello', 0.1, 0.4)],
    }
    expect(parseTranscriptChunks(result, 2)).toEqual([
      { text: 'Hello', start: 0.1, end: 0.4, spaceBefore: true },
      { text: 'world', start: 0.4, end: 0.8, spaceBefore: true },
    ])
  })

  it('drops malformed, non-finite, negative, inverted, zero-length, and out-of-range chunks', () => {
    const result = {
      chunks: [
        null,
        {},
        { text: 1, timestamp: [0, 1] },
        { text: 'no timestamp' },
        { text: 'one', timestamp: [0] },
        { text: 'nan', timestamp: [Number.NaN, 1] },
        { text: 'inf', timestamp: [0, Infinity] },
        { text: 'negative', timestamp: [-1, 1] },
        { text: 'negative end', timestamp: [0.5, -1] },
        { text: 'inverted', timestamp: [1, 0.5] },
        { text: 'zero', timestamp: [0.5, 0.5] },
        { text: 'past', timestamp: [11, 12] },
        { text: 'before zero', timestamp: [0, -0.5] },
        chunk(' kept', 1, 2),
      ],
    }
    expect(parseTranscriptChunks(result, 10)).toEqual([
      { text: 'kept', start: 1, end: 2, spaceBefore: true },
    ])
  })

  it('drops a segment word whose clamped span rounds to zero', () => {
    // A subnormal segment span makes the first proportional distribution
    // round to zero. The parser contract drops a word with no positive span.
    const words = parseTranscriptChunks({ chunks: [chunk('a b', 0, 5e-324)] }, 1)
    expect(words.map((word) => word.text)).toEqual(['b'])
    expect(words.every((word) => word.end > word.start)).toBe(true)
  })

  it('clamps a valid end into the sequence duration', () => {
    const result = { chunks: [chunk(' long', 1, 9)] }
    expect(parseTranscriptChunks(result, 4)).toEqual([
      { text: 'long', start: 1, end: 4, spaceBefore: true },
    ])
  })

  it('resolves a non-final open end to the next start, the 6-second cap, or the duration', () => {
    expect(
      parseTranscriptChunks({ chunks: [chunk(' a', 1, null), chunk(' b', 2.5, 3)] }, 10),
    ).toEqual([{ text: 'a', start: 1, end: 2.5, spaceBefore: true }, word('b', 2.5, 3)])

    expect(
      parseTranscriptChunks({ chunks: [chunk(' a', 1, null), chunk(' b', 9, 10)] }, 10),
    ).toEqual([{ text: 'a', start: 1, end: 7, spaceBefore: true }, word('b', 9, 10)])

    expect(parseTranscriptChunks({ chunks: [chunk(' a', 4, null)] }, 10)).toEqual([
      { text: 'a', start: 4, end: 10, spaceBefore: true },
    ])
  })

  it('drops a final open chunk that starts at the sequence end', () => {
    expect(parseTranscriptChunks({ chunks: [chunk(' a', 10, null)] }, 10)).toEqual([])
  })

  it('strips special tokens and blank-audio markers while keeping annotations', () => {
    expect(
      parseTranscriptChunks(
        {
          chunks: [
            chunk('<|startoftranscript|> Hello <|endoftext|>', 0, 1),
            chunk('[BLANK_AUDIO]', 1, 2),
            chunk('[laughter]', 2, 3),
            chunk('[music]', 3, 4),
          ],
        },
        10,
      ),
    ).toEqual([
      { text: 'Hello', start: 0, end: 1, spaceBefore: false },
      { text: '[laughter]', start: 2, end: 3, spaceBefore: false },
      { text: '[music]', start: 3, end: 4, spaceBefore: false },
    ])
  })

  it('drops blank text and collapses control characters and whitespace', () => {
    expect(
      parseTranscriptChunks(
        {
          chunks: [
            chunk('   ', 0, 1),
            chunk(' hello\u0000\tworld ', 1, 2),
            chunk('[BLANK_AUDIO] [blank_audio]', 2, 3),
          ],
        },
        10,
      ),
    ).toEqual([
      { text: 'hello', start: 1, end: 1.5, spaceBefore: true },
      { text: 'world', start: 1.5, end: 2, spaceBefore: true },
    ])
  })

  it('keeps a very long unbroken word', () => {
    const long = 'x'.repeat(500)
    expect(parseTranscriptChunks({ chunks: [chunk(long, 0, 1)] }, 1)).toEqual([
      { text: long, start: 0, end: 1, spaceBefore: false },
    ])
  })

  it('splits a segment chunk proportionally by character count', () => {
    const result = { chunks: [chunk(' Hello brave world', 0, 3)] }
    expect(parseTranscriptChunks(result, 5)).toEqual([
      { text: 'Hello', start: 0, end: 1, spaceBefore: true },
      { text: 'brave', start: 1, end: 2, spaceBefore: true },
      { text: 'world', start: 2, end: 3, spaceBefore: true },
    ])
  })

  it('keeps a CJK run without spaces as one word and a mixed run split', () => {
    expect(parseTranscriptChunks({ chunks: [chunk('你好世界', 0, 1)] }, 1)).toEqual([
      { text: '你好世界', start: 0, end: 1, spaceBefore: false },
    ])
    const mixed = parseTranscriptChunks({ chunks: [chunk('Hello 你好', 0, 2)] }, 2)
    expect(mixed.map((word) => word.text)).toEqual(['Hello', '你好'])
    expect(mixed[0]!.start).toBe(0)
    expect(mixed[0]!.end).toBeCloseTo(10 / 7)
    expect(mixed[1]!.start).toBeCloseTo(10 / 7)
    expect(mixed[1]!.end).toBe(2)
  })

  it('deduplicates identical words and merges overlapping words', () => {
    const result = {
      chunks: [chunk(' a', 0, 1), chunk(' a', 0, 1), chunk(' b', 0.5, 1.5), chunk(' c', 2, 2.5)],
    }
    expect(parseTranscriptChunks(result, 5)).toEqual([
      { text: 'a b', start: 0, end: 1.5, spaceBefore: true },
      { text: 'c', start: 2, end: 2.5, spaceBefore: true },
    ])
  })

  it('drops an oversized single chunk before expanding its words', () => {
    const huge = Array.from({ length: 30_000 }, () => 'word').join(' ')
    expect(parseTranscriptChunks({ chunks: [chunk(huge, 0, 1)] }, 10)).toEqual([])
  })

  it('bounds a hostile chunk flood at MAX_TRANSCRIPT_WORDS', () => {
    const chunks = Array.from({ length: MAX_TRANSCRIPT_WORDS + 5 }, (_, index) =>
      chunk(`w${index}`, index * 0.001, index * 0.001 + 0.0005),
    )
    expect(parseTranscriptChunks({ chunks }, 1_000).length).toBe(MAX_TRANSCRIPT_WORDS)
  })

  it('stops expanding chunks once the word cap is reached and keeps normal transcripts', () => {
    // 2,000 one-character words fit the 4,000-character chunk bound; eleven
    // such chunks expand past the 20,000-word cap.
    const text = Array.from({ length: 2_000 }, () => 'a').join(' ')
    const chunks = Array.from({ length: 11 }, (_, index) => chunk(text, index, index + 1))
    expect(parseTranscriptChunks({ chunks }, 11)).toHaveLength(MAX_TRANSCRIPT_WORDS)

    const normal = chunk('hello world this is a normal transcript', 0, 4)
    expect(parseTranscriptChunks({ chunks: [normal] }, 5)).toHaveLength(7)
  })

  it('never mutates the input result', () => {
    const input = Object.freeze({
      chunks: Object.freeze([Object.freeze(chunk(' hello', 0, 1))]),
    })
    expect(() => parseTranscriptChunks(input, 2)).not.toThrow()
    expect(input.chunks[0]).toEqual({ text: ' hello', timestamp: [0, 1] })
  })
})

describe('buildCaptionCues', () => {
  it('returns nothing for empty or invalid words', () => {
    expect(buildCaptionCues([])).toEqual([])
    expect(
      buildCaptionCues([
        word('', 0, 1),
        word('nan', Number.NaN, 1),
        word('negative', -1, 1),
        word('inverted', 1, 0.5),
      ]),
    ).toEqual([])
  })

  it('extends a short cue toward the next word but never past it', () => {
    expect(buildCaptionCues([word(' hi', 0, 0.4)])).toEqual([
      { startMs: 0, endMs: 1000, text: 'hi' },
    ])
    expect(buildCaptionCues([word(' one', 0, 0.4), word(' two', 1.5, 1.9)])).toEqual([
      { startMs: 0, endMs: 1000, text: 'one' },
      { startMs: 1500, endMs: 2500, text: 'two' },
    ])
  })

  it('merges a short mid-sequence cue forward across a real pause', () => {
    expect(
      buildCaptionCues([word('A', 1, 5), word('No.', 10, 10.05), word('Next', 10.05, 11)]),
    ).toEqual([
      { startMs: 1000, endMs: 5000, text: 'A' },
      { startMs: 10000, endMs: 11000, text: 'No. Next' },
    ])
  })

  it('enforces the 100 ms floor even when a word is shorter', () => {
    const cues = buildCaptionCues([word(' hi', 0, 0.001)])
    expect(cues).toHaveLength(1)
    expect(cues[0]!.endMs - cues[0]!.startMs).toBeGreaterThanOrEqual(100)
  })

  it('breaks on a pause', () => {
    expect(buildCaptionCues([word(' one', 0, 0.3), word(' two', 1.5, 1.8)])).toEqual([
      { startMs: 0, endMs: 1000, text: 'one' },
      { startMs: 1500, endMs: 2500, text: 'two' },
    ])
  })

  it('breaks after sentence punctuation', () => {
    expect(buildCaptionCues([word(' Hello.', 0, 0.4), word(' World', 0.5, 0.9)])).toEqual([
      { startMs: 0, endMs: 500, text: 'Hello.' },
      { startMs: 500, endMs: 1500, text: 'World' },
    ])
  })

  it('wraps into two lines and starts a new cue at a third line', () => {
    const cues = buildCaptionCues(
      [word('hello', 0, 0.4), word('world', 0.4, 0.8), word('again', 0.8, 1.2)],
      { maxCharsPerLine: 5 },
    )
    expect(cues.map((cue) => cue.text)).toEqual(['hello\nworld', 'again'])
  })

  it('keeps one unbreakable word even when it exceeds the line length', () => {
    const long = 'x'.repeat(100)
    expect(buildCaptionCues([word(long, 0, 1)], { maxCharsPerLine: 10 })).toEqual([
      { startMs: 0, endMs: 1000, text: long },
    ])
  })

  it('joins CJK words without inventing spaces', () => {
    expect(buildCaptionCues([word('你', 0, 0.4, false), word('好', 0.4, 0.8, false)])).toEqual([
      { startMs: 0, endMs: 1000, text: '你好' },
    ])
  })

  it('caps a cue at maxDuration at a word boundary', () => {
    const words = [word('a', 0, 0.8), word('b', 0.8, 1.6), word('c', 1.6, 2.4), word('d', 2.4, 3.2)]
    const cues = buildCaptionCues(words, { maxDuration: 2 })
    expect(cues.map((cue) => cue.text)).toEqual(['a b', 'c d'])
    for (const cue of cues) {
      expect(cue.endMs - cue.startMs).toBeLessThanOrEqual(2000)
    }
    expect(
      cues
        .map((cue) => cue.text)
        .join(' ')
        .split(' '),
    ).toEqual(['a', 'b', 'c', 'd'])
  })

  it('merges overlapping input words without losing text', () => {
    const cues = buildCaptionCues([word('a', 0, 2), word('b', 1, 3)])
    expect(cues).toHaveLength(1)
    expect(cues[0]!.text).toBe('a b')
  })

  it('does not mutate the input words', () => {
    const input = Object.freeze([Object.freeze(word(' hello', 0, 1))])
    expect(() => buildCaptionCues(input)).not.toThrow()
    expect(input[0]).toEqual(word(' hello', 0, 1))
  })

  it('keeps every word when coalescing over 2,000 cues', () => {
    const words = Array.from({ length: MAX_CAPTION_CUES + 1 }, (_, index) =>
      word('w.', index * 0.2, index * 0.2 + 0.1, index > 0),
    )
    const cues = buildCaptionCues(words)
    expect(cues).toHaveLength(MAX_CAPTION_CUES)
    const text = cues.map((cue) => cue.text).join(' ')
    expect((text.match(/w\./g) ?? []).length).toBe(MAX_CAPTION_CUES + 1)
  })

  it('terminates when a 0.5-second maxDuration leaves no pair inside the cap', () => {
    const words = Array.from({ length: MAX_CAPTION_CUES + 1 }, (_, index) =>
      word('w', index * 0.6, index * 0.6 + 0.05, index > 0),
    )
    const cues = buildCaptionCues(words, { maxDuration: 0.5 })
    expect(cues).toHaveLength(MAX_CAPTION_CUES)
    expect(
      (
        cues
          .map((cue) => cue.text)
          .join(' ')
          .match(/w/g) ?? []
      ).length,
    ).toBe(MAX_CAPTION_CUES + 1)
  })

  it('keeps the 30-minute boundary inside the cue range', () => {
    expect(CAPTION_MAX_AUDIO_SECONDS).toBe(1800)
    const cues = cuesFromTranscript(
      { chunks: [chunk(' end', CAPTION_MAX_AUDIO_SECONDS - 0.2, CAPTION_MAX_AUDIO_SECONDS)] },
      CAPTION_MAX_AUDIO_SECONDS,
    )
    expect(cues).toHaveLength(1)
    expect(cues[0]!.endMs).toBe(CAPTION_MAX_AUDIO_SECONDS * 1000)
  })

  it('composes parser and builder and converts seconds to milliseconds', () => {
    expect(cuesFromTranscript({ chunks: [chunk(' Hello', 0.1234, 0.5678)] }, 10)).toEqual([
      { startMs: 123, endMs: 1123, text: 'Hello' },
    ])
  })
})

describe('caption import payload', () => {
  it('maps integer milliseconds to exact seconds', () => {
    expect(captionImportPayload([{ startMs: 1234, endMs: 5678, text: ' hi ' }])).toEqual([
      { start: 1.234, duration: 4.444, text: ' hi ' },
    ])
  })
})

describe('caption language validation', () => {
  it('accepts every curated code exactly', () => {
    for (const language of CAPTION_LANGUAGES) {
      expect(resolveCaptionLanguage(language.code)).toBe(language.code)
    }
  })

  it('rejects Auto, an ISO code, a mixed-case value, an empty value, and an unknown name', () => {
    expect(resolveCaptionLanguage('auto')).toBeUndefined()
    expect(resolveCaptionLanguage('fr')).toBeUndefined()
    expect(resolveCaptionLanguage('English')).toBeUndefined()
    expect(resolveCaptionLanguage('')).toBeUndefined()
    expect(resolveCaptionLanguage('klingon')).toBeUndefined()
  })

  it('lists twelve explicit languages without an Auto entry', () => {
    expect(CAPTION_LANGUAGES).toHaveLength(12)
    expect(CAPTION_LANGUAGES.map((language) => language.code)).not.toContain('auto')
  })
})

describe('model size', () => {
  it('pins the measured first-run total for the WASM path', () => {
    expect(CAPTION_MODEL_BYTES).toBe(106_556_271)
    // The shipped WASM path is about 107 MB. A heavier revision that updates
    // the exact pin must still fail the ceiling rather than ship silently.
    expect(CAPTION_MODEL_BYTES).toBeLessThanOrEqual(120_000_000)
  })
})

describe('caption edge guards', () => {
  it('sorts words that share a timestamp by text and deduplicates exact repeats', () => {
    expect(
      parseTranscriptChunks(
        {
          chunks: [chunk('b', 0, 1), chunk('a', 0, 1), chunk('b', 0, 1)],
        },
        2,
      ).map((word) => word.text),
    ).toEqual(['ab'])
  })

  it('drops an open chunk whose next chunk starts at the same instant', () => {
    expect(
      parseTranscriptChunks({ chunks: [chunk('a', 1, null), chunk('b', 1, null)] }, 3),
    ).toEqual([{ text: 'b', start: 1, end: 3, spaceBefore: false }])
  })

  it('falls back to safe defaults for hostile options', () => {
    const cues = buildCaptionCues([word('hello world', 0, 0.4)], {
      maxCharsPerLine: 0,
      maxLines: 0,
      maxDuration: Number.NaN,
      minDuration: Number.NaN,
      pauseBreak: -1,
    })
    expect(cues).toEqual([{ startMs: 0, endMs: 1000, text: 'hello world' }])
  })

  it('prepends a short CJK first cue without inventing a space', () => {
    const cues = buildCaptionCues(
      [word('你好。', 0, 0.04, false), word('再见', 0.04, 0.5, false)],
      { maxDuration: 0.1, minDuration: 0.1 },
    )
    expect(cues).toHaveLength(1)
    expect(cues[0]!.text).toBe('你好。再见')
  })

  it('prepends a short first cue to the next cue rather than dropping it', () => {
    const cues = buildCaptionCues([word('a.', 0, 0.05), word('b', 0.06, 0.1)], {
      maxDuration: 0.1,
      minDuration: 0.1,
    })
    expect(cues).toHaveLength(1)
    expect(cues[0]!.text).toContain('a.')
    expect(cues[0]!.text).toContain('b')
  })

  it('clamps the last cue into the sequence and merges a fragment into the previous cue', () => {
    const cues = cuesFromTranscript(
      {
        chunks: [chunk(' first.', 0, 5), chunk(' tail', 5.01, 5.02)],
      },
      5.02,
    )
    expect(cues).toHaveLength(1)
    expect(cues[0]!.text).toContain('first.')
    expect(cues[0]!.text).toContain('tail')
    expect(cues[0]!.endMs).toBe(5020)
  })

  it('keeps a short final cue separate when there is room before it', () => {
    const cues = cuesFromTranscript(
      {
        chunks: [chunk(' first', 0, 1), chunk(' tail', 300, 300.08)],
      },
      300.08,
    )
    expect(cues).toHaveLength(2)
    expect(cues[0]!.endMs).toBe(1000)
    expect(cues[1]).toEqual({ startMs: 299_980, endMs: 300_080, text: 'tail' })
  })

  it('shifts a lone fragment at the sequence end to a 100 ms cue', () => {
    expect(cuesFromTranscript({ chunks: [chunk(' tail', 5.01, 5.02)] }, 5.02)).toEqual([
      { startMs: 4920, endMs: 5020, text: 'tail' },
    ])
  })

  it('drops a cue whose rounded start is already at the sequence end', () => {
    expect(cuesFromTranscript({ chunks: [chunk(' tail', 5.0003, 5.0004)] }, 5.0004)).toEqual([])
  })

  it('returns nothing for an invalid duration', () => {
    for (const duration of [Number.NaN, Infinity, 0, -1]) {
      expect(cuesFromTranscript({ chunks: [chunk(' hi', 0, 1)] }, duration)).toEqual([])
    }
  })

  it('merges a short final fragment without inventing a space before its first word', () => {
    expect(
      cuesFromTranscript({ chunks: [chunk('first.', 0, 5), chunk('tail', 5.01, 5.02)] }, 5.02),
    ).toEqual([{ startMs: 0, endMs: 5020, text: 'first.tail' }])
  })
})

describe('caption residual merges', () => {
  it('merges a short cue without inventing a space before its first word', () => {
    const cues = buildCaptionCues(
      [word('a', 0, 0.2, false), word('b.', 0.21, 0.22, false), word('c', 0.23, 0.24, false)],
      { maxDuration: 0.2, minDuration: 0.1 },
    )
    expect(cues[0]!.text).toBe('ab.')
    expect(cues[1]!.text).toBe('c')
  })

  it('drops a fragment that cannot fit even 100 ms inside a tiny sequence', () => {
    expect(cuesFromTranscript({ chunks: [chunk(' hi', 0, 0.05)] }, 0.05)).toEqual([])
  })
})
