import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Static wiring locks for the layering features (user request: drag text in
 * the preview monitor, discoverable V2+ track adding, per-clip opacity like
 * Premiere/Photoshop). jsdom cannot do real layout or pointer capture, so —
 * like timeline-layers.test.ts / media-pool.test.ts — these lock the source
 * wiring that browser E2E verified.
 */

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('preview drag-to-position (text)', () => {
  const panel = read('src/components/editor/PreviewPanel.tsx')

  it('uses the transient gesture protocol (one undo step per drag)', () => {
    expect(panel).toMatch(/beginTransient\(e\.pointerId\)/)
    expect(panel).toMatch(/applyTransient\(\{[^}]*type: 'setTextStyle'/)
    expect(panel).toMatch(/commitTransient\(\)/)
    expect(panel).toMatch(/cancelTransient\(\)/)
  })

  it('wires pointer down/move/up/cancel on the preview canvas', () => {
    expect(panel).toMatch(/onPointerDown=\{onCanvasPointerDown\}/)
    expect(panel).toMatch(/onPointerMove=\{onCanvasPointerMove\}/)
    expect(panel).toMatch(/onPointerUp=\{onCanvasPointerUp\}/)
    expect(panel).toMatch(/onPointerCancel=\{\(e\) => endTextDrag\(false, e\)\}/)
    // The release path rechecks the captured clip before committing. Bound the
    // slice to the handler: the later window listener also calls the predicate,
    // so an open-ended regex would pass even if the canvas check were removed.
    const releaseStart = panel.indexOf('const onCanvasPointerUp =')
    const releaseEnd = panel.indexOf('useEffect(', releaseStart)
    expect(releaseStart).toBeGreaterThan(-1)
    expect(releaseEnd).toBeGreaterThan(releaseStart)
    expect(panel.slice(releaseStart, releaseEnd)).toContain('textDragStillValid(origin)')
  })

  it('grab cursor only when a text clip is live at the playhead', () => {
    expect(panel).toMatch(/cursor-grab/)
    expect(panel).toMatch(/cursor-grabbing/)
    expect(panel).toMatch(
      /playhead >= textClip\.start && playhead < textClip\.start \+ textClip\.duration/,
    )
  })

  it('renders a dashed drag outline from measureTextBox', () => {
    expect(panel).toMatch(/measureTextBox/)
    expect(panel).toMatch(/text-drag-outline/)
  })
})

describe('inspector opacity slider', () => {
  const panel = read('src/components/editor/InspectorPanel.tsx')

  it('offers opacity for visual clips only, transient + committed', () => {
    expect(panel).toMatch(/aria-label="Clip opacity percent"/)
    // gated to video/image/text — audio clips have gain, not opacity
    expect(panel).toMatch(/asset\.kind !== 'audio'/)
    expect(panel).toMatch(/applyTransient\(\{[^}]*type: 'setClipOpacity'/)
    expect(panel).toMatch(/type: 'setClipOpacity'/)
  })
})

describe('timeline transition badge glyph', () => {
  const view = read('src/components/editor/timeline/ClipView.tsx')

  it('branches the badge glyph on the transition type, duration text unchanged', () => {
    expect(view).toMatch(/prevTransition\.type === 'dipToBlack'/)
    expect(view).toMatch(/◼/)
    expect(view).toMatch(/◧/)
    expect(view).toMatch(/⇄/)
    expect(view).toMatch(/⇥/)
    expect(view).toMatch(/⤬/)
    expect(view).toMatch(/prevTransition\.duration\.toFixed\(1\)/)
  })
})

describe('inspector transition picker wiring', () => {
  // The menu itself cannot be driven in jsdom (Radix portals never mount
  // there), so the dispatch wiring is locked here while presence and
  // gating are locked by the InspectorPanel render tests.
  const panel = read('src/components/editor/InspectorPanel.tsx')

  it('dispatches addTransition with the chosen type and current duration', () => {
    expect(panel).toMatch(/aria-label="Transition type"/)
    expect(panel).toMatch(/transitionType: v as Transition\['type'\]/)
    expect(panel).toMatch(/<SelectItem value="crossfade">Cross dissolve<\/SelectItem>/)
    expect(panel).toMatch(/<SelectItem value="dipToBlack">Dip to black<\/SelectItem>/)
    expect(panel).toMatch(/<SelectItem value="wipe">Wipe<\/SelectItem>/)
    expect(panel).toMatch(/<SelectItem value="slide">Slide<\/SelectItem>/)
    expect(panel).toMatch(/<SelectItem value="push">Push<\/SelectItem>/)
    expect(panel).toMatch(/aria-label="Transition direction"/)
    expect(panel).toMatch(/aria-label="Wipe edge"/)
    expect(panel).toMatch(/aria-label="Wipe feather width"/)
  })
})

describe('add track affordance (discoverable V2/V3)', () => {
  const panel = read('src/components/editor/timeline/TimelinePanel.tsx')

  it('timeline corner cell exposes Add track with all three kinds', () => {
    expect(panel).toMatch(/aria-label="Add track"/)
    expect(panel).toMatch(/addTrack\('video'\)/)
    expect(panel).toMatch(/addTrack\('audio'\)/)
    expect(panel).toMatch(/addTrack\('text'\)/)
  })
})

describe('drop-between-tracks (media → new layer at an exact z-position)', () => {
  const panel = read('src/components/editor/timeline/TimelinePanel.tsx')
  const bin = read('src/components/editor/MediaBin.tsx')
  const commands = read('src/lib/editor/commands.ts')
  const geometry = read('src/lib/editor/timeline-drop.ts')

  it('timeline drop handlers are media-drag guarded (clip gestures / file drags untouched)', () => {
    // pointer-driven clip move/trim has no dataTransfer payload, and OS file
    // drags must keep flowing to the media bin — the guard is what keeps the
    // content-level drop zones from hijacking them.
    expect(panel).toMatch(/types\.includes\('application\/x-media-id'\)/)
  })

  it('renders the insertion line + "+ V2" preview pill', () => {
    expect(panel).toMatch(/data-testid="track-insert-line"/)
    expect(panel).toMatch(/data-testid="track-insert-label"/)
    expect(panel).toMatch(/previewTrackName/)
  })

  it('drop path wires commandsToAddMediaInNewTrack at the boundary index', () => {
    expect(panel).toMatch(/commandsToAddMediaInNewTrack\(/)
    expect(panel).toMatch(/computeTrackDropTarget\(/)
    expect(panel).toMatch(/mediaKindFromDragEvent\(/)
  })

  it('media bin drags carry the kind as a dedicated TYPE (dragover cannot read values)', () => {
    expect(bin).toMatch(/application\/x-media-kind-\$\{asset\.kind\}/)
    expect(geometry).toMatch(/MEDIA_KIND_DRAG_TYPE_PREFIX = 'application\/x-media-kind-'/)
  })

  it('addTrack supports explicit atIndex placement and skips the convention sort', () => {
    expect(commands).toMatch(/atIndex\??: number/)
    expect(commands).toMatch(/command\.atIndex !== undefined/)
    // explicit placement splices verbatim; only the default path re-sorts
    expect(commands).toMatch(/splice\(index, 0, track\)/)
    expect(commands).toMatch(/reorderTracksConvention\(tracks\)/)
  })
})

describe('text-box mirrors the compositor', () => {
  it('uses the same 1.2 line height and font-string contract', () => {
    const compositor = read('src/lib/editor/playback/compositor.ts')
    const textBox = read('src/lib/editor/playback/text-box.ts')
    expect(compositor).toMatch(/fontSize \* 1\.2/)
    expect(textBox).toMatch(/fontSize \* 1\.2/)
    // identical font template so measureText matches what is actually drawn
    const fontPattern = /style\.italic \? 'italic ' : ''/
    expect(compositor).toMatch(fontPattern)
    expect(textBox).toMatch(fontPattern)
  })
})

describe('A/V linked clips (Premiere-style split + unlink)', () => {
  const clipView = read('src/components/editor/timeline/ClipView.tsx')
  const keyboard = read('src/hooks/editor/useEditorKeyboard.ts')
  const placement = read('src/lib/editor/placement.ts')
  const core = read('src/lib/editor/playback/core.ts')
  const commands = read('src/lib/editor/commands.ts')

  it('drop path splits video-with-audio into a linked pair (audioOnly twin)', () => {
    expect(placement).toMatch(/assetHasAudio\(asset\)/)
    expect(placement).toMatch(/audioOnly: true/)
    expect(placement).toMatch(/uid\('link'\)/)
  })

  it('the audio twin may live on audio tracks (clipFitsTrack rule)', () => {
    const factories = read('src/lib/editor/factories.ts')
    expect(factories).toMatch(/asset\.kind === 'video' && !!clip\.audioOnly/)
  })

  it('the playback engine shadows the video part while its twin exists', () => {
    expect(core).toMatch(/hasLinkedAudioTwin\(doc, clip\)/)
    // The link helpers (shadow rule + the derived rate-change-silence
    // predicate) come from links.ts, so both render paths share one definition.
    expect(core).toMatch(/import \{ hasLinkedAudioTwin, linkGroupChangesRate \} from '\.\.\/links'/)
    expect(core).toMatch(/linkGroupChangesRate\(doc, clip\)/)
  })

  it('splitClip re-links right halves (fresh group), keeping A/V pairing', () => {
    expect(commands).toMatch(/rightLinkId\??: string/)
    expect(commands).toMatch(/command\.rightLinkId \?\? uid\('link'\)/)
  })

  it('clip moves drag the whole selection along (same time delta, per-lane track offset)', () => {
    // The partner math itself is pure and lives in clip-gesture.ts (decideMove);
    // the component keeps the capture and dispatch wiring.
    expect(clipView).toMatch(
      /partners: \{ id: string; trackIndex: number; kind: string; origStart: number \}\[\]/,
    )
    expect(clipView).toMatch(/decideMove\(/)
    expect(clipView).toMatch(/resolveSelectionGroups\(fresh\.doc, selIds\)/)
  })

  it('right-click opens the Premiere-style clip context menu', () => {
    expect(clipView).toMatch(/<ContextMenu/)
    expect(clipView).toMatch(/<ContextMenuTrigger asChild>/)
    expect(clipView).toMatch(/data-testid="clip-link-badge"/)
    expect(clipView).toMatch(/data-testid="menu-unlink"/)
    expect(clipView).toMatch(/data-testid="menu-cut"/)
    expect(clipView).toMatch(/data-testid="menu-copy"/)
    expect(clipView).toMatch(/data-testid="menu-paste"/)
    expect(clipView).toMatch(/data-testid="menu-split"/)
    expect(clipView).toMatch(/data-testid="menu-generate-captions"/)
    expect(clipView).toMatch(/Generate Captions for Sequence\.\.\./)
    expect(clipView).toMatch(/data-testid="menu-delete"/)
    // Task 20 additions: manual Link + Ripple Delete + the resolved split hint.
    expect(clipView).toMatch(/data-testid="menu-link"/)
    expect(clipView).toMatch(/data-testid="menu-ripple-delete"/)
    expect(clipView).toMatch(/Split at Playhead[\s\S]{0,240}shortcut\('clip\.split'\)/)
    // Right-click selects the clip before any menu action runs — but NEVER
    // collapses an existing multi-selection.
    expect(clipView).toMatch(
      /if \(!clipIsSelected\(live\.doc, live\.selections, clip\)\) live\.select\(clip\.id\)/,
    )
  })

  it('shift/ctrl click multi-selects whole link groups; dragging a selected clip keeps the selection', () => {
    expect(clipView).toMatch(/if \(e\.shiftKey\) live\.addSelection\(clip\.id\)/)
    expect(clipView).toMatch(
      /else if \(e\.ctrlKey \|\| e\.metaKey\) live\.toggleSelection\(clip\.id\)/,
    )
    // Plain pointerdown only selects when the clip is NOT already selected —
    // dragging a multi-selection must never collapse it.
    expect(clipView).toMatch(
      /else if \(!clipIsSelected\(live\.doc, live\.selections, clip\)\) live\.select\(clip\.id\)/,
    )
    // Right-click never touches the selection (the context menu decides).
    expect(clipView).toMatch(/if \(e\.button !== 0\) \{/)
  })

  it('razor tool (C) cuts the clip at the pointer instead of moving it', () => {
    expect(clipView).toMatch(/if \(activeTool === 'razor' && mode === 'move'\)/)
    expect(clipView).toMatch(/commandsToSplitClipsAt\(store\.doc, \[clip\.id\], at\)/)
    expect(clipView).toMatch(/cursor-crosshair/)
    // Timeline lanes show the blade cursor while the razor is active.
    expect(read('src/components/editor/timeline/TimelinePanel.tsx')).toMatch(
      /activeTool === 'razor' && 'cursor-crosshair'/,
    )
  })

  it('keyboard wires the full Premiere shortcut map globally', () => {
    const executor = read('src/lib/editor/action-executor.ts')
    // Clipboard (multi-selection aware): the keyboard delegates to the shared
    // executor, which carries the targeting fields.
    expect(keyboard).toMatch(/executeAction/)
    for (const action of [
      'clip.cut',
      'clip.copy',
      'clip.paste',
      'clip.split',
      'view.toggleSnap',
      'keyboard.delete',
      'clip.rippleDelete',
      'keyboard.linkToggle',
      'edit.selectAll',
      'edit.deselectAll',
    ]) {
      expect(keyboard).toContain(`'${action}'`)
    }
    expect(executor).toMatch(
      /commandsToPasteClips\(\s*state\.doc,\s*state\.playhead,\s*state\.untargetedTracks,\s*state\.activeSequencePath/,
    )
    // Tools: V selection / C razor / B ripple / Y slip / Escape back.
    expect(keyboard).toMatch(/switchTool\('razor'\)/)
    expect(keyboard).toMatch(/switchTool\('ripple'\)/)
    expect(keyboard).toMatch(/switchTool\('slip'\)/)
    expect(keyboard).toMatch(/store\.setActiveTool\('select'\)/)
    // Add Edit (Ctrl+K): split selection, or ALL tracks with no selection.
    expect(executor).toMatch(/commandsToSplitClipsAt\(state\.doc, ids, state\.playhead\)/)
    expect(executor).toMatch(
      /commandsToSplitAllAt\(\s*state\.doc,\s*state\.playhead,\s*state\.activeSequencePath/,
    )
    // Delete / Shift+Delete ripple / Ctrl+L smart link-unlink toggle.
    expect(executor).toMatch(/commandsToDeleteClips\(state\.doc, ids\)/)
    expect(executor).toMatch(
      /commandsToRippleDeleteClips\(\s*state\.doc,\s*ids,\s*state\.activeSequencePath/,
    )
    expect(executor).toMatch(/commandsToUnlinkClips\(state\.doc, ids\)/)
    expect(executor).toMatch(/commandsToLinkClips\(state\.doc, ids\)/)
    // Shuttle + edit points + frame steps + zoom-to-fit.
    expect(keyboard).toMatch(/playbackRef\.current\?\.play\(\)/)
    expect(keyboard).toMatch(/playbackRef\.current\?\.pause\(\)/)
    expect(keyboard).toMatch(
      /nearestEditPoint\(\s*doc,\s*playhead,\s*'prev',\s*store\.activeSequencePath/,
    )
    expect(keyboard).toMatch(
      /nearestEditPoint\(\s*doc,\s*playhead,\s*'next',\s*store\.activeSequencePath/,
    )
    expect(keyboard).toMatch(/FRAME_STEPS/)
    expect(read('src/lib/editor/shortcuts.ts')).toMatch(/'\\\\'/)
    // Mute still routes to the audio twin; G opens the gain dialog by event.
    expect(executor).toMatch(/audibleClipId\(state\.doc, primary\)/)
    expect(keyboard).toMatch(/UI_EVENTS\.AUDIO_GAIN/)
  })

  it('the inspector routes gain/mute to the audio side and hints the link', () => {
    const inspector = read('src/components/editor/InspectorPanel.tsx')
    expect(inspector).toMatch(/linkedAudioTwin\(doc, clip\)/)
    expect(inspector).toMatch(/data-testid="linked-av-hint"/)
  })
})

describe('track operations are reachable from the timeline UI', () => {
  const panel = read('src/components/editor/timeline/TimelinePanel.tsx')

  it('the track-header menu dispatches rename + delete (both had NO ui before)', () => {
    expect(panel).toMatch(/type: 'renameTrack', trackId: track\.id/)
    expect(panel).toMatch(/type: 'removeTrack', trackId: track\.id/)
    expect(panel).toMatch(/data-testid="track-context-menu"/)
    expect(panel).toMatch(/data-testid="track-menu-delete"/)
    // Targeting: a controlled checkbox item plus select-by-lane.
    expect(panel).toMatch(/data-testid="track-menu-target"/)
    expect(panel).toMatch(/checked=\{!untargeted\}/)
    expect(panel).toMatch(/onCheckedChange=\{\(next\) => setTargeted\(next\)\}/)
    expect(panel).toMatch(/data-testid="track-menu-select"/)
    expect(panel).toMatch(/selectTrackClips\(track\.id\)/)
    expect(panel).toMatch(/data-targeted=\{untargeted \? 'false' : 'true'\}/)
  })

  it('delete is offered but disabled for the last remaining lane', () => {
    expect(panel).toMatch(/canDelete=\{tracks\.length > 1\}/)
    expect(panel).toMatch(/disabled=\{!canDelete\}/)
  })

  it('menu rename takes focus instead of Radix handing it back to the header', () => {
    // Radix restores focus when the menu closes, and the rename field mounts a
    // moment later — so every keystroke was swallowed until the user re-clicked
    // the field. The close-focus is suppressed for that one item, and the field
    // takes focus a frame later, once Radix has settled.
    expect(panel).toMatch(/onCloseAutoFocus/)
    expect(panel).toMatch(/event\.preventDefault\(\)/)
    expect(panel).toMatch(/requestAnimationFrame\(\(\) => renameInputRef\.current\?\.focus\(\)\)/)
  })

  it('a clip dragged over an incompatible lane reads as blocked, and says why', () => {
    const clip = read('src/components/editor/timeline/ClipView.tsx')
    expect(clip).toMatch(/setAttribute\('data-drop-blocked', 'true'\)/)
    expect(clip).toMatch(/removeAttribute\('data-drop-blocked'\)/)
    expect(clip).toMatch(/Not a valid drop target/)
  })

  it('a refused drop rolls the whole drag back, not just the lane change', () => {
    // The drag keeps applying the LEGAL half of the gesture (the time shift, on
    // the original lane) while the pointer sits over the blocked lane, so
    // committing would move the clip to a new time while the toast says the drop
    // was invalid. Cancel restores the base doc instead.
    const clip = read('src/components/editor/timeline/ClipView.tsx')
    expect(clip).toMatch(/if \(cancelled \|\| g\.blockedLane\) \{\s*store\.cancelTransient\(\)/)
    expect(clip).toMatch(/else if \(g\.insert\)/)
    expect(clip).toMatch(/else \{\s*store\.commitTransient\(\)/)
  })

  it('finishes the insert gesture even when the committed batch is refused', () => {
    // `store.apply` returns false for a lock refusal and records `lockNotice`.
    // Returning there skipped `gesture.current = null` and the HUD cleanup, so
    // the drag stayed half-open after the refusal.
    const clip = read('src/components/editor/timeline/ClipView.tsx')
    const cleanup = clip.indexOf('gesture.current = null')
    const apply = clip.lastIndexOf('store.apply(commands)', cleanup)
    expect(apply).toBeGreaterThan(-1)
    expect(cleanup).toBeGreaterThan(apply)
    expect(clip.slice(apply, cleanup)).not.toContain('return')
  })

  it('refuses a second drag while another gesture owns the transient base', () => {
    // `gesture` is a per-instance ref: a drag on a different clip (another
    // ClipView) is invisible to the local check, but the store holds ONE
    // transient base and beginTransient would overwrite it. The store's flag is
    // the shared truth, and the refusal still leaves the click selecting.
    const clip = read('src/components/editor/timeline/ClipView.tsx')
    expect(clip).toMatch(
      /import \{\s*currentTransientToken,\s*isTransientActive,\s*ownsTransient,\s*useEditorStore,\s*\} from '@\/lib\/editor\/store'/,
    )
    expect(clip).toMatch(/const transientOwnedElsewhere = isTransientActive\(\)/)
    expect(clip).toMatch(/if \(transientOwnedElsewhere\) return/)
    // The release and pointerdown paths gate on the same token, so a stale
    // endGesture cannot finalize a replacement.
    expect(clip).toMatch(/if \(ownsTransient\(g\.token\)\) \{/)
  })

  it('adding a track scrolls by the new row, so the lanes you were on stay put', () => {
    expect(panel).toMatch(/data-track-row=\{track\.id\}/)
    expect(panel).toMatch(/scrollEl\.scrollTop \+= rowEl\.getBoundingClientRect\(\)\.height/)
  })
})

describe('a clip drag survives crossing lanes (and can reach lanes off screen)', () => {
  const clip = read('src/components/editor/timeline/ClipView.tsx')

  it('drives the gesture from window listeners instead of clip-element handlers', () => {
    // A clip that changes lane is rendered inside THAT lane's clip list, so React
    // unmounts the component and mounts a new one: element handlers (and their
    // pointer capture) die with it. Binding the gesture to the element is what
    // made a drag stop at the first lane it crossed, leaving one-lane moves as
    // the only thing that ever worked.
    // The end handler is capture-phase so it beats EditorShell's dangling-gesture
    // safety net, which is registered on window earlier (at mount) and would
    // otherwise commit before a refused drop could cancel itself.
    expect(clip).toMatch(/window\.addEventListener\('pointerup', onUp, true\)/)
    expect(clip).toMatch(/window\.removeEventListener\('pointerup', g\.onUp, true\)/)
    expect(clip).toMatch(/window\.addEventListener\('pointermove', onMove\)/)
    expect(clip).toMatch(/window\.removeEventListener\('pointermove', g\.onMove\)/)
    expect(clip).not.toMatch(/onPointerMove=\{onPointerMove\}/)
    expect(clip).not.toMatch(/setPointerCapture/)
  })

  it('does not tear a live drag down when the component unmounts mid-gesture', () => {
    expect(clip).toMatch(/if \(gesture\.current\) return/)
  })

  it('re-reads the lane boxes on every move (auto-scroll moves the rows under the pointer)', () => {
    expect(clip).toMatch(/g\.lanes = readLanes\(\)/)
  })

  it('queues the next auto-scroll frame BEFORE replaying the move', () => {
    // The replay calls syncAutoScroll; with a null ref that queues a second loop
    // on top of this one, and the scroll compounds into a runaway every frame.
    expect(clip).toMatch(
      /autoScrollRaf\.current = requestAnimationFrame\(autoScrollTick\)[\s\S]{0,400}?moveTo\(g\.lastX, g\.lastY\)/,
    )
  })

  it('keeps the auto-scroll band pure and frame-budgeted', () => {
    const geometry = read('src/lib/editor/timeline-scroll.ts')
    expect(geometry).toMatch(/export function autoScrollStep/)
    expect(geometry).toMatch(/AUTOSCROLL_EDGE_PX = 24/)
    expect(geometry).toMatch(/AUTOSCROLL_MAX_STEP_PX = 14/)
  })
})

/**
 * Targeting is optional BY DEFAULT (an omitted list means all-targeted), so a
 * dropped argument reverts that one entry point to legacy placement while every
 * unit test stays green — they call the helpers with an explicit list. Each
 * lane-less call site therefore gets its own source lock.
 */
describe('targeting is threaded through every lane-less placement entry point', () => {
  const keyboard = read('src/hooks/editor/useEditorKeyboard.ts')
  const menuBar = read('src/components/editor/MenuBar.tsx')
  const clipView = read('src/components/editor/timeline/ClipView.tsx')
  const bin = read('src/components/editor/MediaBin.tsx')
  const panel = read('src/components/editor/timeline/TimelinePanel.tsx')
  const toolbar = read('src/components/editor/Toolbar.tsx')
  const executor = read('src/lib/editor/action-executor.ts')

  it('paste carries the list from the keyboard, the Edit menu and the clip menu', () => {
    expect(keyboard).toContain("'clip.paste'")
    expect(menuBar).toMatch(/executeAction/)
    expect(executor).toMatch(
      /commandsToPasteClips\(\s*state\.doc,\s*state\.playhead,\s*state\.untargetedTracks,\s*state\.activeSequencePath/,
    )
    // The clip context menu still calls the batch directly and must carry it too.
    expect(clipView).toMatch(
      /commandsToPasteClips\(\s*store\.doc,\s*store\.playhead,\s*store\.untargetedTracks,\s*store\.activeSequencePath/,
    )
  })

  it('add text carries the list from the keyboard, the Graphics menu and the toolbar', () => {
    expect(keyboard).toContain("'graphics.newText'")
    expect(menuBar).toMatch(/executeAction/)
    expect(executor).toMatch(
      /commandsToAddText\(\s*state\.doc,\s*state\.playhead,\s*state\.untargetedTracks,\s*state\.activeSequencePath/,
    )
    expect(toolbar).toMatch(
      /commandsToAddText\(\s*doc,\s*playhead,\s*untargetedTracks,\s*activeSequencePath/,
    )
  })

  it('media placement carries the list from quick-add and both drop paths', () => {
    // MediaBin passes `undefined` for trackId: quick-add has no pointed lane.
    expect(bin).toMatch(
      /commandsToAddMedia\(\s*store\.doc,\s*asset,\s*activeSequenceDuration\(store\.doc, store\.activeSequencePath\),\s*undefined,\s*store\.untargetedTracks,\s*store\.activeSequencePath/,
    )
    expect(panel).toMatch(
      /commandsToAddMedia\(\s*store\.doc,\s*asset,\s*t,\s*track\.id,\s*store\.untargetedTracks,\s*store\.activeSequencePath/,
    )
    expect(panel).toMatch(
      /commandsToAddMediaInNewTrack\(\s*store\.doc,\s*asset,\s*t,\s*target\.index,\s*store\.untargetedTracks,\s*store\.activeSequencePath/,
    )
  })
})

/**
 * Placement modes (0.7.2): the sticky three-way toolbar control and the lane
 * -drop routing are locked at the source because jsdom cannot perform a real
 * HTML5 drag; `timeline-panel-ui.test.tsx` drives the routing through a
 * DataTransfer-shaped stub, and these locks pin the wiring around it.
 */
describe('placement mode control and drop routing (0.7.2)', () => {
  const toolbar = read('src/components/editor/Toolbar.tsx')
  const panel = read('src/components/editor/timeline/TimelinePanel.tsx')

  it('the toolbar renders one pressed button per mode with stable testids', () => {
    expect(toolbar).toMatch(/data-testid=\{`placement-mode-\$\{mode\}`\}/)
    expect(toolbar).toMatch(/aria-pressed=\{dropMode === mode\}/)
    expect(toolbar).toMatch(/onClick=\{\(\) => setDropMode\(mode\)\}/)
    // The three modes, in display order, with their one-shot key hints.
    expect(toolbar).toMatch(/mode: 'place', label: 'Place'/)
    expect(toolbar).toMatch(/mode: 'insert', label: 'Insert', hint: ','/)
    expect(toolbar).toContain("{ mode: 'overwrite', label: 'Overwrite', hint: '.' }")
    // Session-only: the control drives the store setter (no command, no Doc).
    const store = read('src/lib/editor/store.ts')
    expect(store).toMatch(/setDropMode: \(dropMode\) => set\(\{ dropMode \}\)/)
    expect(toolbar).not.toMatch(/type: 'setDropMode'/)
  })

  it('the lane drop routes through the planner ONLY outside place mode', () => {
    expect(panel).toMatch(/if \(incompatible && store\.dropMode !== 'place'\)/)
    expect(panel).toMatch(/if \(store\.dropMode !== 'place'\)/)
    expect(panel).toMatch(/commandsToPlaceMedia\(/)
    expect(panel).toMatch(/placementRefusalMessage\(outcome\.refusal \?\? 'span'\)/)
    // The create-track path (edge strip) never honors the mode.
    expect(panel).toMatch(
      /commandsToAddMediaInNewTrack\(\s*store\.doc,\s*asset,\s*t,\s*target\.index,\s*store\.untargetedTracks,\s*store\.activeSequencePath/,
    )
    // Place mode reaches commandsToAddMedia directly, so the lane drop checks
    // the time itself and uses the shared time refusal message.
    expect(panel).toMatch(/if \(!Number\.isFinite\(t\)\)/)
    expect(panel).toMatch(/placementRefusalMessage\('time'\)/)
  })
})

describe('compound clips (0.8.1) static locks', () => {
  it('the timeline renders the active sequence tracks and a breadcrumb', () => {
    const panel = read('src/components/editor/timeline/TimelinePanel.tsx')
    expect(panel).toMatch(/activeTracks\(doc, activeSequencePath\)/)
    expect(panel).toMatch(/data-testid="sequence-breadcrumb"/)
  })

  it('a compound clip opens on double-click and wears a badge', () => {
    const clipView = read('src/components/editor/timeline/ClipView.tsx')
    expect(clipView).toMatch(/openSequence\(clip\.sequenceId\)/)
    expect(clipView).toMatch(/data-testid="clip-compound-badge"/)
  })

  it('ColorFilterDefs includes clips in nested sequences', () => {
    const defs = read('src/components/editor/ColorFilterDefs.tsx')
    expect(defs).toMatch(/doc\.project\.sequences/)
  })

  it('the speed and reverse controls are hidden for a compound clip', () => {
    const controls = read('src/components/editor/effect-controls/EffectControlsPanel.tsx')
    expect(controls).toMatch(/!isText && !clip\.sequenceId && !clip\.shape && !isAdjustment/)
  })

  it('add-track dispatches carry the active sequence field', () => {
    const executor = read('src/lib/editor/action-executor.ts')
    expect(executor).toMatch(/sequenceField\(state\)/)
    expect(executor).toMatch(/sequenceId\?: string/)
    expect(read('src/components/editor/Toolbar.tsx')).toContain("'sequence.addVideoTrack'")
    expect(read('src/components/editor/timeline/TimelinePanel.tsx')).toMatch(
      /type: 'addTrack',[\s\S]{0,120}sequenceId/,
    )
  })

  it('the keyboard paste reports a rejected paste instead of swallowing it', () => {
    const keyboard = read('src/hooks/editor/useEditorKeyboard.ts')
    expect(keyboard).toContain("run('clip.paste')")
    expect(keyboard).toMatch(/catch \(error\)/)
    expect(keyboard).toMatch(/title: 'Action failed'/)
  })

  it('the clip context menu passes the active path to ripple delete', () => {
    const clipView = read('src/components/editor/timeline/ClipView.tsx')
    expect(clipView).toMatch(
      /commandsToRippleDeleteClips\(\s*store\.doc,\s*menuSelectionIds\(\),\s*store\.activeSequencePath/,
    )
  })

  it('the preview redraws when the active sequence path changes, not on mount', () => {
    const panel = read('src/components/editor/PreviewPanel.tsx')
    expect(panel).toMatch(/const activePathKey = activeSequencePath\.join\('\/'\)/)
    // The ref starts at the current key so the initial render leaves the
    // playhead untouched; only a later change seeks.
    expect(panel).toMatch(/const prevPathKeyRef = useRef\(activePathKey\)/)
    expect(panel).toMatch(/if \(prevPathKeyRef\.current === activePathKey\) return/)
    expect(panel).toMatch(/playbackRef\.current\?\.seek\(useEditorStore\.getState\(\)\.playhead\)/)
  })
})

describe('effects UI wiring (0.8.6)', () => {
  const applied = read('src/components/editor/effect-controls/AppliedEffectsSection.tsx')
  const inspector = read('src/components/editor/InspectorPanel.tsx')
  const preview = read('src/components/editor/PreviewPanel.tsx')
  const timeline = read('src/components/editor/timeline/TimelinePanel.tsx')

  it('remounts the preset section per clip and install, and guards a submitted rename', () => {
    const controls = read('src/components/editor/effect-controls/EffectControlsPanel.tsx')
    expect(
      controls.match(
        /<AppliedEffectsSection key=\{`\$\{projectEpoch\}:\$\{clip\.id\}`\} clip=\{clip\} \/>/g,
      ),
    ).toHaveLength(2)
    expect(applied).toMatch(
      /current === preset\.id[\s\S]*renameSession\.current === session[\s\S]*renameDraft\.current === submitted/,
    )
  })

  it('the picker offers the four stack effects with the matte track submenu', () => {
    expect(applied).toMatch(/aria-label="Add effect"/)
    expect(applied).toMatch(/onSelect=\{\(\) => add\('crop'\)\}/)
    expect(applied).toMatch(/onSelect=\{\(\) => add\('chromaKey'\)\}/)
    expect(applied).toMatch(/onSelect=\{\(\) => add\('motionBlur'\)\}/)
    expect(applied).toMatch(/onSelect=\{\(\) => add\('trackMatte', t\.id\)\}/)
    expect(applied).toMatch(/No track above this clip/)
  })

  it('entry cards dispatch enable, reset and remove with the entry id', () => {
    expect(applied).toMatch(/type: 'setEffectEnabled'/)
    expect(applied).toMatch(/type: 'resetEffect'/)
    expect(applied).toMatch(/type: 'removeEffect'/)
    expect(applied).toMatch(/data-testid=\{`effect-\$\{entry\.id\}`\}/)
  })

  it('keyframable rows carry diamonds scoped to the entry, statics use transient + commit', () => {
    expect(applied).toMatch(/data-testid=\{`fx-kf-\$\{entry\.id\}-\$\{property\}`\}/)
    expect(applied).toMatch(/type: 'setEffectKeyframes'/)
    expect(applied).toMatch(/type: 'setEffectParams'/)
    expect(applied).toMatch(/applyTransient\([\s\S]*?type: 'setEffectParams'/)
  })

  it('the blend dropdown lives under Opacity and clears to absent on Normal', () => {
    expect(inspector).toMatch(/aria-label="Clip blend mode"/)
    expect(inspector).toMatch(/blendMode: v === 'normal' \? null : v/)
    expect(inspector).toMatch(/type: 'setClipBlendMode'/)
  })

  it('the eyedropper samples the monitor pixel into the entry key, then disarms', () => {
    expect(applied).toMatch(
      /setEyedropper\(isArmed \? null : \{ clipId: clip\.id, effectId: entry\.id \}\)/,
    )
    expect(preview).toMatch(/const armed = store\.eyedropper/)
    expect(preview).toMatch(/getImageData\(px, py, 1, 1\)/)
    expect(preview).toMatch(/canvas\.width - 1/)
    expect(preview).toMatch(/canvas\.height - 1/)
    expect(preview).toMatch(/params: \{ key: hex \}/)
    expect(preview).toMatch(/store\.setEyedropper\(null\)/)
    expect(preview).toMatch(/cursor-crosshair/)
    // Escape disarms from the section too, so collapsing or disabling the
    // card (which unmounts the card-level listener) cannot trap the armed
    // state with only a monitor click left to escape it.
    expect(applied.match(/window\.addEventListener\('keydown', onKey\)/g)).toHaveLength(2)
  })

  it('the track eyeball hides video/text lanes only and marks hidden headers', () => {
    expect(timeline).toMatch(/type: 'setTrackVisible'/)
    expect(timeline).toMatch(/track\.kind !== 'audio'/)
    expect(timeline).toMatch(/data-visible=\{hidden \? 'false' : 'true'\}/)
  })

  it('crop slider bounds derive from the clamp source, not literals', () => {
    expect(applied).toMatch(/min=\{EFFECT_KEYFRAME_BOUNDS\[p\]\.min\}/)
    expect(applied).toMatch(/max=\{EFFECT_KEYFRAME_BOUNDS\[p\]\.max\}/)
  })

  it('every commit routes through tryApply (no bare apply into React)', () => {
    const lines = applied.split('\n')
    let commits = 0
    lines.forEach((line, i) => {
      if (/[^a-zA-Z]apply\(\{/.test(line)) {
        commits++
        const context = lines.slice(Math.max(0, i - 2), i + 1).join('\n')
        expect(context).toMatch(/tryApply/)
      }
    })
    expect(commits).toBeGreaterThan(0)
  })
})

describe('preview input hardening (0.29.6)', () => {
  const panel = read('src/components/editor/PreviewPanel.tsx')

  it('checks the canvas bitmap before sampling the eyedropper', () => {
    expect(panel).toMatch(/canvas\.width > 0\s*&&\s*canvas\.height > 0/)
  })

  it('normalizes every text-anchor denominator once', () => {
    expect(panel).toMatch(/const w = width \|\| 1/)
    expect(panel).toMatch(/const h = height \|\| 1/)
    expect(panel).toMatch(/const sx = scaleX \|\| 1/)
    expect(panel).toMatch(/const sy = scaleY \|\| 1/)
    expect(panel).toMatch(/args\.dx \/ w \/ sx/)
    expect(panel).toMatch(/args\.dy \/ h \/ sy/)
  })
})

describe('adjustment layer static locks (0.36.0)', () => {
  it('the clip has a fixed slate palette, an ADJUSTMENT label, and its own aria name', () => {
    const clipView = read('src/components/editor/timeline/ClipView.tsx')
    // Assert the palette BRANCH, not just the identifier it reads.
    expect(clipView).toMatch(
      /if \(isAdjustment\) return \{ body: 'border-slate-400\/50 bg-slate-700\/80' \}/,
    )
    // Assert the adjustment arm of the aria name itself.
    expect(clipView).toMatch(/clip\.adjustment === true\s*\?\s*'Adjustment'\s*:/)
    // The visible label stays a separate assertion.
    expect(clipView).toMatch(/<span className="truncate">ADJUSTMENT<\/span>/)
  })

  it('the transform gizmo predicate rejects an adjustment', () => {
    const preview = read('src/components/editor/PreviewPanel.tsx')
    expect(preview).toMatch(/clip\.adjustment === true\) return undefined/)
  })
})
