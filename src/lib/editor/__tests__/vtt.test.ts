import { describe, expect, it } from 'vitest'

import { applyCommand, EditorCommandError } from '../commands'
import { createDoc } from '../factories'
import type { SrtCue } from '../srt'
import { escapeVttText, parseVtt, serializeVtt } from '../vtt'

/**
 * WebVTT import (0.37.0): cue timing, metadata blocks, entity decoding,
 * whole-cue emphasis, partial-styling drops, and the separate cue-settings
 * count. Pure, Node-safe.
 */

describe('parseVtt', () => {
  it('parses MM:SS.mmm and HH:MM:SS.mmm cues in start order', () => {
    const result = parseVtt(
      [
        'WEBVTT',
        '',
        '00:02.000 --> 00:03.500',
        'Second',
        '',
        '00:00:01.000 --> 00:00:02.000',
        'First',
      ].join('\n'),
    )
    expect(result.cues.map((cue) => cue.text)).toEqual(['First', 'Second'])
    expect(result.cues[0]).toMatchObject({ startMs: 1000, endMs: 2000, bold: false, italic: false })
    expect(result.dropped).toBe(0)
  })

  it('ignores WEBVTT metadata, NOTE, STYLE, and REGION blocks without counting them', () => {
    const result = parseVtt(
      [
        'WEBVTT - title',
        'Kind: captions',
        'Language: en',
        '',
        'NOTE this is a comment',
        'that spans lines',
        '',
        'STYLE',
        '::cue { color: yellow }',
        '',
        'REGION',
        'id:fred width:40%',
        '',
        '00:01.000 --> 00:02.000',
        'Hello',
      ].join('\n'),
    )
    expect(result.cues).toHaveLength(1)
    expect(result.dropped).toBe(0)
  })

  it('accepts a cue identifier and counts cue settings separately', () => {
    const result = parseVtt(
      ['WEBVTT', '', 'intro', '00:01.000 --> 00:02.000 line:0 position:50%', 'Hello'].join('\n'),
    )
    expect(result.cues).toHaveLength(1)
    expect(result.cueSettingsDropped).toBe(1)
    expect(result.partialStyleDrops).toBe(0)
  })

  it('decodes entities but keeps an escaped <i> as literal text', () => {
    const result = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', 'Tom &amp; Jerry &lt;i&gt; &quot;ok&quot;'].join(
        '\n',
      ),
    )
    expect(result.cues[0]?.text).toBe('Tom & Jerry <i> "ok"')
    expect(result.partialStyleDrops).toBe(0)
  })

  it('strips BOM and CRLF line endings', () => {
    const result = parseVtt('\uFEFFWEBVTT\r\n\r\n00:01.000 --> 00:02.000\r\nHi\r\n')
    expect(result.cues[0]?.text).toBe('Hi')
  })

  it('drops malformed, inverted, short, blank, and out-of-range cues', () => {
    const result = parseVtt(
      [
        'WEBVTT',
        '',
        'not a timing line',
        '',
        '00:03.000 --> 00:02.000',
        'Inverted',
        '',
        '00:01.000 --> 00:01.050',
        'Too short',
        '',
        '00:01.000 --> 00:02.000',
        '   ',
        '',
        '00:01.000 --> 00:02.000 --> 00:03.000',
        'Two arrows',
      ].join('\n'),
    )
    expect(result.cues).toHaveLength(0)
    expect(result.dropped).toBe(5)
  })

  it('maps a whole-cue <b> and a nested <b><i> to the clip flags', () => {
    const bold = parseVtt(['WEBVTT', '', '00:01.000 --> 00:02.000', '<b>Bold line</b>'].join('\n'))
    expect(bold.cues[0]).toMatchObject({ text: 'Bold line', bold: true, italic: false })
    const both = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<b><i>Both</i></b>'].join('\n'),
    )
    expect(both.cues[0]).toMatchObject({ text: 'Both', bold: true, italic: true })
  })

  it('maps class-bearing whole-cue emphasis without dropping it as partial styling', () => {
    const dotted = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<i.foreignphrase>Bonjour</i>'].join('\n'),
    )
    expect(dotted.cues[0]).toMatchObject({
      text: 'Bonjour',
      italic: true,
      bold: false,
    })
    expect(dotted.partialStyleDrops).toBe(0)
    const attributed = parseVtt(
      [
        'WEBVTT',
        '',
        '00:01.000 --> 00:02.000',
        '<b class="speaker"><i class="foreignphrase">Both</i></b>',
      ].join('\n'),
    )
    expect(attributed.cues[0]).toMatchObject({ text: 'Both', bold: true, italic: true })
    expect(attributed.partialStyleDrops).toBe(0)
  })

  it('keeps ordinary deeply nested emphasis and bounds a hostile depth', () => {
    const ordinaryTags = '<b><i>'.repeat(5) + 'Ten' + '</i></b>'.repeat(5)
    const ordinary = parseVtt(['WEBVTT', '', '00:01.000 --> 00:02.000', ordinaryTags].join('\n'))
    expect(ordinary.cues[0]).toMatchObject({ text: 'Ten', bold: true, italic: true })
    const deep = '<b>'.repeat(200) + 'Deep' + '</b>'.repeat(200)
    const bounded = parseVtt(['WEBVTT', '', '00:01.000 --> 00:02.000', deep].join('\n'))
    expect(bounded.cues[0]).toMatchObject({ text: 'Deep', bold: true })
  })

  it('parses a cue whose identifier is STYLE or REGION', () => {
    const styled = parseVtt(
      ['WEBVTT', '', 'STYLE', '00:01.000 --> 00:02.000', 'Styled cue'].join('\n'),
    )
    expect(styled.dropped).toBe(0)
    expect(styled.cues[0]?.text).toBe('Styled cue')
    const regional = parseVtt(
      ['WEBVTT', '', 'REGION', '00:02.000 --> 00:03.000', 'Regional cue'].join('\n'),
    )
    expect(regional.dropped).toBe(0)
    expect(regional.cues[0]?.text).toBe('Regional cue')
    // The real metadata blocks still skip.
    const metadata = parseVtt(
      ['WEBVTT', '', 'STYLE', '::cue { color: yellow }', '', 'REGION', 'id:a'].join('\n'),
    )
    expect(metadata.cues).toHaveLength(0)
    expect(metadata.dropped).toBe(0)
  })

  it('keeps emphasis nested inside a whole-cue voice, class, or language container', () => {
    const voice = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<v Roger><i>Hello there</i></v>'].join('\n'),
    )
    expect(voice.cues[0]).toMatchObject({ text: 'Hello there', italic: true, bold: false })
    expect(voice.partialStyleDrops).toBe(1)

    const classed = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<c.loud><i>Class cue</i></c>'].join('\n'),
    )
    expect(classed.cues[0]).toMatchObject({ text: 'Class cue', italic: true })
    expect(classed.partialStyleDrops).toBe(1)

    const language = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<lang en><i>Language cue</i></lang>'].join('\n'),
    )
    expect(language.cues[0]).toMatchObject({ text: 'Language cue', italic: true })
    expect(language.partialStyleDrops).toBe(1)

    const nested = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<v A><v B><i>Nested</i></v></v>'].join('\n'),
    )
    expect(nested.cues[0]).toMatchObject({ text: 'Nested', italic: true })
    expect(nested.partialStyleDrops).toBe(1)

    // A voice span may close implicitly at the end of the cue.
    const implicit = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<v Alice><i>Hello</i>'].join('\n'),
    )
    expect(implicit.cues[0]).toMatchObject({ text: 'Hello', italic: true })
    expect(implicit.partialStyleDrops).toBe(1)
  })

  it('does not treat an unclosed outer voice with a nested close as whole-cue', () => {
    const result = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<v Alice><v Bob></v><i>Hi</i>'].join('\n'),
    )
    expect(result.cues[0]).toMatchObject({ text: 'Hi', italic: false })
    expect(result.partialStyleDrops).toBe(1)
  })

  it('does not set italic when text outside the nested span remains', () => {
    const result = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<v Roger>Hello <i>there</i></v>'].join('\n'),
    )
    expect(result.cues[0]).toMatchObject({ text: 'Hello there', italic: false })
    expect(result.partialStyleDrops).toBe(1)
  })

  it('reports partial styling once per cue and sets no whole-cue flag', () => {
    const result = parseVtt(
      [
        'WEBVTT',
        '',
        '00:01.000 --> 00:02.000',
        'Hello <b>bold</b> and <i>italic</i>',
        '',
        '00:03.000 --> 00:04.000',
        'A <v Roger>voice</v> line',
      ].join('\n'),
    )
    expect(result.partialStyleDrops).toBe(2)
    expect(result.cues[0]).toMatchObject({ text: 'Hello bold and italic', bold: false })
    expect(result.cues[1]?.text).toBe('A voice line')
  })

  it('strips inline timestamps without counting a style drop', () => {
    const result = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:03.000', '<00:00:01.500>Hi'].join('\n'),
    )
    expect(result.cues[0]?.text).toBe('Hi')
    expect(result.partialStyleDrops).toBe(0)
  })

  it('does not treat a bare less-than as a tag when no closing bracket exists', () => {
    const result = parseVtt(['WEBVTT', '', '00:01.000 --> 00:02.000', 'x < 5 > 3'].join('\n'))
    expect(result.cues[0]?.text).toBe('x  3')
  })

  it('round-trips entity-encoded text through serializeVtt', () => {
    const original = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', 'A &amp; B &lt; C'].join('\n'),
    )
    expect(original.cues).toHaveLength(1)
    const again = parseVtt(serializeVtt(original.cues))
    expect(again.cues).toHaveLength(1)
    expect(again.cues[0]).toMatchObject({ startMs: 1000, endMs: 2000, text: 'A & B < C' })
  })

  it('keeps a space-only line as cue text instead of a block separator', () => {
    const result = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', 'First', ' ', 'Second'].join('\n'),
    )
    expect(result.dropped).toBe(0)
    expect(result.cues).toHaveLength(1)
    expect(result.cues[0]?.text).toBe('First\n \nSecond')
  })

  it('keeps whole-cue emphasis around inline timestamps', () => {
    const prefixed = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<00:00:01.500><b>Hello</b>'].join('\n'),
    )
    expect(prefixed.cues[0]).toMatchObject({ text: 'Hello', bold: true, italic: false })
    const inside = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', '<b><00:00:01.500>Hello</b>'].join('\n'),
    )
    expect(inside.cues[0]).toMatchObject({ text: 'Hello', bold: true })
    const partial = parseVtt(
      ['WEBVTT', '', '00:01.000 --> 00:02.000', 'A <b><00:00:01.500>B</b>'].join('\n'),
    )
    expect(partial.cues[0]).toMatchObject({ text: 'A B', bold: false })
  })

  it('survives hostile input without throwing', () => {
    expect(() => parseVtt('\u0000<<<>>>\n\n\u0000 --> \u0000')).not.toThrow()
    expect(parseVtt('').cues).toEqual([])
  })

  it('parses a long unterminated emphasis run in linear time', { timeout: 2_000 }, () => {
    // The old global-regex scan backtracked `[^\>]*` to the end of the cue
    // at every `<b ` start. This input took several seconds; the linear
    // scan finishes in milliseconds well inside the test timeout.
    const body = '<b '.repeat(40_000)
    const result = parseVtt(`WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${body}`)
    expect(result.cues).toHaveLength(1)
    expect(result.cues[0]?.bold).toBe(false)
  })
})

describe('importCaptions style flags', () => {
  it('writes explicit whole-cue bold and italic onto the caption clip', () => {
    const doc = createDoc()
    const next = applyCommand(doc, {
      type: 'importCaptions',
      cues: [{ start: 0, duration: 1, text: 'Styled', bold: false, italic: true }],
    })
    const track = next.project.tracks.find((candidate) => candidate.kind === 'text')!
    expect(track.clips[0]?.style).toMatchObject({ bold: false, italic: true })
    // The input doc is untouched (commands clone).
    expect(doc.project.tracks.some((candidate) => candidate.kind === 'text')).toBe(false)
  })

  it('refuses a non-boolean style flag from a hostile payload', () => {
    expect(() =>
      applyCommand(createDoc(), {
        type: 'importCaptions',
        cues: [{ start: 0, duration: 1, text: 'Bad', bold: 'yes' as unknown as boolean }],
      }),
    ).toThrow(EditorCommandError)
  })
})

describe('VTT parser edge branches', () => {
  const cue = (tail: string, text = 'x') => `WEBVTT\n\n00:01.000 --> 00:02.000${tail}\n${text}`

  it('accepts three-part and two-part timestamps and rejects malformed ones', () => {
    expect(parseVtt('WEBVTT\n\n1:02:03.004 --> 1:02:04.004\nx').cues[0]?.startMs).toBe(3723004)
    expect(parseVtt('WEBVTT\n\n02:03.004 --> 02:04.004\nx').cues[0]?.startMs).toBe(123004)
    for (const stamp of [
      '00:60.000 --> 00:61.000',
      '00:00:60.000 --> 00:00:61.000',
      '00:01.00 --> 00:02.00',
      '00:01.000 --> bad',
      '00:01.000',
      '61:01.000 --> 61:02.000',
      '+1:02:03.004 --> +1:02:04.004',
      '1:+02:03.004 --> 1:+02:04.004',
      '1:2e1:03.004 --> 1:2e1:04.004',
    ]) {
      expect(parseVtt(`WEBVTT\n\n${stamp}\nx`).dropped).toBe(1)
    }
  })

  it('decodes numeric and named entities and preserves unknown ones', () => {
    const text = parseVtt(cue('', '&#65;&#x42;&apos;&nbsp;&lrm;&rlm;&unknown;')).cues[0]?.text
    expect(text).toBe("AB'\u00a0\u200e\u200f&unknown;")
    expect(parseVtt(cue('', '&#0;&#x110000;&#xZZ;')).cues[0]?.text).toBe('&#0;&#x110000;&#xZZ;')
    expect(parseVtt(cue('', '&#12ab;&#x;&#;')).cues[0]?.text).toBe('&#12ab;&#x;&#;')
  })

  it('keeps a tag without a closing bracket and strips unsupported tags', () => {
    expect(parseVtt(cue('', 'a < b')).cues[0]?.text).toBe('a < b')
    expect(parseVtt(cue('', '<foo>x</foo>')).cues[0]?.text).toBe('x')
  })

  it('does not let a stray < consume a later closing tag', () => {
    const result = parseVtt(cue('', '<i>a < b</i>'))
    expect(result.cues[0]).toMatchObject({ text: 'a < b', italic: true })
    expect(result.partialStyleDrops).toBe(0)
  })

  it('recognizes metadata block variants without counting them', () => {
    const input = [
      'WEBVTT',
      '',
      'NOTE\tinline',
      '',
      'STYLE',
      '::cue {}',
      '',
      'REGION',
      'id:a',
      '',
      '00:01.000 --> 00:02.000',
      'x',
    ].join('\n')
    const result = parseVtt(input)
    expect(result.dropped).toBe(0)
    expect(result.cues).toHaveLength(1)
  })

  it('drops blank text and a negative or inverted timing', () => {
    expect(parseVtt(cue('', '   ')).dropped).toBe(1)
    expect(parseVtt('WEBVTT\n\n00:02.000 --> 00:01.000\nx').dropped).toBe(1)
    expect(parseVtt('WEBVTT\n\n').cues).toEqual([])
  })

  it('counts a whole wrapper plus an extra span as partial styling', () => {
    const result = parseVtt(cue('', '<b>bold</b><i>italic</i>'))
    expect(result.partialStyleDrops).toBe(1)
    expect(result.cues[0]).toMatchObject({ bold: false, italic: false })
  })

  it('does not treat a tag-name prefix as a separator', () => {
    const result = parseVtt('WEBVTT\n\n00:01.000 --> 00:02.000\n<bo>Not bold</bo>')
    expect(result.cues[0]?.text).toBe('Not bold')
    expect(result.cues[0]?.bold).toBe(false)
  })

  it('leaves an unterminated emphasis wrapper as partial styling', () => {
    const result = parseVtt('WEBVTT\n\n00:01.000 --> 00:02.000\n<b>Unterminated')
    expect(result.cues[0]?.text).toBe('Unterminated')
    expect(result.cues[0]?.bold).toBe(false)
  })

  it('does not treat an early closing tag as a whole-cue wrapper', () => {
    const result = parseVtt(cue('', '<b>bold</b> tail</b>'))
    expect(result.partialStyleDrops).toBe(1)
    expect(result.cues[0]).toMatchObject({ bold: false, italic: false })
  })

  it('accepts a WEBVTT-prefixed cue identifier after the document header', () => {
    const result = parseVtt(
      ['WEBVTT', '', 'WEBVTT-intro', '00:01.000 --> 00:02.000', 'Hello'].join('\n'),
    )
    expect(result.dropped).toBe(0)
    expect(result.cues[0]?.text).toBe('Hello')
  })

  it('does not count an empty settings list', () => {
    expect(parseVtt(cue(' ')).cueSettingsDropped).toBe(0)
    expect(parseVtt(cue(' align:start')).cueSettingsDropped).toBe(1)
  })

  it('serializes blank cues away and clamps an inverted end', () => {
    const vtt = serializeVtt([
      { startMs: 1000, endMs: 2000, text: '  ' },
      { startMs: 2000, endMs: 1000, text: 'kept' },
    ])
    // The blank cue block is gone, and the kept block carries both the
    // clamped end and its text, not just a matching substring somewhere.
    expect(vtt.match(/-->/g)).toHaveLength(1)
    expect(vtt).toContain('00:00:02.000 --> 00:00:02.001\nkept')
    expect(vtt).not.toContain('00:00:01.000 --> 00:00:02.000')
  })

  it('reports a malformed timing line with several arrows as one dropped cue', () => {
    expect(parseVtt('WEBVTT\n\n00:01.000 --> 00:02.000 --> 00:03.000\nx').dropped).toBe(1)
  })

  it('drops a timing line with no end timestamp without throwing', () => {
    expect(() => parseVtt('WEBVTT\n\n00:01.000 -->\nx')).not.toThrow()
    expect(parseVtt('WEBVTT\n\n00:01.000 -->\nx').dropped).toBe(1)
  })
})

describe('serializeVtt', () => {
  const srtCue = (over: Partial<SrtCue> = {}): SrtCue => ({
    startMs: 1000,
    endMs: 2000,
    text: 'Hello',
    ...over,
  })

  it('formats zero and pads canonically with a dot separator', () => {
    const out = serializeVtt([{ startMs: 0, endMs: 61001, text: 'T' }])
    expect(out).toContain('00:00:00.000 --> 00:01:01.001')
  })

  it('handles sub-second values and hours past 99', () => {
    const out = serializeVtt([{ startMs: 250, endMs: 3723000047, text: 'T' }])
    expect(out).toContain('00:00:00.250 --> 1034:10:00.047')
  })

  it('escapes ampersands first, then angle brackets', () => {
    expect(escapeVttText('a & b')).toBe('a &amp; b')
    expect(escapeVttText('x < 5 > 3')).toBe('x &lt; 5 &gt; 3')
  })

  it('neutralizes the timestamp arrow losslessly', () => {
    expect(escapeVttText('a --> b')).toBe('a --&gt; b')
  })

  it('leaves pre-escaped input single-pass', () => {
    expect(escapeVttText('&amp;')).toBe('&amp;amp;')
  })

  it('emits the header with its two line terminators and nothing else when empty', () => {
    expect(serializeVtt([])).toBe('WEBVTT\n\n')
  })

  it('numbers no cues and separates cue blocks with single blank lines', () => {
    const out = serializeVtt([
      srtCue({ text: 'First' }),
      srtCue({ startMs: 3000, endMs: 4000, text: 'Second' }),
    ])
    expect(out).toBe(
      'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nFirst\n\n00:00:03.000 --> 00:00:04.000\nSecond\n\n',
    )
  })

  it('keeps emitted order and formats multi-line payloads', () => {
    const out = serializeVtt([srtCue({ text: 'Hello\nworld' })])
    expect(out).toContain('00:00:01.000 --> 00:00:02.000\nHello\nworld\n\n')
  })

  it('normalizes CRLF and standalone CR, and collapses embedded blank-line runs', () => {
    const out = serializeVtt([srtCue({ text: 'a\r\n\r\nb' }), srtCue({ text: 'c\r\rd' })])
    expect(out).toContain('\na\nb\n\n')
    expect(out).toContain('\nc\nd\n\n')
    expect(out).not.toMatch(/\n\n[^\n]*\n\n/)
  })

  it('trims leading and trailing newline runs from cue text', () => {
    const out = serializeVtt([srtCue({ text: '\n\nfoo\n' })])
    expect(out).toContain('--> 00:00:02.000\nfoo\n\n')
  })

  it('never emits a timing-arrow sequence in a payload line', () => {
    const out = serializeVtt([srtCue({ text: 'a --> b' })])
    const lines = out.split('\n')
    const payload = lines.filter((l) => !l.startsWith('WEBVTT') && !l.includes('-->') && l !== '')
    expect(payload).toEqual(['a --&gt; b'])
    expect(lines.filter((l) => l.includes('-->'))).toHaveLength(1)
  })
})
