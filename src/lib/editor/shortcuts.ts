/**
 * The keyboard shortcut registry (0.37.0).
 *
 * Pure and browser-free: platform detection is an injected `isMac`, and the
 * event adapter takes a minimal key-event shape. `useEditorKeyboard` resolves
 * one pressed combo through this registry, then dispatches the binding id.
 *
 * Combos are canonical strings: `mod` is Ctrl or Meta (dispatch accepts
 * either on every platform), modifiers appear in `mod`, `alt`, `shift` order,
 * named keys are lowercase (`escape`, `space`, `arrowleft`, `delete`, ...),
 * and punctuation is canonicalized to its unshifted key (`?` -> `/`,
 * `+` -> `=`, `_` -> `-`). Shift is therefore only part of a combo for
 * letters, digits, and named keys, which keeps layouts consistent.
 */
import type { MenuActionId } from './menus'

export type ShortcutScope = 'global' | 'timeline' | 'source' | 'transport' | 'tool'

export interface ShortcutBinding {
  id: string
  label: string
  scope: ShortcutScope
  /** Alias set: every combo fires the binding; the first is the display one. */
  combos: string[]
  /** Menu rows that show this binding's primary display combo. */
  menuActions?: MenuActionId[]
}

const NAMED_KEYS: Record<string, string> = {
  escape: 'escape',
  esc: 'escape',
  space: 'space',
  ' ': 'space',
  delete: 'delete',
  del: 'delete',
  backspace: 'backspace',
  enter: 'enter',
  return: 'enter',
  tab: 'tab',
  arrowleft: 'arrowleft',
  left: 'arrowleft',
  arrowright: 'arrowright',
  right: 'arrowright',
  arrowup: 'arrowup',
  up: 'arrowup',
  arrowdown: 'arrowdown',
  down: 'arrowdown',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  pagedown: 'pagedown',
}

/** Shifted punctuation to its unshifted key (shift is dropped for symbols). */
const UNSHIFTED: Record<string, string> = {
  '?': '/',
  '+': '=',
  _: '-',
  ':': ';',
  '"': "'",
  '{': '[',
  '}': ']',
  '|': '\\',
  '<': ',',
  '>': '.',
  '~': '`',
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
}

/** Browser combos we refuse to bind because the page cannot own them. */
const RESERVED_COMBOS = new Set([
  'mod+w',
  'mod+t',
  'mod+n',
  'mod+shift+w',
  'mod+shift+n',
  'mod+shift+i',
  'mod+shift+j',
  'mod+shift+c',
  'mod+alt+i',
  'alt+f4',
  'f5',
  'f11',
  'f12',
])

function keyToken(raw: string): string | null {
  if (typeof raw !== 'string') return null
  if (raw === ' ') return 'space'
  const trimmed = raw.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  // A plain object lookup would accept inherited names such as constructor.
  const named = Object.hasOwn(NAMED_KEYS, lower) ? NAMED_KEYS[lower] : undefined
  if (named) return named
  if (trimmed.length !== 1) return null
  if (/[a-z0-9]/.test(lower)) return lower
  return UNSHIFTED[lower] ?? lower
}

/**
 * Canonicalize one combo, or null when it is malformed, modifier-only, or a
 * browser-reserved chord. `Ctrl`/`Meta`/`Cmd` all normalize to `mod`.
 */
export function normalizeCombo(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  // A bare "+" is the plus key, not an empty token pair.
  const tokens =
    text === '+' ? ['='] : text === '_' ? ['-'] : text.split('+').map((token) => token.trim())
  if (tokens.some((token) => token === '')) return null
  const modifiers = new Set<string>()
  let key: string | null = null
  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (
      lower === 'mod' ||
      lower === 'ctrl' ||
      lower === 'control' ||
      lower === 'meta' ||
      lower === 'cmd' ||
      lower === 'command'
    ) {
      modifiers.add('mod')
      continue
    }
    if (lower === 'alt' || lower === 'option') {
      modifiers.add('alt')
      continue
    }
    if (lower === 'shift') {
      modifiers.add('shift')
      continue
    }
    if (key !== null) return null
    // A shifted digit symbol is a digit plus the implicit Shift that produced
    // it. Without this, `!` would bind plain 1 while the keyboard event for
    // that physical key normalizes to shift+1.
    const shifted = UNSHIFTED[lower]
    if (shifted !== undefined && /^[0-9]$/.test(shifted)) modifiers.add('shift')
    key = keyToken(token)
    if (key === null) return null
  }
  if (key === null) return null
  // Tab and Enter belong to focus and activation. A bare one would turn every
  // dialog or form interaction into an editor command, so only a chord with
  // the primary modifier or Alt may own them.
  if ((key === 'tab' || key === 'enter') && !modifiers.has('mod') && !modifiers.has('alt')) {
    return null
  }
  // Shift is meaningful only for letters, digits, and named keys. Punctuation
  // already encodes shift; keeping it would make Shift+= and + two chords.
  if (/^[^a-z0-9]$/.test(key) && key.length === 1) modifiers.delete('shift')
  const ordered = [
    ...(modifiers.has('mod') ? ['mod'] : []),
    ...(modifiers.has('alt') ? ['alt'] : []),
    ...(modifiers.has('shift') ? ['shift'] : []),
    key,
  ]
  const combo = ordered.join('+')
  if (RESERVED_COMBOS.has(combo)) return null
  return combo
}

/** A minimal keyboard event shape the pure adapter needs. */
export interface ComboEventLike {
  key: string
  /** Physical key code; the fallback when a non-Latin layout changes `key`. */
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}

/** Physical letter/digit code mapped back to the shortcut's Latin key. */
function keyFromCode(code?: string): string | null {
  if (typeof code !== 'string') return null
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return letter[1]!.toLowerCase()
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)
  if (digit) return digit[1]!
  return null
}

/** Canonical combo for a live keydown. Modifier-only presses return null. */
export function comboFromEvent(event: ComboEventLike): string | null {
  const token = keyToken(event.key)
  // A Cyrillic or other non-Latin layout changes event.key while event.code
  // still names the physical key. Use that so Ctrl+C stays Copy. ASCII
  // punctuation is the typed key on any layout (comma must not become the
  // physical KeyM), so only a non-ASCII glyph takes the physical fallback.
  const physical = token && /[^\x00-\x7f]/.test(token) ? keyFromCode(event.code) : null
  const key = physical ?? token
  if (!key) return null
  const isPunctuation = key.length === 1 && !/[a-z0-9]/.test(key)
  const tokens: string[] = []
  if (event.ctrlKey || event.metaKey) tokens.push('mod')
  if (event.altKey) tokens.push('alt')
  if (event.shiftKey && !isPunctuation) tokens.push('shift')
  tokens.push(key)
  const combo = tokens.join('+')
  return RESERVED_COMBOS.has(combo) ? null : combo
}

const KEY_LABELS: Record<string, string> = {
  escape: 'Esc',
  space: 'Space',
  delete: 'Del',
  backspace: 'Backspace',
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
  home: 'Home',
  end: 'End',
  enter: 'Enter',
  tab: 'Tab',
  pageup: 'Page Up',
  pagedown: 'Page Down',
}

/** Human-readable combo. The primary modifier is Cmd on macOS, Ctrl elsewhere. */
export function formatCombo(combo: string, isMac = false): string {
  const tokens = combo.split('+')
  const key = tokens.pop()!
  const parts: string[] = []
  const modifierLabel = (token: string): string | undefined =>
    token === 'mod'
      ? isMac
        ? 'Cmd'
        : 'Ctrl'
      : token === 'alt'
        ? isMac
          ? 'Option'
          : 'Alt'
        : token === 'shift'
          ? 'Shift'
          : undefined
  for (const token of tokens) {
    const label = modifierLabel(token)
    if (label) parts.push(label)
  }
  const label =
    KEY_LABELS[key] ??
    (key === '=' ? '+' : key === '-' ? '−' : key.length === 1 ? key.toUpperCase() : key)
  parts.push(label)
  return parts.join('+')
}

const GLOBAL: ShortcutBinding[] = [
  {
    id: 'edit.undo',
    label: 'Undo',
    scope: 'global',
    combos: ['mod+z'],
    menuActions: ['edit.undo'],
  },
  {
    id: 'edit.redo',
    label: 'Redo',
    scope: 'global',
    combos: ['mod+shift+z', 'mod+y'],
    menuActions: ['edit.redo'],
  },
  {
    id: 'file.saveProject',
    label: 'Save Project',
    scope: 'global',
    combos: ['mod+s'],
    menuActions: ['file.saveProject'],
  },
  {
    id: 'edit.selectAll',
    label: 'Select All',
    scope: 'global',
    combos: ['mod+a'],
    menuActions: ['edit.selectAll'],
  },
  {
    id: 'edit.deselectAll',
    label: 'Deselect All',
    scope: 'global',
    combos: ['mod+shift+a'],
    menuActions: ['edit.deselectAll'],
  },
  {
    id: 'clip.cut',
    label: 'Cut',
    scope: 'global',
    combos: ['mod+x'],
    menuActions: ['clip.cut'],
  },
  {
    id: 'clip.copy',
    label: 'Copy',
    scope: 'global',
    combos: ['mod+c'],
    menuActions: ['clip.copy'],
  },
  {
    id: 'clip.paste',
    label: 'Paste',
    scope: 'global',
    combos: ['mod+v'],
    menuActions: ['clip.paste'],
  },
  {
    id: 'clip.split',
    label: 'Add Edit',
    scope: 'global',
    combos: ['mod+k'],
    menuActions: ['clip.split'],
  },
  {
    id: 'keyboard.linkToggle',
    label: 'Link / Unlink',
    scope: 'global',
    combos: ['mod+l'],
    menuActions: ['clip.link', 'clip.unlink'],
  },
  {
    id: 'clip.duplicate',
    label: 'Duplicate',
    scope: 'global',
    combos: ['d', 'shift+d', 'mod+shift+/', 'mod+/'],
    menuActions: ['clip.duplicate'],
  },
  {
    id: 'clip.delete',
    label: 'Delete',
    scope: 'global',
    combos: ['delete', 'backspace'],
    menuActions: ['clip.delete'],
  },
  {
    id: 'clip.rippleDelete',
    label: 'Ripple Delete',
    scope: 'global',
    combos: ['shift+delete', 'shift+backspace'],
    menuActions: ['clip.rippleDelete'],
  },
  {
    id: 'marker.add',
    label: 'Add Marker',
    scope: 'global',
    combos: ['m'],
    menuActions: ['marker.add'],
  },
  {
    id: 'marker.next',
    label: 'Next Marker',
    scope: 'global',
    combos: ['shift+m'],
    menuActions: ['marker.next'],
  },
  {
    id: 'marker.previous',
    label: 'Previous Marker',
    scope: 'global',
    combos: ['mod+shift+m'],
    menuActions: ['marker.previous'],
  },
  {
    id: 'clip.toggleMute',
    label: 'Mute Clip',
    scope: 'global',
    combos: ['shift+e'],
    menuActions: ['clip.toggleMute'],
  },
  {
    id: 'audio.gain',
    label: 'Audio Gain',
    scope: 'global',
    combos: ['g', 'shift+g'],
  },
  {
    id: 'graphics.newText',
    label: 'New Text Layer',
    scope: 'global',
    combos: ['t', 'shift+t'],
    menuActions: ['graphics.newText'],
  },
  {
    id: 'view.toggleSnap',
    label: 'Toggle Snapping',
    scope: 'global',
    combos: ['s', 'shift+s'],
    menuActions: ['view.toggleSnap'],
  },
]

const TIMELINE: ShortcutBinding[] = [
  {
    id: 'timeline.escape',
    label: 'Selection tool and clear marker',
    scope: 'timeline',
    combos: ['escape'],
  },
  {
    id: 'timeline.stepBack',
    label: 'Step back',
    scope: 'timeline',
    combos: ['arrowleft', 'shift+arrowleft'],
  },
  {
    id: 'timeline.stepForward',
    label: 'Step forward',
    scope: 'timeline',
    combos: ['arrowright', 'shift+arrowright'],
  },
  {
    id: 'timeline.prevEdit',
    label: 'Previous edit point',
    scope: 'timeline',
    combos: ['arrowup', 'shift+arrowup'],
  },
  {
    id: 'timeline.nextEdit',
    label: 'Next edit point',
    scope: 'timeline',
    combos: ['arrowdown', 'shift+arrowdown'],
  },
  {
    id: 'timeline.start',
    label: 'Go to start',
    scope: 'timeline',
    combos: ['home', 'shift+home'],
  },
  {
    id: 'timeline.end',
    label: 'Go to end',
    scope: 'timeline',
    combos: ['end', 'shift+end'],
  },
  {
    id: 'view.zoomIn',
    label: 'Zoom in',
    scope: 'timeline',
    combos: ['='],
    menuActions: ['view.zoomIn'],
  },
  {
    id: 'view.zoomOut',
    label: 'Zoom out',
    scope: 'timeline',
    combos: ['-'],
    menuActions: ['view.zoomOut'],
  },
  {
    id: 'view.zoomFit',
    label: 'Zoom to fit',
    scope: 'timeline',
    combos: ['\\'],
    menuActions: ['view.zoomFit'],
  },
]

const SOURCE: ShortcutBinding[] = [
  {
    id: 'sequence.markIn',
    label: 'Mark In (source or sequence)',
    scope: 'source',
    combos: ['shift+i', 'i'],
    menuActions: ['sequence.markIn'],
  },
  {
    id: 'sequence.markOut',
    label: 'Mark Out (source or sequence)',
    scope: 'source',
    combos: ['shift+o', 'o'],
    menuActions: ['sequence.markOut'],
  },
  {
    id: 'source.placeInsert',
    label: 'Insert source at playhead',
    scope: 'source',
    combos: [','],
  },
  {
    id: 'source.placeOverwrite',
    label: 'Overwrite source at playhead',
    scope: 'source',
    combos: ['.'],
  },
]

const TRANSPORT: ShortcutBinding[] = [
  {
    id: 'transport.toggle',
    label: 'Play / pause',
    scope: 'transport',
    combos: ['space', 'shift+space'],
  },
  {
    id: 'transport.stopReverse',
    label: 'Stop (reverse shuttle)',
    scope: 'transport',
    combos: ['j', 'shift+j'],
  },
  { id: 'transport.stop', label: 'Stop', scope: 'transport', combos: ['k', 'shift+k'] },
  { id: 'transport.play', label: 'Play', scope: 'transport', combos: ['l', 'shift+l'] },
]

const TOOLS: ShortcutBinding[] = [
  { id: 'tool.select', label: 'Selection tool', scope: 'tool', combos: ['v', 'shift+v'] },
  { id: 'tool.razor', label: 'Razor tool', scope: 'tool', combos: ['c', 'shift+c'] },
  { id: 'tool.ripple', label: 'Ripple trim tool', scope: 'tool', combos: ['b', 'shift+b'] },
  { id: 'tool.slip', label: 'Slip tool', scope: 'tool', combos: ['y', 'shift+y'] },
  { id: 'tool.pen', label: 'Pen tool', scope: 'tool', combos: ['p', 'shift+p'] },
]

/**
 * Every default binding, in dialog order. Aliases are normalized and
 * deduplicated once here, so `mod+shift+/` and `mod+/` cannot appear as two
 * names for the same physical chord.
 */
export const DEFAULT_SHORTCUTS: readonly ShortcutBinding[] = [
  ...GLOBAL,
  ...TIMELINE,
  ...SOURCE,
  ...TRANSPORT,
  ...TOOLS,
].map((binding) => {
  const combos: string[] = []
  for (const combo of binding.combos) {
    const normalized = normalizeCombo(combo)
    if (normalized !== null && !combos.includes(normalized)) combos.push(normalized)
  }
  return { ...binding, combos }
})

export const SHORTCUT_SCOPES: readonly { id: ShortcutScope; label: string }[] = [
  { id: 'global', label: 'Global' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'source', label: 'Source and sequence' },
  { id: 'transport', label: 'Transport' },
  { id: 'tool', label: 'Tools' },
]

/** Static mouse gestures, not remappable. */
export const MOUSE_SHORTCUT_ROWS: readonly { keys: string; action: string }[] = [
  { keys: 'Shift+click', action: 'Add a clip and its link group to the selection' },
  { keys: 'Ctrl+click', action: 'Toggle a clip and its link group in the selection' },
  { keys: 'Click a marker', action: 'Select the marker and seek to it' },
  { keys: 'Drag a slider', action: 'One undo step per gesture' },
]

/**
 * Sanitize persisted overrides. Unknown ids, malformed values, empty arrays,
 * reserved combos, duplicates, and entries equivalent to the defaults are
 * dropped. A corrupt storage payload therefore falls back to defaults.
 */
export function sanitizeShortcutOverrides(raw: unknown): Record<string, string[]> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const byId = new Map(DEFAULT_SHORTCUTS.map((binding) => [binding.id, binding]))
  const out: Record<string, string[]> = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const binding = byId.get(id)
    if (!binding || !Array.isArray(value)) continue
    const combos: string[] = []
    for (const candidate of value) {
      const normalized = normalizeCombo(candidate)
      if (!normalized || combos.includes(normalized)) continue
      combos.push(normalized)
    }
    // Keep an override that adds or replaces aliases; omit only when the
    // active set is exactly the default set. Dropping individual default
    // combos here would silently remove a preserved secondary alias.
    if (combos.length > 0) out[id] = combos
  }
  for (const id of Object.keys(out)) {
    const defaults = byId.get(id)!.combos
    if (
      out[id]!.length === defaults.length &&
      out[id]!.every((combo, i) => combo === defaults[i])
    ) {
      delete out[id]
    }
  }
  // Persisted overrides are a trust boundary. A hand-edited payload could
  // give one chord two owners; fall back to defaults rather than dispatching
  // an ambiguous binding.
  const seen = new Set<string>()
  for (const binding of resolveShortcuts(out)) {
    for (const combo of binding.combos) {
      if (seen.has(combo)) return {}
      seen.add(combo)
    }
  }
  return out
}

/** Replace the display/primary combo, keeping the secondary aliases. */
export function replacePrimaryCombo(
  binding: Pick<ShortcutBinding, 'combos'>,
  combo: string,
): string[] {
  return [combo, ...binding.combos.slice(1).filter((value) => value !== combo)]
}

/** Only the default Shift+arrow aliases accelerate; a rebound Shift chord does not. */
export function isAcceleratedTimelineStep(bindingId: string, combo: string): boolean {
  return (
    (bindingId === 'timeline.stepBack' && combo === 'shift+arrowleft') ||
    (bindingId === 'timeline.stepForward' && combo === 'shift+arrowright')
  )
}

/** Resolve defaults plus overrides into the live registry. */
export function resolveShortcuts(overrides: Record<string, string[]>): ShortcutBinding[] {
  return DEFAULT_SHORTCUTS.map((binding) => {
    const override = overrides[binding.id]
    return override && override.length > 0
      ? { ...binding, combos: [...override] }
      : { ...binding, combos: [...binding.combos] }
  })
}

export interface ShortcutConflict {
  combo: string
  bindingId: string
  label: string
}

/**
 * One global conflict namespace: the hook is a single listener, so a combo
 * that appears in two scope groups is still a conflict. Within `combos`, a
 * duplicate is also a conflict. `exceptId` is the binding being rebound.
 */
export function findShortcutConflict(
  bindings: readonly ShortcutBinding[],
  combos: readonly string[],
  exceptId?: string,
): ShortcutConflict | null {
  const seen = new Set<string>()
  for (const combo of combos) {
    if (seen.has(combo)) {
      const owner = bindings.find((binding) => binding.id === exceptId)
      return {
        combo,
        bindingId: exceptId ?? '',
        label: owner?.label ?? 'This binding',
      }
    }
    seen.add(combo)
    for (const binding of bindings) {
      if (binding.id === exceptId) continue
      if (binding.combos.includes(combo)) {
        return { combo, bindingId: binding.id, label: binding.label }
      }
    }
  }
  return null
}

/** Display map for menu rows: each menu action shows its binding's first combo. */
export function menuShortcutMap(
  bindings: readonly ShortcutBinding[],
  isMac = false,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const binding of bindings) {
    if (!binding.menuActions || binding.combos.length === 0) continue
    const display = formatCombo(binding.combos[0]!, isMac)
    for (const action of binding.menuActions) {
      if (!(action in out)) out[action] = display
    }
  }
  return out
}

/** The binding for a canonical combo, or null. */
export function bindingForCombo(
  bindings: readonly ShortcutBinding[],
  combo: string,
): ShortcutBinding | null {
  return bindings.find((binding) => binding.combos.includes(combo)) ?? null
}
