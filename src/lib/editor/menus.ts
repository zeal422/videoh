/**
 * Data-driven model of the application menu bar.
 *
 * The structure mirrors Adobe Premiere Pro's top menu (File · Edit · Clip ·
 * Sequence · Graphics · View · Window · Help) adapted to the features this
 * editor actually has. Design rules:
 *
 * 1. **No dead menu items.** Every item maps to a real action id; anything the
 *    app cannot perform is not rendered at all.
 * 2. **Display-only shortcuts.** The shortcut column only shows keyboard
 *    shortcuts that are actually wired globally in `useEditorKeyboard.ts`.
 * 3. **Pure & testable.** `buildMenus(ctx)` resolves enabled/checked states
 *    from a plain context object — unit tests guard the structure and the
 *    state logic against regressions.
 */

import type { LibraryTab, PanelId } from './workspace'
import { CURRENT_VERSION } from '../releases'

export type MenuId =
  'file' | 'edit' | 'clip' | 'sequence' | 'marker' | 'graphics' | 'view' | 'window' | 'help'

/** Every menu action the MenuBar component knows how to execute. */
export type MenuActionId =
  | 'file.newProject'
  | 'file.openProject'
  | 'file.openBundle'
  | 'file.importMedia'
  | 'file.saveProject'
  | 'file.exportBundle'
  | 'file.exportMedia'
  | 'file.exportStillFrame'
  | 'file.recentProjects'
  | 'file.versionHistory'
  | 'edit.undo'
  | 'edit.redo'
  | 'edit.selectAll'
  | 'edit.deselectAll'
  | 'clip.split'
  | 'clip.duplicate'
  | 'clip.delete'
  | 'clip.rippleDelete'
  | 'clip.closeGaps'
  | 'clip.joinClips'
  | 'clip.freezeFrame'
  | 'clip.replaceSource'
  | 'clip.cut'
  | 'clip.copy'
  | 'clip.paste'
  | 'clip.link'
  | 'clip.unlink'
  | 'clip.toggleMute'
  | 'clip.audioGain'
  | 'sequence.addVideoTrack'
  | 'sequence.addAudioTrack'
  | 'sequence.addTextTrack'
  | 'sequence.addAdjustmentLayer'
  | 'sequence.createCompound'
  | 'sequence.groupTracks'
  | 'sequence.generateCaptions'
  | 'sequence.markIn'
  | 'sequence.markOut'
  | 'sequence.clearRange'
  | 'sequence.settings'
  | 'marker.add'
  | 'marker.edit'
  | 'marker.delete'
  | 'marker.next'
  | 'marker.previous'
  | 'graphics.newText'
  | 'graphics.addShape.rectangle'
  | 'graphics.addShape.ellipse'
  | 'graphics.addShape.triangle'
  | 'graphics.addShape.star'
  | 'graphics.addShape.polygon'
  | 'graphics.addShape.heart'
  | 'graphics.stickers'
  | 'graphics.brandKit'
  | 'graphics.templates'
  | 'view.zoomIn'
  | 'view.zoomOut'
  | 'view.zoomFit'
  | 'view.toggleSnap'
  | 'view.useProxies'
  | 'view.appearance'
  | 'window.toggleMedia'
  | 'window.togglePreview'
  | 'window.toggleSource'
  | 'window.toggleInspector'
  | 'window.toggleTimeline'
  | 'window.toggleCaptions'
  | 'window.captionsWorkspace'
  | 'window.resetLayout'
  | 'help.shortcuts'
  | 'help.releaseNotes'
  | 'help.analytics'
  | 'help.about'

/** Snapshot of editor/workspace facts the menu states are derived from. */
export interface MenuContext {
  canUndo: boolean
  canRedo: boolean
  /** A clip is selected. */
  hasSelection: boolean
  /** How many clips are selected (multi-selection aware). */
  selectionCount: number
  /** The timeline holds at least one clip (Select All is meaningful). */
  hasClips: boolean
  /**
   * "Add Edit" is possible: with a selection, the playhead is strictly inside
   * at least one selected group; with none, it crosses a splittable clip.
   */
  canSplit: boolean
  /** The selected clip has a `muted` flag (audio-bearing media). */
  selectionHasAudio: boolean
  selectionMuted: boolean
  /** The clipboard holds at least one clip (paste is possible). */
  canPaste: boolean
  /** ANY selected clip belongs to a linked A/V group (unlink is meaningful). */
  selectionLinked: boolean
  /** ≥2 selected clips in distinct groups — "Link" would do something. */
  canLink: boolean
  /**
   * "Close Gaps" would move something: the primary selection's lane has empty
   * time to close. Resolved by the same pure planner the command uses.
   */
  canCloseGaps: boolean
  /**
   * "Join Clips" would merge: the selection resolves to exactly two same-source
   * groups that pass every adjacency, source, and property check.
   */
  canJoinClips: boolean
  /**
   * "Freeze Frame" would capture a visible frame at the playhead: the active
   * sequence has a visible clip with online media under the playhead.
   */
  canFreezeFrame: boolean
  /** "Export Still Frame" can capture the playhead (empty frames are legal). */
  canExportStillFrame: boolean
  /** The selection is a replaceable media clip or complete linked group. */
  canReplaceClip: boolean
  /** At least one clip is selected — "Create Compound Clip" would do something. */
  canCreateCompound: boolean
  /**
   * "Group Selected Tracks" is meaningful: the selection spans at least two
   * distinct tracks in the active sequence.
   */
  canGroupTracks: boolean
  snapEnabled: boolean
  /** Proxies are enabled for preview (View > Use Proxies). */
  proxiesEnabled: boolean
  /** At least one reachable marker exists (sequence or visible clip marker). */
  hasMarkers: boolean
  /** A marker is selected (Edit/Delete Selected Marker are meaningful). */
  hasSelectedMarker: boolean
  /**
   * "Add Marker" is meaningful: a clip is selected (a clip marker), or the
   * project root is open (a sequence marker). A child sequence has no
   * sequence-level markers of its own.
   */
  canAddMarker: boolean
  /** The root sequence has at least one In or Out mark. */
  hasSequenceRange: boolean
  /** Mark In/Out is meaningful: the root sequence is at least one frame long. */
  canMarkSequenceRange: boolean
  /** True = the panel is currently closed (Window menu checkboxes). */
  panelHidden: Record<PanelId, boolean>
  /** Active left-library tab (Window > Captions checks only the Captions tab). */
  libraryTab: LibraryTab
  /**
   * Display strings for menu rows, keyed by action id. Built from the shortcut
   * registry so a remap, alias, or platform modifier cannot leave a stale copy.
   */
  shortcuts: Record<string, string>
  /** True when the layout differs from the default (hidden or resized). */
  workspaceDirty: boolean
  /**
   * Viewport below 768 px: the shell mounts the fixed compact layout instead
   * of the workspace panels, so the Window visibility toggles have nothing
   * to show or hide and render disabled.
   */
  isMobile: boolean
}

/**
 * A single row inside a menu. `separator` rows render a divider and ignore
 * all other fields.
 */
export interface MenuItemSpec {
  id: string
  kind: 'item' | 'separator' | 'checkbox'
  label?: string
  action?: MenuActionId
  shortcut?: string
  /** Item is clickable (defaults to true). */
  enabled?: (ctx: MenuContext) => boolean
  /** Checkbox tick state (checkbox rows only). */
  checked?: (ctx: MenuContext) => boolean
  /** Render the row with the release-notes emerald tint (Help > What's new). */
  tinted?: boolean
}

export interface MenuSpec {
  id: MenuId
  label: string
  items: MenuItemSpec[]
}

/** A menu with its items resolved against a concrete context. */
export interface BuiltMenuItem {
  spec: MenuItemSpec
  enabled: boolean
  checked: boolean
}

export interface BuiltMenu {
  spec: MenuSpec
  items: BuiltMenuItem[]
}

const canUndo: (ctx: MenuContext) => boolean = (ctx) => ctx.canUndo
const canRedo: (ctx: MenuContext) => boolean = (ctx) => ctx.canRedo
const hasSelection: (ctx: MenuContext) => boolean = (ctx) => ctx.hasSelection
const hasClips: (ctx: MenuContext) => boolean = (ctx) => ctx.hasClips
const canSplit: (ctx: MenuContext) => boolean = (ctx) => ctx.canSplit
const hasAudioSelection: (ctx: MenuContext) => boolean = (ctx) => ctx.selectionHasAudio
const canPaste: (ctx: MenuContext) => boolean = (ctx) => ctx.canPaste
const selectionLinked: (ctx: MenuContext) => boolean = (ctx) => ctx.selectionLinked
const canLink: (ctx: MenuContext) => boolean = (ctx) => ctx.canLink
const canCloseGaps: (ctx: MenuContext) => boolean = (ctx) => ctx.canCloseGaps
const canJoinClips: (ctx: MenuContext) => boolean = (ctx) => ctx.canJoinClips
const canFreezeFrame: (ctx: MenuContext) => boolean = (ctx) => ctx.canFreezeFrame
const hasMarkers: (ctx: MenuContext) => boolean = (ctx) => ctx.hasMarkers
const hasSelectedMarker: (ctx: MenuContext) => boolean = (ctx) => ctx.hasSelectedMarker
/** Reset makes sense as soon as the workspace deviates from its defaults. */
const workspaceDirty: (ctx: MenuContext) => boolean = (ctx) => ctx.workspaceDirty

/**
 * The canonical menu structure (order matches Premiere Pro's menu bar).
 * Structural changes here MUST be covered by `menus.test.ts`.
 */
export const MENU_SPECS: MenuSpec[] = [
  {
    id: 'file',
    label: 'File',
    items: [
      { id: 'file.new', kind: 'item', label: 'New Project', action: 'file.newProject' },
      { id: 'file.open', kind: 'item', label: 'Open Project…', action: 'file.openProject' },
      {
        id: 'file.openBundle',
        kind: 'item',
        label: 'Open Project Bundle…',
        action: 'file.openBundle',
      },
      { id: 'file.import', kind: 'item', label: 'Import Media…', action: 'file.importMedia' },
      {
        id: 'file.recentProjects',
        kind: 'item',
        label: 'Recent Projects…',
        action: 'file.recentProjects',
      },
      { id: 'file.sep1', kind: 'separator' },
      {
        id: 'file.save',
        kind: 'item',
        label: 'Save Project',
        action: 'file.saveProject',
      },
      {
        id: 'file.exportBundle',
        kind: 'item',
        label: 'Export Project Bundle…',
        action: 'file.exportBundle',
      },
      {
        id: 'file.versionHistory',
        kind: 'item',
        label: 'Version History…',
        action: 'file.versionHistory',
      },
      {
        id: 'file.exportStillFrame',
        kind: 'item',
        label: 'Export Still Frame',
        action: 'file.exportStillFrame',
        enabled: (ctx) => ctx.canExportStillFrame,
      },
      { id: 'file.export', kind: 'item', label: 'Export Media…', action: 'file.exportMedia' },
    ],
  },
  {
    id: 'edit',
    label: 'Edit',
    items: [
      {
        id: 'edit.undo',
        kind: 'item',
        label: 'Undo',
        action: 'edit.undo',
        enabled: canUndo,
      },
      {
        id: 'edit.redo',
        kind: 'item',
        label: 'Redo',
        action: 'edit.redo',
        enabled: canRedo,
      },
      { id: 'edit.sep1', kind: 'separator' },
      {
        id: 'edit.selectAll',
        kind: 'item',
        label: 'Select All',
        action: 'edit.selectAll',
        enabled: hasClips,
      },
      {
        id: 'edit.deselect',
        kind: 'item',
        label: 'Deselect All',
        action: 'edit.deselectAll',
        enabled: hasSelection,
      },
    ],
  },
  {
    id: 'clip',
    label: 'Clip',
    items: [
      {
        id: 'clip.split',
        kind: 'item',
        label: 'Add Edit',
        action: 'clip.split',
        enabled: canSplit,
      },
      {
        id: 'clip.duplicate',
        kind: 'item',
        label: 'Duplicate',
        action: 'clip.duplicate',
        enabled: hasSelection,
      },
      {
        id: 'clip.delete',
        kind: 'item',
        label: 'Delete',
        action: 'clip.delete',
        enabled: hasSelection,
      },
      {
        id: 'clip.rippleDelete',
        kind: 'item',
        label: 'Ripple Delete',
        action: 'clip.rippleDelete',
        enabled: hasSelection,
      },
      {
        id: 'clip.closeGaps',
        kind: 'item',
        // The row names its target: with no layer picker in this release the
        // command acts on the primary selection's lane, never on every lane.
        label: 'Close Gaps on Selected Track',
        action: 'clip.closeGaps',
        enabled: canCloseGaps,
      },
      {
        id: 'clip.joinClips',
        kind: 'item',
        label: 'Join Clips',
        action: 'clip.joinClips',
        enabled: canJoinClips,
      },
      {
        id: 'clip.freezeFrame',
        kind: 'item',
        label: 'Freeze Frame',
        action: 'clip.freezeFrame',
        enabled: canFreezeFrame,
      },
      {
        id: 'clip.replaceSource',
        kind: 'item',
        label: 'Replace Clip…',
        action: 'clip.replaceSource',
        enabled: (ctx) => ctx.canReplaceClip,
      },
      { id: 'clip.sep1', kind: 'separator' },
      {
        id: 'clip.cut',
        kind: 'item',
        label: 'Cut',
        action: 'clip.cut',
        enabled: hasSelection,
      },
      {
        id: 'clip.copy',
        kind: 'item',
        label: 'Copy',
        action: 'clip.copy',
        enabled: hasSelection,
      },
      {
        id: 'clip.paste',
        kind: 'item',
        label: 'Paste at Playhead',
        action: 'clip.paste',
        enabled: canPaste,
      },
      {
        id: 'clip.link',
        kind: 'item',
        label: 'Link',
        action: 'clip.link',
        enabled: canLink,
      },
      {
        id: 'clip.unlink',
        kind: 'item',
        label: 'Unlink Audio/Video',
        action: 'clip.unlink',
        enabled: selectionLinked,
      },
      { id: 'clip.sep2', kind: 'separator' },
      {
        id: 'clip.mute',
        kind: 'checkbox',
        label: 'Mute',
        action: 'clip.toggleMute',
        enabled: hasAudioSelection,
        checked: (ctx) => ctx.selectionMuted,
      },
      {
        id: 'clip.gain',
        kind: 'item',
        label: 'Audio Gain…',
        action: 'clip.audioGain',
        enabled: hasAudioSelection,
      },
    ],
  },
  {
    id: 'sequence',
    label: 'Sequence',
    items: [
      {
        id: 'sequence.addVideoTrack',
        kind: 'item',
        label: 'Add Video Track',
        action: 'sequence.addVideoTrack',
      },
      {
        id: 'sequence.addAudioTrack',
        kind: 'item',
        label: 'Add Audio Track',
        action: 'sequence.addAudioTrack',
      },
      {
        id: 'sequence.addTextTrack',
        kind: 'item',
        label: 'Add Text Track',
        action: 'sequence.addTextTrack',
      },
      {
        id: 'sequence.addAdjustmentLayer',
        kind: 'item',
        label: 'Add Adjustment Layer',
        action: 'sequence.addAdjustmentLayer',
      },
      { id: 'sequence.sep1', kind: 'separator' },
      {
        id: 'sequence.createCompound',
        kind: 'item',
        label: 'Create Compound Clip',
        action: 'sequence.createCompound',
        enabled: (ctx) => ctx.canCreateCompound,
      },
      {
        id: 'sequence.groupTracks',
        kind: 'item',
        label: 'Group Selected Tracks',
        action: 'sequence.groupTracks',
        enabled: (ctx) => ctx.canGroupTracks,
      },
      { id: 'sequence.sep2', kind: 'separator' },
      {
        id: 'sequence.generateCaptions',
        kind: 'item',
        label: 'Generate Captions for Sequence...',
        action: 'sequence.generateCaptions',
      },
      { id: 'sequence.sep3', kind: 'separator' },
      {
        id: 'sequence.markIn',
        kind: 'item',
        label: 'Mark In',
        action: 'sequence.markIn',
        enabled: (ctx) => ctx.canMarkSequenceRange,
      },
      {
        id: 'sequence.markOut',
        kind: 'item',
        label: 'Mark Out',
        action: 'sequence.markOut',
        enabled: (ctx) => ctx.canMarkSequenceRange,
      },
      {
        id: 'sequence.clearRange',
        kind: 'item',
        label: 'Clear In and Out',
        action: 'sequence.clearRange',
        enabled: (ctx) => ctx.hasSequenceRange,
      },
      { id: 'sequence.sep4', kind: 'separator' },
      {
        id: 'sequence.settings',
        kind: 'item',
        label: 'Sequence Settings…',
        action: 'sequence.settings',
      },
    ],
  },
  {
    id: 'marker',
    label: 'Marker',
    items: [
      {
        id: 'marker.add',
        kind: 'item',
        label: 'Add Marker',
        action: 'marker.add',
        enabled: (ctx) => ctx.canAddMarker,
      },
      {
        id: 'marker.edit',
        kind: 'item',
        label: 'Edit Selected Marker…',
        action: 'marker.edit',
        enabled: hasSelectedMarker,
      },
      {
        id: 'marker.delete',
        kind: 'item',
        label: 'Delete Selected Marker',
        action: 'marker.delete',
        enabled: hasSelectedMarker,
      },
      { id: 'marker.sep1', kind: 'separator' },
      {
        id: 'marker.next',
        kind: 'item',
        label: 'Go to Next Marker',
        action: 'marker.next',
        enabled: hasMarkers,
      },
      {
        id: 'marker.previous',
        kind: 'item',
        label: 'Go to Previous Marker',
        action: 'marker.previous',
        enabled: hasMarkers,
      },
    ],
  },
  {
    id: 'graphics',
    label: 'Graphics',
    items: [
      {
        id: 'graphics.newText',
        kind: 'item',
        label: 'New Text Layer at Playhead',
        action: 'graphics.newText',
      },
      { id: 'graphics.sep1', kind: 'separator' },
      {
        id: 'graphics.addShape.rectangle',
        kind: 'item',
        label: 'Add Rectangle at Playhead',
        action: 'graphics.addShape.rectangle',
      },
      {
        id: 'graphics.addShape.ellipse',
        kind: 'item',
        label: 'Add Ellipse at Playhead',
        action: 'graphics.addShape.ellipse',
      },
      {
        id: 'graphics.addShape.triangle',
        kind: 'item',
        label: 'Add Triangle at Playhead',
        action: 'graphics.addShape.triangle',
      },
      {
        id: 'graphics.addShape.star',
        kind: 'item',
        label: 'Add Star at Playhead',
        action: 'graphics.addShape.star',
      },
      {
        id: 'graphics.addShape.polygon',
        kind: 'item',
        label: 'Add Polygon at Playhead',
        action: 'graphics.addShape.polygon',
      },
      {
        id: 'graphics.addShape.heart',
        kind: 'item',
        label: 'Add Heart at Playhead',
        action: 'graphics.addShape.heart',
      },
      { id: 'graphics.sep2', kind: 'separator' },
      {
        id: 'graphics.stickers',
        kind: 'item',
        label: 'Stickers…',
        action: 'graphics.stickers',
      },
      { id: 'graphics.sep3', kind: 'separator' },
      {
        id: 'graphics.brandKit',
        kind: 'item',
        label: 'Brand Kit…',
        action: 'graphics.brandKit',
      },
      {
        id: 'graphics.templates',
        kind: 'item',
        label: 'Templates…',
        action: 'graphics.templates',
      },
    ],
  },
  {
    id: 'view',
    label: 'View',
    items: [
      {
        id: 'view.zoomIn',
        kind: 'item',
        label: 'Zoom In',
        action: 'view.zoomIn',
      },
      {
        id: 'view.zoomOut',
        kind: 'item',
        label: 'Zoom Out',
        action: 'view.zoomOut',
      },
      {
        id: 'view.zoomFit',
        kind: 'item',
        label: 'Zoom to Fit Sequence',
        action: 'view.zoomFit',
      },
      { id: 'view.sep1', kind: 'separator' },
      {
        id: 'view.snap',
        kind: 'checkbox',
        label: 'Snapping',
        action: 'view.toggleSnap',
        checked: (ctx) => ctx.snapEnabled,
      },
      {
        id: 'view.useProxies',
        kind: 'checkbox',
        label: 'Use Proxies',
        action: 'view.useProxies',
        checked: (ctx) => ctx.proxiesEnabled,
      },
      { id: 'view.sep2', kind: 'separator' },
      {
        id: 'view.appearance',
        kind: 'item',
        label: 'Appearance…',
        action: 'view.appearance',
      },
    ],
  },
  {
    id: 'window',
    label: 'Window',
    items: [
      {
        id: 'window.media',
        kind: 'checkbox',
        label: 'Media',
        action: 'window.toggleMedia',
        enabled: (ctx) => !ctx.isMobile,
        checked: (ctx) => !ctx.panelHidden.media,
      },
      {
        id: 'window.preview',
        kind: 'checkbox',
        label: 'Program Monitor',
        action: 'window.togglePreview',
        enabled: (ctx) => !ctx.isMobile,
        checked: (ctx) => !ctx.panelHidden.preview,
      },
      {
        id: 'window.source',
        kind: 'checkbox',
        label: 'Source Monitor',
        action: 'window.toggleSource',
        enabled: (ctx) => !ctx.isMobile,
        checked: (ctx) => !ctx.panelHidden.source,
      },
      {
        id: 'window.inspector',
        kind: 'checkbox',
        label: 'Inspector',
        action: 'window.toggleInspector',
        enabled: (ctx) => !ctx.isMobile,
        checked: (ctx) => !ctx.panelHidden.inspector,
      },
      {
        id: 'window.timeline',
        kind: 'checkbox',
        label: 'Timeline',
        action: 'window.toggleTimeline',
        enabled: (ctx) => !ctx.isMobile,
        checked: (ctx) => !ctx.panelHidden.timeline,
      },
      {
        id: 'window.captions',
        kind: 'checkbox',
        label: 'Captions',
        action: 'window.toggleCaptions',
        enabled: (ctx) => !ctx.isMobile,
        // Checked means the library is open on its Captions tab, so the
        // checkbox and the visible cue list cannot disagree.
        checked: (ctx) => !ctx.panelHidden.media && ctx.libraryTab === 'captions',
      },
      {
        id: 'window.captionsWorkspace',
        kind: 'item',
        label: 'Captions Workspace',
        action: 'window.captionsWorkspace',
        enabled: (ctx) => !ctx.isMobile,
      },
      { id: 'window.sep1', kind: 'separator' },
      {
        id: 'window.reset',
        kind: 'item',
        label: 'Reset Workspace Layout',
        action: 'window.resetLayout',
        enabled: workspaceDirty,
      },
    ],
  },
  {
    id: 'help',
    label: 'Help',
    items: [
      {
        id: 'help.releaseNotes',
        kind: 'item',
        label: `What's new in ${CURRENT_VERSION}…`,
        action: 'help.releaseNotes',
        tinted: true,
      },
      {
        id: 'help.shortcuts',
        kind: 'item',
        label: 'Keyboard Shortcuts…',
        action: 'help.shortcuts',
      },
      {
        id: 'help.analytics',
        kind: 'item',
        label: 'Analytics Settings…',
        action: 'help.analytics',
      },
      { id: 'help.about', kind: 'item', label: 'About videoh', action: 'help.about' },
    ],
  },
]

/**
 * Resolve all menus against a concrete context.
 * Items without an `enabled` predicate are always enabled; checkbox items
 * default to unchecked when no `checked` predicate is given.
 */
export function buildMenus(ctx: MenuContext): BuiltMenu[] {
  return MENU_SPECS.map((menu) => ({
    spec: menu,
    items: menu.items.map((spec) => ({
      spec: spec.action ? { ...spec, shortcut: ctx.shortcuts[spec.action] } : spec,
      enabled: spec.enabled ? spec.enabled(ctx) : true,
      checked: spec.checked ? spec.checked(ctx) : false,
    })),
  }))
}

/** All action ids referenced by the menu (used by tests and the action map). */
export function collectMenuActions(): MenuActionId[] {
  const actions: MenuActionId[] = []
  for (const menu of MENU_SPECS) {
    for (const item of menu.items) {
      if (item.action) actions.push(item.action)
    }
  }
  return actions
}
