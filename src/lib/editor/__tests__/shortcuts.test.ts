import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  bindingForCombo,
  comboFromEvent,
  DEFAULT_SHORTCUTS,
  findShortcutConflict,
  formatCombo,
  isAcceleratedTimelineStep,
  menuShortcutMap,
  normalizeCombo,
  replacePrimaryCombo,
  resolveShortcuts,
  sanitizeShortcutOverrides,
} from '../shortcuts'

describe('combo normalization', () => {
  it('treats Ctrl, Meta, and Cmd as one primary modifier', () => {
    expect(normalizeCombo('Ctrl+Z')).toBe('mod+z')
    expect(normalizeCombo('Meta+Z')).toBe('mod+z')
    expect(normalizeCombo('Cmd+z')).toBe('mod+z')
  })

  it('keeps shift for letters and named keys but canonicalizes punctuation', () => {
    expect(normalizeCombo('Ctrl+Shift+Z')).toBe('mod+shift+z')
    expect(normalizeCombo('Shift+Delete')).toBe('shift+delete')
    expect(normalizeCombo('Ctrl+Shift+/')).toBe('mod+/')
    expect(normalizeCombo('Shift+=')).toBe('=')
    expect(normalizeCombo('_')).toBe('-')
    expect(normalizeCombo('+')).toBe('=')
  })

  it('adds the implicit shift for a shifted digit and rejects inherited names', () => {
    expect(normalizeCombo('!')).toBe('shift+1')
    expect(normalizeCombo('Ctrl+!')).toBe('mod+shift+1')
    expect(normalizeCombo('Ctrl+Shift+1')).toBe('mod+shift+1')
    expect(normalizeCombo('1')).toBe('1')
    expect(normalizeCombo('Ctrl+?')).toBe('mod+/')
    expect(normalizeCombo('constructor')).toBeNull()
    expect(normalizeCombo('toString')).toBeNull()
    expect(comboFromEvent({ key: '!', ctrlKey: true, shiftKey: true })).toBe('mod+shift+1')
  })

  it('rejects modifier-only, malformed, and reserved combos', () => {
    expect(normalizeCombo('Ctrl+Shift')).toBeNull()
    expect(normalizeCombo('')).toBeNull()
    expect(normalizeCombo('Ctrl+W')).toBeNull()
    expect(normalizeCombo('F5')).toBeNull()
    expect(normalizeCombo('Ctrl+Z+Q')).toBeNull()
  })

  it('refuses bare Tab and Enter but keeps primary-modifier and Alt chords', () => {
    expect(normalizeCombo('Tab')).toBeNull()
    expect(normalizeCombo('Enter')).toBeNull()
    expect(normalizeCombo('Shift+Enter')).toBeNull()
    expect(normalizeCombo('Ctrl+Tab')).toBe('mod+tab')
    expect(normalizeCombo('Cmd+Enter')).toBe('mod+enter')
    expect(normalizeCombo('Alt+Enter')).toBe('alt+enter')
    expect(comboFromEvent({ key: 'Tab' })).toBe('tab')
    expect(comboFromEvent({ key: 'Enter', ctrlKey: true })).toBe('mod+enter')
  })
})

describe('comboFromEvent', () => {
  it('builds the same canonical form the registry stores', () => {
    expect(comboFromEvent({ key: 'z', ctrlKey: true })).toBe('mod+z')
    expect(comboFromEvent({ key: 'Z', ctrlKey: true, shiftKey: true })).toBe('mod+shift+z')
    expect(comboFromEvent({ key: ' ', shiftKey: false })).toBe('space')
    expect(comboFromEvent({ key: '?', ctrlKey: true, shiftKey: true })).toBe('mod+/')
    expect(comboFromEvent({ key: 'Delete', shiftKey: true })).toBe('shift+delete')
    expect(comboFromEvent({ key: 'Control', ctrlKey: true })).toBeNull()
    expect(comboFromEvent({ key: 'с', code: 'KeyC', ctrlKey: true })).toBe('mod+c')
    expect(comboFromEvent({ key: 'ф', code: 'KeyA', ctrlKey: true })).toBe('mod+a')
    expect(comboFromEvent({ key: 'с', code: 'Numpad2', ctrlKey: true })).toBe('mod+2')
    expect(comboFromEvent({ key: '1', code: 'Digit1' })).toBe('1')
    // ASCII punctuation is the typed key even when its physical code names a
    // letter or digit; only a non-ASCII glyph takes the physical fallback.
    expect(comboFromEvent({ key: ',', code: 'KeyM' })).toBe(',')
    expect(comboFromEvent({ key: '-', code: 'Digit6', shiftKey: true })).toBe('-')
    // Missing or non-Latin physical codes fall back to the typed glyph.
    expect(comboFromEvent({ key: 'с', ctrlKey: true })).toBe('mod+с')
    expect(comboFromEvent({ key: 'с', code: 'Comma', ctrlKey: true })).toBe('mod+с')
  })

  it('finds the default binding for every physical alias', () => {
    const bindings = resolveShortcuts({})
    expect(bindingForCombo(bindings, 'mod+z')?.id).toBe('edit.undo')
    expect(bindingForCombo(bindings, 'mod+y')?.id).toBe('edit.redo')
    expect(bindingForCombo(bindings, 'mod+shift+z')?.id).toBe('edit.redo')
    expect(bindingForCombo(bindings, 'mod+/')?.id).toBe('clip.duplicate')
    expect(bindingForCombo(bindings, 'shift+delete')?.id).toBe('clip.rippleDelete')
    expect(bindingForCombo(bindings, 'shift+arrowleft')?.id).toBe('timeline.stepBack')
  })
})

describe('registry coverage and display', () => {
  it('names transport actions without repeating their default keys', () => {
    const labels = Object.fromEntries(
      DEFAULT_SHORTCUTS.map((binding) => [binding.id, binding.label]),
    )
    expect(labels['transport.stopReverse']).toBe('Stop (reverse shuttle)')
    expect(labels['transport.stop']).toBe('Stop')
    expect(labels['transport.play']).toBe('Play')
  })

  it('covers every dispatch branch the hook owns', () => {
    const ids = new Set(DEFAULT_SHORTCUTS.map((binding) => binding.id))
    for (const id of [
      'edit.undo',
      'edit.redo',
      'file.saveProject',
      'edit.selectAll',
      'edit.deselectAll',
      'clip.cut',
      'clip.copy',
      'clip.paste',
      'clip.split',
      'keyboard.linkToggle',
      'clip.duplicate',
      'clip.delete',
      'clip.rippleDelete',
      'marker.add',
      'marker.next',
      'marker.previous',
      'clip.toggleMute',
      'audio.gain',
      'graphics.newText',
      'view.toggleSnap',
      'tool.select',
      'tool.razor',
      'tool.ripple',
      'tool.slip',
      'tool.pen',
      'timeline.escape',
      'transport.toggle',
      'transport.stopReverse',
      'transport.stop',
      'transport.play',
      'sequence.markIn',
      'sequence.markOut',
      'source.placeInsert',
      'source.placeOverwrite',
      'timeline.stepBack',
      'timeline.stepForward',
      'timeline.prevEdit',
      'timeline.nextEdit',
      'timeline.start',
      'timeline.end',
      'view.zoomIn',
      'view.zoomOut',
      'view.zoomFit',
    ]) {
      expect(ids.has(id), id).toBe(true)
    }
  })

  it('formats the primary modifier and special keys per platform', () => {
    expect(formatCombo('mod+z', false)).toBe('Ctrl+Z')
    expect(formatCombo('mod+z', true)).toBe('Cmd+Z')
    expect(formatCombo('shift+delete')).toBe('Shift+Del')
    expect(formatCombo('=')).toBe('+')
    expect(formatCombo('-')).toBe('−')
    expect(formatCombo('space')).toBe('Space')
  })

  it('feeds one display string to every menu action that shares a binding', () => {
    const map = menuShortcutMap(resolveShortcuts({}), false)
    expect(map['edit.undo']).toBe('Ctrl+Z')
    expect(map['clip.link']).toBe('Ctrl+L')
    expect(map['clip.unlink']).toBe('Ctrl+L')
    expect(map['sequence.markIn']).toBe('Shift+I')
  })
})

describe('overrides and conflicts', () => {
  it('sanitizes persisted overrides and drops unknown or malformed entries', () => {
    const overrides = sanitizeShortcutOverrides({
      'edit.undo': ['Ctrl+Shift+U'],
      'clip.cut': ['Ctrl+W'],
      unknown: ['Ctrl+Q'],
      'clip.copy': 'nope',
      'clip.paste': [],
    })
    expect(overrides).toEqual({ 'edit.undo': ['mod+shift+u'] })
  })

  it('resolves overrides per binding and leaves the rest at defaults', () => {
    const bindings = resolveShortcuts({ 'edit.undo': ['mod+u'] })
    expect(bindings.find((binding) => binding.id === 'edit.undo')?.combos).toEqual(['mod+u'])
    expect(bindings.find((binding) => binding.id === 'edit.redo')?.combos).toEqual([
      'mod+shift+z',
      'mod+y',
    ])
  })

  it('detects a global conflict across scopes and names the owner', () => {
    const bindings = resolveShortcuts({})
    const conflict = findShortcutConflict(bindings, ['mod+z'], 'clip.cut')
    expect(conflict).toMatchObject({ bindingId: 'edit.undo', label: 'Undo' })
    expect(findShortcutConflict(bindings, ['mod+z'], 'edit.undo')).toBeNull()
    expect(findShortcutConflict(bindings, ['mod+u'], 'edit.undo')).toBeNull()
  })

  it('refuses a duplicate inside one proposed alias set', () => {
    const bindings = resolveShortcuts({})
    expect(findShortcutConflict(bindings, ['mod+u', 'mod+u'], 'edit.undo')).not.toBeNull()
  })
})

describe('shortcut store', () => {
  it('refuses a conflicting rebind with the owner name and keeps the old combo', async () => {
    const { useShortcutStore } = await import('../shortcut-store')
    useShortcutStore.getState().resetAll()
    const result = useShortcutStore.getState().setCombos('clip.cut', ['mod+z'])
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/Undo/)
    expect(
      useShortcutStore.getState().resolved.find((binding) => binding.id === 'clip.cut')?.combos,
    ).toEqual(['mod+x'])
  })

  it('applies a rebind, keeps aliases, and resets per binding and all at once', async () => {
    const { useShortcutStore } = await import('../shortcut-store')
    useShortcutStore.getState().resetAll()
    expect(useShortcutStore.getState().setCombos('edit.redo', ['mod+u', 'mod+y']).ok).toBe(true)
    expect(
      useShortcutStore.getState().resolved.find((binding) => binding.id === 'edit.redo')?.combos,
    ).toEqual(['mod+u', 'mod+y'])
    useShortcutStore.getState().resetBinding('edit.redo')
    expect(
      useShortcutStore.getState().resolved.find((binding) => binding.id === 'edit.redo')?.combos,
    ).toEqual(['mod+shift+z', 'mod+y'])
    useShortcutStore.getState().setCombos('edit.undo', ['mod+u'])
    useShortcutStore.getState().resetAll()
    expect(useShortcutStore.getState().overrides).toEqual({})
  })

  it('refuses a reset that would give the restored default two owners', async () => {
    const { useShortcutStore } = await import('../shortcut-store')
    useShortcutStore.getState().resetAll()
    expect(useShortcutStore.getState().setCombos('edit.undo', ['mod+u']).ok).toBe(true)
    expect(useShortcutStore.getState().setCombos('clip.cut', ['mod+z']).ok).toBe(true)
    const refused = useShortcutStore.getState().resetBinding('edit.undo')
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toMatch(/Cut/)
    expect(
      useShortcutStore.getState().resolved.find((binding) => binding.id === 'edit.undo')?.combos,
    ).toEqual(['mod+u'])
    expect(useShortcutStore.getState().resetBinding('clip.cut').ok).toBe(true)
    expect(useShortcutStore.getState().resetBinding('edit.undo').ok).toBe(true)
  })

  it('replaces the primary combo but keeps secondary aliases', () => {
    const undo = DEFAULT_SHORTCUTS.find((binding) => binding.id === 'edit.undo')!
    const redo = DEFAULT_SHORTCUTS.find((binding) => binding.id === 'edit.redo')!
    expect(replacePrimaryCombo(undo, 'mod+u')).toEqual(['mod+u'])
    expect(replacePrimaryCombo(redo, 'mod+u')).toEqual(['mod+u', 'mod+y'])
    expect(isAcceleratedTimelineStep('timeline.stepBack', 'shift+arrowleft')).toBe(true)
    expect(isAcceleratedTimelineStep('timeline.stepBack', 'shift+u')).toBe(false)
    expect(isAcceleratedTimelineStep('timeline.stepForward', 'shift+arrowright')).toBe(true)
  })
})

describe('shortcut edge branches', () => {
  it('normalizes alternative modifier spellings and named keys', () => {
    expect(normalizeCombo('Option+PageUp')).toBe('alt+pageup')
    expect(normalizeCombo('Command+Enter')).toBe('mod+enter')
    expect(normalizeCombo('Ctrl+Tab')).toBe('mod+tab')
    expect(normalizeCombo('Ctrl+F13')).toBeNull()
    expect(normalizeCombo('Ctrl+Z+X')).toBeNull()
    expect(normalizeCombo('Ctrl+F11')).toBeNull()
  })

  it('maps meta/alt events and formatting for every special key', () => {
    expect(comboFromEvent({ key: 'u', metaKey: true })).toBe('mod+u')
    expect(comboFromEvent({ key: 'u', altKey: true })).toBe('alt+u')
    expect(comboFromEvent({ key: 'ArrowUp' })).toBe('arrowup')
    expect(formatCombo('alt+u', true)).toBe('Option+U')
    expect(formatCombo('alt+u', false)).toBe('Alt+U')
    expect(formatCombo('enter')).toBe('Enter')
    expect(formatCombo('tab')).toBe('Tab')
    expect(formatCombo('arrowup')).toBe('↑')
    expect(formatCombo('pageup')).toBe('Page Up')
    expect(formatCombo('pagedown')).toBe('Page Down')
    expect(bindingForCombo(resolveShortcuts({}), 'mod+u')).toBeNull()
  })

  it('sanitizes corrupt storage shapes and duplicate combos', () => {
    expect(sanitizeShortcutOverrides(null)).toEqual({})
    expect(sanitizeShortcutOverrides([])).toEqual({})
    expect(
      sanitizeShortcutOverrides({
        'edit.undo': ['mod+u', 'mod+u', 'not a combo'],
        'edit.redo': ['Ctrl+W'],
      }),
    ).toEqual({ 'edit.undo': ['mod+u'] })
  })

  it('keeps preserved aliases and rejects a persisted collision', () => {
    expect(sanitizeShortcutOverrides({ 'edit.redo': ['mod+u', 'mod+y'] })).toEqual({
      'edit.redo': ['mod+u', 'mod+y'],
    })
    expect(
      sanitizeShortcutOverrides({
        'edit.undo': ['mod+u'],
        'clip.cut': ['mod+u'],
      }),
    ).toEqual({})
  })

  it('reports an in-set duplicate with the owner label and skips menu-less bindings', () => {
    const bindings = resolveShortcuts({})
    expect(findShortcutConflict(bindings, ['mod+z', 'mod+z'], 'edit.undo')).toMatchObject({
      label: 'Undo',
    })
    const map = menuShortcutMap(
      [{ id: 'x', label: 'No menu', scope: 'global', combos: ['mod+u'] }],
      false,
    )
    expect(map).toEqual({})
  })

  it('labels an empty command batch as Edit', async () => {
    const { batchLabel } = await import('../history-labels')
    expect(batchLabel([])).toBe('Edit')
  })
})

describe('shortcut defensive branches', () => {
  it('ignores non-string and empty keys', () => {
    expect(comboFromEvent({ key: 5 as unknown as string })).toBeNull()
    expect(comboFromEvent({ key: '   ' })).toBeNull()
    expect(normalizeCombo(5 as unknown as string)).toBeNull()
    expect(normalizeCombo('Ctrl++Z')).toBeNull()
  })

  it('formats a shift alias and a duplicate menu action only once', () => {
    expect(formatCombo('shift+x')).toBe('Shift+X')
    const map = menuShortcutMap(
      [
        {
          id: 'a',
          label: 'A',
          scope: 'global',
          combos: ['mod+u'],
          menuActions: ['edit.undo'],
        },
        {
          id: 'b',
          label: 'B',
          scope: 'global',
          combos: ['mod+y'],
          menuActions: ['edit.undo'],
        },
      ],
      false,
    )
    expect(map['edit.undo']).toBe('Ctrl+U')
  })

  it('drops an override identical to the default and names an unowned duplicate', () => {
    expect(sanitizeShortcutOverrides({ 'edit.undo': ['mod+z'] })).toEqual({})
    expect(findShortcutConflict(resolveShortcuts({}), ['mod+u', 'mod+u'])).toMatchObject({
      label: 'This binding',
      bindingId: '',
    })
  })
})

describe('reserved event and modifier formatting', () => {
  it('refuses a browser-reserved event chord and formats shift chains', () => {
    expect(comboFromEvent({ key: 'w', metaKey: true })).toBeNull()
    expect(formatCombo('mod+alt+shift+x', false)).toBe('Ctrl+Alt+Shift+X')
    expect(formatCombo('mod+alt+shift+x', true)).toBe('Cmd+Option+Shift+X')
  })
})

describe('unknown modifier tokens', () => {
  it('ignores an unknown token and keeps the key label', () => {
    expect(formatCombo('hyper+x')).toBe('X')
  })
})

describe('shift aliases and duplicate defaults', () => {
  it('keeps the historical shift variants of transport and seek keys', () => {
    const bindings = resolveShortcuts({})
    for (const [combo, id] of [
      ['shift+space', 'transport.toggle'],
      ['shift+home', 'timeline.start'],
      ['shift+end', 'timeline.end'],
      ['shift+arrowup', 'timeline.prevEdit'],
      ['shift+arrowdown', 'timeline.nextEdit'],
    ] as const) {
      expect(bindingForCombo(bindings, combo)?.id, combo).toBe(id)
    }
  })

  it('deduplicates aliases after normalization', () => {
    const duplicate = DEFAULT_SHORTCUTS.find((binding) => binding.id === 'clip.duplicate')!
    expect(duplicate.combos).toEqual(['d', 'shift+d', 'mod+/'])
    expect(new Set(duplicate.combos).size).toBe(duplicate.combos.length)
  })

  it('uses the resolved shortcut display in the preview transport labels', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/editor/PreviewPanel.tsx'),
      'utf8',
    )
    for (const id of [
      'timeline.start',
      'timeline.stepBack',
      'timeline.stepForward',
      'timeline.end',
      'transport.toggle',
    ]) {
      expect(source).toContain(`shortcut('${id}')`)
    }
    expect(source).not.toContain('aria-label="Go to start (Home)"')
    expect(source).not.toContain('aria-label="Previous frame (←)"')
  })
})

describe('keyboard default ownership', () => {
  it('has one preventDefault owner in the binding switch', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/hooks/editor/useEditorKeyboard.ts'),
      'utf8',
    )
    // One IME/native guard before the binding lookup, and one shared guard for
    // every bound chord that acts. Per-case calls would double-prevent.
    expect(source.match(/e\.preventDefault\(\)/g)).toHaveLength(2)
  })
})

describe('shortcut store storage guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('loads persisted overrides at import time', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ 'edit.undo': ['mod+u'] }),
      setItem: () => undefined,
    })
    vi.resetModules()
    const { useShortcutStore } = await import('../shortcut-store')
    expect(useShortcutStore.getState().overrides).toEqual({ 'edit.undo': ['mod+u'] })
  })

  it('falls back to defaults when the stored value cannot be read', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => undefined,
    })
    vi.resetModules()
    const { useShortcutStore } = await import('../shortcut-store')
    expect(useShortcutStore.getState().overrides).toEqual({})
  })

  it('falls back to defaults when the stored value is not JSON', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => '{not json',
      setItem: () => undefined,
    })
    vi.resetModules()
    const { useShortcutStore } = await import('../shortcut-store')
    expect(useShortcutStore.getState().overrides).toEqual({})
  })

  it('keeps the in-memory override when the write fails', async () => {
    const setItem = vi.fn(() => {
      throw new Error('blocked')
    })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem })
    vi.resetModules()
    const { useShortcutStore } = await import('../shortcut-store')
    expect(useShortcutStore.getState().setCombos('edit.undo', ['mod+u']).ok).toBe(true)
    expect(useShortcutStore.getState().overrides).toEqual({ 'edit.undo': ['mod+u'] })
    expect(setItem).toHaveBeenCalled()
  })

  it('refuses unknown ids, invalid combos, and empty combo sets', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
    vi.resetModules()
    const { useShortcutStore } = await import('../shortcut-store')
    expect(useShortcutStore.getState().setCombos('unknown', ['mod+u'])).toEqual({
      ok: false,
      reason: 'Unknown shortcut',
    })
    expect(useShortcutStore.getState().setCombos('edit.undo', ['bogus'])).toEqual({
      ok: false,
      reason: 'That key combination cannot be used',
    })
    expect(useShortcutStore.getState().setCombos('edit.undo', [])).toEqual({
      ok: false,
      reason: 'Choose a key combination',
    })
    expect(useShortcutStore.getState().resetBinding('unknown')).toEqual({
      ok: false,
      reason: 'Unknown shortcut',
    })
  })

  it('defaults the platform check to false without navigator', async () => {
    vi.stubGlobal('navigator', undefined)
    vi.resetModules()
    const { isMacPlatform } = await import('../shortcut-store')
    expect(isMacPlatform()).toBe(false)
  })

  it('reads a Mac user agent when navigator.platform is empty', async () => {
    vi.stubGlobal('navigator', { platform: '', userAgent: 'Macintosh' })
    vi.resetModules()
    const { isMacPlatform } = await import('../shortcut-store')
    expect(isMacPlatform()).toBe(true)
  })

  it('toggles capture and exposes the live bindings', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
    vi.resetModules()
    const { currentShortcutBindings, isShortcutCaptureActive, useShortcutStore } =
      await import('../shortcut-store')
    expect(isShortcutCaptureActive()).toBe(false)
    useShortcutStore.getState().setCaptureActive(true)
    expect(isShortcutCaptureActive()).toBe(true)
    expect(currentShortcutBindings()).toEqual(useShortcutStore.getState().resolved)
  })

  it('de-duplicates two spellings of one binding in a proposed combo set', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
    vi.resetModules()
    const { useShortcutStore } = await import('../shortcut-store')
    expect(useShortcutStore.getState().setCombos('edit.undo', ['mod+u', 'Ctrl+U']).ok).toBe(true)
    expect(useShortcutStore.getState().overrides['edit.undo']).toEqual(['mod+u'])
  })
})
