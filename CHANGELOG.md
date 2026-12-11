# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/).

## [0.37.2] - 2026-12-10

### Changed

- Version History and Recent Projects list from row metadata instead of parsing every retained payload. Open and restore still fully validate the chosen row; a corrupt, future-version, or cross-project row whose metadata is valid is now list-visible and refused with the existing failure toast, so Remove or Delete can recover it. A row whose metadata is invalid is not listed. A legacy snapshot stored under the project ID can be hidden when the active document uses a derived `doc_legacy_…` ID and the payload cannot supply that ID, whether the payload is malformed or from a future version; recover it with Storage → Delete unreadable versions.
- Version History row sizes use the stored byte count when it is a finite non-negative number, with a payload-derived fallback for legacy rows. Open, restore, retention, and cleanup still derive from the payload.
- Restore captures the active project and document identity before reading a snapshot, refuses a row that no longer belongs to the active project, and stops if either identity changes while the read is pending, including a rejected or empty read. A stale Restore cannot install under, or toast into, a replacement project.

### Removed

- Removed the unused `jsonLength` field from the recent-project record and summary.

### Tests and docs

- Covered the four browser-bound stores in the Node coverage gate: autosave history, recent projects, effect presets, and shortcuts. Added an effect-preset suite that drives the real store module against a stubbed IndexedDB, covering list, save, update, delete, corrupt-row skip, storage failure, and budget refusal, plus targeted tests for the other three stores.
- Added future-version open and restore locks, a runtime no-hydration lock for both listings, stale-row and failed-read guards, a newer-request guard for Restore, a stale list-failure guard, a document-id read-mismatch refusal, same-instant ordering and retention-boundary locks, staged-write abort rollback, replacement-put abort rollback, sparse cache rejection, legacy project-id snapshot visibility and restore fallback with listing identity validation, document-scoped dialog busy tokens, stale-refresh rejection, readable-before-unreadable Recent Projects retention, and a Recent Projects open-refusal render test. The suite is 169 files and 5,275 tests.
- Updated README, flows, testing, structure, roadmap, release metadata, and changelog for 0.37.2.

## [0.37.1] - 2026-12-10

### Fixed

- VTT import now scans tags with a linear `indexOf` pass instead of a global regex that backtracked `[^>]*` to the end of the cue at every `<b` start. A hostile 300 KB cue can no longer block the main thread for tens of seconds, and a stray `<` before a real tag no longer consumes that tag's `>`, so `<i>a < b</i>` keeps `a < b` and its italic flag.
- Editor shortcuts are suspended while any Radix dialog is open, so Delete, a tool key, or Ctrl+Z cannot edit the document behind Replace Clip, Storage, Shortcuts, or the dirty-install confirmation.
- Clean Unused Media re-reads the live reference set after the retained Recent Projects scan, closing the window where an edit could reference an already-stored hash before the frozen keep set reached the deletes.
- Recent Projects derives `bytes` from the stored payload and derives cleanup hashes from the parsed document instead of trusting the row's cached size or hash list.
- `listRecentProjects` and `readRecentProject` skip or refuse a row whose payload names a different project. Snapshot reads and the cleanup hash scan validate the same identity against `projectId` and `documentId`, so a row stored under one project cannot shield another project's media or hide from the unreadable-version recovery action.
- The Storage dialog preflights the current project's recent copy. An unreadable copy blocks Clean Unused Media and can be permanently deleted after a revalidating read; a storage failure offers Retry and never arms the delete. The cleaner still re-reads recent-copy hashes at clean time.
- Version History can delete unreadable saved versions for a project, so a corrupt or future-version row from another document no longer blocks Clean Unused Media with no recovery path. The Storage dialog says the deletion is permanent, and an open dialog resets its phase and armed confirmation when the project or document identity changes, so a retired removal cannot leave the new identity stuck on a working phase or publish the previous document's readiness key. Removing unreadable versions restarts the recent-copy preflight, so the dialog cannot stay on a pending check with Clean disabled.
- The replaced-source scan resolves duplicate media ids with the same first entry as `findMedia`, so a hand-edited file cannot release and rebuild a pooled element on every document change.
- Replace Clip resolves the incoming transition from timeline order, not array order, so an out-of-order hostile file cannot skip the transition duration check.
- Manual saves pass the captured `savedAt` to the manual snapshot, so a slow older save cannot sort newer than a later one.
- A replaced audio source clears the old element's in-flight recovery lock, so the replacement source can recover instead of waiting for the stale reload. The stale-mute path clears only a lock that still belongs to the old source, so a recovery already owning the replacement element keeps it.
- Export Still Frame refuses when the project changed during its async render, and rechecks the current still plan before downloading.
- `parsePresetEntries` handles a sparse array with a controlled validation error, and `presetFromClip` refuses more than 32 effects at build time with the same message the store uses.
- A hidden Markers tab no longer rescans markers or clip owners on every transient document change, and keeps its local filters while it is away.
- The history row is labeled Oldest retained state, which stays true after the 100-edit trim.
- The battery PNG decoder bounds inflate output, reports RGB images as opaque, requires a single first-chunk IHDR, rejects Adam7 interlacing, and requires the normal still to be non-uniform so a wrong solid frame cannot pass.
- The replaced-source scan builds one clip and media map per document change instead of calling `findClip` and `findMedia` per pooled clip.

### Tests and docs

- Added regression coverage for the VTT scan bound, modal keyboard ownership, the cleanup re-read after the recent scan, recent payload identity and derived sizes, unreadable-version removal, out-of-order incoming transitions, the saved snapshot timestamp, replaced-source recovery, still-export revalidation, sparse preset entries, the preset entry cap, inactive marker panels, the history label, the Storage identity phase reset, the cleanup identity scan, the VTT stray-`<` case, replacement-source recovery ownership, the Storage removal document identity guard, write-only snapshot hash reads, the recent-copy preflight, retry, targeted delete, and stale-result guards, the snapshot-removal preflight restart, and duplicate-media playback identity. The suite is 168 files and 5,013 tests.
- Updated README, architecture, flows, testing, structure, release notes, roadmap, and changelog for 0.37.1.

## [0.37.0] - 2026-12-08

### Added

- Undo history panel: every committed edit carries a human label, batch labels include the count, transient gestures store their own label, and clicking a row jumps the document atomically. Installing a project resets history.
- Dirty tracking: `dirty` and `docRevision` live in the store. Explicit saves, bundle exports, and manual snapshots clear dirty only for the captured revision; an edit that lands during an async save keeps it set. Every install path asks through one shared `ConfirmDialog`.
- Autosave version history: automatic five-minute checkpoints plus install, save, and manual snapshots, kept per project (20 snapshots, 200 MB), with listing and dedupe scoped by durable document; restore goes through the normal open path. `File > Version History…` lists, restores, deletes, and clears them.
- Recent projects: `File > Recent Projects…` keeps the ten newest saved projects (200 MB) as serialized copies, lists them from metadata without materializing every payload, and reads one stored copy when it opens through the same validated open path.
- Effect presets: save and apply global crop, chroma key, motion blur, and track-matte stacks. Track mattes travel as an original id, relative offset, and name, resolve against the target sequence, and allow a per-matte override. Apply merges by effect type and preserves intentional duplicates.
- Replace Clip: swap an unlinked clip or a complete linked group through the Clip menu or the clip context menu. Effects, keyframes, markers, LUT, opacity, blend, transforms, audio flags, and transitions are preserved; timing clamps or refuses by the documented rules.
- VTT import: `CaptionsPanel` accepts `.srt` and `.vtt`, maps whole-cue bold and italic, strips partial styling, ignores cue settings, and reports malformed, partial-style, and cue-settings counts separately.
- Export Still Frame: `File > Export Still Frame` and a monitor button download an opaque black-backed PNG without changing the document.
- Track audio effects: audio tracks gain a three-band EQ, compressor, and denoise state, persisted in project format v14 and controlled from a collapsible FX row in each Mixer strip. The track bus keeps its input, EQ, panner, and output nodes stable across topology changes.
- Marker list tab: search, colour and scope filters, seek, and edit through the existing `MarkerDialog`. A marker past the sequence end stays visible and editable but cannot be seeked.
- Shortcut remapping: every shortcut is remappable in the Keyboard Shortcuts dialog, with alias sets, one global conflict namespace, capture-time dispatch suspension, per-binding and reset-all actions, and a static mouse reference. Menus, the toolbar, the clip menu, and Inspector hints read the resolved display.
- The battery grows to 90 steps with one step per feature and shard counts 35/17/20/18.

### Changed

- Project format v14 persists track effects. v14 files cannot be opened by 0.36.0 or older; there is no downgrade.
- `replaceDoc` installs without pushing the previous project onto history. Cross-project undo and its font/lock re-sync machinery are removed.
- The Mixer's track pan comment now describes the summed track bus rather than per-clip panning.
- `trackMixKey` remains audibility-only (`gain:pan`); track EQ, compression, and denoise are deliberately excluded from the offline shared-window key.

### Fixed

- Version History lists and deduplicates snapshots by a durable `Project.documentId`, not the session-only `projectEpoch`, so history survives a reload, restores do not hide the other versions, and a same-id replacement stays separate.
- Clean Unused Media treats media referenced by retained snapshots as live, so restoring a snapshot after a clean still finds its media.
- Explicit saves and bundle exports capture the pre-gesture stable document, so a save during a drag cannot be marked clean after that drag is cancelled.
- Replace Clip marks a video source placed on an audio lane as `audioOnly`, and a shorter replacement must preserve the real transition overlap with the next clip.
- A VTT timing line with no end timestamp is counted and skipped instead of throwing and losing the whole file.
- A refused effect-preset save no longer commits its planned evictions.
- Closing the shortcut dialog while capturing stops the hidden capture listener.
- A shortcut override saved in canonical `mod+...` form is accepted by the store instead of being rejected as malformed.
- Space is recognized as a combo even though its key value trims to an empty string.
- The track bus rebuild tolerates a test context without `disconnect` or `createBiquadFilter`, while real contexts keep the full stable-node topology.
- Clean Unused Media reads retained snapshots through a fail-closed hash helper: stored hashes are reused, a legacy payload is parsed, and an unreadable or hostile row blocks cleanup. Clear All still loads usage when the snapshot scan fails, and closing the dialog or a late checkpoint cannot shrink the protected set.
- New Project rechecks the dirty revision and project token after the lock wait, so an edit made while waiting still asks again. Replace Clip refuses a pure-audio source on a video lane and any non-finite replacement duration.
- Playback clears a clip's mute and retry state when its asset URL changes, and when the source changes after the errored element was already released.
- Keyboard Shortcuts names each Change and Reset button with its binding, announces the combo politely, keeps waiting on modifier-only presses, and reports an unusable captured key. Bare Tab and Enter are refused unless the chord carries the primary modifier or Alt.
- Effect presets evict oldest-first, measure the library budget in UTF-8 bytes, and disable a favorite button while its write is pending. A matte confirmation revalidates the chosen track and disables Apply when no eligible track remains.
- Recent Projects and Version History require a confirmation before Clear all, and Replace Clip resets its source choice whenever the controlled dialog closes.
- VTT keeps class-bearing whole-cue emphasis, bounds deeply nested wrappers, and parses a STYLE or REGION block as a cue when its second line is a timing line.
- The battery PNG decoder requires IEND, validates chunk bounds and CRCs, rejects scanline filters outside 0-4, checks every pixel for opacity and black, and rejects RGB tRNS transparency instead of treating it as opaque.
- The Mixer commits the band value carried by a keyboard EQ release before the controlled change runs, so one step records one undo entry and leaves no transient gesture.
- A missing or failed dirty-change confirmation now reports a load, restore, or import error and leaves the current project unchanged. It no longer looks like a user cancel, and a prepared lock or rehydrated URL is released on the failure path.
- New Project bumps the project generation before its first await, so an older in-flight open cannot install while New Project waits for its confirmation or lock.
- Clean Unused Media re-reads live references after the last snapshot scan and rechecks the project identity after every awaited read, so an edit or install during the scan cannot delete a newly referenced hash.
- A legacy file without a durable `documentId` derives a stable identity from its file text, so reopening the unchanged original keeps its session version history.
- Clean Unused Media now protects media referenced by retained Recent Projects copies, and it derives every snapshot reference from the stored payload instead of trusting a cached hash list that could omit a reference.
- A caption import is cancelled with a toast when the project is replaced during the file read.
- Freeze Frame and Export Still Frame ignore offline audio-only carriers on video lanes.
- Replace Clip from a clip context menu targets the clicked clip, reports linked groups with multiple sources, and preselects a source only when every member shares one.
- Version History reports an oversized snapshot instead of silently doing nothing.
- The preset library shows a Retry state after a failed initial read, blocks duplicate saves, and keeps delete and rename results visible when the follow-up refresh fails.
- VTT keeps space-only lines as cue text and detects whole-cue emphasis around inline timestamps.
- New Project checks its captured load generation after every await and in the final install guard.
- Snapshot checkpoints walk the project index instead of loading every payload, verify dedupe against the payload, and derive the stored byte size from the JSON.
- The keyboard hook prevents default in one shared guard, and the shortcut capture row says Esc cancels.
- The battery's VTT, still-frame, Replace Clip, track-FX undo, and New Project confirmation checks now prove both cues, a painted frame, the clicked clip, the intermediate undo state, and either dialog or completion.
- The History panel keeps the newest edit's label on the Current state row instead of rendering a second row that jumps to the same live state.
- A manual version-history snapshot captures the stable pre-gesture document, matching explicit saves and bundle exports.
- Version History's Clear all confirmation is tied to the project and document that showed it, so an install cannot clear another document's history.
- A snapshot holds media activity from capture through its IndexedDB commit, so a concurrent Clean Unused Media cannot scan before the row exists and delete bytes it references.
- Declining a bundle import at the revision confirmation restores the live project's pre-import autosave ownership instead of leaving the tab without its coordination record.
- The Mixer reads the other EQ bands from the live active-sequence track, so a nested-sequence drag does not clear them.
- The marker list's empty state shows the resolved Add Marker shortcut instead of a hardcoded M.
- VTT detects whole-cue italic or bold inside a voice, class, or language span that closes implicitly at the end of the cue.
- Recent Projects derives each stored byte size from its payload and skips the whole-payload `getAll`, so a corrupt metadata size cannot bypass the budget and opening one project does not load all ten.
- Effect presets cap a matte source name to the preset key limit, so a long track name does not make a saved preset unreadable.
- Clear All removes a matching snapshot whose corrupt primary key is numeric, not only string-keyed rows.

## [0.36.0] - 2026-12-07

### Added

- Adjustment layers: a video-lane clip kind that draws no picture and applies its color grade, LUT, opacity, blend mode, crop, and chroma key to the composite of the tracks below its own lane, inside the same sequence. Preview and export share the blend formula and the neutral/stack decisions.
- `sequence.addAdjustmentLayer` adds the layer on a new top video track as one undoable batch. The clip is limited to opacity, grade, LUT, blend, crop, and chroma key; retime, transform, audio, markers, links, transitions, motion blur, and track matte are refused.
- Project format v13 persists adjustment layers. v13 files cannot be opened by 0.35.0 or older; there is no downgrade.
- A shared transition selector (`transitionPairAt`) and static test (`isMutualTransitionNeighbor`) replace the six duplicated transition callers. The audio schedule gains a terminal ramp, a switch set, and a restore set, and `scheduleValueAt` holds the initial gain before the first event.
- The 80-step battery adds an adjustment-layer step that proves a LUT grades the lower composite.

### Changed

- Transition eligibility now uses one mutual static-neighbor rule: a non-active clip between two pictures stops them pairing, equal-start clips never transition, and a source-less or empty-text clip is not picture content. Offline and URL-less media keep their transition.
- Monitor picking and snapping now use the strict `rendersPicture` predicate, so a source-less bare clip or an empty-text clip with a style is not picked or snapped to. Neither draws a picture, so the stricter target is intentional.
- A completed pair's still-active outgoing clip keeps its terminal state under a newer live pair, and completed fallbacks rank by greatest span end.
- Freeze Frame renders on an alpha-capable canvas with the normal black root, then composites the still onto an opaque black PNG canvas.
- The Inspector shows an inactive-stored-transition note with a Remove button whenever the normal duration control is not rendered, including no-next, non-mutual, equal-start, and too-short cases. A stored transition shadowed by an earlier pair shows a muted note while staying editable.
- The `addTransition` cap leaves the outgoing clip's mandatory `MIN_CLIP_DURATION` gap, and the Inspector slider uses the same helper.

### Fixed

- An adjustment trim drag that returns to its original edge restores the opacity and crop curves. Each transient adjustment trim frame is applied atomically from the pre-gesture base, so a refused frame keeps the last valid trim instead of falling back to the base.
- The Inspector shadowed-transition note appears only while the selected pair's span covers the playhead. A stored transition whose span has ended is inactive, not shadowed by another pair.
- `addSequence` no longer counts a track matte pointing outside the incoming sequence as surviving content, while a matte targeting a picture track above the clip still counts. `addClip` canonicalizes adjustment defaults. `addClip` and `addSequence` share hydration's stored-transition sanitizer, so unknown type, direction, and edge values, and a non-finite feather, are canonicalized, an over-max duration is clamped, and a missing or non-finite duration is refused.
- Freeze Frame ignores a source-less bare clip when collecting source requests, so valid footage beneath it still freezes.
- An adjustment placed at the exact timeline-cap position now survives save and reload; the placement helper refuses any start that leaves less than `MIN_CLIP_DURATION` inside the cap.
- A renderer that reads an in-memory doc now treats a non-finite stored transition duration as no transition, so neither `getTransitionSpan` nor the export plan can emit NaN alpha. `clipHasMalformedMaterialKey` also treats own undefined `text`, `style`, and `sequenceId` values as absent, matching serialization's JSON drop.
- A lower adjustment's `copy` can no longer be undone by a stale LUT scratch: `applyLut3d` clears its shared scratch before drawing a potentially transparent source.
- The export always composites through an opaque black delivery matte, including a same-size export, so an adjustment's transparency never reaches the encoder.
- A `getImageData` taint failure discards the adjustment pool so a later clean target can sample again.
- `addSequence` validates effect containers before reading them, installs the cleaned clip so unresolvable track mattes do not survive only in memory, rejects duplicate marker ids inside one clip, and treats a keyframe map with only empty curves as no content. An adjustment's inferred tail extension no longer drops curve points past the new end, and opacity easing metadata is validated before install.
- Compounding a lone adjustment is refused because it has no lower picture to grade. A compound selection must now include a selected picture on a lower lane whose span overlaps each adjustment; an unselected picture or a non-overlapping selection cannot satisfy it. An audio-only media occurrence no longer counts as visual content, and duplicating a sequence preserves a legacy source-less recovery clip.
- `addSequence` separates invalid attached data from an empty recovery clip: `allowEmptyClips` can keep a truly source-less clip but cannot bypass duplicate markers or duplicate effect ids. The surviving-content predicate now ignores an out-of-range opacity that hydration would clamp back to the default, so `opacity: 2` alone is not content.
- Adjustment easeOut validation inspects every tuple slot, rejecting sparse quads. Crop-only adjustments no longer make an empty frame Freeze Frame eligible, while the same adjustment over footage still counts. `rendersPicture` rejects resolved audio assets.
- Preview and export now share one adjustment renderer. It chooses the canvas-only path before reading pixels and copies the target into scratch with `drawImage`; only the per-pixel path reads the full frame. This also removes the duplicated export pixel loop and stack.
- `setSat` orders channels with direct comparisons instead of allocating and sorting an array per pixel for hue and saturation blends.
- An `audioOnly` clip on a video lane is now consistently not picture material: `hasVisualContent`, `rendersPicture`, the preview compositor, the export plan, monitor picking, and Freeze Frame all exclude it. The plan now documents that draw and content decisions agree.
- The shared adjustment renderer keeps the tainted-canvas skip with a one-pixel probe before the canvas-only path, so a tainted target still drops the adjustment and its pool without a full-frame read.
- Preview and export use one `getOrCreateAdjustmentSurfaces` helper with the same document guard, resize, and creation-failure handling, while keeping their pools separate.
- `addTransition` validates B's repositioned end against the timeline cap. A deeper existing overlap can move B right, so the previous implicit cap was not enough.
- `addSequence` now rejects scalar text styles, markers without ids, effect entries without ids, and crop/clip keyframe curves hydration would drop. Duplicate marker and effect ids remain per-scope checks.
- Freeze Frame skips a temperature/tint-only adjustment over an empty frame, matching the crop-only verdict; a LUT or an adjustment over real footage still counts.
- The adjustment battery step registers its generated `.cube` file with the shared temp cleanup instead of leaving it behind.

### Tests and docs

- New `adjustment-layer.test.ts` covers the invariant, hydration preservation, malformed ghosts, placement, blend math, transition selection and suppression, trim/split curve windows, and the surviving-content predicate. The suite now runs 4,692 tests across 156 files; coverage is 98.95/98.52/98.96/99.41 with 124 residual branch arms.
- Render, export, freeze, monitor, Inspector, Effect Controls, menu, and action tests cover the kind and the transition behavior change.
- README, architecture, flows, structure, testing, deployment, design-system, and roadmap are updated for v13 and the 80-step battery.

## [0.35.0] - 2026-12-05

### Added

- Audio-track gain and pan: optional `gain` (0..2, absent at 1) and `pan` (-1..1, absent at 0) on audio lanes, with `setTrackGain` and `setTrackPan`, a lock exemption like mute and solo, and v12 persistence. `addSequence` sanitizes supplied lane mix; `createCompoundClip` copies gain, pan, and mute but not the sequence-wide solo context.
- A fourth Media-panel Mixer tab: full-height audio strips with dB-scaled faders, pan controls, mute/solo, stereo L/R post-fader meters, a fixed master strip, capability-based pan disabling, status notes, and one undo per fader/pan gesture.
- Shared per-track submix buses in preview and export. Clips sum into the lane bus before gain and pan, so panning follows the sum; compound child buses feed their container and owning lane bus. Stereo meter taps, a master analyser, `getMixerLevels` with `ready`/`starting`/`no-web-audio`/`detached` plus pan/meter capabilities, and an element-volume fallback for gain without Web Audio.
- v12 hydration accepts finite clampable track gain/pan on audio lanes and drops non-finite or picture-lane values.

### Changed

- The EditorCommand union grows from 90 to 92 variants. Project format moves to v12; versions 1 to 11 load with neutral track mix, and older builds refuse a v12 file.
- The master volume moves from PreviewPanel local state to session-only store state (`masterVolume`, clamped finite 0..1, survives project replacement). The Program Monitor slider is named "Program monitor volume"; the Mixer master is "Mixer master volume".
- `NamedSlider` forwards `aria-valuetext` to the thumb. Mixer faders announce dB, pan L/C/R, and the master percent; meter bars are `aria-hidden` with labelled dBFS readouts.
- `planSequenceDuplicate` and project bundles preserve track mix; the offline shared-window key carries the canonical ancestor mix.

### Fixed

- The mixer reports `starting` before the first play, distinguishes a failed Web Audio context, keeps pan available only when both preview and offline contexts support panners, and does not claim pan or meters when they are unavailable.
- Nested audio lanes apply their own gain and pan through their own bus, then feed the compound container and the owning lane bus.
- `createCompoundClip` no longer silently drops the source lane's gain, pan, or mute, and neutral gain/pan values are omitted rather than stored.

### Tests and docs

- Added pure track-mix, command, serialization, persistence, bundle, sequence-duplicate, offline-key, export-stage, playback-meter/status, mixer UI, and slider value-text coverage. The suite now runs 155 files and 4,534 tests; `bun run test:coverage` is green at 98.95 statements, 98.55 branches, 98.90 functions, and 99.40 lines with 107 residual branch arms. The battery grows to 79 steps and covers the mixer faders, meters, and undo. The final four-shard pair passed 79/79 on the dev server and 79/79 on the standalone artifact in 219s with `PAIR_EXIT=0`.
- Updated README, architecture, flows, testing, structure, design-system, deployment, roadmap, and release notes for v12, the Mixer tab, 92 commands, and 79 battery steps. `bun run check`, `bun run test:coverage`, and `bun run battery:pair` are the release gates.

## [0.34.0] - 2026-12-05

### Added

- Media organization: flat project folders, pinned favorites, trimmed case-insensitive search, kind, usage, duration, favorites and folder filters, and fixed Date added, Name and Duration sorts.
- The Project tab now renders a compound-sequence browser with path labels, Current and Unused states, Open, Rename, Duplicate, New from selection, and delete-unused. Path labels escape `#` and `/`, disambiguate duplicate sibling names with ordinals, and fall back to a unique id suffix if two families still collide.
- Project format v11 persists `Project.mediaFolders` and `MediaAsset.folderId`/`favorite`. Versions 1 to 10 still load without folders or favorites; hydration trims ids and names, drops malformed or duplicate entries with one warning, caps folders at 100, and clears dangling folder ids.
- Media folder commands validate trimmed names case-insensitively, preserve favorites when a folder is deleted, and keep `addMediaAsset` and `relinkMedia` at the same trust boundary. Sequence rename and removal commands cap names, refuse referenced removals, normalize track groups, and leave `project.sequences` undefined after the last removal.

### Changed

- The EditorCommand union is now 90 variants. `addSequence` and `createCompoundClip` cap names at 80 characters, and `removeSequence` normalizes groups before the store prunes descendants.
- The media toolbar is a one-off cluster: it composes the existing Input, Button, Dialog, and DropdownMenu primitives with compact native selects and `aria-pressed` folder and favorite toggles. The list keeps the panel's `min-h-0 flex-1` scroll chain.
- The battery adds media folder, favorite and filter persistence plus sequence delete, New, rename, duplicate, and Open steps, for 78 steps.

### Fixed

- A sequence removed directly or pruned as a descendant no longer leaves a ghost track group that counts toward the group cap or holds a name.
- Pasting a copied compound clip after its sequence was removed now fails with the documented `Unknown sequence` error instead of writing a dangling container.
- Sequence creation rejects control characters like rename. Hydration strips control characters and trims sequence names while preserving an existing name's length, so a name above 80 characters survives a resave and reload; creation and rename still enforce the 80-character cap. Media folder ids are capped at 128 and reject control characters in both the command and hydration boundaries.
- Sequence rename and delete dialogs derive their row from the live document instead of a snapshot, so a concurrent edit cannot leave a stale path, and the media folder dialog clears a half-typed name when it closes.

### Tests and docs

- The suite now runs 153 files and 4,504 tests. `bun run test:coverage` is green at 98.96 statements, 98.56 branches, 98.88 functions, and 99.4 lines. The residual register remains at 105 branch arms after the line shifts. The battery is 78 steps. The final four-shard pair passed 78/78 on the dev server and 78/78 on the standalone artifact in 215s with `PAIR_EXIT=0` on 2026-12-05. `bun run check` and `bun run test:coverage` are the release gates.
- Hostile tests cover folder id length and control characters, sequence creation controls, hydration trimming/control stripping, existing-name preservation across a resave, live sequence dialogs, and the folder draft reset. The battery aggregate wording now names all 78 steps.
- Updated the README, architecture, flows, testing, structure, deployment, design-system, and roadmap.

## [0.33.0] - 2026-12-04

### Added

- Root sequence In/Out marks: `Project.sequenceIn` and `Project.sequenceOut` persist in project format v10, resolve to the full sequence when absent, and drive an always-visible work-area bar in the lower ruler.
- The Sequence menu gains Mark In, Mark Out, and Clear In and Out. `Shift+I` and `Shift+O` always mark the root sequence; plain `I` and `O` mark the source when one is loaded and the sequence otherwise.
- Export renders only the resolved range for video and audio. The video loop starts at the In mark, the audio mix schedules only sources inside the window with boundary-time automation values, and audio chunk pacing stays relative to the ranged mix.
- Four delivery presets set output width, height, bitrate, and MP4 in one click: 16:9, 9:16, 1:1, and 4:5. Manual field edits return the selector to Custom.
- Monitor safe-zone guides (90 percent action, 80 percent title) toggle as a local view option and never burn into an export.

### Changed

- The export dialog shows Full sequence or the In/Out summary and refuses Start for an empty, inverted, sub-frame, or past-the-end range.
- The timeline work area is an always-visible bar in the lower ruler, spanning the full sequence until a mark is set. The In/Out handles at its ends set the marks, and dragging the bar's center slides the whole range without moving the playhead. The ruler above the bar still scrubs.
- The project format moves to v10. Versions 1 to 9 still load with no range; older builds refuse a v10 file.

### Fixed

- Dragging the rose playhead line over the tracks scrubs instead of moving the clip underneath. The per-lane grab strips cover the full lane; only a lane whose clip-marker tab overlaps the playhead keeps its bottom inset, so that marker stays clickable.
- Inside a compound sequence, the playhead line and grab strips start below the breadcrumb, and the drag clamps to the open sequence's duration instead of the root timeline.
- A razor cut at the playhead receives the press because the grab strips step aside while the razor is active.
- A left-edge playhead grab can reach zero, the first pointer keeps control of the scrub, and a move without the primary button ends the drag instead of seeking on hover.
- Range drags measure against the ruler so timeline scrolling does not shrink the edit. The first pointer keeps control, navigating into a child sequence retires a pending drag, and overlapping one-frame handles keep outward hit targets.
- The exporter skips an audio source offset past the decoded buffer instead of clamping it to the buffer tail, so a relinked shorter file cannot schedule a silent sliver.
- A skipped past-buffer source no longer ends the audio schedule: the remaining clips and tracks still render, with a regression test that the later clip starts.
- The export dialog names the selected range when it has no audible audio and keeps the timeline wording for a full-sequence export.

### Tests and docs

- Added the pure range model, command, builder, serialization, frame-plan, audio-window, preset, dialog, ruler, keyboard, menu, and monitor tests. The suite now runs 148 files and 4,417 tests. `bun run test:coverage` is green at 98.93 statements, 98.56 branches, 98.76 functions, and 99.40 lines. The 76-step battery passes 76/76 on both legs with `PAIR_EXIT=0` in 202s.
- Updated the README, architecture, flows, testing, structure, design-system, and roadmap.

## [0.32.2] - 2026-12-04

### Changed

- The public landing page now names on-device auto captions in the product proof and FAQ. The FAQ covers 12 languages, SRT and VTT download, MP4 burn-in, and the one-time 107 MB model and runtime download. The site description and home sitemap date reflect the feature.
- The version is bumped to 0.32.2 with new release notes and a roadmap row. No editor behavior, project-format, or dependency change.

### Tests and docs

- Updated the exact SEO and FAQ locks and added soft landing-copy assertions. `bun run check` is green at 4,338 tests across 146 files. `bun run test:coverage` is green at 98.92 statements, 98.54 branches, 98.75 functions, and 99.39 lines. The 75-step battery passes 75/75 on both legs with `PAIR_EXIT=0`.
- Updated SEO, testing, roadmap, and feature docs. No project-format change; the project file stays v9.

## [0.32.1] - 2026-12-03

### Changed

- The Captions cue list moves from the bottom row into the left Media panel as a third tab (`Media | Project | Captions`). The timeline spans the full bottom row, the Inspector stays beside the cue list, and the cue list gets the top-row height.
- `Window > Captions` toggles the Captions tab instead of a panel: checked means Media is visible and the tab is active, and clicking it again returns to the Media tab. The new `Window > Captions Workspace` sets Media to 40 percent, hides the Source monitor, and selects the tab in one step. Reset restores the five panels, the Media tab, and the default sizes.
- The Generate Captions dialog now reveals the Media panel on the Captions tab on desktop, so the primary generation entry works even when the library was closed.
- The workspace state adds a persisted `libraryTab`, exposes `showCaptionsTab()`, and drops the bottom captions panel, its 45 percent cap, and its reset group. A legacy payload with `sizes.captions` or `hidden.captions` loads safely and lands on the Media tab.

### Tests and docs

- Five-panel workspace tests, three-tab keyboard navigation, the Window checkbox and workspace round trip, the dialog reveal, the full-width timeline lock, and the legacy-payload sanitize path. The suite now runs 4,338 tests across 146 files; measured coverage is 98.92 statements, 98.54 branches, 98.75 functions, and 99.39 lines. The 75-step battery opens the Captions tab explicitly, checks the full-width timeline, and runs the Captions workspace and Reset round trip; the dev and artifact legs passed 75/75 in 193s with `PAIR_EXIT=0`.
- Updated the README, architecture, flows, design-system, structure, testing, roadmap, and feature docs. No project-format change; the project file stays v9.

## [0.32.0] - 2026-12-02

### Added

- On-device Generate Captions: the Captions panel mixes the main sequence at 16 kHz mono, transcribes it with the pinned `onnx-community/whisper-base_timestamped` model in a module worker on the single-threaded WASM q8 path, and inserts validated, editable cues as one undoable `Captions` track. Audio is never uploaded; about 80 MB of model files download from Hugging Face and about 27 MB of runtime is served from `/ort/`, a 107 MB first run that is cached.
- The dialog separates setup from generation: a plain-language prompt explains the 107 MB one-time download, browser-cache storage, privacy, and what happens without it. The first run loads the model and shows `Captions ready`; later runs skip the download. `Remove speech-to-text` deletes the cache. The clip context menu and the Sequence menu reach the same dialog, which is mounted in the editor shell so it opens even when the Captions panel is closed or absent on the compact layout.
- The language picker requires an explicit curated language. The pinned 4.3.2 runtime defaults an absent language to English, so Auto-detect is not offered rather than silently transcribing non-English audio as English.
- A pure caption pipeline validates hostile model output, resolves open timestamps against the next chunk, splits segment chunks proportionally, merges overlaps, wraps two lines, enforces the 100 ms floor, and coalesces overflow to 2,000 cues without losing text.
- Production CSP allowances for `'wasm-unsafe-eval'` and the Hugging Face model origins, plus an idempotent `scripts/copy-ort-wasm.mjs` wired as `predev` and `prebuild` so only the single-threaded asyncify runtime ships from `/ort/`.
- Privacy disclosure for the one-time speech-to-text download, its browser cache, the Remove control, and the Hugging Face request data; audio stays local.

### Fixed

- Hardened caption generation at the trust boundaries: a distributed segment word with no positive span is dropped, and `renderAudioMix` now rejects every non-finite duration instead of treating `-Infinity` as an empty mix. The model-size test also enforces a 120 MB ceiling on top of the exact pin.
- Hardened the caption generation state machine: stale empty transcripts are rejected, the language chosen at generation start is fixed for the run, completed transcripts recheck cache readiness, retry repeats the operation that failed validation, and partial cache removal re-reads readiness. The worker also rejects audio over the 30-minute sample cap.

### Tests and docs

- Added the pure caption, worker protocol, generation hook, and setup dialog suites. The caption tests also lock a superseded worker result being ignored and the dialog's no-numeric-input contract. The suite now runs 4,324 tests across 146 files; measured coverage is 98.92 statements, 98.54 branches, 98.75 functions, and 99.39 lines. The UI battery grows to 75 steps with the clip-menu captions entry check; the dev and artifact legs passed 75/75 with `PAIR_EXIT=0` in 190s.
- Updated the README, architecture, flows, deployment, SEO, structure, testing inventory, and this changelog. The auto-caption MVP ships in 0.32.0. No project-format change; the project file stays v9.

## [0.31.4] - 2026-12-01

### Fixed

- Offline and missing media no longer respond to program-monitor picks or contribute canvas snap targets. An asset flagged `missing` or carrying an empty source URL is treated like a dangling media id, while the offline move box stays available for the gizmo.
- A proxy build that fails before finalizing now cancels its mediabunny `Output` in the `finally` before disposing the `Input`, so encoders and the muxer are released on every failure path.
- Pressing Play re-arms a muted audio clip without clearing an explicit Retry. A seek back inside the failure window still re-blocks an ordinary pending retry, but an explicit retry armed before Play stays armed.
- `addSequence` now applies the `addClip` timing rules to every supplied clip: a short or non-finite duration refuses, a negative or non-finite start and inPoint clamp to zero, and an end past the timeline cap refuses. Compound payloads must name an existing sequence and cannot close a cycle, and a new whole-graph depth walk refuses an unreferenced over-depth or cyclic payload that save would reject.
- Saving a template skips blank caption cues instead of refusing the whole save, while a sequence with no real text or shape content still refuses. Text, timing, and track-name parser errors now name the offending clip or track id without changing their existing message substrings.
- A malformed project entry in the pending-install map now reads as unreadable instead of absent. The read sets the install-history-lost marker, recovery keeps every install-tagged shard, and pending-install writes and clears refuse until the malformed key is repaired. The marker also protects an older tab or a rollback that predates the fail-closed read.

### Tests and docs

- Added hostile regression tests for offline monitor eligibility, proxy output cancellation, explicit retry ownership, `addSequence` timing and graph boundaries, blank template cues plus named parser errors, and malformed pending-install entries.
- Updated `docs/flows.md` and the count-locked README, testing, structure, and docs-drift records. The suite now runs 4,204 tests across 141 files.

## [0.31.3] - 2026-11-30

### Changed

- Raised the enforced coverage floor to 98.5 percent on all four v8 metrics. Measured coverage is 98.89 statements, 98.51 branches, 98.71 functions, and 99.37 lines across 141 files and 4,179 tests.
- Regenerated the residual uncovered-branch register from 155 to 100 entries and updated the count-locked README, testing, structure, and docs-drift records.

### Tests and docs

- Added targeted coverage for the outside command, timeline, store, factory, and hostile project-validation paths plus the persistence resume and pending-install budget paths.
- Backfilled the missing 0.31.2 roadmap row and verified the full `bun run check` and `bun run test:coverage` gates.

## [0.31.2] - 2026-11-30

### Changed

- Expanded coverage across command validation, cross-tab autosave coordination, persistence, and the editor bridge modules. The suite now has 139 files and 4,101 tests. Measured coverage is 98.26 statements, 97.69 branches, 98.34 functions, and 98.85 lines. The enforced 96 percent floor is unchanged, and no production behavior changed.
- Reduced the residual uncovered-branch register from 268 to 155 entries and regenerated the locked counts.
- Added `AGENTS.md` rule 17: subagents and multi-agent orchestration are used only when the user explicitly requests them in the current request.

### Tests and docs

- Synced the count-locked README, testing, structure, and docs-drift records to 4,101 tests.
- Recorded the enforced coverage floor separately from the measured coverage.
- Verified the full `bun run check` gate and `bun run test:coverage`.

## [0.31.1] - 2026-11-29

### Changed

- Removed ten verified redundant comments from `theme.ts` and the commands, workspace, and timeline panel tests. The `theme.ts` empty catch now collapses to `} catch {}`. No assertions, test counts, or production behavior changed.
- Retained the outer `ClipView.tsx` gesture catch and its `// ignore` marker. The catch is redundant for command failures that `applyTransient` already swallows, but it also covers argument evaluation, property access, and store lookup.
- Corrected the comment audit report: the keep share is 99.8964 percent, the unit is one comment block, the 10,617 rows cover 302 files, and the 63 scanned files without rows plus the CSS and shell body exclusions are stated. Added confidence values to all 11 findings, repaired the six debate links and validation claims, and recorded the merged ledger and 365 baseline hashes.

### Tests and docs

- Verified the Track A edits with the affected tests, docs drift, and the full `bun run check` gate: 139 files and 4,007 tests, with format, lint, typecheck, and build green. No test count changed.
- Updated the release notes, changelog, roadmap, and the coverage register's current version. No other docs changed because the release has no behavior or count change.

## [0.31.0] - 2026-11-28

### Fixed

- An imported project's autosave-slot retry now survives editor teardown and an in-page remount. The pending install record is created immediately after installation. A live imported project's record clears only after the matching autosave slot write succeeds, while a non-live record clears after its registry append. A failed append, marker, or slot write still stays recoverable with no further edit. A full page reload still cannot reconstruct an import whose JSON never reached the slot, and the existing close-the-tab warning remains accurate.
- The direct bundle slot write now passes its captured document as the stale-write snapshot. A same-project edit made while the write waits supersedes the older JSON, leaves the pending record in place, and reports pending instead of saving the edited document from stale content. Post-install status changes, broadcasts, slot writes, and retry timers now require the fresh installed project token and the coordination generation captured at import start, so a newer project or a torn-down mount cannot inherit another import's completion.
- Pending install retries now track attempts per install identity instead of one shared scalar counter. Each install has its own five-attempt budget, a pass consumes at most one attempt per install, and a live pass consumes its attempt before payload preparation so serialization failures and fail-closed storage or ownership refusals count. Replaced, capped, stale-generation, and skipped-target work does not consume a budget, and an install inserted during another install's final attempt receives a fresh chain.
- A pending-install pass now upgrades its slot obligation only when the explicit request names the selected live target. A running pass keeps an epoch-bound deferred slot request even when its payload target changes, and a queued slot-only pass drops that request after a replacement. A restored peer-owned pending record is retired when a successful durable read proves its record is gone. The import rechecks the mount generation before each media and font write.
- Payload retry attempts now start a fresh chain when the target project changes, so a new project cannot inherit another project's near-cap scalar. Slot-only budgets are keyed by project id plus the replaceDoc epoch, so a same-id replacement document starts with a fresh budget.
- Every live pending retry pass now serializes the current document and allocates a fresh write sequence, so a predecessor's superseded sequence cannot strand a new or existing install. Every retry completion, including a payload-only retry, rescans the pending map and arms a successor while any install has attempts left, and a stale slot target skips only its own slot write.
- Pending-install retry scheduling now prefers the live project's slot target. A non-live queued request leaves an existing live target in place, a newer live request still replaces a non-live target, and a stale pre-entry section rejection returns `stale-generation` without charging the remounted install's fresh attempt.
- A post-mirror guard now returns before registry bookkeeping when the mount, the installed project token, or the captured pending identity changed while `markInstallPending` waited, so an install that was never mirrored is not appended after teardown. An append already waiting inside the lock can still complete idempotently, and a newer same-project install keeps its pending record without a stale append.
- A slot-only retry now survives a failed import fence after another install's registry budget is exhausted. The retry cap moved from one shared scalar to a per-project slot budget, a slot request made while a pass runs is carried into its successor, and a charge-boundary recheck keeps an install at four attempts eligible for its fifth without allowing a sixth.
- Pending live retries now defer while a transient drag is active without consuming an attempt. The cooperative write also rejects a gesture that opened after serialization, so an uncommitted frame cannot reach the slot or clear the pending record as saved. A write that a gesture supersedes refunds its charge, so repeated deferrals cannot exhaust the install.
- Retry slot targets now distinguish an explicit slot request from a registry-only queued project id. A bare project id no longer writes the live slot, a capped stale-epoch record no longer blocks the replacement document's slot retry, and a stale deferred request cannot replace the failed live target. A stale payload retry rescans eligible registry work, and an ordinary save rejected by a no-op gesture reschedules the unchanged snapshot.
- A payload retry that a gesture supersedes again now keeps a successor while its snapshot is still the live document, so a second no-op gesture cannot leave the slot empty. A registry-only retry for another project no longer inherits a queued pass's slot obligation, and an early payload rejection transfers a still-live deferred slot request to a slot-owed pass.
- The registry append revalidates the pending id and coordination generation inside the autosave section. A stale-token import resolves only the pause request it created before finishing its registry obligation.
- A pending install now records the installed project's token epoch and creating tab. A same-id replacement document takes the registry-only path and cannot append or clear the old install's record, while an ordinary edit that keeps the token still retries the slot. A full reload gets a new tab identity, so a different document opened after the reload cannot complete the older install; an in-page remount keeps the same tab and still recovers. Records created before 0.31.0 without the tab id or token epoch keep the project-id fallback.
- The import coordination flow checks the captured generation before claiming autosave ownership and before pausing peer tabs. The unload guard now warns while a pending install remains even if an edit moves the status back to pending.
- The Clean refusal now states that the imported project has not finished saving instead of promising that waiting will clear it, and the dialog reads the pending callback after Clean starts.
- Retry state now uses an explicit retry kind and a nested per-project attempt map instead of an empty-JSON sentinel and a joined string key, so the pending budget and payload budget are readable without reconstructing an encoding.
- The durable pending mirror now verifies the importing mount, the captured install identity, and the claimed owner tab and epoch before replacing a record, so a stale tab cannot overwrite a newer import's pending record. A missing or foreign owner keeps the synchronous in-memory fallback, and a remount restores durable records plus any surviving in-memory obligation.
- A stale pre-install import abort is now generation-safe: it still removes its own media claim and releases its own pause, but it cannot stop a replacement heartbeat or delete an owner record that a remount reclaimed.

### Tests and docs

- Added regression and invariant coverage for teardown and remount recovery, stale direct writes, durable owner verification, per-install retry budgets, fresh sequence allocation, mid-pass insertion, fail-closed attempt counting, stale slot targets, live-target preservation, stale rejection accounting, the StorageDialog pending callback, StatusBar autosave labels, and a second tab's Clean safety after a refused pending mirror.
- Added a payload-completion rescan concurrency test, a same-project replacement guard test, and a full second-tab Clean integration test that performs the import, refuses the pending mirror, fails the slot write, loses the importer's lock, and runs the real Clean path. Corrected three residual-register reasons that described older ownership-probe branches.
- Added coverage for a mirror interruption recovering on the same live document, the shared pending-mirror gate replacing the section-call counter, serialization accounting for the five-attempt cap, a same-project edit reaching the slot, registry-append failure alongside a refused mirror and slot, an install through the real project-switch entrypoint, token-epoch replacement, transient deferral, the slot-only fence retry, the running-pass slot request, the charge-boundary recheck, a preserved newer durable record, and the pending-install unload warning.
- Added coverage for a capped stale-epoch record leaving the replacement slot retry open, a bare project id not writing the live slot, attempt refunds on gesture supersede, a stale deferred request keeping the live failed target, a stale payload retry rescanning registry work, an ordinary save rescheduled after a no-op gesture, a payload retry rescheduled after a second gesture supersede, a superseded payload converted to a slot-owed pending pass, a slot request carried from a running payload retry, a payload attempt not charged for a gesture supersede, a live attempt refunded after a peer pause, a slot-only attempt refunded after a peer pause, a slot budget reset after a successful direct write, separate slot budgets for two live projects, a fresh payload chain for another project, a fresh slot budget for a same-id replacement, a non-live record owned by a fresh peer deferred, a slot-only retry deferred while a restore banner is open, a disposed queue refusing to arm, a fail-closed live record retained without charge, a slot-only gesture supersede refunding its charge, a rejected live section retaining its record, a fail-closed older install returning replaced, a slot-only retry deferred while it starts paused, an import fence retired when a non-live record clears, import scope kept through a gesture requeue, an ordinary payload retry not scoped as an import, an imported broadcast suppressed after a takeover, a failed pause cancelled by teardown, a registry-only retarget dropping the previous slot obligation, an early stale payload transferring a live deferred slot request, a registry append skipped after the pending record changes, a stale install resolving only its own pause, a mount change during the peer pause cancelling, a replaced append record not reported as an unsaved install, a saved copy still recording its install while another install is pending, and a reloaded tab not completing an older install with a different same-id document.
- Synced the count-locked README, testing, structure, architecture, flows, and residual-register records to 139 files, 4,007 tests, and 268 residual branch entries.

## [0.30.0] - 2026-11-25

### Added

- Added a static-source browser-boundary test for the 59 pure top-level core modules. It parses each module with the TypeScript compiler API, resolves lexical bindings so local `window` shadows stay legal, and fails on banned DOM globals including `URL.createObjectURL`. The 52 cases cover static paths, wrappers, scope forms, class static blocks, namespaces including type-only erasure, enums, decorators, class heritage, and value-position generics.
- Added a discovery lock for the exact 59-module scan set and a readability check for the four browser-bound modules.

### Tests and docs

- Synced the count-locked README, testing, and structure records to 139 files and 3,924 tests.

## [0.29.7] - 2026-11-24

### Changed

- The editor boot splash is now a wordmark focus pull: three `videoh` copies (white, rose, blue) scale and rotate into one sharp mark over a violet focus rig with brackets, a distance needle, a rule, and a `LOADING...` label. The one-shot pull keeps its depth convergence at the original speed for 2.4s, holds that frame while the shell mounts behind it, then releases into the bloom peak around 2.44s, where the strip exit starts; it does not loop. The hold measures the pull's actual progress, so the glow and line never fade before the exit. The label centers the visible word under the needle and lets the ellipsis trail. Reduced motion shows the settled lockup, and the old 10x10 ripple grid and its hue loop are gone.
- The boot now hands off to the editor with a one-shot strip exit instead of a hard swap. The shell mounts behind the held pull frame and stays inert through the exit, so the handoff never waits on a mount and the boot cannot take focus early. At 2.44s its six uneven black bands feather and slide away over 1s while the mounted editor racks from soft and scaled into focus behind a soft vignette. The settled lockup is drawn once per band from the first frame, so the pull never restarts and the handoff adds no load time; the full reveal lands at about 3.44s (the 2.44s pull plus the 1s exit). The mounted shell stays inert and input-gated until reveal, so editor shortcuts and the version greeting cannot fire behind the veil. Reduced motion reveals the editor at 2.44s without the exit, spends that minimum show from the boot start rather than after a slow import, and follows a preference change made mid-boot, including a reduce request during the exit.

### Tests and docs

- Added preloader and editor-boot locks for the wordmark DOM, the fixed colors, the focus keyframes, the 2.4s depth split and 5x pull tail, the hold that mounts the shell behind the frozen frame, the inert shell through the exit, the container-sized stage, the reduced-motion lockup, the preserved preloader DOM through the 2.44s handoff, and the one-shot six-band strip exit.
- Added boot input-gate locks for shortcuts and the version greeting, plus the reduced-motion minimum show spent from the boot start, a live motion-preference change during loading, and a mid-exit reduce request that reveals at once.
- The battery boot poll waits for the preloader veil to clear instead of the mounted menubar, matching the early shell mount, and the greeting dismissal polls briefly for the gated modal.
- Updated the architecture, design system, flows, structure, deployment, README, roadmap, and testing records for 0.29.7.

## [0.29.6] - 2026-11-23

### Fixed

- A monitor transform or text drag pauses first and consumes the press when that pause moved the playhead or no playback controller is attached. The next press recomputes the quad, text box, targets, and selected identity from the post-pause store, and a press that lands on a stale overlay is consumed while React catches up.
- Overlapping autosave probes no longer share one slot: each request owns its map entry and timer, teardown and the test reset settle every pending probe, and a late answer cannot turn a live session into a false absent result.
- A failed owner-record write is fail-closed in the reclaim, claim, heartbeat, save-time refresh, and missing-record re-establish paths. The tab stops its heartbeat and reports autosave off instead of writing against a record it cannot refresh.
- Reclaim, claim, and the ownership recheck compare the strict live slot with the text this tab last saw or wrote. A storage read failure or a peer write keeps the newer slot; an explicit claim drops a stale in-memory claim.
- Replies must name the current session and acknowledgements must name an expected tab. A probe reply from another session no longer settles the request.
- A released, disposed, or pool-replaced video element cannot repaint the monitor or re-arm its presented-frame callback. Replacing an element through the pool now cancels the old watch.
- `quadBounds([])` returns a finite zero rect, and a degenerate zero-width or zero-height box no longer snaps to frame edge 0. The text anchor normalizes width, height, scaleX, and scaleY once, and the eyedropper checks the canvas bitmap dimensions.
- A handle drag in Effect Controls cancels when the selected clip changes mid-drag instead of writing the old clip's keyframe index into the new clip.
- An ownership recovery that finds a changed import fence now stays read-only and stops rescheduling the retry; the fence cannot match again in this session.

### Changed

- The monitor gesture start recomputes all drag geometry from the post-pause store and treats a stale overlay identity, quad, or text box as a consumed press.
- Autosave saves are held while an initialization reclaim probe is unresolved, then resumed once the probe settles and the tab is writable.
- A peer-present or storage-failure read-only state arms one lease check, so a peer that crashes after answering cannot strand autosave until reload.

### Tests and docs

- Added render, autosave, playback, geometry, and static source locks for the gesture-start, probe, owner-write, presented-frame, and guard behavior.
- Added monitor regression tests for the deliberate locked-track stale-gizmo order: a top clip still selects, while the locked clip and its move, scale, and rotate handles refuse with the toast.
- Enabled `react-hooks/exhaustive-deps` and `@typescript-eslint/no-floating-promises` as errors, with `--max-warnings=0`, and fixed the four findings.
- Updated the architecture, flow, testing, structure, deployment, README, and roadmap records for 0.29.6.

## [0.29.5] - 2026-11-22

### Added

- Monitor click-to-select reads the same transformed box the gizmo draws: the topmost rendered clip wins, and audio, hidden, inactive, missing, and fully transparent clips are skipped. Shift adds and Ctrl/Meta toggles.
- Monitor position snapping under the shared `S` / magnet / View > Snapping flag, with amber full-height and full-width guides. Targets are the frame edges and center plus every other visible clip's transformed bounds; the target set is captured at pointer-down, and Play or a playhead move cancels the gesture.
- 15-degree rotation snapping within 3 degrees, applied before the rotation bounds so authored turns survive.
- Inspector > Transform gains Stretch X and Stretch Y (0.1..4), a Reset stretch button, and the shared Snapping switch.
- Shift + corner drag scales X and Y independently. The gesture keeps its captured stretch, so a pre-stretched clip is not double-counted; releasing or pressing Shift mid-drag reapplies the correct frame, and a pointerup with no move finalizes the frame its Shift state asks for.
- The Media panel gains Media and Project tabs with a native tablist (`aria-selected`/`aria-controls`/`aria-labelledby`, roving `tabIndex`, Arrow/Home/End activation). Project lists generated text, shapes, and compound clips in the active sequence and selects and seeks to one on click, revealing a hidden track first.
- Audio failures keep an `AUDIO MUTED` badge on the sound carrier and its linked video half, and the toast names the clip and offers Retry. Retry, Play, and a seek outside the failed time re-arm the clip; a seek back inside re-blocks an ordinary retry. Badges clear only on audio readiness at the expected read, and a video frame is not evidence.

### Changed

- Clip moves, trims, and media drops merge the live playhead into their cached snap targets, so they snap to it exactly.
- The visible transform handle is about a 10px CSS diameter with an invisible 24px hit target, measured from the canvas CSS scale. The unmeasured fallback stays project-relative.
- Static `stretchX`/`stretchY` multiply the uniform `scale` per axis in preview and export. The `scale` curve remains the one animation source, and stretch is omitted at 1.
- Join Clips refuses a differing stretch instead of silently keeping the previous clip's stretch, matching the existing Rotation and Flip refusal.

### Fixed

- A failed audio element is released before a retry so a fresh one can load; retries never move the transport, and a stale Retry after deletion or recovery changes nothing.
- Deleting a muted clip clears its badge synchronously on every doc change, including during playback, so a rapid delete and undo cannot resurrect it. Project replacement clears every muted id even when the new project reuses it.
- A late error from a replaced element, or from a read superseded by a seek, cannot re-mute the clip or record the new playhead as the failure time.
- An audio badge clears only when the element holds data at the source the playhead currently requests. An earlier seek that lands after the playhead moved on no longer clears it.
- Opening a compound sequence keeps mute badges for clips in other sequences; only deleting the clip clears its badge.
- A reload timeout releases the stalled audio element, so Retry or Play loads a fresh one instead of reusing an element that never became ready.
- `docs/flows.md` no longer claims timeline-end snapping for clip drags.

### Project format

- The project format moves to v9 for the persisted stretch pair. v1 through v8 files load with stretch 1; a v9 file is refused by older builds.

## [0.29.0] - 2026-11-20

### Tests and docs

- Raise the coverage gate from 70/60/75/70 to 96 on statements, branches, functions, and lines over the 58-module include list. No file is excluded, no `v8 ignore` is added, and no dependency changes.
- The suite moves to 135 files and 3,677 tests. Coverage is 97.58 statements, 96.57 branches, 97.63 functions, and 98.51 lines.
- Add hostile-input coverage at each trust boundary: serialization and migration, template application, bundle ZIP bounds and CRCs, recovered and colliding ids, command payloads, autosave coordination and persistence, and the timeline planners. A value the UI constrains is re-validated when it arrives from a file, a command payload, or hydration.
- Add a fake IndexedDB to the browser mock harness. It models open with an upgrade callback that fires only on a version increase, a readwrite transaction, get and put in request order, staged writes that publish only on commit, one transaction per store across connections, a get-only commit, close and abort, the complete, error, and abort events, and a refusal after the transaction finishes, so the autosave coordination fallback runs in the Node harness.
- `docs/testing.md` records each of the 206 branch paths the report still counts as uncovered, with a reason: class-b intentional, class-c unreachable, or not prioritized.
- `bun run check` passes. The four-shard pair battery passed 74/74 on the dev server and 74/74 on the standalone artifact with `PAIR_EXIT=0` in 184s on 2026-11-21.

### Changed

- When a cooperative autosave write finds a fresh foreign owner, it clears this tab's heartbeat interval instead of leaving the next heartbeat to take one more coordination lock. An already queued heartbeat request is not canceled.
- A cooperative autosave write rechecks the pause inside its serialized section, so a write queued before another tab paused this tab returns read-only if the pause is still active when the serialized section starts, instead of writing the slot during the pause. A debounced save refused this way stays pending, and the resume handler saves the live document without another edit.
- A project-scoped write or an unfinished import fence now requires real serialization at an IndexedDB fallback. A failed database open cannot run either one directly, while an ordinary write with no ownership, install, or fence obligation keeps the direct fallback.
- A failed live import-marker write uses the combined pending-install retry when another project's registry append is still owed, so recovering the live slot does not discard the other project's pending install. A successful save clears only its own slot retry, so another project's pending registry append keeps its timer until the append lands. A combined retry keeps the failed slot write's own sequence, so an intermediate committed save cannot supersede it.
- A completed import or a takeover that makes this tab permanently read-only reports autosave off, instead of leaving the temporary pause's pending status spinning with no later event to clear it.
- A save that completes a pending install establishes the import fence before it writes the slot or clears a lower-sequence retry, so an ordinary resume save cannot advance the slot ahead of the import marker.
- A cooperative save selects a pending install and its import fence by the project id in the serialized snapshot, not by the live project. A stale snapshot whose project is no longer live returns superseded without writing the slot or consuming the install, and a superseded save leaves the pending install for the next eligible save.
- When an ordinary save's import marker write fails after the install record is durable and no other registry append is pending, the save queues an exact-snapshot retry bound to the snapshot project and sequence. That retry writes only while the project is still live and its content still matches. If another project's append is still owed, the combined pending-install retry runs instead, serializes the live document when it fires, and may reuse the existing retry's sequence.
- An IndexedDB fallback rechecks the serialization requirement after a failed open or read, so a pending install that arrives while the connection opens cannot run the section outside a lock.
- Debounced and resume saves report saved only when the captured snapshot is still live and the committed slot contains it. A saved result whose newer live document is already in the store reports pending so the scheduled save owns completion, while a superseded save with a changed live document or a slot mismatch leaves the autosave status untouched. A pending-install retry whose live project still matches its slot sets pending when the slot does not contain the snapshot.
- Ordinary and resume autosaves pass the captured project id, so the write path no longer parses the full serialized document just to select a pending install.
- The project format and analytics contract are unchanged. The project schema stays v8.

## [0.28.5] - 2026-11-19

### Fixed

- Export cancel: `finishExport` rechecks the handle immediately before `fileStream.close()` and aborts the sink on both the audio-only and video paths, and the dialog never reports a resolved export as complete once cancellation has landed, including the in-flight `close()` window; a stale export's completion cannot reset a newer export's view or clear its Cancel handle either. A rejected `createImageBitmap` now closes its decoded sample through a `finally`, for both the primary and blended decode, and the video path observes cancellation after font readiness, decode setup, the audio mix, audio-source creation, `output.start()`, image preload, and before `finalize()`, while the audio-only path checks after the mix, source creation, `output.start()`, and before feeding the mix.
- Proxy builds: `transcode` wraps the whole body in `try/finally` and disposes its mediabunny `Input` on success, a missing video track, and a stale generation. The `OfflineAudioContext` is left to garbage collection because Web Audio has no `close()` on that type.
- Freeze Frame: the source seek is clamped through `clampSourceTime`, so a reversed head or an over-consuming time ramp captures the same last readable frame as the monitor and export.
- Preview text drag: `dragOrigin` captures the clip id at pointerdown, and pointermove reads a live snapshot and cancels the gesture when that clip is no longer selected or the playhead left its span. A selection switch no longer writes the wrong clip, and a playhead move no longer dereferences an undefined clip; a release with no further pointermove rechecks the captured clip and cancels when the selection or playhead moved, including a release outside the canvas that the shell's dangling-gesture safety net would otherwise commit.
- Preview overlay: the transform gizmo's SVG root no longer hit-tests the whole monitor. Its move box, four scale handles, and rotation handle still capture, while a click that misses them reaches the canvas underneath, so the monitor text drag works again (the box interior moves the same style anchor). Pointer capture keeps a started gizmo drag on the root.
- Playback: the image cache carries the URL it decoded from, so a relink with an unchanged project epoch loads the new picture; an in-flight audio recovery carries an ownership token, is cleared with the audio failure budget on a project replacement, and can only clear its own lock, so a late recovery cannot unlock a newer one on a reused clip id and element; a suspended AudioContext uses the performance clock and re-anchors from the playhead in either clock direction; presented-frame callbacks are cancelled on release, partner release, and dispose; and both export gates share one span-aware walk, so nested offline media outside a compound's visible window no longer blocks an export while the audio gate still skips muted compounds, an equivalent sequence window at any root position is scanned once, a compound's unused inPoint does not shift the child window, and the walk stops after the first offline hit.
- Autosave: the resume write captures the document it serialized and keeps the status pending when a newer edit lands, the slot retry's completion returns when a newer retry replaced it, and a `read-only` result reports "Autosave off" in both the debounced and resume paths.
- Hydration and commands: hydration drops a clip whose material kind does not fit its lane and reports a dedicated warning, `addSequence` validates every supplied clip with the same lane predicate so an accepted sequence survives a save and reload, the sequence graph check is iterative and throws `SerializationError` as soon as the depth cap trips (including a 20,000-deep unreachable chain), `addClip` normalizes `inPoint` for every clip kind, `addTrack` refuses an unknown kind, and `setTextStyle` merges then sanitizes through the same range as hydration. Placement also classifies any string text as text material, so a clip carrying both video media and text is refused on a video or audio lane instead of being accepted live and dropped by hydration.
- Media and analysis: waveform peaks use proportional buckets and cover the tail of a length not divisible by the bucket count, clean and clear count a paired sidecar's bytes on a successful delete and size a directory-shaped sidecar quietly so the main entry is still deleted, and auto-ducking emits only the floor keyframe when dialogue is loud at the clip head, while a zero attack keeps the time before the drop at unity with the nearest millisecond keyframe instead of constant-extending the floor back to the clip head, and a zero-duration release holds the floor one millisecond before snapping back to unity instead of holding it to the clip end.
- Timeline gestures: a tail trim rejects a snap below `MIN_CLIP_DURATION`, and a move whose start clamps at zero reports no snap guide.
- Workspace: a blocked `localStorage` getter falls back to the in-memory default workspace instead of throwing during store creation.
- SEO: `INDEXABLE_ROUTES` carries each page's rendered date (October 25 for About, Terms and Contact; November 16 for Privacy) while `/` keeps the content update date, the closing CTA comment matches its position after the FAQ, and the release checklist points at the rolling battery record.

### Changed

- Bump the version to 0.28.5; the project schema stays v8.

## [0.28.4] - 2026-11-17

### Fixed

- Gesture ownership: a second `beginTransient` is refused at the store, returning `null` and leaving the live base, display doc, pointer, and token untouched. All eight direct drag begins bail before installing drag state, the marker and envelope drags retry once the slot frees, and every release and cleanup path compares the captured token before committing or cancelling: the keyframe dot and handle, clip gestures, sequence and clip markers, and the automation envelope. A stale pointerup, a second pointerdown, or an unmount can no longer end a replacement gesture, and the marker and envelope cleanup stores the token instead of a boolean. An envelope retry that cannot find its grabbed keyframe cancels the empty transient and clears the pending press instead of holding the slot until pointerup.
- Inspector edit sessions: shape fill, shape stroke, text content, and text color share a section-scoped transient owner. A focus or blur during another control's gesture neither overwrites nor commits it, a refused field retries on its next change, and an unmount commits only the session it owns. `NamedSlider` uses the shared token predicate and drops a release whose own preview gesture was retired by a foreign edit.
- Command boundary: `setTrackVisible` refuses an audio lane with `EditorCommandError`; video and text lanes still toggle.
- Id generation: `uid` falls back from `randomUUID` to 16 `getRandomValues` bytes as hex, then the weak timestamp fallback. A missing or throwing API falls through instead of failing the call, and the duplicate `cryptoRandom` in `commands.ts` is gone.
- Shared UI contracts: the audio-gain and marker-edit event names and the timeline scroll attribute live in `ui-contracts.ts`; producers and consumers import them while CSS and DOM-contract tests keep the literal.

### Changed

- Bump the version to 0.28.4; the project schema stays v8.

## [0.28.3] - 2026-11-16

### Fixed

- Undo and history: a slider drag opens one transient gesture on its first preview frame, so one undo returns to the pre-drag value. A pointercancel or unmount discards that gesture, a drag that returns to its start cancels on release, a keyboard step finalizes its preview after the event and records one undo entry, a window blur clears the slider's pointer ownership after the shell commits the dangling gesture, and a slider neither writes into, ends, nor commits a gesture that another control owns: a preview frame, keyboard step, or stale release is dropped while that gesture is live, and the slider starts its own gesture once the owner releases. The project name commits once on blur or Enter, a draft cannot rename a project installed while the field is focused, and Enter/Escape stay with an active IME composition.
- Command boundary: names, numeric fields, boolean flags, EQ bands, text style, transition types, media asset name and URL strings, trim edges, marker patches, and keyframe arrays are validated and refused with `EditorCommandError` instead of storing NaN or throwing a raw TypeError. Patches must be plain objects, so a field inherited from a custom prototype or a class instance is refused. `sanitizeKeyframes` reads a non-array as empty and drops primitive entries, the reorder helper ignores malformed entries before reading their fields, and the template parser refuses unknown keyframe fields.
- Playback and export: Freeze Frame skips a seek when the element is already on the target frame; reversed-clip overwrites guard the low source anchor, and a reversed head trim can shorten an over-consuming timeScale ramp; scrub resets clear the running map, a stale cleanup cannot remove a newer decode, and an obsolete drain checks ownership before taking a newer request; project replacement clears cached images; mediabunny `Input` instances are disposed on every export path, including a rejected track probe; transition spans clamp to both clips' shared interval; a third overlapping clip still draws in both preview and export; a font commit invalidates only its own family.
- Media and storage: claim writes reserve media activity against a same-tab clean, and a nested admission passes its parent reservation token so an import holding a hold cannot deadlock with Clear All while unrelated new work waits once a clean is requested; a save keeps an offline referenced hash in its claim so a later restore stays protected from another copy's clean; unreadable pending-install state keeps claim shards; the zip reader compares local header name bytes with the central record and rejects local extra fields; the bundle manifest rejects control characters in the MIME type; Clear All counts font temp and quarantine bytes; an empty sidecar type counts as a fallback.
- Hydration and state: media geometry clamps at zero, text x/y clamps to 0..1, invalid project ids get a type-preserving 64-bit recovered id, so an array or object id cannot collide with its JSON text, null, Infinity, NaN, and -0 stay distinct from each other and from 0, and an unreadable value does not throw, unreachable sequence chains count toward the depth cap, non-finite playheads are ignored, placement uses the default duration for a non-finite asset duration, a non-finite caption start produces no batch, and a throwing recorder error handler cannot skip teardown.
- Small fixes: an unknown marker color falls back to green, both trim helpers accept an empty curve, a refused sequence-marker delete keeps its selection, and the `angleFromCenter` documentation now names the +x axis.
- Storage disclosure: the privacy page now names OPFS media and fonts, both IndexedDB databases, and the install and recovery records, and its clearing paragraph presents those items as examples rather than an exhaustive list.
- Test infrastructure: the browser mock restores patched prototypes on uninstall, the OPFS mock rejects invalid names with `TypeError` to match MDN, the URL revoke spy restores, and the persist mock keeps the production export surface.

### Changed

- Bump the version to 0.28.3; the project schema stays v8.

## [0.28.2] - 2026-11-16

### Fixed

- Refuse shape links in `canLinkClips`, `linkClips`, and the template parser, and stop capturing a shape `linkId` when saving a template. A shape that was linked could not be reloaded.
- Prepare the project claims directory in `stageProjectFont` before the first font byte is written. A first upload on a fresh project no longer leaves an unclaimable store, and a project with lost claims refuses the upload with Clear All guidance.
- Carry the clean-block cause through `prepareForInstall` as `claims-missing`, `unclaimed`, or `storage-unavailable` instead of one boolean, and render reason-specific guidance in the Storage dialog. The claim write keeps its own cause, so a store that disappears after the inspection reads `storage-unavailable` rather than a rejected claim.
- Clear the clean block only when every stored media and font hash is referenced by the saved snapshot or protected by a claim. A no-hash save clears only when existing claims cover every stored hash, which is the path after Clear All. The coverage check reads claims before listing stored bytes, so a write that lands during the check cannot be missed.
- Skip shape clips in the Freeze Frame offline scan, so a visible shape no longer disables the action. Hide the Time remapping section for shapes, and refuse `timeScale` for shapes and compounds at the command boundary.
- Compare Join Clips effects by a canonical shape that drops the effect id and treats absent `enabled` and `true` alike. Numeric defaults and effect order still refuse.
- Refuse duplicate and empty media ids at hydration, clear an empty or dangling `clip.mediaId`, and refuse empty or blank track, clip, and sequence ids.
- Refuse empty, blank, or colliding structural ids in `addTrack`, `addClip`, `addSequence`, and `splitClip` with a supplied `rightId`, including every track and clip id inside a supplied sequence. `moveClip` refuses a linked cross-sequence move, `addClip` and `addSequence` refuse shape or compound payload clips carrying incompatible media, text, or retiming fields, and a supplied sequence cannot place a shape on a non-video lane.
- Cap bundle font entries at 8 MiB on import and export while media keeps the 512 MiB entry limit. A forged local-header size cannot enlarge a read.

### Changed

- Bump the version to 0.28.2; the project schema stays v8.

## [0.28.1] - 2026-11-15

### Fixed

- Keep one pending install record per project in a bounded durable map instead of one global record, so two failed bundle appends both survive a reload and recovery keeps both claim shards. Startup flushes every record, and a slot write flushes only its own project's record. The read-modify-write runs under the same cross-tab section, and an append clears only the install it captured, so a newer install for the same project survives an older append's cleanup.
- Fence project-scoped autosave writes with a durable import marker. A tab that missed the pause and wakes after the ownership lease expires now goes read-only instead of writing its pre-import document over the imported slot. The requirement is recorded before the imported doc becomes live, so the debounced save triggered by the install cannot bypass it. A failed marker write blocks the slot and survives the call, so an ordinary autosave for the imported project must land it before saving, and a coordination remount keeps the marker the live document already observed. A delayed foreign owner event is treated as an acquisition even when its heartbeat is stale, then rechecked against the slot, so a resumed tab stops instead of saving over the import.
- Let a tab that mounted after an import accept the current marker and keep editing.
- A pending install retry that finishes after a newer edit leaves autosave pending instead of reporting the newer document saved.

### Changed

- State that an imported project is not recoverable from autosave after a reload that boots another project when its first slot write never landed; the failed-write warning now says that closing the tab before the retry saves can lose the imported project.
- Bump the version to 0.28.1; the project schema stays v8.

## [0.28.0] - 2026-11-14

### Added

- Add File > Export Project Bundle, which writes `<project-name>.vebundle.zip` with `manifest.json`, the unchanged `project.veproj.json`, every `Doc.media` entry, and every `Project.fonts` entry. Unused bin items and brand-kit-only fonts travel too, because the project JSON lists them.
- Add File > Open Project Bundle, which validates the archive and manifest, verifies every entry's CRC and SHA-256, probes the media, restores the fonts, and installs the project once through the existing open path.
- Add a store-only ZIP writer and reader with no new dependency. The writer streams each entry through a CRC pass and a write pass into a File System Access sink when one is available; the reader rejects encrypted, compressed, Zip64, duplicate-path, truncated, and over-count archives before reading their bytes.
- Add a cross-tab autosave ownership record with an epoch and a heartbeat. A bundle import claims it, pauses every other editor tab, and holds it until the page unloads, so an older tab cannot write its pre-import document over the imported project.
- Add the durable install registry and orphaned-claim recovery: a claim shard can carry the id of the bundle install that wrote it, and Clean Unused Media retires a shard whose install never completed without deleting promoted bytes.

### Changed

- A project bundle keeps the project's existing serialization version; there is no schema change. The bundle container has its own version, starting at 1.
- Export refuses when any media asset has no stored or session copy, when the stored bytes disagree with the recorded hash, and when a font the project visibly uses is missing; the last one asks for confirmation and falls back to Arial. A missing unused font is a warning only.
- Import refuses missing media, extra entries, wrong sizes, hash mismatches, unknown kinds, and a newer project version. A missing font is a warning. Imported media keeps the serialized duration when the probe reports zero or a non-finite value, so a WebM recording without a duration header survives a round trip.
- A promoted content hash is reused when it already exists and never overwritten. The import writes its claim shard before installation, records the install id after it succeeds, and releases its media reservation only after the claim and the autosave slot are durable.
- Every autosave writer now checks the ownership record and the slot under `videoh-autosave:v1` (Web Locks) or one IndexedDB transaction. A tab without ownership loads read-only and shows a reload prompt; a failed pre-install resumes the paused tabs.
- Bundle limits are a memory budget, not a disk budget: 512 MiB per entry and 1 GiB total. Import rejects an oversized manifest entry before reading its bytes, and the no-picker export fallback refuses a bundle over 512 MiB before it builds the archive in memory.
- Without Web Locks and IndexedDB, a bundle import and install-record writes refuse instead of racing another tab; normal editing still uses the autosave slot.
- The bundle save picker opens before media is read, because it needs transient user activation, and the chosen handle is reused after a missing-font confirmation.
- The docs, plan, structure map, testing inventory, coverage scope, changelog, roadmap, README, deployment notes, and release record move with the release.

### Fixed

- A media file the browser cannot store as a bundle entry now refuses the export with the file names instead of producing a bundle that silently loses footage.
- A damaged or malicious bundle entry is rejected before it reaches the media store, so a malformed file becomes a refused import instead of an editor crash or a path escape.
- An autosave write that lands after a bundle import is refused by the ownership check instead of replacing the imported project.
- A bundle install that fails before `installProject` removes its claim shard and leaves no project installed; promoted bytes stay for the clean action.
- Bundle slot writes and their retries are scoped to the imported project. A project switch during the install-record append, or before a failed-write retry fires, now finishes the registry record without writing the imported snapshot over the newer project's slot or reporting that project saved.
- A retry also drops a captured snapshot once the live doc no longer matches it, and a font-confirmation save handle is bound to the project that chose it, so another project gets its own destination.
- A same-session ownership takeover requires the record the session probe found unanswered; a record that appears or changes while the claim waits is refused instead of replaced.
- A coordination restart keeps an existing read-only tab read-only when the slot changed with no owner, and a completed autosave marks saved only while the live doc is still the one it wrote.
- A failed install record no longer sets autosave error on a different project that became live, while that install's registry retry stays queued.
- Targeted autosave retries compare document content without the serialization timestamp, so an unchanged document is retried after a failed attempt instead of being dropped as stale. The imported project's saved status uses the written doc reference for the same reason.
- Abandoned-pause recovery treats a slot this tab never observed as unsafe and stays read-only, and the bundle reader verifies an entry's CRC in chunks so a large entry is never materialized only for the check.
- A bundle whose font bytes match the manifest but are not a valid font warns and falls back instead of breaking the import.
- A lost install registry key is treated as unknown rather than empty, so Clean Unused Media keeps the claim shard and the promoted bytes of an install whose record disappeared instead of deleting media another saved copy may need.
- Two bundle imports that ask other tabs to pause autosave at the same time now each settle; the newer request no longer orphans the older promise.
- A file name with more than one control character is fully sanitized, the manifest display name is sanitized too, and the generated manifest is validated before export, so the bundle can always be reopened.
- Overlapping bundle imports in one tab no longer release each other's ownership or resume tabs another import still holds. An import releases only the epoch it claimed, a failed import resumes only its own pause requests, and a stale newer epoch still fences a former owner.
- A provisional read-only tab rechecks ownership when the failed importer releases its claim, and a resumed tab writes its pending document instead of leaving the cancelled debounce unsaved. An older autosave retry cannot replace a newer committed document.
- A tab releases its presence lock when coordination stops, so an in-page unmount cannot leave another tab waiting forever for a pause acknowledgement.
- An append that finds install-tagged claims but no registry entry marks the install history unknown, and later appends preserve that marker, so a recreated registry never lets cleanup delete an older completed install's media. Registry lookups use a null-prototype dictionary, so `constructor` and `__proto__` project ids cannot read inherited values or mutate the prototype.
- Re-importing identical bytes keeps the first stored sidecar MIME type, so a bundle cannot change how an existing project resolves a shared hash.
- A paused tab warns before an unload can discard edits that autosave cannot write.
- IndexedDB being present but unable to open or start its transaction no longer counts as coordination: ownership claims and install-record appends fail closed instead of running outside a lock.
- Bundle export checks stored entry sizes and session file sizes against the 512 MiB and 1 GiB budgets before hashing anything, so an oversized asset is refused without materializing it. If the store is available but its sizes cannot be listed, the export refuses instead of reading blind.
- Coordination teardown drops the transient pause state and a remount re-evaluates ownership, so a resume missed while the channel was closed cannot leave the editor paused until a full reload.
- A save handle kept for a missing-font confirmation is cleared when the menu unmounts, so a later export cannot reuse a destination chosen before navigation. An export still preparing when the menu unmounts no longer publishes its handle afterward, because the discard bumps an export generation the preparation checks before storing it.
- Discarding an autosave restore now clears only the slot text its banner was built from and refuses while a live owner record names another tab. A stale banner in a tab without `BroadcastChannel` can no longer delete a project another tab imported.
- Coordination teardown invalidates an ownership initialization still awaiting its session probe, so a torn-down tab cannot reclaim the owner record or start a heartbeat after unmount.
- The export size preflight keeps the largest stored size for a hash present in both the media and font namespaces, so a damaged oversized media copy is refused at the size check instead of being read and hashed.
- The in-memory fallback budget now counts the ZIP local headers, central-directory records, paths, and end record, so a bundle just under 512 MiB cannot build an archive over the stated limit.
- A post-install bookkeeping failure no longer revokes the installed project's live media URLs or reports the open as failed. The project stays live, the install record is retried by autosave, and the open returns with a warning.
- A provisional read-only tab now rechecks the owner record through the `storage` event, so it resumes and saves its pending document when the importer releases ownership without a `BroadcastChannel`.
- A missing install registry is no longer recreated from one import or saved copy when another project holds an install-tagged claim. The append marks the install history unknown first, so recovery keeps that project's shards. An append refused for the registry bounds or a failed write marks the history unknown for the same reason.
- Claim recovery reports a proven result when no shard carries an install id, instead of calling a missing registry ambiguous.
- A bundle name now strips only the known `.veproj.json`, `.json`, and `.zip` suffixes, so a project named "Demo v1.2" keeps its version in the archive name.
- Bundle import validates font bytes by header and size instead of the display name, so a font uploaded as "Inter" (the dialog's default stem) survives an export and re-open instead of being reported as damaged.
- A text-only project with stored font bytes and a missing claims record is no longer repaired with an empty record: clean stays blocked and a bundle import refuses, so closed copies keep their font claims.
- Coordination teardown clears the in-memory ownership flag. A remount may reclaim a fresh same-session record, but a stale record is not refreshed or recreated without a heartbeat, so another tab is not fenced by a phantom owner.
- Clean refuses while an imported project's install record is still pending, so recovery cannot retire the import's claim before the registry append lands.
- Bundle name truncation no longer splits a surrogate pair, which left the manifest path and the UTF-8 ZIP path disagreeing and made the bundle reject itself on open.
- The import checks the project generation inside the media and font loops, so a newer open stops a hostile bundle before the next probe instead of after every entry.
- A failed post-install registry or slot write marks autosave error, and a successful retry clears it. The unload warning now covers a failed autosave as well as a paused one.

## [0.27.0] - 2026-11-14

### Added

- Record a voiceover from a selected microphone, with a level meter, a timer, and an optional placement at the playhead on an audio lane. The take imports through the normal media path and is stored in OPFS where the browser accepts the write; a quota or unsupported-storage failure stays session-only like any other import.
- Record a screen, window, or tab with exactly one audio source: system audio, the microphone, or none. The microphone is added to the display video stream as its own track, so system audio and microphone are never mixed and the recording has one audio track.
- Record a camera with an optional microphone. With the microphone off, the take is a video-only asset.
- Add a Record menu to the media bin with voiceover, screen, and camera entries. Device labels refresh after permission, and unsupported modes disable Start with a reason.
- Repair the duration of a MediaRecorder WebM whose header reports infinity by seeking past the end before import, and pass the verified value to `importFile` as a duration hint. A container with no readable duration falls back to the recorder's measured take length, and the stored bytes are left unchanged.
- Cap every take at 10 minutes or 512 MiB, with an 80 percent warning, and stop and save it at either limit. The 512 MiB ceiling is enforced by dropping a chunk that would cross it, so the buffered take stays bounded. Video records at 6 Mbps and audio at 128 kbps, which keeps ten minutes under the byte trigger.

### Changed

- Recording is an ordinary media import: it uses the same `importFile`, content hash, OPFS store, relink, proxy, thumbnail, and waveform path as a picked file. No schema change and no new media kind.
- A session-only import, including a recording the browser could not store, offers Download a copy in the media bin, so the original bytes can be kept before a reload.
- The recorder stops every stream track and the MediaRecorder exactly once on stop, cancel, cap, track end, permission failure, import failure, and unmount. Closing the dialog during a take discards it; no recording continues in the background.
- Screen system audio is offered only when the platform and picker provide an audio track; a take that shares none records video with a visible note.
- The docs, test inventory, structure map, roadmap, and release record move with the release.

### Fixed

- A microphone, camera, or screen permission request that resolves after the dialog closes now stops its stream immediately and never constructs a recorder, so capture cannot continue in the background.
- A take the browser stopped on its own (for example when the microphone track ends) now resolves with its file, imports it, and cannot leave a later Stop click waiting forever.
- A take that reaches the 10 minute or 512 MiB cap now imports itself instead of staying in the recording state until Stop, so closing the dialog no longer discards the saved take.
- Start is disabled when the browser reports no supported recording MIME type, instead of asking for permission and failing after the stream is acquired.
- A default device entry with an empty id no longer crashes the recording dialog: the select renders only named devices and the placeholder stays the default.
- A take no longer stops its tracks twice during dialog teardown: the recorder owns the stream cleanup, and the dialog only stops a stream directly when no recorder was constructed.
- A screen take whose shared display ends while the microphone prompt is open now aborts and stops both streams instead of recording from an ended source, and a cancellation that lands after the microphone arrives rejects instead of falling back to video only.
- A take that finishes after its project was replaced is discarded instead of importing into the new project.
- A recorded take that relinks a missing asset now returns the relinked document entry, so placing it at the playhead uses an id that exists.
- A recording no longer imports with duration 0 when the browser cannot read the container duration, and the stored bytes are left unchanged.
- A take stops at the 480 MiB byte trigger and keeps the crossing and final chunks, so the saved stream stays decodable; a chunk that arrives after finalize is ignored. A chunk that would cross the 512 MiB ceiling is dropped, the take is saved from the chunks already recorded, and the dialog reports that its end may be missing.
- A failing or cancelled take still ignores the trailing chunk its stop emits, so a failed take cannot be resurrected.
- The recording limit uses a monotonic clock, so a wall-clock adjustment cannot stop a short take or delay the cap.
- A multi-file import keeps one project token for the whole batch, so a project replacement between files cannot redirect the rest of the selection.
- A denied microphone request still honors a dialog close and a shared display that ended during the prompt, instead of returning an ended video stream.
- Start ignores repeated clicks while a permission request is pending, so one take cannot construct two recorders.
- A denied permission or a recorder startup failure re-enables Start, so the dialog is usable without closing and reopening it.
- A denied device enumeration falls back to the default microphone and camera instead of raising an unhandled rejection.
- Closing the dialog while the screen microphone prompt is pending now stops the shared display immediately instead of leaving it capturing until the prompt resolves.
- A failed level-meter setup now closes its AudioContext instead of leaking it.
- The screen Microphone audio source is disabled with a reason when the browser has no getUserMedia, instead of letting the take fall back to video only after selection.
- A recording downloaded with Download a copy now re-imports with its verified duration, and an audio-only WebM is classified as audio even when the browser reports it as video.
- A video-only take records with a video-only MIME type. Firefox accepted the muxed `vp8,opus` request for a stream with no audio track, then emitted no data and never fired stop, which left the dialog saving forever. Camera takes with the microphone off and screen takes with no audio track were affected.
- A stop whose browser event never arrives finalizes with the bytes already buffered after 20 seconds, and a recorder that throws from stop still saves its chunks, so the dialog cannot sit in Saving with the take lost.
- An audio-only take whose container reports no readable duration now imports at its measured length. Firefox writes audio-only WebM without a duration and cannot seek it, so voiceover takes were refused before.
- A downloaded or relinked audio-only recording keeps its length on re-import. Firefox writes audio-only WebM without a container duration and cannot seek it, so the generic import used to attach it at 0.0 s; the decoded audio track now supplies the exact length when the container cannot be read.
- A take whose first chunk was already larger than the 512 MiB ceiling now explains that nothing could be saved, instead of leaving the dialog looking like it is still recording. A take the browser ends with no bytes also resets the dialog now.
- A session-only warning now names Download a copy as the recovery path instead of implying a recording can always be relinked.
- A screen take refuses an already-ended display before starting, for every audio source, not only when the microphone is selected.
- A voiceover placement that the timeline declines now reports Recording saved but not placed instead of Recording added.

## [0.26.0] - 2026-11-14

### Added

- Track groups name a set of lanes and select their members from the timeline header. The group menu batch-writes mute, solo (audio members only), visibility, and lock to every member, and the all-on/mixed rule turns every member off only when all are already on.
- A track can join an existing group from its context menu, leave it, or be grouped from the current selection with `Sequence > Group Selected Tracks`. Groups rename from the header chip and delete without touching their tracks or clips.
- The project brand kit saves strict `#rrggbb` colors with trimmed names and font family references. Saved colors appear as swatches beside the text color, shape fill, and shape stroke controls, and the plus button saves the current value.
- Graphics > Brand Kit manages the palette and font list. The Font picker lists brand families in their own group and renders a family this project no longer has as unavailable instead of failing the load.
- Local templates create a new sequence from text and shape clips. Three built-ins ship, and user templates save to IndexedDB with apply, rename, and delete. Applying installs a fresh compound sequence at the playhead and opens it as one undo entry.
- A template is parsed before any id is minted: version, unknown fields, duplicate track and clip ids, path-like names, colors, shape kinds, lane fit, and track/clip/text/duration limits all refuse whole.

### Changed

- The project format moves to version 8. `Project.trackGroups` and `Track.groupId` carry group membership, and `Project.brandKit` carries the palette and font references. A v7 project loads with neither surface, and a v8 file is refused by an older build.
- Hydration clears dangling group ids, keeps the first owner's members when a group spans sequences, drops a group left empty, and refuses duplicate group ids. Brand hydration drops invalid colors, duplicate ids or values, oversized palettes, and malformed font references with one warning.
- Group commands refuse a mixed-sequence selection and keep all members in one sequence. Removing a group clears membership, and compound creation and template application leave their new tracks ungrouped.
- Templates never store media or `Track.groupId`. Saving the current sequence keeps text and shape clips and drops the rest; applying mints fresh sequence, track, and clip ids plus one fresh link id per link group.
- Applying a template naming a font this project does not have refuses with that family named. Shape clips in a template use the same sanitizer and lane rules as the editor.
- The docs, test inventory, coverage scope, structure map, roadmap, and release record move with the release.

## [0.25.0] - 2026-11-13

### Added

- The text Inspector gains a Font control listing the built-in system families and the project's uploaded fonts. Selecting writes the existing `TextStyle.fontFamily`; a project font's display name can change without changing the generated CSS family its clips reference.
- Custom font upload accepts WOFF2, WOFF, TTF, and OTF files up to 8 MB. The file is checked by extension and header, hashed, staged as a `FontFace` that must load, and stored in the OPFS `fonts/<content-hash>` namespace before the font entry and clip family commit as one undo step.
- Project fonts load before the first preview composite and before export. A missing or corrupt file warns and falls back to Arial instead of failing the load. A project switch removes the previous project's faces before registering the new set.
- Removing a font leaves its bytes for Clean Unused Media and refuses while any text clip, compound text clip, or saved title preset still names the family. Undo restores the entry, and the active face keeps rendering.
- Four built-in animated text presets (Fade In, Slide Up, Pop, Slow Reveal) write ordinary opacity, position, or scale keyframes with documented easing. Applying refuses when a target property already has a curve and names that property.
- Shape clips support rectangle, ellipse, triangle, star, polygon, and heart, with fill, optional stroke color and width, rectangle corner radius, and star/polygon point count. Shapes use the normal transform, opacity, blend, effect, and keyframe surface, render through one shared path in preview and export, and take their gizmo and rotation origin from the generated path bounds. Real-path hit testing misses a triangle's empty corners and a star's notches.
- A bundled sticker picker inserts six local SVG stickers through the normal image import, so each gets a thumbnail, content hash, OPFS persistence, and an image clip at the playhead as one undo step. Nothing contacts a remote host.
- The Graphics menu gains the six shape insertion actions and the sticker picker. The Clip Inspector gains the Shape section and the Text Inspector gains the animation presets.

### Changed

- The project format moves to version 7. `Project.fonts` carries validated font metadata and `Clip.shape` carries a parameterized shape. A v6 project loads with no font library and no shapes, and a v7 file is refused by an older build.
- Hydration validates font ids, display names, generated families, content hashes, weights, styles, and duplicate ids. A malformed font entry drops with one warning; a duplicate id refuses the file. A CSS family that was not generated from the font id is rejected.
- Hydration validates shape kind, strict `#rrggbb` colors, stroke width, radius, and point count. A malformed shape clip drops with one warning. A shape that also carries media, text, a caption flag, a compound reference, a link, or retiming fields refuses the file.
- `setTextStyle` re-validates a font family through the shared safe CSS stack grammar, and `Clip.shape` clips are refused on text and audio tracks.
- Clean Unused Media, the live reference set, claim shards, storage usage, and Clear All Stored Media include the font namespace, so font bytes are protected and reclaimed by the same rules as media.
- Export waits for the project's fonts and reports a missing font as a warning instead of silently swapping it mid-render.
- The battery grows to 74 steps: a star shape with its path bounds and gizmo, a bundled sticker imported to the timeline, a text animation that writes a curve, and the built-in font picker.

### Fixed

- A background project-font load racing the export/preview retry no longer leaves an orphaned face: registering a family evicts the previously registered face first, so a later project switch removes it and a next project reusing the family renders its own bytes.
- Removing a project font now refuses when a text clip or saved preset names the family in a different letter case: canvas resolves families case-insensitively, so the guard compares folded on both sides.
- Starting an export no longer risks silent Arial fallbacks from a mid-export project switch: a keyboard undo that crosses projects (or a pending open installing) cancels the running export instead of swapping the font registry underneath it.
- A file export whose project changes while the save picker or createWritable() is pending no longer starts: the stale snapshot would load its fonts into the registry the live project owns, so the export stops and the unused stream is aborted.
- A translucent shape no longer double-applies its alpha where the stroke overlaps the fill: the shape paints at full opacity onto a scratch surface and composites once at the requested alpha.
- A font whose stored bytes fail to read warns and falls back to Arial instead of failing the project open or export that triggered the load.
- Uploading an oversized font is refused from its reported size before the bytes are read into memory.
- Shape clips now refuse a 3D LUT at both the command and hydration boundaries instead of storing a reference the renderer would ignore.
- The program monitor repaints when a project's fonts finish loading, so a paused frame no longer keeps the Arial fallback metrics after an open or a cross-project undo.
- A clip font size is clamped at hydration like a saved preset, so a finite-but-wild value in a project file cannot reach the canvas font or the shadow math.
- Typing in the Inspector's text field, or dragging a color picker, is one undo entry for the whole edit session instead of one per change event.
- Uploaded fonts can now be renamed and removed from the Inspector's font manager; removal still refuses while a clip or preset uses the family and names it.
- A font upload holds the media reservation across the whole read and parse, not only around the write, so a clean cannot run between them.
- A same-family font commit evicts the previous face like a normal registration, so a re-upload cannot leave two faces answering one family.
- A sticker URL uses only the file's basename and a sticker response must be an image within the size cap; the picker's tiles also support arrow-key focus.
- The docs now match the shipped behavior: the save contract is version 7 and mentions the font library, the seven 0.25.0 inventory rows sit in the inventory table, `media/stickers.ts` is in the coverage set, and the battery references say 74 steps.
- Reinstalling the same saved project during an export now cancels it: the export tracks the install generation (`projectEpoch`), not only the project id, so swapped font faces cannot silently change the running render.
- A click inside the Inspector text field no longer commits the edit gesture: the gesture is pointerless and now ends only on blur, so typing around a caret click stays one undo entry.
- The text position sliders commit from their pre-drag value, so one undo returns to where the drag started instead of its last preview frame.
- Removing a font compares parsed family tokens across the CSS stack: a reference that keeps the generated family with different fallbacks, quoting, or case still blocks removal, while a clip on plain Arial no longer blocks an unrelated font.
- Discarding a staged font upload no longer deletes the active face tracked for the same family, so a later project switch still unregisters the live face instead of orphaning it.

## [0.24.0] - 2026-11-13

### Added

- Visual clips rotate from -3600 to 3600 degrees. The authored value keeps its turns, so 720 stays two full turns in the numeric field and the curve; a non-finite value is refused and 0 collapses to an absent field.
- Horizontal and vertical flip are explicit booleans on the clip, not a negative scale, so scale keyframes keep their meaning and the preferred size stays positive.
- Rotation is animatable through the `rotation` property: it appears in the Effect Controls row list, the keyframe graph, per-property easing defaults, and the rotation curve is redistributed by split and trim like every other property.
- The program monitor shows a transform gizmo for the selected visual clip: drag inside the box to move, a corner handle to scale uniformly, and the top handle to rotate. Each drag is one transient gesture and one undo entry.
- A rotation drag on a clip with an existing rotation curve writes or updates the keyframe at the playhead instead of the static fallback. Move and scale use the same keyframe-when-animated rule as the Effect Controls sliders.
- The Clip tab adds a Transform section with a rotation field and the two flip toggles. Text clips move through their existing style position; every other visual clip moves through position X/Y.
- Rotation and flip render through one shared matrix in the preview compositor, the exporter, the effect pipeline, the matte renderer, and the text renderer, so a rotated or flipped clip matches in the file. Rotation sits after crop, chroma key, and track matte and before opacity and blend, and motion blur samples the rotated transform.

### Changed

- The project format moves to version 6. `Clip.rotation` is finite and clamped to ten turns each way; `Clip.flipX` and `Clip.flipY` accept only an explicit `true`. A v5 project loads with rotation 0 and no flips, and a v6 file is refused by an older build.
- Text rotation and flip turn around the measured text box center, not the canvas center, so left- and right-aligned lines do not orbit. Shadow padding is excluded from that origin. Text scale keeps the existing frame-center origin, so scaled text projects do not shift.
- The monitor gizmo accounts for the picture box (contain-fit source bounds, the measured text box, or the compound frame), position, scale, rotation, and the monitor's CSS scale. A locked lane renders no handles and refuses the drag.
- A rotation or flip edit on a locked lane is refused by the command layer like every other clip property edit.

### Fixed

- Join Clips refuses a pair whose static rotation or flip flags differ, so the next clip's transform is no longer silently discarded (keyframed clips already refused).
- Motion blur no longer collapses over a rotation-only ramp: the blur sample comparison covers the rotation channel, so a rotating clip with a nonzero shutter actually blurs in preview and export.
- Text with effects rotates around its measured text-box center, matching the effect-free path; media and compound clips keep the positioned frame-center pivot in all four composite sites (preview, export, and both motion-blur accumulations).
- The gizmo hides while the chroma-key eyedropper is armed, so monitor clicks reach the canvas sampler; its rotation handle falls back inside the frame when the outward position would leave the viewport.
- A gizmo drag writes keyframes at the captured drag-start time, a stale release cannot commit or cancel a replacement gesture, and leaving the clip mid-drag clears the stuck highlight instead of leaking drag state.
- Text drags (monitor and gizmo) divide the pointer delta by the captured scale, so scaled text tracks the pointer instead of drifting at scale speed.
- The rotation handle drag accumulates unwrapped angular steps, so circling the center adds real turns and crossing the half-turn cannot snap; bounds still clamp.
- Inspector number fields keep a stable identity during playback, preserve a focused draft, track the playhead while unfocused, and never commit on an unchanged focus-blur.
- Both flip toggles route through the lock-notice path like the rotation field.
- The effect-path rotation pivot measures text with the clip's own font on every context, so rotated text with effects or motion blur turns around its true box center instead of one measured in a stale ambient font.

## [0.23.0] - 2026-11-13

### Added

- Imported media now survives a reload. Bytes are stored in OPFS under `<project-id>/<content-hash>`, with a sidecar for the MIME type, and `MediaAsset.contentHash` records the revision. An open rebuilds the `File` and object URL before the project installs, so preview and frame-accurate export work without relinking. A sidecar that is missing falls back to the file extension with a warning.
- Every asset keeps its own revision hash, so relinking one saved copy writes a new hash and leaves another copy's bytes untouched. A relink writes the new bytes first and updates `contentHash` only on success; a failed write applies a session-only relink and clears the hash, so no saved project names bytes the store does not have.
- The project's claims directory is created with its first stored import, and an explicit save or open writes an immutable claim shard listing the hashes that copy may reference. Shards are never merged, so two saves cannot lose a claim, and Clean Unused Media keeps every claimed hash. A missing or unreadable claims directory disables content-hash deletion entirely.
- Clean Unused Media lists unreferenced stored files with their sizes, requires confirmation, and deletes only hashes outside the live doc, both history stacks, the autosave slot, and every claim. It reports the reclaimed size and re-reads references immediately before deleting, so a reference that appeared while the dialog was open survives.
- Every open tab holds the shared Web Lock `media-project:<project-id>`. Clean Unused Media drops that hold, takes the lock exclusively, and refuses to delete anything when another tab has the project open or the browser has no Web Locks.
- Clear All Stored Media is a separate two-step action that removes every stored file and the claims directory for the project, names that saved copies lose their media, and leaves the project and its clips intact.
- The media bin opens a Project Storage dialog with project usage, the origin storage estimate, a persistent-storage request, Clean Unused Media, and Clear All Stored Media. A quota, private-mode, or unsupported-OPFS failure degrades to a session-only asset with a warning instead of blocking an import.
- Freeze Frame captures the composited frame at the playhead through the shared compositor at project size, flattens it onto an opaque surface, and encodes a PNG. It refuses before encoding when nothing visible is under the playhead, when a visible source is offline, or when the active sequence cannot accept a new track.
- The frozen still imports through the normal media path, so it gets a thumbnail, a hash, and durable storage, then one batch adds the asset, a new video track at index 0 of the active sequence, and a 2 second clip at the playhead. The new track sits above the captured layers, so a locked source lane and a clip at the playhead cannot block or cover it.
- Freeze Frame is on the Clip menu and the clip context menu, and its availability is the same plan the action runs.

### Changed

- The project format moves to version 5. `MediaAsset.contentHash` is the only new persisted field; it is validated as exactly 64 lowercase hex characters, and a malformed, uppercase, non-string, or path-like value is dropped so the asset falls back to the missing state. A v4 project still loads with no hash and relinks as before, and a v5 file is refused by an older build.
- Autosave restores rehydrate before installing and write no claim, because the autosave slot is a live reference that Clean Unused Media reads directly. An explicit save still awaits its claim and fails rather than write a copy whose bytes are unclaimed.
- A project open that loses to a newer open, an autosave restore, or File > New revokes the object URLs it created and installs nothing.
- A project that already holds stored bytes but lost its claims directory stays in a claims-missing state: an empty replacement record is never written over lost claims, Clean Unused Media stays blocked, and an explicit save refuses until Clear All Stored Media resets the project.
- Clean Unused Media holds a same-tab clean flag across its reference snapshot and every delete, so an import, relink, Freeze Frame write, or rehydration that starts during the clean waits instead of rewriting a candidate hash.
- Media import, relink, Freeze Frame, and a project save capture the live project identity, and every await is followed by a check. A completion whose project was replaced is discarded instead of attaching bytes to the new project, and a save clears the degraded-clean flag only for the project it claimed.
- Discarding an autosave restore while it is still rehydrating prevents that restore from installing. A clear-all confirmation is bound to the named project and is dropped if the project changes.
- Clear All Stored Media also removes temporary, quarantine, and orphaned sidecar entries, and its reclaimed-byte report includes them.
- Clear All Stored Media holds the same-tab clean flag, waits for an in-flight media write before it snapshots the project directory, and runs the deletes under the exclusive project lock when this tab holds one. It refuses while another tab has the project open, and a failed delete is reported instead of an empty "Nothing to clear" result.
- Clear All Stored Media refuses without a matching shared hold for the project being cleared, and without Web Locks to coordinate with, instead of deleting without a cross-tab guard. Clean Unused Media likewise refuses a lock that names another project, so an undo that restored a different project without installing can never delete under the wrong coordination.
- A relink patch always carries `contentHash`, so a replacement without stored bytes clears the old revision instead of preserving it through the command assignment.
- Releasing the shared media lock retires any acquisition still waiting, so a torn-down hold cannot activate after teardown.
- An explicit save holds an independent shared lock on the snapshot project through claim publication, so an install that switches the active hold mid-save cannot drop the announcement the claim depends on.
- Undo and redo re-sync the shared media hold to the live project without installing, and the Storage dialog drops a refresh whose project changed or whose newer pass already started, so stale usage and candidates never publish under the wrong project.
- A relink patch that replaces the source but omits the hash clears the old revision at the command boundary, so no producer can keep bytes the store does not have through assignment.
- Reusing a prepared lock for the live project no longer leaks the registry hold, and releasing the media locks retires acquisitions still waiting.
- A failed claim-shard fallback publish removes its own partial entry instead of leaving unreadable claims that would block cleanup permanently.
- Concurrent same-tab cleans serialize instead of entering together, and a rejected shared-lock request no longer looks held, so exclusive work refuses instead of deleting uncoordinated.
- Freeze Frame no longer refuses when the only offline clip at the playhead is fully transparent: the offline scan skips clips whose evaluated opacity is zero, matching the compositor. A playhead with only fully transparent clips refuses as empty instead of encoding black.
- A failed content-hash delete during Clean Unused Media now surfaces as a cleanup failure instead of reading as "Nothing to clean".
- The Freeze Frame batch test executes against a source track locked before the batch runs, proving the still lands on its own new lane while the source clip is untouched.
- A relink that is refused or fails after its file was probed revokes the new object URL, in both the media bin and File > Import, so a locked-track refusal no longer leaves the blob URL allocated.
- Freeze Frame keys each resolved frame by clip plus local time, so two overlapping instances of the same compound sequence load their own source frames, and a failed source load releases its decoder element.
- A claim write fails closed when the claims directory is missing while stored bytes exist, and when an existing shard is unreadable, so an explicit save never publishes a shard beside lost or unreadable records. The claims directory is created only by the store's own preparation step.
- A failed replacement write restores the entry it quarantined only when its bytes still hash to the content hash, so a damaged entry is never resurrected under a valid name and a valid copy another writer promoted is kept.
- An open or restore prepares the incoming project's shared media lock while the live project keeps its own hold until the install commits. Each load owns a distinct prepared hold, so a stale load's cancellation or rejection releases only that load's hold and never another project's or a newer load's, and the boot document acquires its shared hold on mount even though it never installs.
- Freeze Frame revokes the probed still's object URL when the batch is refused or a later step throws, and keeps it only once the doc takes the asset.
- The Storage dialog reads references from the live store at delete time, refuses a clean when the open project changed before the deletes, returns to the ready phase when a destructive operation rejects, and resets an armed confirmation on every close or reopen.
- Removing an asset still never deletes stored bytes, because undo restores the entry; only Clean Unused Media and Clear All Stored Media delete, and clear-all is the only action that removes claims.

## [0.22.0] - 2026-11-13

### Added

- Close Gaps (Clip menu, and each track header's context menu) removes the empty time before every clip on a track in one action. It reads a crossfade overlap as occupied time rather than a negative gap, and shifts each clip's link partners by the same delta so picture and sound stay in sync. A conflicting delta, a partner that would start before zero, a new overlap on a partner lane, or a shortened transition refuses the whole batch, and sequence markers keep their absolute times.
- Join Clips merges two adjacent clips from one source, keeping the previous clip's id, source window, effects, markers, and selection. A reversed pair joins to the original source window. It refuses a gap or overlap, a different source, speed, or direction, a source discontinuity, an outgoing transition on either side, any clip or effect keyframe curve, text, compound, and any retained property that differs, naming the field. Linked groups join lane by lane as one atomic batch or refuse without a partial merge.

### Changed

- Both commands decide through one pure planner (`timeline-edit-plan.ts`) that the menus also read, so a clickable row can never be refused and a refused edit can never look available. The command catalog grows from 60 to 62 variants, each with its lock rule: Close Gaps checks the target lane and every partner lane, and Join Clips checks both groups' lanes before merging.

## [0.21.0] - 2026-11-13

### Added

- Audio-only export writes WAV (PCM), MP3 where the browser exposes an MP3 encoder, and M4A only with an AAC encoder. The path never opens a video encoder, refuses a silent timeline instead of writing an empty container, and backfills a streamed WAV header through the file sink.
- MOV and MKV join MP4 as video containers, using the same H.264 source and the existing AAC or Opus audio policy. MKV carries H.264/AAC without a VP9 path; MOV labels the Opus fallback because strict QuickTime players may not read it.
- Export options gain a video bitrate override, clamped to 0.5 to 40 Mbps, and a custom output resolution from 16 to 4096 pixels per side, rounded to even dimensions. The frame plan and compositor stay at project size; a different delivery size is contain-fitted into a second canvas with black bars, never stretched.
- Sequence Settings gains 16:9, 9:16, 1:1, 4:5, 4:3, and 21:9 canvas presets. They set the project dimensions only; clip positions stay absolute and are not moved or scaled.

### Changed

- The export dialog offers the shared container matrix, disables MP3 and M4A when their encoder probes fail, validates the size and bitrate before starting, and uses the matching extension, MIME type, picker type, filename, and result player for the chosen container. A silent timeline disables every audio-only container with a reason.
- The size estimate follows the chosen container and bitrate: PCM bytes per second for WAV, the 192 kbps audio track for MP3 and M4A, and the preset or override plus audio for video.

## [0.20.2] - 2026-11-11

### Changed

- The pair runs each leg as four independent shards by default (`PAIR_SHARDS=4`). Each shard is a separate battery process with its own browser session, results file, timing file, and log; mid-sequence shards rebuild their document with seeds that call the real step functions, and the strict verdict collapses the four console checks into the one registered row so both legs still require 70/70. `PAIR_SHARDS=1` keeps the registered sequential order as the rollback, and step 45 stays at position 45. The first four-shard map measured 198s and 200s; after moving `f05_blend_parity`, `f05_mute`, `f05_gain`, and `panels_double_click` to shard 4, the pair measured 163s, 164s, and 165s across three runs, with 70/70 on both legs and `PAIR_EXIT=0`.

### Fixed

- The shard 3 seed runs `f06_canvas` to reproduce the +100 temperature grade before splitting, so `f07_export` still proves the grade survives the project roundtrip instead of comparing a neutral first render against the cool one.
- `f07_prep` drops the opaque image that covered the graded video at the 0.6s sample, and `f07_export` asserts the reopened video is still at +100 and selects it by DOM Enter, so the export grade and LUT proofs exercise the video instead of the image.
- The pair's path collision check covers each shard's derived result, timing, and log paths, and the coordinator keeps result and timing paths containing spaces intact.
- Both runners reject an output path that aliases `BATTERY_SH` before any truncation. The standalone detached launcher also checks `LOG` against `dev.log` and, with `SHARDS=4`, every derived shard result, timing, and log before truncating it; the sharded runner rejects derived paths that alias one another, the aggregate outputs, `dev.log`, or `LOG`. The path-identity fallback resolves a final-component symlink chain and rejects a loop or unreadable link instead of treating the link name as the target.
- Cleanup closes only sessions this run recorded before launching, from an array, so a session name containing spaces survives and a validation failure cannot close an earlier run's session. The single runner now refuses `DETACH=1` when `setsid` is unavailable, matching the pair runner, instead of printing a pid for a child that never starts.
- The portable path fallback passes `--` to `readlink`, `select_clip_dom` quotes the clip id in its DOM selector, and shard child PIDs are tracked as an array alongside the session, output, and timing arrays.
- Shards and pair legs now run in their own process groups. Cleanup gives all shards one shared 3-second grace and both pair legs one shared 6-second grace, then kills and reaps any survivor, so a process that ignores `TERM` cannot keep running after `BATTERY_EXIT` or `PAIR_EXIT`; the longer pair grace lets each leg finish killing its own shard groups first. Both cleanup traps ignore further signals once started, and the pair signals a leg once through its group (the pid fallback applies only without a group), so a second `TERM` cannot abort a runner before it stops its shards. `battery.sh`'s `INT`/`TERM` trap also removes temp files and exits 130 instead of continuing the run, and an oversized `BATTERY_SHARD` is rejected before bash arithmetic can wrap it into a valid shard.

## [0.20.1] - 2026-11-11

### Changed

- The battery gains a concurrent dev + artifact runner (`bun run battery:pair`) with a strict pair verdict, a canonical `TIMING=1` per-step timing toggle, and removal of the stale `e2e/battery.timing.sh` copy. The pair starts only the standalone artifact server, requires both server-type log lines, refuses any collision across result, timing, runner, server, and pair log paths or an occupied port, validates the battery script before starting the artifact server, rejects a `DEV_BASE_URL` the dev leg cannot start and an `ART_PORT` outside 1-65535, logs one concise reason for every failed verdict condition, requires `setsid` before detaching, and keeps the detached launcher from printing a verdict. The single runner and the 70-step order and count are unchanged. The f05 blend step now drives its 12-frame sweep through the in-page `step_frames` helper, the panel close/hide/reset steps read one consolidated panel state and poll their geometry, and the e04/e05/e06 pickers poll the menu DOM. The measured median pair is 569s across three runs (568s, 572s, 569s), 51.2 percent below the 1166s median sequential baseline (1171s, 1166s, 1156s); all six runs were 70/70 on both legs, and the optimized runs ended with `PAIR_EXIT=0`.

### Fixed

- The battery validates `TIMING`, escapes menu names before the in-page query, falls back to sub-second timing when `EPOCHREALTIME` is unavailable, and polls the Inspector on close. The pair runner resolves symlinked output paths without `realpath`, normalizes `ART_PORT` before the dev-port comparison, rejects output-path collisions before truncating `PAIR_LOG`, rejects hardlinked output paths with `-ef`, and rejects configured paths that alias the fixed `dev.log` or `server.log`. It holds `PAIR_LOG` writes until path validation passes, bounds each artifact readiness request with a 3-second curl timeout, and signals each leg's process group so a terminated pair also stops the battery child before stopping the artifact server. It keeps no-setsid server cleanup in its own process group.

## [0.20.0] - 2026-11-09

### Added

- Shared media placement planner: lane drops and Source-monitor placements now build their batch through one pure `planMediaPlacement` path, with the add-media routes unchanged. The Clip menu and toolbar expose Add Edit (Ctrl+K) with no selection, splitting the tracks the playhead crosses; a selection keeps the existing selection-scoped split, and the clip context menu keeps its Split at Playhead entry.

### Changed

- Preview and export now build one shared audio shaping chain (EQ, denoise, panner, compressor), with the panner always created and placed before the compressor and the per-clip gain. Mono clips at pan 0 now reach the panner as mono and follow the equal-power center split (about -3 dB before compression) instead of the old duplicated-mono path. Compressed panned clips change level in both engines: mono panned drops about -4.83 dB at +/-0.5 and -6.02 dB at +/-1, stereo panned about -1.43/-1.87 dB at +/-0.5 and -2.63 dB at +/-1 in the measured matrix. Compression off at nonzero pan is unchanged; mono pan 0 is a preview-only correction when compression is off. The panner precedes the compressor because Chrome's compressor up-mixes mono to stereo when it precedes the panner.
- The autosave restore prompt now holds a typed `PendingRestore { doc, warnings }` parsed once at discovery. `readValidAutosave` returns that object, `parseAutosave` is gone, and `installProject` is the one project install path: it bumps the project generation, revokes proxies, calls `replaceDoc`, and clears the restore banner. File > Open, File > New, and the autosave restore all route through it, so no install can leave a stale banner behind.
- The menu, toolbar, and keyboard now dispatch their shared edit actions through one policy-free `executeAction` with an injected snapshot and callbacks. The executor returns command batches for the caller to apply; UI-owned dialogs, panel toggles, and help rows stay in the menu bar.
- Transient gesture bookkeeping now lives in one module-local `GestureSlot` instead of four scattered top-level variables, and the repeated post-commit normalization moved into `normalizeCommittedState` with an explicit mode. The per-path differences are preserved: `apply` still disarms a stale eyedropper and source selection, `undo`/`redo` clear the eyedropper, and `commitTransient` leaves both alone.
- The keyframe graph's dot drag math moved into the pure `keyframe-graph-gesture.ts` (`dragKeyframeDot`, `nudgeKeyframeTime`), and `useKeyframeGraphDrag` now owns the pointer id, transient token, and window listeners. Rendering, keyboard nudging, the bottom-edge resize, and the ease-handle drag stay in the panel; a dot drag is still one undo step.
- `placement.test.ts` covers lane resolution, sequence scoping, A/V pair assembly, source windows, finite-range clamping, and atomic refusals that leave the lane unchanged. `canSplitAllAt` is covered beside the link helpers, and the menu/toolbar behavior is locked through their render suites.
- `audio-chain.test.ts` covers the builder's graph edges, node order, finite clamps (NaN neutral, infinities at the bounds), and the mono center oracle. Chrome 151 routing counts and the full per-channel compatibility matrix (offline and live preview) are recorded in `docs/testing.md`.
- Persistence tests assert the typed return; the store covers the explicit clear; a runtime install test proves the epoch bump, restore clear, and previous-load invalidation; the media-pool source lock proves `installProject` owns the bump/revoke/replace/clear order and that the menu and shell delegate to it.
- `store.test.ts` covers the GestureSlot-only source lock and the normalization matrix: effective path prefixes, mixed and duplicate selections with dangling ids dropped, markers, source assets, and the apply/commit/undo/redo scopes, plus a regression that `commitTransient` preserves eyedropper/source state while `apply` clears it.
- `keyframe-graph-gesture.test.ts` covers the pure time/value mapping, mirroring, in-clip clamps of out-of-range stored times, zero-duration safety, and dB round-trip; the existing Effect Controls render suite still proves one undo step per dot drag.
- `action-context.test.ts` covers the browser-bound File > Open and File > Import failure toasts, including picker rejections and failures from the full import chain.
- `bun run check` stays green at 100 files and 2,302 tests. The 70-step dev and standalone artifact batteries pass 70/70 with `BATTERY_EXIT=0`.

### Fixed

- The no-selection split skips locked lanes and any link group with a locked member, so one locked crossing clip cannot refuse the otherwise eligible batch; the menu and toolbar stay disabled when every crossing group is locked.
- Placement routes now refuse a non-finite time with a clear "Placement time is invalid" toast instead of planning a batch whose clip would silently land at 0. This covers lane drops, new-track drops, Source-monitor placement, and add-media.
- The Link menu row now only links or merges, while Ctrl+L keeps the smart link/unlink toggle. A stale marker selection plus Shift+Delete still ripple-deletes the clip selection, and a project-load failure after installation starts is reported instead of being mistaken for a superseded load.
- The shared audio chain now treats a NaN pan or EQ gain as the neutral value (center, 0 dB) and clamps infinities to the band edge, instead of handing a non-finite value to a Web Audio parameter.

## [0.19.6] - 2026-11-09

### Removed

- Remove dead declarations from the editor state core, playback, and export layers, plus an unused `PanelShell` header prop. No runtime behavior changes.

### Tests and docs

- The architecture map drops the removed API entries. `bun run check` stays green at 95 files and 2,223 tests.

## [0.19.5] - 2026-11-09

### Security

- `bun audit` is clean. The last 15 dev-only entries clear through within-range
  `bun audit fix` bumps for `brace-expansion`, `minimatch`, and `picomatch`,
  plus one scoped override, `@typescript-eslint/typescript-estree>minimatch`
  at `^11.0.5`. The lockfile moves to `lockfileVersion: 3`, which Bun older
  than 1.4 cannot read; `vercel.json` installs Bun explicitly with
  `--frozen-lockfile` so a package/lockfile mismatch fails the deployment
  instead of re-resolving.

### Changed

- Bun moves from 1.3.14 to 1.4.4. No runtime dependency version changes and no
  editor behavior changes. `bun run check` stays green at 95 files and 2,223
  tests, and the dev and artifact batteries stay 70/70 with `BATTERY_EXIT=0`.
- Timing medians on the same dependency graph show no measurable change: the
  warm-cache install moved from 24 ms to 21 ms and one single-file vitest run
  from 822 ms to 823 ms.

### Tests and docs

- `docs/testing.md` records the clean audit, the scoped override, the v3
  consequence, and the explicit install guard. `ROADMAP.md` gains the
  deferred-maintenance tracker, deployment notes name the guard, and
  `LESSONS.md` records the release-commit composition lesson.

## [0.19.4] - 2026-11-07

### Changed

- Dev tooling moves within current majors: eslint 9.39.5, eslint-config-next 16.4.5, Vitest 5.1.0
  with coverage 5.1.0, jsdom 30.1.3, and Tailwind 4.3.5. Targeted overrides move `@babel/core`,
  `@humanfs/node`, `browserslist`, `flatted`, `source-map-js`, and `zod` to patched versions without
  changing runtime dependencies.
- New React hook lint rules from the refresh found four real ref and effect issues. The viewport hook
  now uses `useSyncExternalStore`, the editor boot retry resets in the click handler, and the reset
  tracker and handle drag keep ref reads out of render.

### Security

- The full Content Security Policy is enforced in production instead of shipped Report-Only.
  `script-src` still allows inline scripts, and `worker-src 'self' blob:` covers mediabunny's blob
  workers. Development and test keep the narrow `frame-ancestors`/`base-uri`/`object-src` policy, and
  the GoatCounter origin stays in `connect-src`.
- The audit drops from 62 entries to 15. The remaining `minimatch`, `brace-expansion`, and `picomatch`
  copies are nested dev-only packages under ESLint plugins and micromatch. Bun 1.3.14 does not support
  nested or version-scoped overrides, so a parent-scoped pin would force a cross-major version into
  `typescript-estree` or Vite; that fix is deferred to a Bun 1.4 tooling change.

### Tests and docs

- Header tests assert exactly one enforced `Content-Security-Policy`, no Report-Only header, the full
  production policy including `worker-src 'self' blob:`, preview `X-Robots-Tag`, the development and
  test narrow policy, and the GoatCounter origin.
- `bun run check` passes with 95 files and 2,223 tests. Coverage is 94.78 statements, 90.32 branches,
  96.71 functions, 96.84 lines.
- The dev and artifact batteries are 70/70 with terminal `BATTERY_EXIT=0`; the artifact run reused
  the standalone server.
- Deployment, SEO, testing, roadmap, and release notes are synced.

## [0.19.3] - 2026-11-06

### Changed

- The timeline has a 24-hour upper bound (`MAX_TIMELINE_SECONDS`). A previously accepted project with a
  finite clip end beyond the limit loads with the clip end clamped and a migration warning; a clip
  that starts past the limit, or whose clamped duration would fall below `MIN_CLIP_DURATION`, is
  dropped with a warning. A non-finite `start + duration` from two finite values (`1e308 + 1e308`) is
  dropped as overflow. The project-open toast and the autosave `Session restored` toast both surface
  the warning, and new add, move, trim, and caption commands refuse an over-cap end.
- Hydration validates `gain`, `transitionOut.duration`, `waveformPeaks`, `thumbnail`, and a known
  asset's `inPoint`, using the same validators as the relink command. The offline audio mix also clamps
  `inPoint` to the decoded buffer before `source.start`.
- Next.js moves to 16.4.5 with sharp 0.35.5 and postcss 8.5.23.

### Security

- Every response now carries `X-Content-Type-Options: nosniff`, `Referrer-Policy:
strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and an enforced `Content-Security-Policy`
  with `frame-ancestors 'none'; base-uri 'self'; object-src 'none'`. Production also ships the full
  resource policy as `Content-Security-Policy-Report-Only`, and `poweredByHeader` is off.
- Project thumbnails are accepted only as `data:image/jpeg;base64,` URLs under 512 KiB, at both
  hydration and relink. A crafted project can no longer make the media bin or filmstrip request an
  external host.
- The GoatCounter `count.js` script is no longer loaded on any route. Page views and custom events use
  one-way `sendBeacon` requests, so no third-party JavaScript runs in the app's origin beside the
  autosave. The shared sender honors `skipgc`, and a failed first-export beacon clears its marker.
- The footer and privacy page add a visible analytics opt-out, `#toggle-goatcounter` remains an alias
  on public pages, and Help > Analytics Settings opens the privacy control from the editor.
- Residual audit triage: no `next` or `sharp` advisory remains. Next pins postcss 8.5.23, nanoid
  3.3.19, and baseline-browser-mapping 2.11.35; the remaining source-map-js entry is build-only
  through Next's CSS pipeline. The flagged postcss 8.5.6, nanoid 3.3.11, and
  baseline-browser-mapping 2.9.15 copies are dev-only under `@tailwindcss/postcss` and `eslint`. The
  source-map-js 1.2.1 copies are build-only under Next's CSS pipeline and dev-only under
  `@tailwindcss/postcss`, `vitest`, `vite`, and `jsdom`. None is part of the client bundle or the
  standalone request path. The dev-tooling update stays a separate change.

### Tests and docs

- The suite moves to 95 files and 2,223 tests. New coverage locks the shared validators, the timeline
  migration and overflow drop, the warning surfaces, the offline `inPoint` clamp, the beacon sender,
  visit-scoped page views, the analytics opt-out, and the security headers.
- README, architecture, deployment, seo, design-system, testing, structure, and the roadmap are
  updated for the headers, analytics placement, and timeline bound.
- `bun run check` passes. Coverage is 94.78 statements, 90.34 branches, 96.71 functions, 96.84 lines.
  The 70-step battery passed 70/70 on both the dev server and the standalone artifact on 2026-11-06,
  each with terminal `BATTERY_EXIT=0`. The dev log shows `starting the dev server`; the artifact log
  shows `using the server already serving` with no dev-server start.

## [0.19.2] - 2026-11-05

### Fixed

- A user pause now repaints the paused frame at the playhead instead of leaving the frame that
  playback started on. It snaps the pause time to the last video frame the element presented, so the
  timecode and picture match instead of stepping back to the audio clock, and drops the cached still
  frame for the active clips before the repaint, so a frame left at an earlier playhead cannot flash
  before the new paused frame lands. Recovery, terminalization, sequence end, frame stepping, and
  teardown stop through the same non-painting halt, so they do not gain a decode or a second
  composite.
- A seek that keeps reporting `seeking` for more than two seconds no longer skips the element
  forever. `SEEK_STALL_MS` bounds the stall; the next sync retries the seek or the play call. This is
  a bounded retry guarantee, not a repair for a browser seek that can never land.
- Play warmup now refuses a tracked but ready frame. `finishIfReady` requires not seeking,
  `readyState >= 2`, and no tracked seek, so the clock cannot start on a picture the sync path is
  about to skip. `error` and the warmup timeout still resolve, and the timeout clears the dead entry.
- Seek tracking is cleared at every stop and before a paused seek. `clearSeekTracking` calls
  `endSeek` for each tracked element so the `seeked` listener attached by `beginSeek` is removed,
  then clears the stall stamps. A paused `drawStill` also drops play-path tracking before it
  positions an element, while keeping the one-shot repaint listener that reads the current playhead.

### Tests and docs

- The suite moves to 93 files and 2,180 tests. Eleven new regressions cover the stall-bound retry, pause
  cleanup while playing, during play warmup, and at the sequence end, the tracked-but-ready warmup
  guard, a user pause snapping to the last presented frame and dropping a stale cached frame before
  the repaint, `drawStill` clearing
  play-path tracking, a superseded paused seek repainting the current playhead, a pause painting the
  requested WebCodecs frame when it lands, a stalled seek retried and its landed frame painted, and a
  pause after a decode-recovery skip leaving the pending WebCodecs frame as the paint owner.
- `bun run check` passes. Coverage is 94.67 statements, 90.25 branches, 96.56 functions, 96.76 lines.
  The 70-step battery passed 70/70 on both the dev server and the standalone artifact on 2026-11-05,
  each with terminal `BATTERY_EXIT=0`.
- Manual verification used the committed `sample-video.mp4` for the transport smoke test, then the
  15-minute `First-Person Ice Climbing up a 400ft Frozen Canyon.mp4` from Downloads for the
  pause/resume flash. Canvas sampling showed the 00:00 frame hash returning after pause before the
  cache drop, and the fixed build no longer showed that hash after any pause. The stuck-seek trigger
  itself remains covered by the mocked regressions.
- Docs updated: README, architecture, flows, testing, structure, deployment, seo, roadmap, and this
  changelog. The version atomically moves to `0.19.2` in `package.json`, `src/lib/releases.ts`, this
  changelog, and the roadmap.

## [0.19.1] - 2026-11-04

### Fixed

- An audio-only decode failure, including the audio half of a linked A/V pair, now recovers in place
  instead of pausing the preview and skipping six seconds of the timeline. A repeated failure mutes
  that clip and shows a toast, so the picture keeps playing. An unsupported source or an aborted load
  is muted at once, and the toast names the cause instead of calling every audio error a decode
  failure. The audio toast is emitted from the preview's `onMediaError` wiring and never enters the
  shared notice, so it cannot clear a picture-damage notice that is already showing. The skipped-media
  overlay also clears shortly after the playhead passes the skipped range, including when playback
  stops at the sequence end, instead of lingering until dismissed.
- A reloaded video element is now parked on the committed keyframe before the decode-recovery commit
  check. The paused WebCodecs path never touches that element, so without the seek the check saw the
  zero `load()` leaves behind and terminalized a recoverable GOP. A real 15-minute H.264 file that
  failed at 01:58.5 now skips to 02:04.3 and resumes playback.

### Tests and docs

- The suite moves to 93 files and 2,169 tests. The new regressions cover a committed skip clearing
  when playback stops at the sequence end, an unsupported audio source muting without a reload, and
  audio recovery continuing beside an in-flight video recovery. The audio-toast test now asserts
  cause-specific copy, and the WebCodecs regression still drives a scrub sink and makes the reload
  reset the element to zero.
- Real-file verification used the 132.9 MB ice-climbing H.264 file. Seeking to 02:00.0 produced
  audio decode errors only and no overlay, while 01:58.5 skipped to 02:04.3 in the editor, resumed
  playback to 02:07.8, and cleared the notice. The full 15-minute playback was not run.
- `bun run check` passes. The 70-step battery passed 70/70 on both the dev server and the standalone
  artifact, each with terminal `BATTERY_EXIT=0`.
- Docs updated: README, architecture, flows, testing, structure, roadmap, and this changelog. The
  version atomically moves to `0.19.1` in `package.json`, `src/lib/releases.ts`, this changelog, and
  the roadmap.

## [0.19.0] - 2026-11-04

### Changed

- **Premiere-style panel model.** Panels are now visible or closed, with no collapsed-strip state.
  Every desktop panel header has a menu with `Close Panel`, and the Window menu remains the restore
  path. `Reset Workspace Layout` restores the full default layout.
- **Panel header menus.** The shared `PanelMenu` closes its own panel, keeps focus on the next panel
  trigger in DOM order, and leaves Escape and outside-click focus restoration to Radix. The old
  collapse chevron and strip are gone.
- **Program Monitor header.** The Program Monitor is wrapped in `PanelShell` with a `Program Monitor`
  title and close menu. The canvas, scopes, and transport stay inside `PreviewPanel`, and the compact
  mobile layout keeps its headerless monitor.
- **Row reclaim and empty state.** Closing the last panel in the upper row unmounts that row and gives
  its height to the bottom row, and closing the last bottom panel does the reverse. Closing all six
  panels shows a muted empty state that points at `Window` and `Reset Workspace Layout`; the menu bar,
  toolbar, and status bar stay mounted.
- **Panel bounds.** Captions and the vertical Timeline share are constrained to their persisted
  `PANEL_BOUNDS` while both panels in the group are visible; solo groups still fill their row.

### Fixed

- Old workspace payloads with a `collapsed` flag load without it, and old collapsed-strip sizes clamp
  to the panel minimum instead of restoring a tiny panel.

## [0.18.0] - 2026-11-01

### Added

- **WebCodecs scrub preview.** Paused and scrubbing frames now come from a mediabunny `CanvasSink`
  in a module worker, with one decode in flight per clip, the latest target winning, and the last good
  frame kept on screen. Playback and audio stay on the existing `<video>` elements, and browsers
  without WebCodecs keep the old seek behavior.
- **Scrub recovery notice.** WebCodecs gets one retry from the preceding keyframe. If both attempts
  fail, the clip falls back to its own hidden `<video>` with a separate three-attempt counter, then a
  neutral "Preview catching up" notice. A normal scrub can no longer be reported as damaged media.
- **Drag-to-create tracks.** Dragging a clip into a same-kind gap creates a track at that boundary;
  dragging above the top video or below the bottom audio creates a track at that outer edge; a
  mixed-kind gap moves to the nearest compatible lane. The release commits the new track and the
  clip moves as one undo step.
- **Track auto-naming.** `Track.autoName` distinguishes editor names from custom names. Audio
  renumbers top-to-bottom (`A1`, `A2`) and video bottom-to-top (`V1` at the bottom). Custom names are
  preserved and do not consume a number. Legacy files without the flag treat a `^[VAT]\d+$` name as
  auto, so such a name may renumber once until it is renamed.
- **Inspector graph editing.** Keyframe dots drag vertically to change value and horizontally to
  change time, dB rows keep their display mapping, and a bottom handle resizes the graph per property.
  The height lives in the workspace store and never enters undo history.
- **Filmstrip frame cache and progress.** Thumbnails are cached per asset and source time, so a split
  reuses the frames it already has and decodes only the missing cells. Reuse accepts the nearest
  frame within half a cell inside the clip's source window, and the first generation decodes one
  visible tile ahead, so a split is a cache hit. The visible part of a long clip is generated at
  layout density instead of stretching a 4,096px strip; an off-screen clip gets a bounded head tile
  rather than its whole width. Per-clip plus timeline header progress bars show `Thumbnails 12/24`
  after 300 ms.

### Changed

- **Unlink keeps the video visual.** A waveform is drawn only on audio tracks and `audioOnly` clips,
  so an unlinked video half keeps its filmstrip instead of growing an embedded-audio waveform.
- **Audio track order.** The plus button and `addTrack` append audio below the existing audio tracks;
  video still prepends above the existing video tracks.
- **Pen height.** The timeline automation plot uses the full clip height, the visual dot center reaches
  the clip edge, and the 12px hit target stays inside the clip at the endpoints.
- **Drag performance.** A move now sends one transient batch for the dragged clip and every partner,
  caches snap points and lane boxes until a scroll or resize, and skips the paused-preview refresh
  during transient frames. The menubar, toolbar, media bin, and dialogs keep rendering the
  pre-gesture doc while a drag is live, so a pointer frame only re-renders the timeline, preview,
  and inspector. The five-run 1080p benchmark now sits at 16.7 ms median and 20.2 ms p95.
- **Sample media removed.** The "Load sample media" button, `sample-media.ts`, the sample fetch and
  hydration helpers, and `public/samples/` are gone. The UI battery imports the committed fixtures in
  `e2e/fixtures/` through the media bin's file input. Restored projects that referenced the old sample
  assets now show them offline until relinked.

### Fixed

- A split no longer blanks both filmstrips or waits for a full regeneration.
- A WebCodecs fallback now hands the frame back to its `<video>` once the seek lands, a scrub retry stays on
  the neutral-notice path, and filmstrip decode or progress failures no longer blank the strip or leave
  stale bars.
- A scrub no longer clears the preview to black while a seek is pending.
- Playback no longer opens on a black canvas: Play warms the active elements before starting the
  clock, and a resume at the parked position no longer restarts a decode.
- After a paused scrub or a decode-recovery skip, the linked audio and video halves start together
  instead of the audio running ahead while the picture catches up.
- Play now waits out an in-flight seek and corrects a stale position before starting the clock, so a
  paused seek cannot resume at the old frame.
- A stalled worker keyframe retry now times out with the rest of the attempt, letting a later
  request, including a replacement URL, run instead of blocking the clip forever.
- A stalled thumbnail decode now times out instead of holding the only filmstrip job lane, and its
  late frames are closed. Thumbnail cache reset also clears its per-asset bookkeeping.
- Paused scrubbing of a sub-frame-rate clip now uses the parked element pair, so a slow clip keeps the
  blended frame the playback and export paths use instead of one WebCodecs frame.
- A paused blend clip no longer waits for a WebCodecs frame it never requests, and its element is not
  recorded as a scrub fallback while the sink is available.
- A thumbnail track lookup that times out or is reset now disposes the Input that run created, so a
  late lookup cannot register a dead Input or keep decoding after the run is over. A drop or reset
  resolves that stale decode silently; timeouts and genuine decode failures still reject.
- A released scrub drops its in-flight frame instead of caching or delivering it, and a clip source change
  no longer discards the incoming asset's filmstrip cache or leaves the old one behind.
- A released scrub-worker open no longer rejects the next request for the same asset; a fresh attempt
  starts instead.
- A queued scrub for a second URL no longer turns stale when the first URL is released; the release
  epoch is stamped when the request is dequeued.
- A scrub open or decode timeout now releases its decoder Input, and a released worker decode is
  rejected so its pending request and late frame cannot leak.
- A thumbnail decode that finishes after a drop or relink no longer repopulates the old URL or evicts
  the new URL's cache.
- Dragging a clip vertically no longer silently does nothing.
- Long clips no longer stretch a 4,096px filmstrip across the whole timeline.

### Tests and docs

- The suite moves to 93 files and 2,132 tests. New tests cover the per-clip scrub queue and its
  release/reset epochs, the worker's released-open, hung-open, and in-flight-frame handling, the
  worker transport's released-request cleanup, the thumbnail cache's late-decode guard, timed-out, dropped, and reset Input ownership with silent stale cancellation, paused blend preflight and fallback marking, track
  renumbering and hostile hydration, drop boundaries, the full-height Pen, vertical Inspector
  dragging, and viewport filmstrip tiles.
- The battery keeps its 67 steps, imports fixtures instead of the removed sample button, and captures
  the fixture File for the blend-parity reference decoder. The final dev and standalone artifact runs
  both pass 67/67 with terminal `BATTERY_EXIT=0`.
- The three fixture files are committed in `e2e/fixtures/` with a provenance note that records the
  unverified origin. The 15-minute climbing file stays manual only.
- The landing-page capture is recaptured at 1921x1079 from the 0.18.0 Climbing-Vlog project, and the
  product-showcase alt text now describes its filmstrips, two audio tracks, text track, and Effect
  Controls inspector.
- Docs updated: README, architecture, flows, structure, testing, design-system, seo, deployment, and
  this changelog. The version atomically moves to `0.18.0` in `package.json`, `src/lib/releases.ts`,
  this changelog, and the roadmap.

## [0.17.0] - 2026-10-31

### Added

- **Landing page redesign.** The home page now follows the 0.17.0 reference: an angled CSS timeline
  hero on an offset back plate, with a right-side orange rim, a concentrated bottom-right glow, and a
  lavender "Your edit, in real time." note with a violet arrow, a four-item feature strip,
  a product showcase with the real `public/screenshots/editor.png` capture, a full-bleed gradient
  tools band with drifting coloured particles, a privacy panel with a redrawn gradient shield, a
  minimal scroll cue under the feature strip, a visible FAQ after privacy, and a CTA that closes the
  page with a slowly rotating warm gradient border and a brighter highlight band. The desktop shell
  is 1288px wide so the content matches the reference's 1240px content column.
- **Animated primary CTAs.** The header, hero, and closing "Open editor" buttons rest as cream pills
  with a rose rim and a dark inset ring. Hover or keyboard focus floods the fill to solid rose, pops
  the rim outward as a fading ring, and switches the label to cream late enough that it never blanks
  during a fast hover. Nothing shifts: the header and hero are text-only, and the closing CTA keeps
  its single arrow. Reduced motion keeps the state change instant.
- **FAQ redesign and disclosure.** The FAQ is a two-column section after privacy with five questions,
  including an honest explanation of optional GoatCounter analytics. The FAQPage JSON-LD remains
  because the questions stay visible on the page.
- **Accurate local-first copy.** The hero note, footer tagline, privacy body, and "No media servers"
  card keep the local-media promise. The page no longer claims "no tracking" or "no data sent" while
  GoatCounter is optional.
- **Real contact email.** The footer uses `CONTACT_EMAIL` from `src/lib/seo.ts`.

### Changed

- **Header and footer.** The shared public chrome uses the 1288px shell, a 40px wordmark, a gradient
  Open editor CTA, the real contact email, the "© 2026 videoh. By VectorMedia for everyone." credit,
  and the local-media tagline.
- **SEO.** `SITE_DESCRIPTION` now leads with the browser editor, multi-track timeline, local media,
  and MP4 export. `LAST_CONTENT_UPDATE` moves to 2026-10-31, and the FAQ adds the analytics question.

### Fixed

- **Responsive and reduced-motion edge cases.** The privacy heading wraps below `xl` and the left
  column widens at `xl`, so it never clips at 390px or overlaps the panel, the tools heading wraps
  below 360px instead of clipping, the tools tiles shrink to their grid tracks, the scroll cue jumps
  instantly when reduced motion is requested, and the CTA ring pop no longer runs under reduced
  motion.

### Tests and docs

- The suite moves to 90 files and 2,050 tests. New coverage locks the FAQ-before-CTA order and the
  redesigned landing sections.
- `bun run check` passes. The final dev and standalone artifact batteries both pass 67/67 with
  terminal `BATTERY_EXIT=0`.
- Docs updated: README, architecture, flows, structure, testing, seo, design-system, roadmap, and this
  changelog. The version atomically moves to `0.17.0` in `package.json`, `src/lib/releases.ts`, this
  changelog, and the roadmap.

## [0.16.4] - 2026-10-31

### Added

- **Decode recovery.** A `MEDIA_ERR_DECODE` error now pauses the preview, reloads the errored
  element with `load()`, asks `media/keyframes.ts` for the next verified keyframe from the
  element's effective URL (the proxy when one is active), and seeks past the damaged GOP.
  Reversed or ramped clips and audio-only elements use a bounded six-second source-time nudge
  mapped through `clampedClipLocalTime`. Recovery resumes when it was playing, is single-flight,
  and is bounded to three attempts. A successful skip shows a persistent overlay with the skipped
  range; a terminal failure shows "Damaged media" and asks for a re-encode or trim. The overlay
  clears on Dismiss or a seek outside the failed range.
- **Recovery ownership.** Recovery records the project epoch, element, and user-action epoch, so a
  project replacement that reuses a clip id is still synced and its error deferred, a user pause
  discards deferred work, and a seek or play drains it for the new position. An ordinary doc edit
  refreshes the paused preview without cancelling recovery or clearing the notice.
- **Audio-only elements.** `audioOnly` clips and audio assets now use an `<audio>` element instead
  of a `<video>` element, so linked audio no longer decodes the video stream or fails on the same
  damaged GOP. A parked blend partner is released when a clip becomes audio-only.

### Changed

- **Zoom floor.** `PPS_MIN` drops from 10 to 1 px/s, enough to fit a 15-minute sequence. A shared
  `nextZoomPxPerSec` helper keeps every zoom step moving at the new floor, so Zoom In no longer
  traps at 1 px/s. The toolbar, View menu, keyboard, and Ctrl+wheel all use it, and the ruler
  still resolves a readable step at the new floor.
- **Paused play.** Pressing play after a paused seek no longer re-issues the same seek, so the
  element does not drop to `readyState 1` and the monitor no longer flashes black and silent.
  `refreshPausedPreview` uses `core.refresh` instead of `core.seek`, so a doc edit repaints
  without cancelling recovery or clearing the notice.

### Fixed

- **Pool teardown.** Releasing an element detaches its error listener and drops the map entry
  before best-effort teardown, so a teardown `load()` cannot report a phantom decode. A throwing
  `removeAttribute` is contained and the element is still removed. Relative source URLs are reused
  correctly, and an audio-only clip releases a parked video partner.
- **Partner latch and paused repaint.** A latched blend partner is no longer used by `blendFor`,
  so the monitor falls back to the primary frame instead of a stale presented frame. `drawStill`
  handles element errors after the paint, so a terminal error repaints `failedFrom` without a
  nested draw leaving the canvas on the pre-error time.
- **Audio source-node teardown.** `releaseClip` uses the element the chain was built for, and an
  element swap disconnects the old source node. A relink or an already-released element can no
  longer leave stale wiring feeding a dead chain.
- **Recovery edge cases.** A code 4 on an existing record preserves `failedFrom` and merges its
  timeline range without shrinking; a reverse clip merges in timeline time; a deleted clip drops
  its recovery record, notice range, and deferred error; a terminal element is not resolved by the
  compositor and its blend partner is paused or released. A clip removed or retimed during a
  pending resume no longer emits a stale notice, and a retimed clip drops its stale record. A
  near-start keyframe is forced to the element instead of being accepted at the reload position.
  An unexpected recovery throw is logged as `[playback] decode recovery failed`.

### Tests and docs

- The suite moves to 90 files and 2,049 tests. New coverage includes the keyframe lookup module,
  recovery single-flight and terminal paths, deferred errors, project replacement, pause, seek,
  and play cancellation, reverse and ramped clips, audio-only elements, pool identity and
  teardown, the decode overlay, the store's clip-owned clearing and project epoch, the 1 px/s zoom
  floor and its step helper, and the paused-play seek removal.
- The dev and standalone artifact batteries both pass 67/67 with terminal `BATTERY_EXIT=0`.
  `bun run check` passes. The actual 127 MB ice-climbing file was exercised in a browser: the
  neutral overlay copy, skip and resume, persistent notice, seek-out clearing, the A/V pair, the
  1 px/s zoom floor, and the keyframe lookup around 0.7 s all behaved as designed.
- Docs updated: README, architecture, flows, structure, testing, seo, and the roadmap. The version
  atomically moves to `0.16.4` in `package.json`, `src/lib/releases.ts`, and this changelog.

## [0.16.3] - 2026-10-29

### Fixed

- **Volume graph dots.** The Clip tab and Effect Controls volume graph now plots its dots with the
  same dB mapping as the curve and the easing handles. A unity keyframe sits on the 0 dB line instead
  of halfway up the old linear gain box, so the point and its curve can no longer disagree.
- **Ctrl/Meta shortcut fall-through.** A Ctrl- or Meta-modified key that matches no editor combo no
  longer reaches the single-key map. Ctrl+P no longer selects the Pen while the browser opens print,
  Ctrl+B no longer switches to Ripple Trim, and Ctrl+D no longer duplicates. Shift+letter shortcuts
  still work.
- **Preview-hidden panel desync.** With the Program Monitor hidden, Media and Source are no longer
  collapsible. The pair fills the row, so the survivor cannot absorb a collapse, and a stale
  collapsed flag no longer renders a ghost strip or a dead chevron. Reset Workspace Layout restores
  the preview and the chevrons.
- **Tool changes during a gesture.** The toolbar now waits for a live transient or a pending
  automation press before switching tools, matching the keyboard rule. A mid-drag click cannot show
  one tool while the in-flight closures run another.
- **Time-remapped slip.** `setClipInPoint` refuses a clip with a `timeScale` curve with the same
  message as the slip planner, instead of reporting a linked-window mismatch.
- **Dots-only volume line.** A solo video under the Pen keeps its volume dots live but hides the
  volume line, so only the opacity curve is drawn.
- **Relink patch boundary.** `relinkMedia` rebuilds its patch from a media-details whitelist, rejects
  identity fields, symbol keys, accessors, `null`, hostile values, and a whitespace-only URL, copies
  waveform peaks, and requires a usable resulting URL before clearing `missing`. A non-undefined
  source handle must pass the browser-side `isNativeFile` guard, so a direct command dispatch cannot
  install an unvalidated handle. The bundled-sample hydration uses the same sanitizer before merging
  its patch, while still keeping a load one undo step.
- **Export frame and audio caps.** A project with an enormous duration now fails the export with a
  clear `Timeline is too long to export` error instead of looping forever. The frame count is capped
  at `EXPORT_MAX_FRAMES`; the stereo audio mix is capped at `EXPORT_MAX_AUDIO_SAMPLES` (30 minutes at
  48 kHz, about 691 MB) and rejected before `OfflineAudioContext` allocates the buffer.
- **Hostile track mute.** Track `muted` hydrates only from an explicit `true`, matching solo and
  lock. `"yes"` and `2` no longer read as muted.
- **Locked drop destination.** A drop over a locked lane now refuses the whole drag with a
  `Track locked` notice naming the lane, and rolls back any earlier transient time shift. A locked
  partner destination refuses the same way.
- **Tenths undercount.** Time formatting absorbs a computed total just below a tenth with a fixed
  1e-9 second tolerance, so `0.3 - 0.1` reads `0:00.2` while a real sub-tenth stays `0:00.1`.

### Changed

- **Lock message.** `TrackLockedError` and the locked-drop toast share `trackLockMessage`, so the
  command layer and the UI cannot drift.
- **Upper-row layout observer.** Removed the tautological `!hidden.preview` terms after the early
  return and corrected the comment. The preview's auto remainder is what makes the fixed shares
  meaningful; a media/source divider resize is not persisted while it is hidden.

### Tests and docs

- The suite moves to 89 files and 1,967 tests. New tests cover the volume dot mapping, the Ctrl/Meta
  gate, the toolbar gesture guard, the preview-hidden pair, the relink patch boundary and native
  handle guard, strict mute hydration, the locked destination and its rollback, the tenths
  tolerance, the export frame and audio caps, and the parity fixture's demo structure.
- The UI battery grows to 67 steps with `panels_preview_hide`, and both the dev server and the
  standalone artifact pass 67/67 with terminal `BATTERY_EXIT=0`.
- `bun run check` passes. Coverage is 94.89 statements, 90.62 branches, 96.66 functions, and 96.89
  lines.
- Docs updated: README, architecture, design system, flows, structure, testing, deployment, AGENTS,
  and the roadmap. The version atomically moves to `0.16.3` in `package.json`,
  `src/lib/releases.ts`, and this changelog.
- Planning docs retired: the `PLAN-*.md` set and the parity index were removed. Their durable
  outcomes live in the release entries, the roadmap, and the docs set; AGENTS and the
  implementation-discipline skill no longer point at plan files.

## [0.16.2] - 2026-10-29

### Changed

- **Inspector above the timeline.** The desktop workspace now stacks the inspector in the top row
  beside the media, source, and program monitor panels. The timeline and Captions share the
  full-width bottom row, so the inspector no longer shortens every timeline lane. The inspector's
  height follows the top row, and its Clip and Effect Controls content scrolls inside the panel.
  Its left resize handle, collapse strip, persisted width, Window menu toggle, and Reset Workspace
  Layout behavior are unchanged. The timeline gives up width only while Captions is open.
- **Hero capture.** `public/screenshots/editor.png` is recaptured at 1600x1000 from the standalone
  build with the new stacked layout. It keeps the nine-track parity demo, the selected `V1` clip's
  opacity graph, the Pen active, and the `A2` volume envelope. The hero alt text and the design
  system description now name the inspector above the full-width timeline.

### Fixed

- **Solo panel collapse crash.** A panel alone in its row no longer offers a collapse control and no
  longer calls the library's one-panel collapse path. That path threw
  `Previous layout not found for panel index -1` when the Timeline was collapsed with Captions
  hidden. A persisted collapsed flag is cleared when a panel becomes solo, and the bottom-row
  observer no longer stores a forced Captions width while either bottom panel is collapsed.
- **Short timeline lanes.** When the sequence is shorter than the timeline panel, the ruler and the
  track lane backgrounds now extend to the visible right edge instead of ending in a black strip.
  The content width is raised to the measured lane viewport, so a wide window fills correctly at
  every zoom level.

### Tests and docs

- The suite moves to 89 files and 1,926 tests. The layout lock now asserts the inspector renders
  between the top-row workspace and the full-width bottom row, that the inspector keeps its scroll
  containers, and that a solo panel loses its collapse control while a stale collapse flag clears.
  The timeline geometry test stubs a wide viewport and asserts the lane and content widths reach it.
- `bun run check` passes. Coverage is 94.87 statements, 90.47 branches, 96.65 functions, and 96.92
  lines. The full dev and standalone artifact batteries pass 66/66 with terminal `BATTERY_EXIT=0`.
- Docs updated: README, architecture, design system, testing, deployment, roadmap, and the
  inspector-placement notes.
  The version atomically moves to `0.16.2` in `package.json`, `src/lib/releases.ts`, and this
  changelog.

## [0.16.1] - 2026-10-28

### Changed

- **Public hero capture.** `public/screenshots/editor.png` is a fresh 1600x1000 capture of the full
  parity demo instead of the default sample project. It shows nine tracks with sampled filmstrips,
  linked A/V badges, the `A2` volume envelope, the selected `V1` clip's opacity keyframes, the Pen
  active, and the Effect Controls opacity graph. Source and Captions are hidden, playback is paused,
  and the playhead sits at 2.7s, matching the reference capture state. The hero alt text and the
  design-system description match the new image.
- **End-to-end coverage.** `e2e/battery.sh` grows from 63 to 66 steps. The new steps reset to a sample
  project and prove ripple trim (the later clip shifts, the linked audio twin on `A1` does not), slip
  on a standalone audio clip (the in point moves, start and duration do not), and the Pen (a curve
  click adds one opacity point, one undo removes it, and the clip geometry is unchanged).
- **Final parity audit.** The 1600x1000, 1280x800, 1024x768, and 390x844 layouts were checked against
  the local reference. No open visual gap remains outside the intentionally different media content.
  The local reference folder is retired.

### Fixed

- The previous hero capture showed the default sample project with the Source monitor visible, while
  the design-system doc described the parity demo and an opacity graph. The new capture matches the
  documented state, so the image, alt text, and doc no longer disagree.

### Tests and docs

- The suite stays at 89 files and 1,924 tests. The full `bun run check` passes, coverage is 94.87
  statements, 90.5 branches, 96.65 functions, and 96.92 lines, and the 66-step battery passes 66/66
  with terminal `BATTERY_EXIT=0` on both the dev server and the standalone artifact.
- Four pre-existing battery reds on the short headless viewport are fixed at their cause: the
  Clip-tab gain step reads the slider's `aria-valuenow` instead of a `200%` label that became a dB
  readout in 0.13.0, the project-settings steps scope their spinbuttons to the Inspector instead of
  the hidden export dialog, and the relink step scrolls its media card into view, requires a new
  clip, and polls for the reopened clip.
- Docs updated: AGENTS, roadmap, design system, structure, testing, SEO, deployment, and the audit
  results. The version atomically moves to `0.16.1` in `package.json`,
  `src/lib/releases.ts`, and this changelog.

## [0.16.0] - 2026-10-28

### Added

- **Keyframe Pen (`P`).** The Pen edits the selected clip's automation curve directly on the
  timeline. Audio clips expose volume; video, image, text, and compound clips expose opacity. Click
  the curve to add a point at the interpolated value, drag a dot to change its time and value,
  Alt-click or press Delete/Backspace to remove, and nudge time by a frame or value by one step with
  the arrow keys. A press only becomes a drag after 3px, every gesture is one undo entry, and
  pointercancel restores the base document. The Pen never moves or trims the clip: body and edge
  presses only select.
- **`AutomationEnvelope`.** The `VolumeEnvelope` is generalized into one property-driven
  component. Volume keeps the dB domain, opacity uses 0..1, and both share the same sampling, hit
  path, 12px dot target, trim inset, lazy threshold and transient protocol. There is no second
  overlay implementation.
- **`pen.ts`.** Pure helpers for property selection, value sampling, display mapping, add (with
  one-frame replacement), remove and nudge. They clamp hostile times and values, treat a hostile
  fps as exact-time dedupe, and never mutate the clip; `setClipKeyframes` remains the only write
  path.
- **Pen render rules.** A selected clip shows a flat curve while the Pen is active so the first
  point can be added. Without the Pen, opacity appears only when opacity keyframes already exist;
  volume keeps its visibility rule. A solo video with embedded audio edits opacity with the
  Pen, while its volume envelope stays directly draggable through its dots. Locked lanes refuse.

### Changed

- `EditorTool` grows from select/razor/ripple/slip to include `pen`. The toolbar adds the Pen
  button after Slip, the shortcuts dialog and README list `P`, and the Pen's curve shows a
  crosshair while the clip body keeps the normal pointer. The trim handles fall back to the default
  cursor under the Pen because they do not trim.
- `src/components/editor/timeline/VolumeEnvelope.tsx` becomes `AutomationEnvelope.tsx`. Volume test
  ids and behavior are unchanged; opacity uses `opacity-envelope` and `opacity-dot-*`.
- Ripple and slip keep the envelope inert; the Pen is the only modal tool that keeps an automation
  curve live.

### Fixed

- **Pen drag could freeze on a one-ULP time mismatch.** `AutomationEnvelope` tracked the raw pointer
  time while `nudgeKeyframe` writes `current.time + delta`, and the next frame's exact lookup could
  miss the grabbed point when the two differed by a floating-point unit. The drag now computes the
  delta once, derives the exact stored time with the same clamp, and tracks that value. A two-move
  regression test froze at `1.2999999999999998` before the fix and reaches `0.7` after it.
- **Pen double-click recorded an empty undo step.** A double-click on the curve in Pen mode fired
  two click events; the second replaced the point the first added and pushed a second history
  snapshot with no visible change. The Pen click handler now ignores the second click of a
  double-click, so one gesture adds one point and one undo entry.

### Tests and docs

- The suite moves to 89 files and 1,924 tests, with coverage at 94.87 statements, 90.5 branches,
  96.65 functions, and 96.92 lines. `pen.test.ts` covers the pure helper contract and hostile input;
  `editing-tools-ui.test.tsx` covers the toolbar, P/V/C/B/Y/Escape, the Pen body/edge no-op matrix,
  click-add on volume and opacity, dot drags, selection modifiers, the live-gesture Escape rule and
  locked-lane refusal; the envelope render tests cover opacity visibility, click-add, drag, remove,
  nudge, cancel, lock, dots-only volume, and the solo-video dual overlay.
- Docs updated: architecture, flows, design system, structure, testing, README, roadmap, and the
  implementation notes. Browser proof covers a volume point on an audio clip and an opacity
  point on a video clip, undo, a fixed clip position, every tool shortcut and cursor, a locked-lane
  refusal, one undo per gesture, and a clean console.

## [0.15.0] - 2026-10-27

### Added

- **Ripple Trim (`B`).** Drag a clip edge to trim it and shift every later clip on the same track by
  one shared end delta. The edited clip's start stays anchored. A head trim changes the duration,
  and on a forward clip it also moves the in point; a reversed clip keeps its low in point anchor
  because its head shows the high source end. A tail trim changes only the duration. A tail
  extension pushes the run right, a tail shrink pulls it left, a head shrink pulls the end left, and
  a head extension pushes it right.
  Later clips keep their mutual spacing. A transition overlap is preserved because its partner is in
  the shifted run and moves by the same delta; an overlap that no `transitionOut` explains, or a
  shift that would start a clip below 0, refuses with the planner's message. The tool is same-track
  by decision: linked partners on other tracks do not shift, the pair may diverge, and the toolbar
  tooltip names the limitation. This is the recorded Invariant 14 exception.
- **Slip (`Y`).** Drag a clip body horizontally to change which part of its source it shows. `start`
  and `duration` stay fixed; only `inPoint` moves, bounded by the asset window. The pointer delta is
  converted with the current px/s and the clip's speed, and inverted for a reversed clip. A linked
  pair that reads the same source window slips both halves by the same delta; a mixed-window group,
  an image, a text clip, a compound clip, and a time-remapped clip refuse with a message. A live
  readout shows the source in and out and the actual delta, and `data-in-point` exposes the value on
  the clip element.
- **One atomic transient batch.** `store.applyTransientBatch` validates a whole command batch on one
  clone and installs it once. A later refusal discards the clone, so a ripple frame can never leave
  the trim without its shifts or half the run moved. `store.resetTransient` restores the gesture base
  without ending the slot, so a no-op frame cannot leave a stale edit for the commit.
- **`setClipInPoint`.** A dedicated command for an in-point-only change. It refuses an out-of-bounds
  source window, an image/text/compound/missing-media clip, a mixed-window linked group, a locked
  member lane, and hostile values. It writes the whole linked group that shares the window and never
  touches `start` or `duration`.

### Changed

- `EditorTool` grows from select/razor to select/razor/ripple/slip. The toolbar adds the Ripple Trim
  and Slip buttons with pressed state, the shortcuts dialog and README list `B` and `Y`, and the
  clip body and edge cursors follow the active tool.
- The volume envelope is inert under every modal tool (razor, ripple, slip), not only the razor, so a
  body drag reaches the tool instead of editing a keyframe.
- `trimClip` keeps a caller-supplied in point when a head trim leaves `start` anchored. The
  constant-rate rebase now runs only when the head actually moved.
- V, C, B, Y, and Escape no longer switch the tool while a gesture is live; the gesture finishes on
  its own pointerup or pointercancel.

### Fixed

- **Speed-changed ripple head trim.** A start-anchored head trim at a speed other than 1 silently
  kept the old in point and shortened the clip from its tail. The constant-rate rebase assumed the
  head move lived in `start`; it is now gated on that move, and a red-first planner test pins the
  speed-2 case.
- **Tool switch mid-gesture.** A tool shortcut pressed during a live slip or ripple drag changed the
  toolbar under a gesture whose closures still ran the old tool. The tool keys now wait for the
  gesture to end.
- **Pointercancel committed the new tools.** The shared pointerup and pointercancel handler
  committed a ripple or slip drag on cancel. The new tools now restore the base doc and add no
  history entry; select and razor keep their existing commit-on-pointercancel behavior, as
  required.
- **Stale no-op frame.** Returning a ripple or slip drag to its origin left the last applied frame in
  the doc, so releasing committed a change the pointer no longer asked for. No-op slip and ripple
  frames now call `resetTransient`, which restores the base without ending the gesture; the slip
  readout clears as well.

### Tests and docs

- The suite moves to 88 files and 1,880 tests, with coverage at 94.77 statements, 90.35 branches,
  96.53 functions, and 96.87 lines. `ripple-trim.test.ts` covers the planner matrix,
  `slip.test.ts` covers the planner and the command trust boundary, `editing-tools-ui.test.tsx`
  proves the toolbar, keyboard, pointer routing, one undo per gesture, the Alt rate-stretch shift,
  returning either tool to its origin with no history, pointercancel and foreign commit, collision
  refusals that write nothing, and the live-gesture Escape rule. The store tests cover the atomic
  batch and `resetTransient`. Coverage adds
  `ripple-trim.ts` and `slip.ts` to the include list.
- Docs updated: architecture, flows, design system, structure, testing, README, roadmap, and the
  implementation notes. Browser proof covers a ripple tail and head, the same-track link
  divergence, slip with a fixed clip position, locked-lane refusals, and a clean console.

## [0.14.0] - 2026-10-27

### Added

- **Track solo.** Audio lanes show `M`/`S` text buttons. `Track.solo` is audio-only: the command refuses it on video and text lanes, and hydration drops a hostile flag there. Audibility is one pure set (`audibleTrackIds`): with no solo it is every non-muted track, and with any audio solo it is only the non-muted soloed audio tracks. The preview mixer, `planAudioFrame`, and the MP4 `scheduleTracks` / `docHasAudibleClips` all read it. Solo is evaluated per sequence, so a solo inside a compound applies when that sequence renders and the parent keeps its own state. A solo video's embedded audio is silent while an audio lane is soloed, a soloed lane that is muted stays silent, and the A/V twin remains the sole carrier.
- **Track lock.** `Track.locked` is valid on every lane kind. The typed `LOCK_RULES` map covers every command, so a new command fails the TypeScript build until it has a decision and an affected-track resolver. `assertCommandAllowed` refuses a locked lane before anything is cloned. Move, delete, split, unlink, and link changes expand through link groups; media removal and relink check every clip using the asset; removing an open lane that holds a locked clip's link partner refuses; add/paste/drop check the destination lane; clip properties, transitions, effects, keyframes, clip markers, and caption cues check their clip or lane. Track controls, adding lanes, sequence markers, project libraries and settings, caption import, project open, undo/redo, and autosave are exempt.
- **Header controls and menus.** Audio lanes show `M`/`S` and a lock; video and text lanes keep the eye and mute plus the lock. The lock shows `LockOpen` normally and amber `Lock` with a translucent fill when set, and the header and lane carry `data-locked`. The context menu adds Solo Track (audio only) and Lock Track checkboxes, keeps Target Track, and the 168px header holds three 24px controls beside the name.
- **Refusal UX.** Clip move/trim, the volume envelope, keyframe graph dots and handles, text drag, and clip-marker drag pre-check the lane and toast before starting a transient. A committed refusal leaves the doc and history byte-identical and raises one "Track locked" toast naming the lane through the store's `lockNotice`.

### Changed

- `store.apply` returns `true` when a command lands and `false` when a command-layer lock refusal stops it; other command errors still throw. `applyTransient` routes through the same guard and writes nothing for a locked lane. Callers with success side effects now check the result.
- Track factories and hydration preserve `solo` and `locked`. There is no schema bump: v4 files round-trip, absent fields read false, and v1 to v3 files load with both false.
- The header gap tightens to `gap-1.5` so a short name survives beside the controls.

### Fixed

- **Batch lock bypass.** `applyCommands` validated every command against the pre-batch doc, so a
  batch that locked an open lane and then edited it could land the edit on a locked lane. Each
  command is now guarded against the in-flight clone; a later refusal still discards the whole batch,
  so the caller sees no partial write and no history entry.
- **Matte-reference lock hole.** Removing an open lane stripped every `trackMatte` entry that
  pointed at it, including entries on a locked lane, while the lock resolver only checked the removed
  lane and its clips' link partners. The resolver now also covers every lane in the sequence whose
  clips reference the removed lane through a `trackMatte` effect.
- **Nested export early-out.** `docHasAudibleClips` now applies the same container gate as `scheduleTracks`, so a muted or soloed-out compound no longer counts as audible. The mix returns no audio track instead of building a silent one.

### Tests and docs

- The suite moves to 85 files and 1,823 tests. `track-controls.test.ts` covers the flags, the shared audibility set, the whole lock inventory (blocked and exempt), store and transient refusals, whole-batch refusal, linked groups, media removal and relink, compound scope, undo of a pre-lock edit, and selection/copy. Serialization tests cover the flags, absent values, hostile non-booleans, a solo flag on a non-audio lane, and v1 to v3 files. The preview, offline plan, and MP4 mix run the same solo matrix. Browser proof covered solo, solo plus mute, two solos, drag/trim/delete/split/effect/paste refusals, a locked pair member, an open lane holding a locked partner, unlock success, lock persistence across reload, and undo/redo.

## [0.13.0] - 2026-10-27

### Added

- **On-clip volume envelope.** Audio-bearing clips draw a white dB curve above the waveform with a 12px hit target around each 6px dot. Drag a dot to change its time and gain, double-click the line to add a point at the interpolated value, Alt-click or press Delete/Backspace to remove one, and nudge time by a frame or gain by 0.5 dB from the keyboard. A drag starts only after 3px of screen movement and commits one undo entry; pointercancel restores the base document. The plot is inset 8px from the trim handles, the curve sits below the label and the z-10 trim handles, and empty clip space still selects, moves, and trims. The razor tool makes the whole envelope inert.
- **The audible carrier owns the envelope.** A linked A/V pair shows it on the audio twin, never the silent video half. A solo video with embedded audio shows it, text and image clips do not, and a compound is checked through its referenced sequence. A muted clip dims the curve but keeps it editable so unmuting reveals the automation. A selected clip with no curve shows a flat line; an idle clip shows nothing.
- **dB Clip tab.** The Clip tab's old linear `Audio` section becomes `Volume`: the current level at the playhead, mute, the static gain slider, and a compact graph using the shared `KeyframeGraph`. The Effect Controls volume row reads dB too. Storage stays linear 0..2; one pure mapping (`gainToDb`, `dbToGain`, `formatDb`, `dbToUnit`, `unitToGain`) serves both surfaces and the shared graph. The display domain is -60 dB to +6 dB, with `-inf dB` at or below the floor, and rounding happens only at display time.
- **One graph, two surfaces.** `KeyframeGraph` is exported from `EffectControlsPanel.tsx` and imported by the Clip tab. A `scale` prop (`linear` default, `db` for volume) switches the y mapping and adds the `0 dB`, `-6 dB`, and `-inf` axis labels; the dB curve is sampled through `animatedValue` so eased segments draw their real shape.

### Changed

- **Volume presentation.** The Effect Controls volume readout, the Clip tab summaries, and the timeline envelope all show dB. The static gain slider keeps its linear 0..200% stops and its stable `aria-label="Clip gain percent"`, so the existing accessible name and render lock stay valid.
- **Shared curve maths.** `volume-automation.ts` adds pure sampling, add/remove/move helpers that never mutate the clip, and `clipCarriesSound` for the envelope's carrier rule. A keyframe at exactly `clip.duration` is accepted and preserved; a drag past the end clamps to the duration with no epsilon subtraction.

### Fixed

- **First point on a static clip.** Double-clicking the line before any curve existed now seeds the first keyframe at the click time with the static gain. The earlier draft required an existing curve and silently did nothing.
- **Silent video Volume section.** The Clip tab now follows the audible carrier through `clipCarriesSound` on `audioClip`, so a video with no audio probe or waveform peaks no longer shows a gain/mute section. A linked A/V pair still routes the section to its audio twin.
- **No new automation store.** `Clip.keyframes.volume` remains the only curve. Preview and export still read `animatedValue(clip, 'volume', local)`, and auto-duck writes the same property.

### Tests and docs

- The suite moves to 84 files and 1,761 tests. `volume-automation.test.ts` covers dB conversion and formatting, the -60/+6 mapping, eased sampling, add/remove/move clamping and crossings, non-mutation, the carrier matrix, and the preview/export schedule agreement. `volume-envelope.render.test.tsx` covers the 3px threshold, one undo per drag, foreign commits, pointercancel, Alt removal, double-click add (including the first point), keyboard nudge/delete, crossing re-sort, trim-handle z-order, razor cutting, the linked-twin and solo-video carriers, the muted dim, the empty-space click, the auto-duck curve, the Clip tab targeting the twin, and the silent-video hide. `volume-envelope-ui.test.ts` pins the layering, pointer-event split, shared-graph import, and linear storage.
- Coverage includes `volume-automation.ts`. Architecture, flows, design-system, structure, testing, the roadmap, and the README record the feature. The hero screenshot is a fresh 1600x1000 capture with the envelope and the dB graph visible.

## [0.12.0] - 2026-10-27

### Added

- **Sampled filmstrips.** Video clips draw source frames across the window they actually show. Cell centers run through `sourceTimeAt`, so trimming, speed, reverse, and time remapping all change the strip; a move and a zoom inside one 64px bucket reuse it. Image clips draw the image itself once, and a linked video half no longer draws a waveform because its audio twin carries the pair's sound. A solo video keeps its embedded-audio waveform.
- **Runtime-only strip cache.** Strips live in a browser cache, never in the Doc, autosave, or the project file. One hidden video element per asset seeks sequentially, one job runs at a time, and requests dedupe by key, queue FIFO, and retarget a queued same-clip key in place. A relink, asset removal, or project replacement disposes the old entry and element before the next render.
- **Bounded memory.** Each strip is capped at 4096x64 pixels, the cache holds at most 40 entries and 16MP of backing pixels, and an over-budget or invalid request falls back to the poster. A one-hour clip at 400 px/s requests a 4096px canvas, not a 1,440,000px one.
- **Timeline readiness marker.** The timeline root publishes `data-filmstrips-ready` only when every mounted strip request has settled, including a poster fallback, so screenshot procedures and the battery can wait on one marker.

### Changed

- **Editor chrome.** The reference layout now drives the editor: media sits over source and preview, the inspector is a full-height right column, the timeline spans the lower left and center under it, track rows are 44/40/36px, and the header is 168px with no clip count. The toolbar is denser, the project name stays readable at 1024, Export is icon-only below `xl`, media cards use a 64x40 thumbnail, the wordmark sits outside `role=menubar`, and the status bar reads the selected range plus duration and the active sequence's video/audio track counts.
- **Time formats.** The transport clock uses padded total minutes, the ruler labels whole seconds in padded `mm:ss`, and the status bar keeps its compact padded range. The compact formatter stays on the other surfaces.
- **Panel persistence.** Hiding the preview no longer overwrites the saved media/source shares with the forced or normalized row values.
- **Tests and docs.** The suite moves to 81 files and 1,698 tests. The planner, cache, and render tests cover the invalidation matrix, the LRU budget, relink/removal/project replacement, the waveform rule, and the ready marker; coverage includes `filmstrip.ts`. Architecture, flows, design-system, structure, testing, the roadmap, and the README record the feature. The hero screenshot is a fresh capture with filmstrips from the bundled sample media.

## [0.11.0] - 2026-10-25

### Added

- **Public site.** `/` is now an indexable hero with the product story, a real editor screenshot, feature cards, an FAQ, and tracked CTAs. About, Privacy, Terms, and Contact live in the `(site)` route group with a shared header, footer, legal shell, and display serif. The header pairs transparent favicon bars with the wordmark. The hero screenshot is a richer demo project with a night city still, an AFTER HOURS title, waveforms, markers, a transition, and a scale keyframe curve.
- **Search foundation.** Root metadata covers `metadataBase`, the title template, description, authors, creator, robots, Open Graph, Twitter, and icons. Each non-root page sets its own canonical and Open Graph URL. The app ships `sitemap.xml`, a crawler policy, a 1200x630 social card, `SoftwareApplication` and `FAQPage` JSON-LD, and the Google Search Console verification file.
- **Analytics.** Optional GoatCounter page views plus custom events for editor opens, source clicks, contact email clicks, first exports, and every successful export. CTA clicks use `TrackedLink` and `trackClick`; a not-ready script uses `navigator.sendBeacon` so navigation does not drop the event.
- **MIT license.** The repository adds the MIT license, `"license": "MIT"` in `package.json`, a contributing guide, and license links in the README and footer.
- **SEO documentation.** `docs/seo.md` records the page inventory, search intent, event model, Search Console steps, limits, and release checklist.

### Changed

- **Editor route.** The editor now boots at `/editor` through `EditorBoot`, with the same 3.2s preloader, retry, reload fallback, and stored palette behavior. The public hero never mounts the editor shell.
- **Site chrome.** The editor About dialog and menu label use `videoh`. The README and docs index use the product name and describe the public site boundary.
- **Preview protection.** Vercel Preview deployments return `X-Robots-Tag: noindex, nofollow`; production, development, and unset environments do not.
- **Battery.** The 63-step battery starts at the public hero, follows its Open editor link, and then clears storage on `/editor`. The runner no longer reads or passes a password.
- **Docs and counts.** Architecture, structure, flows, design system, testing, deployment, and AGENTS document the public site, the editor boot, the browser-bound analytics helper, and the new test inventory. The suite moves to 1,603 tests across 77 files.

### Removed

- **Password gate.** The proxy, gate primitives, gate page, login route, gate tests, gate environment entries, and battery login step are gone. The old access path returns 404.
- **Old root page.** `src/app/page.tsx` is deleted after the boot logic moves to `EditorBoot`.

## [0.10.3] - 2026-10-25

### Changed

- **Toolbar tooltips.** The placement mode, text preset, add track, and standard toolbar tooltips now open below their buttons instead of above them. The bubble no longer covers the menu bar.
- **Narrow toolbar.** The placement-mode group keeps its full width, Export drops its label below 1024 px, and the toolbar scrolls horizontally when needed, so Overwrite is not clipped at narrow desktop widths.
- **README voice.** The README now uses plainer prose. Em dashes are gone, the long feature bullets are split, and the intro says what the app is and what it is not. The data model, project tree, and links are unchanged.
- **Project stage.** The README and About dialog call the project pre-1.0 instead of an MVP, the About dialog names MP4 instead of the retired WebM path, and the page title plus remaining internal comments drop the MVP label, matching the completed Tier 1 through Tier 3 scope recorded in the roadmap.
- **Design system note.** `docs/design-system.md` records the toolbar tooltip placement and the native `title` exception on panel headers.
- **Doc drift pass.** The README now lists all 57 commands, adds the compound-clip, proxy, title-preset, and full-screen feature notes, corrects the timeline-position and offline-media wording, and points at the roadmap without naming an unlisted candidate. `docs/structure.md` adds the proxy and effect-control modules, `docs/deployment.md` stops claiming there is no server-only gate code or secret configuration, `AGENTS.md` records the browser-bound helper exception, `docs/architecture.md` fixes the time invariant, the export/audio-graph description, and the UI module table, `docs/testing.md` names the toolbar tooltip test as a static lock, the docs index links the roadmap, the proxy and deployment docs stop claiming the compiled chunks are gated, and the stale `PlaybackCore` comments now describe the preview-only engine.
- **Review follow-up.** The README, architecture invariant, and trim flow now define the consumed source span through the shared `sourceTimeAt` contract, including the `timeScale` integral, instead of timeline duration. The roadmap labels its 0.8.6 gap audit as a historical snapshot and states the actual learned-noise constraint: no model path exists, and a credible model would add bundle and runtime cost.

### Added

- **Toolbar placement locks.** A static-source test asserts that all four toolbar tooltip call sites use `side="bottom"`, and also locks the non-shrinking placement group, the toolbar scroll, and Export's accessible icon-only label. The suite and inventory move to 1,576 tests: 1,552 in `src/lib/editor/__tests__/` plus 24 in `src/lib/gate.test.ts`. README, `docs/testing.md`, and `docs/structure.md` record the new counts.

## [0.10.2] - 2026-10-24

### Added

- **Full screen control.** The menu bar adds a compact **Full screen** button beside the version label. It enters and exits the browser Fullscreen API, swaps to **Exit full screen** with a minimize icon, follows `fullscreenchange` so Escape and external exits update the label, and reports rejected or unavailable requests through the existing `Action failed` toast. A pending guard ignores a second click while the first request is in flight.

### Changed

- **Menu-bar right edge.** The fullscreen button and version label now sit in a fixed right group outside `role="menubar"`, so the button keeps native button semantics while the menu root scrolls independently. The bar stays 32px and the bottom border runs edge to edge.

### Fixed

- **Space on focused buttons.** A focused button now owns Space and activates natively instead of toggling playback. Space on the body still controls play and pause.

## [0.10.1] - 2026-10-24

### Added

- **Ten more appearance palettes.** View > Appearance now offers Default plus thirteen tinted palettes, ordered by hue from Garnet through Orchid. Garnet, Blush, Ember, Honey, Olive, Lagoon, Ocean, Steel, Indigo, and Orchid join Midnight, Forest, and Plum. Every block uses the same 17 chrome tokens, the fixed 10%/15% border and input alpha whites, and the same contrast floors. The picker becomes a two-column grid in a height-capped, scrollable dialog so the fourteen entries fit short windows; native radios and immediate apply are unchanged. Existing ids and stored choices need no migration.

## [0.10.0] - 2026-10-24

### Added

- **Appearance palettes.** View > Appearance offers Default, Midnight, Forest, and Plum. A selection applies immediately through the CSS token layer and persists per browser under its own key, independent of the workspace layout. Only the 17 chrome tokens change; clip kinds, markers, the monitor, scopes, and the boot splash stay fixed. Token-set, block-inventory, and OKLCH contrast tests lock the palettes.

### Changed

- **Destructive toast text.** `--destructive-foreground` is now declared and mapped, so warning text no longer inherits `--foreground`. The dark pair measures 6.19:1 after the sRGB gamut mapping; the inherited near-white measured 2.77:1.
- **Blocked storage access.** The palette preference obtains `localStorage` through a guard, so a browser that throws on the getter falls back to Default instead of failing the boot or the dialog.

## [0.9.2] - 2026-10-23

### Added

- **Ripple preloader.** The boot loading fallback is a 10x10 ripple grid: one seamless center-out wave per 1.6s cycle with no mid-show restarts. Reduced motion keeps a static dim grid, and screen readers get the same plain "Loading editor" label as before. A failed load shows a retry instead of hanging.

## [0.9.1] - 2026-10-23

### Added

- **Sequence Settings dialog.** Sequence > Sequence Settings now opens a Premiere-style modal (name, width, height, frame rate) instead of silently revealing the Inspector. OK commits one undoable change, Cancel discards.

### Fixed

- **Menu label alignment.** Checkbox rows (Clip > Mute, View toggles, Window toggles) no longer indent; every menu is flush left, with the checked state shown as a glyph after the label.
- **Menu toggle semantics for assistive tech.** The flush-left toggle rows expose `role="menuitemcheckbox"` with live `aria-checked` again, so screen readers announce Mute, snapping, and panel visibility state.
- **Battery boot-check fix.** The post-reload readiness check queried innerText for a collapse-button label that lives only in aria-label/title attributes, so it could never match; every reload timed out, the restore was skipped, and f06/f07/f08 failed downstream on the empty timeline. It now queries the mounted menubar.
- **Battery failure diagnostics and retries.** The f06 clip select retries, the f07 reopen polls the clip count instead of a fixed sleep, the export watchdog moved to 240 seconds with dialog-state output, and each failure prints the evidence it used to lack.

## [0.9.0] - 2026-10-22

### Changed

- **Battery speedup.** The 63-step UI battery polls for readiness instead of sleeping fixed seconds: export completion polls every 0.25s under the same 120s elapsed-time deadline, export frame reads wait for the presented video frame, frame-stepping loops dispatch in-page with a delivery lock that fails closed on a missed keypress, and the slowest project waits poll their own predicates. Step count and assertions unchanged; a single run drops the artifact leg to ~7m15s (497.6s to 435.9s medians) and the dev leg to ~8m18s (591s to 498.3s). Only the dev baseline started near 9m50s. No editor behavior changed, only the What's new entry in releases.ts.

## [0.8.9] - 2026-10-21

### Added

- **VTT export.** A Download VTT button beside Download SRT writes the same cue list
  as a valid WebVTT document (`WEBVTT` header, dot timestamps, no sequence numbers),
  reusing the shared cue collector, ordering, and range checks. The collector's range
  refusal is reworded format-neutral so both download toasts read correctly, the c02
  battery step downloads and checks both formats, and files stay at v4 with old
  projects opening unchanged.

### Fixed

- **Battery e06 abort.** The motion-blur export step exited the whole battery on a dirty timeline, turning one effects flake into an INCOMPLETE run that proved nothing about the remaining steps. It now records FAIL and lets the run continue to a full verdict.

## [0.8.8] - 2026-10-20

### Fixed

- **Motion-blur static-window bypass.** A clip with no animated Motion or stack keyframes inside
  a multi-sample shutter window rendered N identical stack images (up to 8x pixel cost, in
  preview and export alike). Static windows now collapse to a single render through the
  existing collapse path, decided per blur level by one shared helper both engines call, so
  animated blur still accumulates and the two paths cannot drift. Bypass output is op-identical
  to the accepted single-sample path; the residual rounding delta against the old accumulator
  is accepted and unmeasured.

## [0.8.7] - 2026-10-20

### Fixed

- **Playhead effect-contract.** Changing the active sequence path parks the playhead in the
  store instead of a post-commit panel effect, so a playhead written in the same tick (cue
  seek, New Cue) survives; same-path navigation leaves the playhead alone. Cue seeks and New
  Cue now move the preview engine explicitly, including when already at the root, so the
  monitor never keeps showing the previous frame while the playhead reads the cue time.
- **Normalization keeps the playhead.** Deleting a compound container, or undoing past one,
  shortens the path without parking at zero; the kept value is reinterpreted in the new
  scope (a compound-local 2 s becomes root 2 s), capped at the engine clamp to the
  scope duration.
- Mid-playback navigation no longer snaps the transport to zero when a frame lands first;
  it continues from the live value instead.

## [0.8.6] - 2026-10-18

### Added

- **Effects beyond opacity (Tier 3).** Every clip carries an ordered
  effect stack (crop, chroma key, track matte, motion blur) with
  per-effect bypass, duplicates allowed, applied top-first with motion
  blur always evaluating last; clip Motion and Opacity apply after the
  whole stack. Blend mode is a fixed clip field under Opacity (Normal
  plus the canvas-supported Premiere set), applied blend-with-backdrop
  before opacity multiplies.
- **Crop** with four percent sides, edge feather (percent of the smaller
  frame dimension through a shared soft-rect mask), Zoom refill, and a
  consumed-frame skip when opposing edges reach 100 %. Edges and feather
  keyframe with diamonds; entry curves split with the clip and ride
  trims untouched like flat curves.
- **Chroma key (Ultra-Key-lite).** Integer-friendly YCbCr distance math
  with similarity/blend ramp (hard-step fallback on degenerate
  intervals), clip black/white remap (hard step on equal thresholds),
  despill, and luma/alpha mask values, all in a shared pixel pass both
  render paths call. The key color comes from an eyedropper armed in the
  entry (Program Monitor click samples, Escape cancels, tainted canvas
  keeps the old key) with hex fallback.
- **Track matte** by track id in the clip's own sequence (same-sequence
  plus above-track validated at dispatch, hydration, move, remove and
  render; unresolvable entries skip instead of crashing). Luma/alpha
  modes with reverse; the source track keeps showing until hidden with
  the new track eyeball (video/text lanes only), and hidden tracks still
  serve as matte sources.
- **Motion blur** as true temporal accumulation of clip-local Motion
  (angle-derived samples capped at 8, shutter 0 bypasses free, shutter
  keyframes). Transition offsets stay sharp; chroma params and the matte mask freeze at
  frame time while Motion and crop geometry vary per sub-sample (the chroma pass itself
  re-runs per sub-sample in stored order).
- **Track visibility.** `setTrackVisible` hides video/text lanes from the
  video composite in preview and export; audio muting stays on the
  existing track mute toggle.

### Fixed

- Matte references survive track add/remove (id references instead of
  indices), moves revalidate the moved clip's mattes in the same undo
  step, and matte validation moved to a post-assembly hydration pass
  where the track lists exist.
- Motion-blur accumulation is an exact uniform mean (additive at 1/N):
  transparent samples previously left pixels untouched while counting
  their weight, accumulating too opaque at temporal edges.
- Feathered wipes composite the incoming clip with its blend mode;
  previously the masked scratch landed source-over and dropped the mode.
- Compound creation remaps matte refs that move into the compound and
  drops refs whose source stays outside (previously all refs silently
  stopped resolving).
- Single-sample motion blur skips the accumulator (identical output, no
  scratch surface); all effect-card commits route through the same
  refusal-to-toast wrapper; the eyedropper clamps edge clicks to the last
  pixel and its hint notes it samples the finished frame.
- Single-sample motion blur keeps the clip's Motion transform: the blurred
  gate now means a level actually accumulated, so collapsed levels still
  land through the transformed blit instead of dropping position/scale.
- `setEffectParams` refuses non-object params; chroma keys store trimmed
  and hydration drops inverted clip thresholds; Escape disarms the
  eyedropper section-wide; zero-shutter blur takes the direct draw.

## [0.8.5] - 2026-10-17

### Added

- **Subtitles and captions (SRT).** `parseSrt` and `serializeSrt` in a new
  pure `srt.ts` module read and write SubRip files in integer milliseconds
  (BOM, CRLF, multi-line cues, inline tag stripping, exact dropped-cue
  counts), bounded at 1,000,000,000 seconds so the supported range stays
  exactly representable. `collectCaptionCues` gathers flagged clips from
  the root tracks in start order (end time, then text tiebreak, overlaps
  kept) and refuses, rather than silently dropping, a clip the range
  cannot represent.
- **Caption commands.** `importCaptions` validates every cue at the trust
  boundary (finite numbers, non-negative start, duration at least
  `MIN_CLIP_DURATION`, range, non-blank text) and stamps one flagged text
  clip per cue on a first-free `Captions` track in one undo step; zero
  cues refuses with no track. `addCaptionCue` stamps a 2 s flagged clip
  on a text track. Imported cues arrive bottom-centered through
  `createCaptionStyle`, and empty flagged clips fit their lane so a new
  cue can start blank.
- **Captions panel.** A sixth workspace panel docked beside the timeline
  lists every flagged root clip in export order with editable start/end
  text fields (the existing clip commands, no new mutation path),
  click-to-seek that returns to the root sequence first, a New Cue
  button that stamps at the playhead (converting compound-relative time
  to root-absolute, and staying unavailable when the open path is
  ambiguous), SRT import with a skipped-cue count, and SRT download
  through the existing `downloadBlob`.
- **File compat.** The format stays at v4: `isCaption` defaults absent,
  unknown values drop, and old files read identically.

## [0.8.4] - 2026-10-15

### Added

- **Wipe, slide and push transitions.** The `Transition` type grows from two
  values to five, with three optional spatial fields (`direction` with four
  edges, `edge` hard or feathered, `feather` width as a fraction of the
  motion-axis frame dimension). A wipe reveals the incoming picture from the
  chosen edge, a slide moves it over the static outgoing picture, and a push
  moves both pictures together so the pair always tiles the frame.
- **Shared spatial geometry.** `transitionGeometry(span, t, width, height)`
  computes clip regions and picture offsets in one pure function consumed by
  the preview compositor and the export planner alike, so monitor and file
  cannot drift apart. Progress clamps to the span, absent fields default
  before any pixel math, and the frame stays fully covered in all three
  types, unlike the crossfade blend or the dip midpoint.
- **Transition commands and UI.** `addTransition` stamps the spatial fields
  with the same preserve-on-switch pattern as the type (unknown direction
  or edge refuses, non-finite feather refuses, finite out-of-range feather
  clamps). The Inspector gains direction, edge and feather controls gated
  per type and edge, and the timeline badge wears a per-type glyph.
- **File compat.** The format stays at v4: unknown transition types fall
  back to crossfade, unknown direction and edge values drop so readers
  default them, and hostile feather values pin to exact outcomes
  (non-numbers and non-finite to 0.1, out-of-range clamped).

## [0.8.3] - 2026-10-14

### Added

- **Title presets.** A saved text style (`TextPreset`: id, name and the
  full 9-field `TextStyle`) lives in the project-level `textPresets`
  library, so presets travel with the file and every change is one undo
  step. Four built-ins ship (Title, Subtitle, Lower third, Caption) with
  stable ids, shown above user presets and never editable or deletable.
- **Preset commands.** `saveTextPreset`, `renameTextPreset` and
  `deleteTextPreset` validate in the command layer: empty and overlong
  names refuse, duplicate names refuse trimmed and case-insensitive
  (against built-ins too), built-in ids are reserved, and unknown ids refuse. Saved styles
  normalize into the Inspector bounds (size 8..400, position 0..1), so the
  library only ever holds appliable styles. Applying reuses the
  existing `setTextStyle`, stamping the full style without touching the
  clip's text.
- **Preset UI.** The text Inspector gains a Presets section (apply,
  save-as, rename, delete, refusals through the existing error toast),
  and the toolbar Add Text control gains a preset picker so a new clip
  can be born styled; both ride the existing `commandsToAddText`
  placement path, and the `T` shortcut still creates default text.
- **File compat.** `textPresets` serializes with the project at format
  v4 (no bump). Old files load with an empty user list, corrupt style
  fields fall back per-field, and broken entries drop with one warning.

## [0.8.2] - 2026-10-14

### Added

- **Dip-to-black transitions.** `Transition.type` gains `dipToBlack` beside
  `crossfade`, and `addTransition` takes an optional `transitionType`
  (defaulting to crossfade, so duration-only slider drags keep the clip's
  existing type). The Inspector's transition section adds a type picker
  beside the duration slider with neutral wording throughout, and the
  timeline badge shows a dip glyph for dips.
- **Split-span timing.** The outgoing clip fades out over the first half of
  the span and the incoming clip fades in over the second half, both linear,
  so both alphas are exactly zero at the midpoint. Zero alphas mean the pair
  contributes nothing (track-pair black, not program black): lower tracks
  show through fully at a dip midpoint, partially at a crossfade midpoint,
  in the preview and the export alike, through the one shared alpha
  function. Audio is unchanged: the full-span crossfade ramp applies to
  both types.
- **File compat.** The loader preserves `dipToBlack` and falls back to
  `crossfade` for unknown or missing types, so old files load identically
  and new files degrade gracefully in older builds. No format bump (stays
  v4).

## [0.8.1] - 2026-10-12

### Added

- **Compound clips.** Select clips and `Create Compound Clip` (the Sequence menu or the clip context
  menu) folds them into one reusable unit that replaces them in place on their video lane. A compound
  references a project-level sequence, so duplicating the container reuses the same edit. Double-click a
  compound to open its sequence; a breadcrumb shows the open path and jumps back to the parent. A compound
  can contain another compound, up to eight levels, and a cycle is refused.
- **Group compositing.** The referenced sequence composites into a transparent scratch surface that is
  drawn into the parent with the container's opacity, transform, transition and grade, so a group of
  overlapping children composites as one unit (the same in the preview and the export). The recursion
  uses a depth-indexed scratch stack bounded by the nesting limit.
- **Nested audio.** A compound's child clips mix into a container gain node that applies the container's
  gain, mute and volume-keyframe curve once, in the live graph and the offline export alike. Inner clips
  keep their own gain, pan, EQ and denoise.
- **Sequence navigation.** A session-only `activeSequencePath` scopes the timeline, selection, lane
  targeting and the transport to the open sequence; stale selection and lane posture clear when the path
  changes. Project-level markers stay at the root; a compound's clip markers use container-local seconds.
- **Serialization v4.** `Project.sequences` and `Clip.sequenceId` serialize, v1/v2/v3 files still load,
  and a dangling compound clip is dropped with one warning. The loader refuses a cyclic sequence graph, a
  duplicate track/clip/sequence id anywhere, a compound with incompatible media/text/retiming fields, and
  a file nested beyond the limit.

### Deliberately not planned

- Named-sequences panel, per-sequence settings, per-sequence undo histories, compound retiming,
  container pan/EQ/compressor/denoise, sub-sequence sequence-level markers.

## [0.8.0] - 2026-10-12

### Added

- **Bounded export memory.** The export dialog gains a second action beside `Download`: `Export to file`
  writes the MP4 straight to disk through the File System Access API, so a long export no longer has to
  fit in the tab heap. `exportTimeline` accepts an optional file sink and muxes through a
  `chunked: true` `StreamTarget`, whose in-RAM buffer is a flush threshold rather than a hard cap, and its
  return becomes a discriminated `blob` / `file` result. The streamed destination is committed only after
  the muxer finalizes and aborted on cancel or any failure, including a preflight or setup failure; the
  in-memory `Download` and its in-dialog preview are unchanged. The dialog shows an estimated size (the
  new pure `estimateExportBytes`) and nudges to `Export to file` past ~100 MB. `showSaveFilePicker` is
  Chromium/Edge only, so the action is hidden where it is unavailable.
- **Proxies.** A heavy source (video over 1920 px on its long edge) can be transcoded to a session
  lower-resolution A/V stand-in for smooth preview. The pure `proxy.ts` decides qualification,
  aspect-preserving even dimensions capped at 1280, the AVC bitrate, and whether audio is carried; the
  browser-bound `media/proxies.ts` builds it with the installed mediabunny stack, preserving each source
  frame's timestamp and duration. It takes the source's own demuxed audio track as the authority on
  whether audio must be carried, so a failed import-time waveform probe can no longer certify silence,
  and a build that cannot decode the audio fails instead of shipping a silent proxy. A stale build never
  installs over a relinked or removed source, and the object URLs are revoked on relink, removal, File >
  New and project open. The proxy state is session-only (a store slice, never in the project file). The
  Media bin shows a proxy badge and a build action, the import prompt offers it for a heavy source, and
  `View > Use Proxies` toggles it. The media pool, the preview engine and the Source monitor all resolve
  the effective URL, so toggling proxies or finishing a build reroutes already-mounted elements without
  losing the source playhead, and the export always reads the original.
- Recorded as non-goals: proxies persist only for the session (source media is session-bound) and the
  transcode runs on the main thread, reusing the export stack; the streamed export is opt-in, writes
  metadata at the end (no fast-start) and has no inline preview.

## [0.7.3] - 2026-10-10

### Fixed

- **Source Monitor collapse.** Collapsing the Source Monitor drew a thin strip inside a panel that kept
  its full width, and collapsing anything next to it reopened the Source Monitor at its 44% maximum, so
  the two upper-row panels could not both be collapsed. The cause was the panel's position:
  `react-resizable-panels` only flows a middle panel's freed space into the panel to its right, and the
  Inspector is pinned at its own maximum, so the collapse was refused outright while `PanelShell` drew
  the strip from the store flag regardless. The upper row is now `source | preview | inspector`, so the
  Source Monitor's space flows into the unbounded Program Monitor and collapses cleanly, and the
  Inspector still collapses into the space to its left. `PanelShell` also reconciles the workspace store
  against the library's real layout after every collapse or expand, so a refused collapse (which still
  happens when the Program Monitor is hidden from the Window menu) reverts the flag instead of leaving a
  phantom strip, and a neighbour's collapse can never resurrect a panel at its maximum. Both upper-row
  panels can now be collapsed together at `[2.5, 95, 2.5]` with the Program Monitor filling the middle.
  Two static locks and a new battery step (`panels_collapse_pair`) pin the behaviour.

## [0.7.2] - 2026-10-09

### Added

- **Insert and overwrite placement.** A sticky three-way toolbar control (Place / Insert / Overwrite)
  changes what a media drop does when it lands in the middle of a lane. `Place` is the previous
  behavior and stays the default, so nothing becomes destructive by default. `Insert` shifts every
  clip at or after the drop point to the right by the placed span, splitting a clip that straddles the
  point and moving its right half, and it is link-group aware: a partner lane joins the affected set,
  so both halves of an A/V pair stay in sync. A straddler that cannot respect the split headroom
  (either side of the cut at or under 0.1 s) is left alone together with its group, and the rest of the
  placement still commits, which is the overlap behavior the timeline already allowed. `Overwrite`
  replaces the material the span covers: a fully covered clip is deleted, a partial one is trimmed to
  the window's edge, and interior coverage splits once at the point and head-trims the right fragment.
  Overwrite is all-or-nothing: an unrepresentable retained side, or a trim that would read past the
  end of a clip's source, refuses the WHOLE placement with one toast and writes nothing, so a mixed
  batch can never land half-applied. A span under the 0.1 s floor refuses in both modes. The planners
  live in the new pure `sequence-ops.ts` and emit existing commands, so one placement (multi-lane
  shifts, splits and trims included) is one history entry. In the two new modes a drop onto a
  wrong-kind lane now refuses with a toast instead of silently relocating to a compatible lane, which
  is what `Place` still does.
- **Three-point editing.** A new Source Monitor panel (visible by default, `Window > Source Monitor`)
  takes the asset selected by clicking a Media bin row, and shows its preview, a transport, the source
  time, the in/out span and Mark In / Mark Out / Clear. `I` and `O` mark the in and out points at the
  source playhead, and `,` / `.` then place the marked span (or the whole asset when nothing is
  marked) at the sequence playhead as an insert or an overwrite, independent of the sticky toolbar
  mode. The window maps onto the placed clip's source anchor and duration, and both halves of an A/V
  pair receive the same window, so a pair stays aligned. One-sided marks leave the other end open (in
  only: the mark to the end of the asset; out only: the start to the mark), marks clamp into the asset,
  an inverted or sub-floor range toasts and places nothing, and images have no source window (their
  controls are disabled and they place 4 s). The source time has ONE owner: the preview element's
  playback and seek callbacks write `sourcePlayhead`, and the readout, the marks and the range all read
  that field, so the panel and the keys cannot disagree. A still is drawn by the panel itself; a
  `<video>` cannot demux a PNG, and one attached to it left a black box behind with a demuxer error. The selection and the marks are session state,
  cleared when the project is replaced and normalized when the selected asset disappears.
- The UI battery gains a keyboard-only step for the whole flow: it selects the sample in the bin, marks
  I and O through a real element seek, presses `,`, and asserts that a downstream clip moved right by
  exactly the marked span before one Ctrl+Z restores it (51 steps).

## [0.7.1] - 2026-10-08

### Added

- **Track targeting and select-by-lane.** The track header menu gains a checkable `Target Track`
  item (an untargeted lane dims its kind icon) and `Select Track Clips`. Targeting is session
  editing state, not saved in the project file: media insertion without an explicit lane (bin
  quick-add) and Add Text land on the first targeted compatible lane, skipping untargeted ones.
  Paste lands there too once its original lane cannot be used, so a compatible original lane that
  is still targeted is kept. The legacy landing order still applies when no lane of that kind is
  targeted. The audio twin of an inserted video follows the same rule. `Select Track Clips`
  selects the lane's clips and expands link groups, so a pair split across lanes selects both
  halves.

## [0.7.0] - 2026-10-07

### Added

- **3D `.cube` LUT import.** The Inspector's colour section loads a LUT into a project-level library,
  so one copy of a file serves every clip that references it. A `LUT_1D_SIZE` file applies as three
  exact per-channel shaper tables in a single SVG `feComponentTransfer` node shared by every clip
  using it, which is what keeps it riding the existing filter chain. A `LUT_3D_SIZE` file is a general
  function of three inputs and is not separable, so it can never take that path: it runs a trilinear
  pixel pass over the decoded source, from one shared helper, in the preview compositor and the
  exporter alike. The parser handles `TITLE`, `#` comments, CRLF, `DOMAIN_MIN`/`DOMAIN_MAX` and the
  0..1 float convention, and refuses a missing or conflicting size, an out-of-bounds size, an inverted
  domain, a malformed row or a wrong row count with a message the Inspector shows, instead of loading
  a wrong table. The library holds at most 3,000,000 base64 characters in total (about 2.25 MB of
  binary); an import that would cross that budget is refused with the current and projected sizes
  rather than warned about and proceeded, because a proceed that later trips the localStorage quota
  costs crash recovery. Loading is one command batch, so a `.cube` load and its assignment are one
  undo step and a refusal writes nothing. Project files become version 3; versions 1 and 2 still load,
  and a hand-edited file with a malformed or oversized library entry, or a clip `lutId` naming no
  entry, hydrates to nothing rather than throwing. A clip carrying only a LUT now reads as graded, so
  it renders graded instead of silently unchanged. The 3D pass grades at source resolution, which is
  the honest cost of a general three-input table in JavaScript, measured in headless Chromium 151 on
  this machine with a 33-cube: about 110 ms per 1080p frame per clip and about 480 ms per 4K frame per
  clip (482 to 653 ms across runs at 4K depending on how detailed the source is; the trilinear loop
  alone is 390 to 422 ms, so the pixels are the cost, not the canvas round trip). A clip's payload is
  decoded into its grid ONCE per session and every later frame reuses it (an identity test pins the
  memo), so the per-frame figure is the pass itself. Memoizing the pass's own per-size lookup tables
  measured within the run-to-run noise (484 vs 501 ms at 4K, 124 vs 120 ms at 1080p, both directions),
  so those tables are rebuilt per pass rather than kept in a cache with no measured return. Resolving
  the RED axis up front is the exception that did measure: one interpolated slab per input red byte
  (built once per grid, about 6.7 MB for a 33-cube) turns the pixel loop's trilinear blend over eight
  corners into a bilinear blend over four corners, with the same operand order, so the output is
  bit-identical (locked by a reference-implementation test at four sizes, one of them over the cap so
  the fallback is covered). What the slab buys depends on the READ WORKING SET, measured on fresh
  frames in Chromium (minima of five blocks, 33-cube): a frame whose red channel stays locally coherent
  runs 417.8 to 206.2 ms at 4K, 2.03x, while a frame with arbitrary red runs 434.1 to 398.3 ms, 1.09x.
  The slab is 6.7 MB against the grid's 108 KB, so per-pixel slab reads miss L2 (256 KB per core) and
  land in L3 while the grid stays resident: at 4K the reads alone cost 155 ms on the slab against
  148 ms on the grid, and 4 x the bytes per pixel offset the arithmetic the axis resolution saves.
  Nothing cheap buys the locality back. A Float32 slab (3.2 MB, still over L2) reaches only 1.14x on
  arbitrary red and is SLOWER than the Float64 one once reads are resident (225.8 against 206.2 ms at
  4K), because every read then needs a float32-to-double conversion. Ordering the pixel loop by input
  red so one 26 KB plane stays hot is bit-identical but pays only where the table dwarfs the cache
  (65-cube at 1080p, 1.16x) and loses where an index list hurts (33-cube at 4K, 642.1 against 398.3 ms
  from the added traffic and scattered stores). A grid whose slab would exceed 32 MB keeps the
  eight-corner loop. Benchmark note: grading the SAME buffer repeatedly measures a friendlier image
  than fresh frames do (five in-place passes shrink the red alphabet from 256 to 212 values and the
  fifth pass costs 350 ms against 401 ms for a fresh copy of the same frame), which is where the
  earlier 1.25x figure came from.
- **Waveform and vectorscope scopes.** The monitor's scopes section gains two meters beside the luma
  histogram and the RGB-balance read. The waveform groups the bounded ~10 Hz downsample by column into
  a luma min and max per column; the vectorscope bins the same sample over the Rec.709 chroma plane
  into a 32x32 density. Both consume the buffer the panel already reads, so neither adds a pixel read.
- The battery gains a 47th step, `f06 scopes: waveform + vectorscope paint real pixels`: it opens the
  scopes strip, sleeps past one 100 ms sample interval, reads the two new meter canvases for non-zero
  coverage, and collapses the panel again so the later pixel-reading steps see the full monitor.
- The battery gains a 48th step, `f05 blend: monitor matches the export plan frame by frame`: a 0.25x
  clip is stepped through 12 output frames while an in-page decoder builds each frame's plan pair from
  the same file, and the monitor canvas's frame sum must equal the plan's frame sum (the check has allowed
  a 1 percent tolerance since 0.18.0; the step also proves the 30 fps sample ladder it derives frames
  from, and requires at least three genuinely blended frames so a held frame could not pass). It runs
  while the quick-added clips still sit in their import layout and undoes its speed edit on every exit
  path (see Fixed).
- **`e2e/run-battery.sh` takes the UI battery from a cold start to a strict verdict.** Driving
  `e2e/battery.sh` by hand means remembering the dev server, the gate password in `.env.local`, the
  session cleanup and the server stop, and it had one silent failure mode: a run killed halfway (an
  agent harness that cleans up the background children it spawned when its session ends) still leaves
  a partial `PASS` list behind, and that list reads as a result. The runner owns the lifecycle (it
  starts a server only when the port is free, stops only the one it started, and closes its browser
  session on every exit path), and `DETACH=1` re-execs it under `setsid` so the run owns its own
  session and survives that cleanup. The verdict counts `PASS`/`FAIL` lines against the battery's own
  `step` lines and fails with `INCOMPLETE` when they disagree, so a truncated or crashed run cannot
  pass, and it truncates the results file before the battery starts so a stale green file cannot be
  counted as the new verdict. Reachable as `bun run battery`. The guard was exercised against stub
  batteries (all-pass exits 0, a `FAIL` exits 1, a crashed battery exits 1, three registered steps
  with two results exits 1) and is locked by `battery-runner.test.ts`. The full 50-step battery was
  re-run end to end after this change, against the dev server and against the standalone production
  build: 50 passed, 0 failed in both.
- **The battery gains a 50th step, `f06 LUT: an imported .cube grades the monitor`, and the export
  round gains the same proof.** The fixture is one generated 1D `.cube` whose green and blue tables
  are zero and whose red table is all one, so every pixel a shaper reaches turns pure red and the
  oracle (green collapses while red survives) holds whatever the source frame looks like.
  `f07 export` adds a third render on top of the warm/cool pair: it assigns the cube to the
  selected video clip under the SAME -100 grade and muted mix as the cool render, so the two
  produced files differ only in the cube, requires the channel signature in the decoded MP4, and
  then undoes the batch (the import and its assignment are one undo step) so the later steps run
  on the clean timeline. The new last step repeats the proof on the monitor through the
  Inspector's real hidden file input, parked on the 0.60s frame, and requires the same signature
  plus a full restore on a single Ctrl+Z.

### Changed

- **The battery runner's detached flow now ends on a terminal verdict.** Every run exit path, setup
  failures (missing `agent-browser`, nothing serving, no steps) and signals included, writes
  `BATTERY_EXIT=<code>` from the cleanup trap, and the detached launcher prints a unique per-run log
  path (an explicit `LOG` is preserved) instead of a shared `/tmp/run-battery.log`. The launcher's own
  exit 0 only means the child started, so a detached caller polls the log for the verdict.
- **The runner no longer mistakes a timed-out port for a free one.** A `000` HTTP probe is checked
  against an actual TCP listener before deciding to start a dev server, and the readiness loop refuses
  to accept a response after the started process has exited, so a second server can no longer race
  onto the port or hide behind another process's answer.
- **The detached launcher's per-run id now names `OUT` and `SESSION` too.** Only the log was unique
  before, so two concurrent detached runs truncated one `results.txt` and shared the `battery`
  session, where one run's cleanup could close the other's browser mid-step. All three defaults now
  carry the same `<date>-<pid>` id and `SESSION`/`OUT` are handed to the child explicitly, so the
  child's cleanup closes exactly the session it was given; an explicit `LOG`, `OUT` or `SESSION` is
  preserved. The launcher also checks the log truncation before spawning the child and exits 9 with a
  message when it fails, instead of printing a pid and exit 0 for a run whose verdict can never be
  read.
- **The battery gained a pixel proof that the waveform tiles its canvas.** A new step sets the project
  square (1080x1080, a 144-column sample against the 256 px meter), opens the scopes and reads the
  meter canvas's first and last columns: both must be painted, so the right-edge regression cannot
  come back. The battery is 50 steps, and the README command table now describes the runner as
  reusing an existing `:3000` server instead of claiming it always starts one.
- **Export now blends frames at sub-frame rates.** A clip slower than the output frame rate, or a
  time-remapping ramp crossing a frame boundary, used to export a repeated frame and judder. The export
  plan emits a blend pair for each such output frame, the exporter fetches both decoded samples and
  weights them by their own timestamps (no nominal frame rate is needed), and composes them additively
  over black into a scratch canvas before one composite at the clip's alpha, which is a real weighted
  average rather than two attenuated draws. The monitor blends the same pair the same way (see below),
  so the two render paths no longer disagree about a slow clip.
- **The preview now blends too, closing the last open cell on the speed row.** A clip that reads
  strictly below the source frame rate parks a second MUTED element on the partner read
  (`ClipMediaPool.getNext`), positioned by the playback engine and never routed into the audio graph,
  and the compositor draws the pair through the SAME `drawBlendedContain` the exporter calls, so a
  slowed or ramped clip stops juddering in the monitor as well. The weight comes from the shared
  `blendWeight` over the frames the two elements report they PRESENTED
  (`requestVideoFrameCallback`): the preview's counterpart of the exporter's decoded sample
  timestamps, with no nominal source frame rate assumed on either side. Every case where the pair
  cannot be trusted falls back to the single stepped frame rather than blending against the wrong one:
  a browser without that API, a partner frame that has not decoded yet, a presented frame that is
  stale or ahead of the read, and a seek still in flight. The parked partner gets a tighter seek dead
  zone than a playing element (0.002 s against the primary's 0.02 s): at 0.5x the partner read moves
  only 1/60 s per output frame, and the coarser zone left the partner behind often enough to collapse
  the pair onto a single frame. A speed edit back to realtime releases the parked element instead of
  leaving a second decoder running.
- The blend math moved to `frame-blend.ts` (`blendWeight`, `blendPartnerTime`), so the preview
  and the export resolve the pair from one function; `offline.ts` re-exports the weight for the plan's
  own callers, and the exporter's pair-composition helpers now live beside the preview's drawing code
  in `playback/compositor.ts` (`beginBlendPair`, `addBlendLayer`, `drawBlendedContain`, plus the shared
  `containRect`/`sourceSize` geometry both draw paths use).
- **HEVC and ProRes are recorded as non-goals, with corrected reasons.** The old wording claimed no
  reliable browser encoder for both, which is wrong for the muxer half and wrong for HEVC. The muxer is
  not the limitation: mediabunny carries ProRes fourCC profiles and gates every encode on
  `canEncodeVideo`, the probe the exporter already uses for its audio codec. ProRes is the platform
  claim, since no shipping browser exposes a ProRes `VideoEncoder` (per mediabunny's compatibility
  guide, checked 2026-10-07). HEVC is a value call: an encoder exists and `canEncodeVideo` would gate
  an option safely, but H.264 at the shipped bitrates covers the upload path, and the probe, the dialog
  option and per-project even-dimension gating cost more than they return. Spectral or learned noise
  reduction is recorded the same way, so the fixed broadband chain is the end state for audio shaping.
  Colour grading and offline export therefore leave the roadmap's open list, and with the preview
  blending above, the speed row leaves it too: Tier 1 has no open cell left.
- **The battery's run instructions now cover every path it is actually used on.** `docs/testing.md`
  states that the runner starts a server only on the default port and reuses whatever already serves
  any other `BASE_URL`, documents the two-tree A/B recipe the battery was built for (one `SESSION` per
  tree, the second tree's server started by hand on its own port, then diff the two results files), and
  records the production-build run: `bun run build && bun run start` followed by `bun run battery`
  gives 50 passed, 0 failed against the standalone output, the same result as the dev server, with the
  gate live (307 to `/gate`). `docs/deployment.md`'s script table gained the missing `battery` and
  `test:watch` rows, and the runner's reuse line no longer calls a production server a dev server.

### Fixed

- **The waveform scope tiles its full canvas width.** `drawWaveform` sized every bar at
  `floor(256 / columns)` pixels, so any sample with fewer than 256 columns (any project narrower than
  16:9; a square one left 112 px) painted over part of the canvas and left the right edge blank. The
  columns now share pixel-snapped edges across the full width.
- **A load that drops LUT library entries is no longer silent.** A hand-edited file whose LUT entries
  are malformed, oversized or over the library budget still loads without throwing (that contract is
  unchanged), but hydration now logs ONE warning naming how many entries it dropped instead of
  shrinking the library invisibly. Import-time refusals are unchanged.
- **The still-frame redraw can no longer repaint a stale frame.** A `seeked` listener registered by a
  paused seek redrew the time its own seek was issued for, so a listener that landed after a newer
  seek (or after a move inside the 0.02 s dead zone, which issues no new listener at all) put the old
  frame back on screen with nothing left to repaint the current one. It now redraws the current
  playhead, the same rule the image-decode refresh already used.
- **The LUT base64 codec refuses misplaced padding.** It validated only the padding at the very end of
  the payload, so a padded non-final quad or a third-position `=` left unpadded decoded to silent
  garbage instead of being rejected. Padding is now required to be the tail of the payload, and the
  legal padded tails still decode.
- **Loading a `.cube` no longer dispatches against a deleted clip.** Reading the file is async, and the
  clip can be deleted while it is in flight. The clip id is captured before the read, and the batch is
  skipped when that clip is gone instead of failing on an unknown id. The command batch was already
  atomic, so nothing was written either way.
- **A read that lands exactly on a source frame boundary now shows the frame the export shows.** The
  exporter's sample lookup keeps the last sample with `timestamp <= t`, so such a read is the frame
  that STARTS there, while an element seek to the bare timestamp can present the frame before it. Both
  parked paths were affected: the blend partner collapsed the pair onto one sample (a blend the file
  has and the monitor did not) and the primary matched the file against the wrong frame (a blend the
  file does not have). Every park now sits a hair inside the frame it names, which is far below the
  dead zones that decide whether a park is needed.
- **The blend-parity battery step undoes its speed edit on EVERY exit.** A failure between the edit
  and the restore (the plan dump, the reference probe or ladder, a no-reference frame, the blend
  coverage or the match count) left the clip at 0.25x for every later step, so one red step could
  take unrelated steps down with it. Every failure exit routes through one restore that confirms the
  undo, a restore that cannot confirm it is reported and still fails the step, and when the edit
  never landed no undo fires (there it could revert the PREVIOUS step's action instead). Red-first
  proven with a stub harness over the extracted step: each failure scenario must leave exactly one
  undo, an edit that never landed must leave none.
- **The red-slab cache is bounded in bytes, not entries.** The old two-entry cap made a timeline
  compositing three clips graded with three distinct cubes rebuild every slab table every frame
  (a 33-cube table is 6.7 MB, a 65-cube's 26 MB, so the cap also wasted headroom on small grids).
  The budget is now 64 MB of resident slabs, evicting just enough OLDEST tables (FIFO) to fit: three
  distinct 33-cubes stay resident, and any two 65-cubes still do. No output changes (the pixel pass
  is untouched); the policy is locked by a dedicated cold-cache regression test.
- The welcome notes now say the monitor blends too, the README command table lists `importProjectLut`
  and `setClipLut`, and the dangling-`mediaId` note sits under Import media rather than under LUT
  import.

## [0.6.4] - 2026-10-06

### Added

- **The Effect Controls graph now draws each segment's real bezier curve, and the active segment's two
  handles shape it.** The graph used to draw dots only, and a segment's easing could only
  be picked from the presets. Every stored pair now renders as its exact cubic: a linear pair as a line,
  an eased pair from its quad, and a subdivided split/trim segment from its own sub-curve data rather
  than re-deriving it from the preset name (an eased segment survives a cut with both halves on the
  original curve). The active segment puts two amber handles on the drawn curve: a drag (one undo step
  through the same transient protocol as the dots) or the arrow keys (0.02 per press, clamped) writes
  that segment's free quad and normalizes the name to `linear`, because a hand-made shape matches no
  preset. A mirrored time-remap row draws `mirrorQuad(stored)` and the pointer maps back through the
  same single conversion, so the drawn curve, the handles and the data cannot disagree.
- **Per-property default easing for newly authored keyframes.** Each property row can store a default
  (linear, easeIn, easeOut or easeInOut). The diamond's first keyframe and a slider-created keyframe
  stamp it as the name AND the preset's exact quad, so a later split or trim subdivides the real shape.
  Derived keyframes (split boundaries, trim rebases, ducking output, paste) keep the shape of the
  segment they came from and never take the default. Defaults are stored on the project, save with it
  and load back; an unknown property or name from a hand-edited file is dropped without throwing.
- The battery gains a 46th step, `f05b curve: handle drag reshapes an eased segment`: it seeds a
  keyframe, writes a second one with the opacity slider, presses `Ease in/out`, arrow-nudges the
  outgoing handle, drags the incoming one with a real pointer event, then undoes every commit and
  asserts the curve is gone, all `data-active-quad` assertions against exact numbers.

### Fixed

- **The curve SVG is now exactly the graph row's box.** An absolutely positioned replaced element
  with a square viewBox takes its size from the 1:1 intrinsic ratio whenever a side is left to
  `auto`, so the overlay came out as tall as the row is WIDE (229px inside a 40px row) and `h-full`
  alone traded that for a box as narrow as the row is tall: either way the viewBox stretched with the
  box and the drawn curve stopped meeting the percent-placed dots (19px off on a 10% value span).
  The overlay pins both dimensions now, the static lock names the classes, and the battery asserts
  the two boxes agree, which is layout no jsdom test can see.
- **Dragging a keyframe dot past its neighbour no longer strands the segment's easing.** A segment's
  shape lives on the keyframe that STARTS it, so a plain time sort moved the pair apart: the new
  start carried no quad (the segment drew linear) while the old start kept a quad for a segment that
  no longer began there. `rehomeSegmentShapes` re-homes each preserved pair's curve onto its new
  start, mirrored when the pair now runs the other way and named for the mirrored preset (`easeOut`
  reads as `easeIn`); a pair that was not adjacent before stays linear and drops the stale quad. Only
  a write that moves ONE keyframe's time counts as a reorder, so the slider re-inserting a keyframe at
  the playhead (which shifts the tail by one index, and on a plateau looks index-aligned) passes
  through untouched instead of dropping a shape.
- **A keyframe dot dragged past another keeps following the pointer.** The drag targeted the keyframe
  by its array INDEX, but the store keeps the array sorted by time, so the moment the dot crossed a
  neighbour the index named the keyframe it had just passed: the grabbed dot froze and the other one
  ran to the pointer on every later frame (and, with the re-homing above, the segment's curve flipped
  back and forth with it). The gesture remembers the time it last wrote and looks its keyframe up by
  it, which is the same rule the dot's own time is written with.

### Changed

- **The easing picker now edits the active segment's start keyframe, not the keyframe nearest the
  playhead.** With the playhead in a segment's second half, or on or past the last keyframe, a press
  used to edit a keyframe whose interpolation changes nothing visible; it now edits the segment the
  user sees, exactly what the handles edit.
- **The easing control is now visible on every animatable property row, including unanimated ones.**
  It used to be absent entirely until a property had a curve; with no keyframes it runs in "Default
  easing" mode (its own caption and aria-label), sets the per-property default above, and a press on
  the already-pressed name is a no-op with no history entry.
- Internal: `ease-segment.ts` gained `mirrorQuad`, `withQuadHandle` and `withEasing`, `keyframes.ts`
  gained `keyframeDefaultEasing`, the command layer gained `setKeyframeDefault`, and hydration keeps
  only known properties and interpolation names in `Project.keyframeDefaults`.

## [0.6.3] - 2026-10-04

### Fixed

- **A video clip with no linked audio twin now exports its embedded audio instead of going silent.** Both export paths picked audio with `asset.kind === 'audio' || clip.audioOnly`, so a video clip whose twin was deleted (or that was never linked) was skipped while the preview kept playing it. The plan and the mix now share one `clipRendersAudio` predicate in `links.ts` that mirrors the preview's shadow rule (`computeGain`), so preview and export cannot disagree again; the predicate requires a playable asset before every branch, so offline media (kind-audio, carrier or solo video) stays out of the plan. The mix's early-out and its scheduling loop now share one `scheduledAudioSource` gate (file, audibility, mute, reverse, rate), so a timeline whose only clips are skipped (muted, reversed or rate-dropped) returns no audio track at all instead of a silent one.
- **A manually linked video part keeps its embedded audio in the export (a decided parity rule, not a side effect).** A manual link has no `audioOnly` carrier, so the preview never shadows its video part; the export used to drop that part and now matches the manual-link rule from 0.6.2. This is a deliberate, user-visible behavior change for manual links: after `Ctrl+L` the kept twin and the unmasked embedded audio both play, in preview and export alike, and the link-id model is unchanged.
- **Auto-ducking resolves each dialogue clip's playability once, not once per sample.** The reversed, rate-changed and offline checks are per-clip facts; they now build the eligible source list before the sampling loop instead of re-running across all 97 samples per music clip.
- **The eased-segment parameter solve shares the bezier solver.** `parameterAtX` had a hand-rolled Newton+bisection copy with a 32-deep fallback while `bezier.ts` used 40; `makeSolveT` is exported and both now solve with the same scheme and depth (the Newton phase is identical, the fallback tightens to about 9e-13), so subdivision data and evaluation cannot disagree about a cut.
- **`setClipDenoise`'s comment now matches the handler**: an off clip stores `false` and the saved file carries `"denoise": false` (hydration reads only `true`, so absent and false load alike; no behavior change).
- **Release notes key each highlight by position**, so two identical lines in one release cannot collide, and the keyframe-dot nudge reads `frameToTime` instead of inlining seconds-per-frame.
- **A foreign easing quad under a linear keyframe name now renders and clears correctly.** Hydration keeps a valid `easeOut` while normalizing an unknown interpolation name to `linear` (every evaluator reads the quad first), but the Effect Controls dot and the easing picker read the name only: the segment rendered eased while the UI showed Linear, and clicking Linear did nothing. The dot's dashed state, the pressed easing button and the clear path now follow the segment's shape, so picking Linear normalizes the foreign data. The picker's no-op guard compares against the displayed interpolation too, so a foreign quad that matches a different preset no longer makes a click on the other name a silent no-op.
- Cosmetic: the stale bisection-depth comment in `bezier.ts` and the em dashes added across docs, comments and `e2e/battery.sh` in the 0.5.6 to 0.6.2 range are gone.

### Changed

- Internal: the trim engine's pure math (the source-fitting bisection, both `timeScale` curve rebases and the source-consumption rule the split command shares) moved to `src/lib/editor/trim.ts`, with direct unit tests; `commands.ts` keeps the policy and dispatch. No behavior change.
- The battery's export step now locks the exported MP4's stream layout: `export_track_kinds` downloads the result and reads its moov/trak/mdia/hdlr handler types, so the first render must carry an audio track while an audible clip exists (which also proves the parser reads non-empty kinds) and, after `mute_all_audio` mutes every audio-capable clip, the second render must carry none. That absent assertion is the browser-level lock on the silent-track regression above, red-first proven against the unfixed code. The Effect Controls same-name guard also gained its missing test: re-picking the displayed preset must keep the exact pre-click quad object, pinned by reference identity (deep data alone cannot tell the no-op from a deep-equal stamp).

## [0.6.2] - 2026-10-04

### Fixed

- **A rate-changing time-remap curve no longer desyncs a linked A/V pair.** A real ramp, or curves that leave the pair's effective rates disagreeing (a flat non-identity constant on one half), now silences both halves (preview, export and ducking alike) instead of playing the twin at its own rate; the identity seed and a solo clip's own constant keep their audio. The predicate `linkGroupHasRamp` became `linkGroupChangesRate`.
- **A clip whose media stops resolving no longer plays on as a ghost.** Removing an asset from the bin while its clips stay on the timeline (recoverable via undo) now stops and releases their pooled elements; the elements return the moment the media resolves again.
- **A rate-changing curve on a clip whose media is gone no longer mutes the half that still plays.** The link predicate ignores members whose media cannot resolve: media that cannot play cannot desync anything.
- **A carrier whose media is gone still holds the pair together.** The rate predicate tested carrier-ness on its playability-filtered member list, so deleting a twin's asset turned the A/V pair into a lookalike manual link and stopped the pair's rate rule from applying; carrier-ness is now tested on the whole group, while the rate comparisons keep ignoring unplayable members. In a merged group this also brings the export plan in line with the preview, which already silences the shadowed member.
- **A manually merged audio clip is no longer muted in the preview.** The twin shadow exists to hide the video part's EMBEDDED audio; a separate audio clip linked into an A/V pair's group has its own track and keeps its own sound, so the preview now matches the export mix, which already played it.
- **A kind-audio clip merged into an A/V pair no longer rate-locks the pair.** The rate predicate folded every playable group member into the comparison, so retiming a music clip linked into a carrier group (even while the pair itself ran at one rate) silenced the pair and the clip alike; the comparison now binds only the group's A/V members (the carriers and the video-bearing parts). The kind-audio clip keeps its own resampled rate and sound and drops its own audio only when it carries a real ramp itself.
- **`releaseMissingClips` and `syncMedia` share one asset test.** A clip whose asset is url-less without being flagged missing, or flipped to an image, has its element released instead of ghosting through a gap between the two predicates.
- **A flat time-remap curve exported audio of the wrong length.** The export buffer duration now reads the curve's constant rate, the same value its playback rate uses, so a 4s clip with a 0.5x flat curve renders 4s of audio instead of 8, and the mirror case no longer ends early in silence.
- **The Effect Controls speed readout now shows the rate the curve applies.** A flat curve's constant is what playback and export use, so the label and the disabled slider report it instead of the stale static speed, falling back to the static value for a real ramp.
- **A loaded project can no longer carry a timeScale curve on a picture-less clip.** Hydration drops the curve when the clip carries `audioOnly` or its media resolves to an audio asset: the curve could only ever silence the link group, and the rows that could clear it are hidden.
- **The export gate now checks the clips the export uses, not the media bin.** A clip whose mediaId no longer resolves blocks the export before it renders black and silent, and an offline asset nothing uses no longer refuses a clean export.
- **Auto-duck no longer dips for dialogue that cannot play.** Restoring a session rebuilds media with a cleared url and `missing` set while the waveform peaks come back from the saved project, so the duck curve dipped the music against source that is never heard; the dialogue curve now requires the asset to be playable before sampling its peaks.
- **A plain static speed difference between an A/V pair's halves now silences the pair.** The rate predicate compared rates only when a `timeScale` curve existed, so dragging the Speed slider (or the Alt-drag rate stretch) on one half played the picture against the twin at its own rate; it now compares every member's effective rate, curve or static, so a disagreement drops the pair's audio exactly like a curve disagreement, and auto-duck no longer dips the music against that silent pair, while equal speeds (including a shared non-identity value) keep it.
- **Manual links are no longer rate-locked.** The rate predicate silenced every member of any link group whose speeds disagreed, so merely linking two clips that already ran at different speeds muted both; the disagreement rule now applies only to A/V pairs (groups with an `audioOnly` carrier), while a clip with its own real ramp still drops only its own audio.

### Changed

- Internal cleanup: `playback/core.ts` uses the shared `hasTimeScaleRamp` predicate, the reversed-`timeScale` axis rule lives in one `rowAxis` helper in Effect Controls, and the dead `COLOR_NEUTRAL` re-export is gone.

## [0.6.1] - 2026-10-01

### Fixed

- **A clip deleted during playback kept playing audibly.** `syncMedia` only
  iterates clips that exist, so nothing paused the deleted clip's element,
  disconnected its nodes, or released it: it stayed audible for the rest of the
  session and a 20x add/delete cycle grew the pool to 22 elements. The engine
  now reconciles the live clip-id set every tick and releases anything absent.
- **A relinked media element was never re-wired into the audio graph.** The
  pool rebuilds the element on a url change, but the cached gain chain keyed on
  clip id plus shaping signature kept feeding masterGain from the OLD element's
  source node (the clip went silent; a denoise toggle then left two live
  chains). Chain entries now record their element and rebuild on identity
  change, which also stops leaking the old source node.
- **One click on the Time-remapping diamond muted the clip and dropped it from
  the export.** The seed curve is the identity, but the mute predicate keyed on
  curve length, so `sourceTimeAt` was provably unchanged while both render
  paths dropped the audio and the Speed slider locked. Ramp predicates are now
  semantic (`hasTimeScaleRamp` = a curve no constant rate can follow; a flat
  curve is resampled at its constant value), and consumption ownership stays on
  curve existence (`hasTimeScaleCurve`) so command-layer duration math is
  unchanged. A flat non-identity curve now drives the element and export buffer
  rate like a constant speed.
- **Export silently produced an all-black MP4 when assets were offline.** A
  restored session's url-less assets skip both the audio mix and every draw,
  then `finalize()` succeeds with a success toast. The export dialog now gates
  its start button on the same condition the preview warns about
  (`hasOfflineMedia`).
- **Cancel and error paths leaked the WebCodecs VideoEncoder.** The `finally`
  only closed decoded frames; mediabunny releases encoders solely through
  `Output.cancel()`/`finalize()`, so each abandoned export pinned a hardware
  encoder until the tab died. The `finally` now cancels any non-finalized
  output.
- **Eased volume exported flat when the shape rode under the linear name.**
  The sampling gate read the keyframe's display name while the preview
  evaluates the segment shape; a project file can carry a valid `easeOut` quad
  under a normalized `linear` name, and the export then rendered a straight
  ramp. The gate now follows the shape (`segmentControls`), the same source the
  preview reads.
- **Hostile project `fps`/`width`/`height` bypassed the command-layer clamps.**
  `deserializeDoc` applied only a finite check, so a hand-edited file could
  install `fps: 1e308` (export frame count `Infinity`, the render loop never
  terminates) or a 100000-wide canvas the UI could never set. Hydration now
  clamps with the same bounds `setProjectSettings` uses.
- **`renderAudioMix` decoded the same media file once per clip.** A music bed
  placed 20 times decoded the identical file 20 times inside one render, each
  allocation alive through the whole mix. Buffers are now memoized per asset id
  (failures included, so a broken file fails once).
- **A multi-frame head trim of a ramped clip anchored off the gesture's
  frozen origin.** `ClipView` derives every pointermove's `inPoint` from the
  snapshot taken at pointerdown, so after the first frame the caller's value
  already contains every prior delta; the rebase re-added them on top of an
  anchor that had already advanced, and the kept span read the previous
  frame's `(integral - spanDelta)` of source too early. The error scaled with
  the pointermove count, so the same gesture differed between 30 and 120 Hz
  (1.48 frames @30fps on a 1x..2x ramp, 4.4 on 1x..4x, and up to 19 on a
  0.25x..2x ramp; a flat 1x curve was unaffected and the one-shot result was
  already exact). The anchor now advances by the consumed integral from the
  live `inPoint`, so the per-move increments compose back to the one-shot
  result.
- **A head trim of an over-consuming ramped clip composed the clamp and the
  rebase into a broken window.** A relink can leave a clip reading past its
  asset's end (a legal saved state the render freezes), and the rebase pins the
  kept span's read end by continuity, so no head position could heal it: the
  clamp's duration and the rebase's anchor produced a window that neither fit
  nor stayed continuous (measured over-runs of 1.66s, 1.90s and 1.32s on the
  repro cuts). The command now recovers after the rebase: hold the rebased
  anchor and shrink the span to fit, or, when the cut fell inside the frozen
  region, slide the window onto the asset's readable tail (the content shifts
  by the over-run, the same cost the Alt-drag recovery accepts). A reversed
  tail move's re-derived anchor recovers the same way, and a head drag keeps
  its right edge anchored.
- **Extending a forward ramped clip's head re-cut the picture.** The rebase
  fired only on a shrink, so the caller's raw inPoint (timeline seconds, not
  the source the reveal consumes) applied as given: on a 1x..4x ramp at inPoint
  10, a 1s extension read [9, 23] where the kept span holds [10, 20]. The
  rebase now covers the extension direction: the curve shifts right by the
  revealed head (exact for any easing, a shift asks nothing of the shape), the
  old head rate constant-extends across the reveal, and the anchor keeps the
  old head's frame minus the reveal consumed at that rate. A REVERSED head extension
  needed no fix (the low anchor is pinned and the mirrored read covers the
  reveal by itself), which the old asymmetry proved.
- **The `!fits` rate-stretch corner paid three whole-document clones per
  pointermove.** The corner validates the pair up front to surface the
  command's own message, but the clamped span cannot change mid-drag, so the
  verdict is now reached once per gesture and reused: a validated pair
  dispatches without a second clone, and a rejected one applies nothing for
  the rest of the drag (previously the two `applyTransient` calls still ran on
  every move after the validation, three clones per frame in the corner).
- **Keyframe dots promised a keyboard path they did not have.** The dots are
  focusable `role="slider"` elements, but the graph wrapper swallowed arrow
  keys to protect the global shortcut, leaving a screen-reader user silence.
  Each dot now nudges its own time by one frame on Left/Right (clamped to the
  clip, mirrored for a reversed time-remapping row so Left moves the dot left
  on screen, stepping while held like a native slider thumb). Fixing this also
  fixed a real focus bug: the dots' React keys contained their time, so every
  move remounted the dot and dropped focus mid-interaction.
- **Splitting an eased keyframe curve re-timed the clip.** A preset easing is
  a function of normalized progress and cannot be re-scaled onto a shortened
  span, so the split halves drifted from the original curve (up to ~1s of
  source). Easing is now DATA: a keyframe can carry the exact bezier control
  quad of its outgoing segment (`easeOut`, hydrating from old files through
  the preset name), and a cut SUBDIVIDES the crossing segment with de
  Casteljau, stamping the exact sub-curves on both halves. Splits, forward and
  reversed head trims and reversed tail trims are now exact for every easing;
  the bezier x-solver was tightened to 1e-9 so the subdivision data survives
  re-evaluation.
- **The slider a11y fix lived in a generated shadcn file.**
  `src/components/ui/` is meant to stay untouched, and the forwarding could not
  ride a root prop (Radix names the `role="slider"` thumb from its own props),
  so the label now travels through an editor-owned `NamedSlider` that composes
  the same primitive; the generated Slider is back to stock and the thumb
  naming is unchanged (tests and the battery still address sliders by role and
  name).
- **Three mirrored and corner trim-window bugs the linear tests could not
  see.** A reversed head trim stamped the crossing segment's sub-curve on the
  array END it appends to, where no segment starts, and re-applied the preset
  name over the shortened span: an eased reversed head trim drifted 6.4e-3 s
  of source where the split and forward paths are exact. The mirrored read
  integrates the kept curve from the source-side origin, so the left
  sub-curve now rides on the last surviving keyframe and the boundary reads
  linear. The reversed-tail guard validated the caller's `inPoint` at the
  requested duration, which is not the window the move produces (a reversed
  tail pins the HIGH end): extending a clip whose high end sat exactly on the
  asset's end was rejected although the reveal below the low anchor was
  legal. And a forward head extension could persist a negative `inPoint` when
  the old head rate exceeded the gesture's static-rate room (a 2x head
  extended 1s from `inPoint` 1 landed at -1); the rebased anchor is now
  validated for bounded material and the move rejected instead of writing an
  unreadable window. Unbounded clips (an image, a text clip, a clip whose
  asset is gone) have no source window: their `inPoint` stays pinned at 0 and
  the rebase never touches it.
- **Constant-rate trims ignored the clip's speed.** `inPoint` counts source
  seconds, but the trim gesture handed over a timeline delta and the rooms
  assumed a 1x span: at 2x, a 1s head trim moved the anchor by 1 source second
  instead of 2 (re-cutting the kept span by the difference), the head room was
  twice the timeline the source actually buys, and the tail room was twice
  over. The command now derives a constant-rate head anchor from the timeline
  move, and `trimRooms` converts the forward rooms through the rate exactly as
  the reversed ones already did. Reversed and ramped paths are untouched.
- **A forward ramped head extension grew its curve on every drag frame.** Each
  `pointermove` dispatched its own `trimClip`, and the extension rebased the
  curve on top of the previous frame's result while unshifting a redundant pin
  keyframe: a 1s drag in 60 steps left 62 keyframes (one per frame, without
  bound), and every later `sourceTimeAt` then scanned 60 extra segments in both
  the preview and the export. The pin changed no rendered value (every reader
  constant-extends the curve before its first keyframe), so it is gone and the
  shifts compose: N steps now land on the exact one-shot curve, at the same
  keyframe count and anchor.
- **An over-consuming head trim that did not move the head re-anchored the
  source below 0.** The over-consume clamp shortens a window that already read
  past the asset, and `spanDelta` counted that clamp as a head shrink, so the
  rebase fired for a head that never left its frame. On a curve slower than 1x
  (`integral - span` negative) the anchor went negative (measured `inPoint`
  -0.2667 for a 0.6x, 4s span at `inPoint` 0 on a 2s asset). The rebase is now
  gated on the caller actually moving the head: a no-movement trim keeps its
  anchor and the shortened span is what fits the asset.
- **Re-picking the active easing un-subdivided a split or trimmed curve.** The
  picker renders a segment's `interpolation` name as its pressed button, but a
  bounded segment also carries the exact subdivided sub-curve in `easeOut`.
  Clicking the already-pressed name rewrote that data with the full-span preset
  (0.34s of source drift at the midpoint on a 1x..4x split eased ramp), so a
  click on a control that looked inert changed the picture. Picking the name a
  keyframe already shows is now a no-op while it carries exact data.
- **`withSegmentControls(kf, undefined)` kept the old `easeOut`.** The doc
  promised `undefined` meant linear, but the spread left any existing field in
  place, so a caller asking for linear silently kept the previous shape. The
  field is now deleted.
- **The battery step-count drift lock, an Alt-drag recovery battery step, and
  the docs battery counts** (45 steps) from the 0.6.0 verification round.

## [0.6.0] - 2026-09-29

### Added

- **Keyframe easing.** Every keyframe carries an interpolation: linear
  (unchanged default), easeIn, easeOut or easeInOut, solved by a hand-rolled
  cubic-bezier evaluator (`bezier.ts`, the Premiere default control points) that
  both render paths share. The easing picker in the Effect Controls graph
  rewrites the active keyframe through the existing `setClipKeyframes` command;
  saved files hydrate the field with unknown names falling back to linear.
- **Speed curves (time remapping).** `timeScale` joins the animatable properties
  (bounds reuse the clip speed limits 0.25..4), and `sourceTimeAt` integrates
  the curve from the clip start, so a clip can ramp from 1x to 4x inside one
  clip. Timeline duration and export frame count never change: what moves is
  where each frame reads its source. The preview steps ramped clips per tick
  (the same parked-seek path reverse uses, so the browser's variable-rate audio
  is never asked to do something it cannot), audio is dropped for a ramp's whole
  link group at all three gain/mix sites through one derived predicate, and
  split redistributes the curve so both halves play the unsplit frames (exact
  for every easing: an eased segment's bezier is subdivided at the cut with de
  Casteljau and the halves carry the exact sub-curves); a trim re-validates the
  kept span through the same integral, and a head trim rebases the curve so the
  kept span keeps reading the frames it read before the cut (eased cuts
  subdivide the same way).
- **Temperature/tint grading.** A white-balance shift (-100..100 each) compiled
  to one SVG `feColorMatrix` per graded clip, referenced by id from both render
  paths' filter chains, so the preview and the export cannot disagree. The
  Inspector's Clip tab gains the two sliders; the file format carries the two
  fields (neutral collapses to absent).
- **Scopes in the monitor.** A collapsible section inside the preview panel
  (default off) draws a luma histogram and an RGB balance meter from a bounded
  256x144 downsample read at ~10 Hz, never the full 4K frame per render.
- **Noise reduction.** A "Reduce noise" switch on audio-bearing clips builds a
  fixed broadband chain (rumble high-pass, hiss low-pass, a gentle peaking cut
  in the hiss band) into BOTH the preview mixer and the offline export mix from
  one shared builder, and joins the shaping signature so toggling it mid-playback
  rebuilds the chain. A rendered-response test measures white-noise band energy
  through the spec biquad formulas (rumble and top octave halved, the speech
  band preserved, the hiss band measurably cut).

### Fixed

- **Preview and export color stacks were two copies of one string builder.**
  They had drifted only in rounding, but that was enough to silently drop a
  saturation of 1.00049 from the preview while the export kept it. Both paths
  now consume one `buildColorFilter` (`color.ts`), locked by static wiring tests
  plus a hardcoded expectation of the exported filter string, so a value can
  never round away on one side again.
- **The reversed-clip trim is proved in pixels.** The new battery step
  `f05_reverse_frame` (the battery runs 45 steps) reverses the trimmed 1.50 s
  video part, parks on the timeline frame at 0.60 s, samples the composited
  monitor, drags the tail left a fixed 0.5 s and re-parks on the same time: the
  kept frame must sample identical. That pins the tail's low anchor end to end
  in the real compositor, which jsdom cannot see. Proven red first: the run on
  the pre-fix pinning failed with a changed frame sample.
- **The battery's clip counter counted the Inspector's sliders.**
  `clipcount()` matched `[aria-label^="Clip "]`, which also matches the
  Inspector's own slider labels, so exact-count assertions silently depended on
  which clip was selected; the new grade sliders (two more such labels) surfaced
  it as a duplicate step failing with "D moved -1 clips". Timeline clips are now
  counted by their testids, the same identity the selection-ring helpers use.
- **The export's EQ bands skipped the clamp the preview applies.** `mp4.ts`
  assigned `clip.eq.{low,mid,high}` raw while the preview clamped them to
  +/-24 dB, so a hand-edited project exported a different EQ than it previewed.
  Both paths now read one named bound from `constants.ts`, locked by a static
  test.
- **The speed controls lied on a clip with a time remapping curve.** The curve,
  not the static rate, decides how a ramped clip consumes source, so the Speed
  slider changed a field the engines never read, the clip badge advertised a rate
  that was not in effect, and Alt-drag rate stretch threw inside `trimClip` and
  was swallowed, so a lengthening drag simply stopped responding. The slider is
  disabled and the badge hidden while a curve exists (with a pointer to the Time
  remapping row), and Alt-drag falls through to a plain trim.
- **Adding a ramped clip applied the constant-rate length rule.** `addClip`'s
  `clampClipToMedia` still divided the remaining source by the static speed, so a
  ramped clip carrying a stale high speed was truncated even though its curve fit
  the asset. The add path and `setClipSpeed` now share one ramp predicate, both
  leaving the curve to decide how much source the span consumes.
- **The export flattened every eased volume curve.** 0.6.0 taught the preview to
  ease with the keyframe `interpolation` field, but `clipGainSchedule` still
  emitted every keyframe as a plain ramp, so the Web Audio automation the
  exporter schedules rendered straight lines where the monitor eased (up to 18
  points of gain on a 4 s fade). An eased segment is now sampled into 16 short
  linear ramps, keeping the two paths within half a percent of each other; a
  linear curve still emits exactly the schedule it always did.
- **A reversed clip's time-remapping row sat on the wrong axis.** `sourceTimeAt`
  indexes a reversed clip's `timeScale` curve at `duration - local`, while the
  Effect Controls row read the playhead, wrote the diamond's keyframe and
  plotted its dots in plain clip-local time, so the whole curve appeared
  mirrored: at local 0 the slider read 1.00 where the engine applied 2.00. That
  row's axis is now flipped to match (self-inverse), for the value, the diamond,
  the slider write and the graph's dots and drags. The two lookups that measure a
  DISTANCE to the playhead (the keyframe the easing picker edits and the one the
  diamond removes) now measure it on that same axis too, so they no longer target
  the other end of the curve.
- **Trimming the head of a reversed clip re-cut the footage.** A head move
  advanced `inPoint` by the caller's timeline-local delta, but a reversed clip's
  head edge shows the span's HIGH end, so the surviving window jumped a full
  head-length up the source: a 4 s ramped clip trimmed to 3 s rendered source
  6.25..1.00 instead of the 5.25..0.00 the retained locals showed. A reversed
  head move now keeps the low anchor and lets the duration carry the change,
  which repairs the long-standing constant-rate case too.
- **A rejected Alt-drag rate stretch applied half of itself, silently.** The
  gesture dispatched `setClipSpeed` then `trimClip` through `applyTransient`,
  which swallows command errors on purpose (slider previews rely on it), so the
  rejection never reached the gesture's `catch`: the speed change stayed applied
  along with the duration it re-derived, and the "Cannot rate-stretch that far"
  toast was unreachable code. The pair is validated against the live doc
  whenever the decision cannot guarantee the trim fits, so a rejection changes
  nothing and the toast fires.
- **The Time remapping row was offered on audio clips.** A ramp drops its link
  group's audio in both render paths, so on an audio-only clip the row could
  never do anything audible: seeding a curve there silenced the pair while the
  picture half (which reads its OWN curve) stayed untouched. The row is
  picture-only now, like the reverse switch; the static Speed slider still
  re-times the audio element. Both gates key off the clip's `audioOnly` flag, not
  only the track kind, because `clipFitsTrack` lets an A/V pair's audio twin move
  onto a video track, where the track kind alone still offered the picture-only
  rows (a ramp seeded there muted the pair).
- **The keyframe graph's dots had no key behaviour of their own.** They are
  focusable `role="slider"` elements, so an arrow key pressed on a focused dot
  drove the global shortcut (frame-step, jump-to-edit) while the dot did
  nothing. The graph wrapper now carries the same arrow guard as the easing
  picker directly above it.
- **The documented temperature/tint gain range was wrong.** Temperature and tint
  sum into the red and blue rows, so the legal square reaches 0.625..1.375 at
  its corners, not the 0.75..1.25 the comment claimed and the axis-only test
  implied. The comment states the real range and the test pins all four corners.
- **The scopes stayed dead after the monitor was resized.** `unavailable` was
  set by the read's `catch` and cleared only by a canvas identity change or a
  close/reopen, while the sampling interval stopped for good; a resize resets a
  canvas's origin-clean flag, so the canvas could be readable again with the
  meters frozen. The interval now keeps running while the banner is up and
  clears the latch as soon as a read succeeds.
- **A reversed clip's tail edge slid the picture instead of trimming.** The
  round-5 fix gave a reversed clip's HEAD the right anchor (its head shows the
  span's high source end, so a head move keeps the low anchor and the duration
  carries the change) but the tail kept the forward rule, which pins `inPoint`.
  A reversed clip's tail is its LOW source end, so pinning `inPoint` moved the
  other end instead: dragging the tail of a 4 s reversed clip to 3 s shifted
  every kept frame one second up the source (a frame that read 3.5 read 2.5
  afterwards) while the edge under the pointer never changed. The tail now holds
  the HIGH end and re-derives the low anchor, mirroring the head rule: for a
  ramped span that is the curve's integral over the timeline the tail gave up,
  plus the curve shifted down onto the new origin with the rate at the cut pinned
  as a keyframe at 0. `trimClip` also takes the moved edge explicitly
  (`edge: 'head' | 'tail' | 'span'`) instead of inferring it from `inPoint`,
  which a reversed tail move cannot be read from, and the trim rooms the gestures
  clamp against are mirrored with it, so a reversed clip's head can extend into
  the source above it (it was refused whenever `inPoint` was 0) and its tail into
  the source below.
- **Every slider in the app was unnamed to assistive tech.** The shared shadcn
  `Slider` spread the caller's `aria-label` onto the Radix root, but the element
  that carries `role="slider"` is the THUMB, and Radix reads a thumb's accessible
  name from the thumb's own props (its built-in Minimum/Maximum labels only exist
  for two or more thumbs). The label therefore named nothing, so the Control
  panel's Temperature and Tint thumbs, whose `<label for>` cannot associate with a
  span either, were announced as unnamed sliders. The shared slider now forwards
  the label to the thumb (a single-value slider only, so a multi-thumb caller
  keeps Radix's own labels), the grade rows use their visible labels, and f05_gain
  reaches the gain slider by role and name instead of a CSS walk.
- **The battery could not tell a failed snapshot from an absent feature.**
  `snap()` discards agent-browser's stderr and every assertion pipes it into
  grep, so a failed, timed-out or empty read looked exactly like a missing
  control. `set -o pipefail` now carries the read's status through the pipeline.
- **f05_gain exercised the wrong slider.** f05_mute switches the Inspector to
  its Effect Controls tab to reach the denoise switch and nothing switched back,
  so the "gain reaches 200%" step sampled the Effect Controls Volume row instead
  of the Clip tab's Gain slider it is named for (the assertion passed because
  both top out at 200%). The step switches back, like f07_export already did.
- **A forward head trim could flatten the ramp it kept.** The rebase's boundary
  test inspected the END of the kept curve, but the forward branch appends its
  boundary keyframe at the START (local 0), so a survivor at exactly `2 * cut`
  shifted onto `cut` and the guard read that as "boundary present": the pin was
  skipped and the kept span played at the survivor's constant rate (flat 2x on
  the repro, 0.5 s of wrong source on the linear 1x..2x fixture, and unbounded
  in general: the error is the survivor's rate gap times the kept duration).
  Each branch now tests
  the end it appends to, and a regression test cuts the existing ramped fixture
  exactly in half, the collision the old guard missed.
- **Alt-drag rate stretch did nothing on a clip that over-consumed its asset.**
  A relink to shorter media replaces the asset and leaves clip windows
  untouched; the gesture held the source span fixed, so the trim's window guard
  rejected every pointer position (one toast, a dead edge). The decision now
  clamps the span to the asset's readable tail, which makes the dispatched pair
  satisfiable again and lets the drag recover the clip, and it reports when even
  the minimum span cannot fit. Only that corner still validates the pair against
  the live doc, so the common path no longer throws away a whole-document clone
  on every pointermove. The new battery step `f02_ratestretch_relinked` proves
  the recovery end to end: it imports a generated 2 s WAV, clips it, saves and
  reopens the project (leaving the file offline), relinks it to a 1 s WAV, and
  alt-drags the tail; the badge must show the clamped 1 s span's rate, not the
  doubled rate a held 2 s span would read.
- **Auto-duck dipped the music under reversed dialogue that can never be
  heard.** Both render paths drop a reversed clip's audio, but the ducking
  guard only skipped ramped link groups, so a reversed dialogue clip still
  drove the duck. It is skipped now.
- **Battery step counts drifted again.** `AGENTS.md` and `docs/structure.md`
  still said 42 steps for a run of 44 (45 with the new rate-stretch step); both
  are corrected, and
  `docs-drift.test.ts` now locks every battery step-count claim to the `step`
  count in `e2e/battery.sh`, so the next drift fails the suite. The never-called
  `clip_named_count` helper (a `grep -c` that exits 1 on a legitimate zero count
  under `pipefail`) is deleted.

## [0.5.6] - 2026-09-28

### Fixed

- **File > Open (and the toolbar's open button) never actually loaded a saved project.** The
  picker handed the file's raw JSON TEXT to the validator, which validates an already-parsed
  object, so every real open failed with "Invalid project file: root is not an object". The bug
  was as old as the project-file feature itself (0.3.0) and invisible to the unit tests, which
  call the validator with parsed objects; only the autosave restore (which parses correctly)
  ever worked. The picker path now runs through the same `parseSerializedDoc` the restore path
  uses, and a new regression test round-trips a real File object. Found by the extended battery:
  the save/open roundtrip step surfaced the silent failure.
- **The menu bar no longer shows a native vertical scrollbar at its right edge.** The bar is 32px
  tall (h-8) while the menu primitive pads 4px vertically and the labels stand 28px (h-7): 36px of
  content in a 32px box, so the bar overflowed by 4 invisible pixels. With the bar declared
  `overflow-x-auto` (for narrow windows), CSS promoted the vertical axis to auto too, and Chromium
  painted a full scrollbar with up/down arrows for an overflow nobody could see. The bar now
  collapses the primitive's vertical padding (py-0, the labels center in the 32px band) and forces
  `overflow-y-hidden`; horizontal scrolling on narrow windows is untouched. Locked by
  `menubar.test.tsx`.
- **The menu bar shows the running version at its right edge.** A small muted `v0.5.6` label sits
  where the stray scrollbar used to be, fed from `releases.ts` (the same gate-locked source as the
  welcome modal, so it cannot drift from package.json). It is static text, not a button.

### Added

- **A welcome modal greets you with what changed recently.** After login, the editor opens a
  release-notes modal once per new version: the last five versions, each with at least four short
  highlights, the newest chip filled emerald and the older ones outlined. The greeting is
  recorded in localStorage (`releases:lastSeen`), so it appears again only when the version
  changes, and it waits until the restore-session prompt is resolved (accepted, discarded, or
  never present) so two prompts never stack.
- **Help > What's new opens the same modal any time.** The menu label follows the running
  version, the row carries a light emerald tint (deeper when highlighted) so it stands out, and
  the entry sits next to Keyboard Shortcuts in the Help menu. Both entry points
  render one shared component (`ReleaseNotesModal`); the version blocks stagger in with a
  short slide and fade that is fully wrapped in `motion-safe:`, so reduced-motion users get
  an instant list.
- **The notes are hand-curated and gate-locked.** `src/lib/releases.ts` holds the compact
  text, distilled at release time, and `releases.test.ts` fails `bun run check` when the top
  entry falls behind package.json, when an entry loses a highlight, or when the versions stop
  ordering newest-first.
- **The E2E battery grew to 42 steps.** New coverage: the welcome modal (Help > What's new opens
  it, a recorded version stays silent on reload), a real non-bundled file import through the
  media bin's hidden input, duplicate (D), copy/paste, unlink (Ctrl+L) and ripple delete
  (Shift+Delete), a save-to-file capture plus File > New and reopening the saved `.veproj.json`
  end to end, and a welcome-modal dismissal in every fresh-start step (the greeting hid the app
  from the accessibility snapshot the battery drives with).

## [0.5.5] - 2026-09-27

### Fixed

- **Split, duplicate and paste no longer share marker ids between copies.** All three clone a clip
  whole, so two coexisting copies could hold markers with identical ids: deleting or editing a marker
  on one left the twin behind (extending a split half later resurrected it) and snap exclusion, which
  matches by id, dropped the twin from the targets. Every clone now re-ids its markers (`splitClip`,
  duplicate, paste).
- **A dragged clip no longer snaps to its own markers.** A clip's markers keep a constant offset to
  its own edges during a move, so a snap that fired once stuck for the whole drag and the clip landed
  away from the cursor. `computeSnapPoints` now skips markers of excluded clips alongside their
  edges, and the clip-marker drag passes its own clip too.
- **The snap guide no longer shows a snap the marker never took.** A clip-marker drag can snap at the
  clip edge and then clamp back inside the span; the guide now appears only when the clamped position
  is the snapped one (`snapGuide` in `snap.ts`).
- **`createMarker` clamps NaN and infinities to 0** instead of passing them through, so a bad input
  surfaces as a clamped marker rather than a thrown command error.
- **A clip move no longer snaps to its LINKED PARTNERS either.** Partners shift by the same delta as
  the dragged clip, so their edges and markers also keep a constant distance to it; the snap-point
  computation now excludes every moving clip, not just the one under the pointer.
- **A marker drag interrupted by an unmount no longer strands the store's transient state.** If the
  owning clip is deleted while a tab drag is in flight, the component's unmount cleanup cancels the
  gesture (guarded by an ownership flag so a lane-change remount never cancels a foreign drag).
  Before, the stranded transient blocked autosave for the rest of the session.
- **The menu bar stops re-scanning every marker on every playback frame.** `hasMarkers` is memoized
  on the doc, whose identity is stable while only the playhead moves.
- **A committed change during a drag gesture no longer corrupts the store.** `apply`, `undo` and
  `redo` now end any live transient: before, the gesture's cleanup could restore its base snapshot
  over the committed change, resurrecting a clip deleted mid-drag or reverting an undo, and the
  gesture's commit folded the foreign change into its single undo step.
- **The marker dialog no longer reopens on redo.** The dialog closes when its marker stops resolving
  (undo while open) and now also clears its edit state, so redoing the marker back does not pop the
  stale dialog open again.
- **Trimming one half of a linked pair snaps to the other half again.** The sticky-snap fix had
  over-excluded the selection partners for every drag mode; only a MOVE travels the partners, so the
  exclusion is now move-mode only.
- **The marker dialog's color swatches follow the radiogroup contract**: arrow keys move the
  selection instead of forcing a keyboard user to tab through all eight, and a second pointerdown
  during a marker drag cancels the abandoned drag instead of folding it into the new one. The
  swatches' arrows also stop at the dialog now, so moving the selection no longer steps the playhead
  (or jumps to the nearest edit point) at the same time.
- **A clip marker parked on the clip's end handle stays reachable.** `M` with the playhead past the
  clip end clamps the new marker to the clip's last frame, exactly where the end trim handle sits;
  the marker tabs now render above the trim handles, so such a marker is still draggable, editable
  and deletable instead of starting a trim.
- **A drag resolves cleanly when a foreign commit lands mid-gesture.** `apply`, `undo` and `redo`
  now roll the live gesture back to its base BEFORE taking the history snapshot, so drag frames
  never leak into `past`/`future` (undo used to restore a mid-drag doc nobody committed to), and
  every gesture slot carries a monotonic token: a drag whose slot was closed applies no further
  pointermove frames, which previously mutated the doc with no undo entry behind them.
- **One pointer owns a drag.** Every drag gesture (marker tabs, clip moves and trims, keyframe
  dots, preview text positioning) captures its initiating `pointerId` and ignores other pointers'
  move/up/cancel events, and the editor shell's dangling-commit safety net no longer ends a live
  gesture because a different pointer lifted. That net's blur listener is registered and removed
  with the same function object, so it cannot outlive the shell and commit a gesture after teardown.
  The release handlers follow the same rule: a clip's `pointerup`/`pointercancel` and a keyframe
  dot's both return early for a pointer that does not own the drag, so a second finger lifting can
  no longer commit the clip or keyframe the user is still moving. The keyframe dot also gained a
  `pointercancel` path that discards the drag without adding a history entry. The marquee box and
  the ruler scrub follow the same rule: a second pointer over the lanes no longer steers the box or
  resolves a partial selection when it lifts, and a second pointer on the ruler no longer ends the
  scrub (the ruler hands ownership to the newest pointerdown, so a lost `pointerup` cannot leave it
  unresponsive).
- **A sequence marker can no longer be parked past the sequence end.** The playhead is clamped to
  the sequence, so such a marker was unreachable: `Shift+M` returned it on every press and the
  playhead sat at the end forever. Adding (`M`) or dragging a sequence marker now stops at the
  sequence end, and navigation treats a marker already beyond it as a non-target (it stays visible on
  the ruler and in the project, it just cannot be sought to). The Marker menu's Go to Next/Previous
  Marker items use that same reachability predicate, so they grey out instead of offering a jump that
  would do nothing.

### Added

- **Markers on the timeline and on clips.** `M` drops a marker at the playhead: on the primary
  selected clip when one is selected (anchored to its SOURCE time and clamped into the visible span,
  so trims, speed changes and reversal keep it on the same media frame), otherwise on the sequence
  ruler. A marker carries a name, one of eight Premiere-style colors and notes (double-click a tab,
  use its context menu, or pick Marker > Edit Selected Marker). `Shift+M` / `Ctrl+Shift+M` seek to
  the next/previous reachable marker without wrapping, clicking a tab seeks and selects it, `Delete`
  removes the selected marker, and markers are snap targets for clip moves and trims in both
  directions (a dragged marker snaps to clips too). A trim that pushes a clip marker outside the
  visible span hides it while keeping it in the project, and extending the clip brings it back. The
  pure marker engine lives in `markers.ts` (`markers.test.ts`); the keyboard map, store selection and
  timeline UI are locked by `markers-keyboard.test.tsx` and `markers-timeline-ui.test.tsx`, and the
  E2E battery grew to 33 steps covering the sequence and clip flows.
- **A Marker menu** (after Sequence) and the matching Help > Shortcuts rows. Clip mute moved from
  `M` to `Shift+E`, the closest mapping to Premiere's clip enable on that key; the menu's displayed
  shortcut follows the real keybinding, and the Inspector's shortcut list now matches the map too
  (S snapping, Ctrl+K split, M add marker, Shift+E mute).
- **The docs test-count lock now covers the per-file inventory, not just the totals.**
  `docs-drift.test.ts` only checked the repo-wide headlines, so a row of `docs/testing.md` could
  drift from its suite unnoticed, and two rows collapsed onto one physical line dropped both files
  from the table while the headline total still matched. It now requires every row to name a real
  test file with that file's real case count, one row per file, and rejects a row whose cells were
  merged or whose first cell is not a backticked filename (only the header and separator rows are
  skipped).

### Changed

- **Project files are version 2.** Sequence markers (`project.markers`, timeline seconds) and clip
  markers (`clip.markers`, source seconds) serialize with the project; version 1 files still load
  (with no markers), and a file written by a newer app version is refused instead of loaded
  partially. The autosave key stays `web-video-editor:autosave:v1`, since the payload itself is
  versioned.
- **Timeline snapping now includes markers** (sequence markers plus visible clip markers), and a
  dragged marker is excluded from snapping to itself.

## [0.5.4] - 2026-09-27

### Added

- **Marquee (box) selection on the timeline.** Drag on empty lane space to select every clip the box
  covers; each hit clip's A/V link group expands as one unit, **Shift** adds the covered groups,
  **Ctrl/Cmd** toggles them, and a drag that crosses nothing clears the selection. A click that never
  moves keeps the old deselect behavior. Pushing the box against an edge auto-scrolls the timeline on
  both axes through the same 1px-to-14px ramp the clip drag uses. The hit math and the selection
  resolution live in the pure `marquee.ts` (`marquee.test.ts`); the pointer and auto-scroll lifecycle
  live in `TimelinePanel`. `marquee.ts` is part of the coverage gate, and the E2E battery covers the
  gesture (box drag selects, empty-space click clears).

## [0.5.3] - 2026-09-23

### Fixed

- **A restored session looked broken: black monitor, no explanation, no way back.** A restore (like a
  project load) hydrates every asset offline, because object URLs cannot survive a reload, and the
  engine correctly plays nothing for them. What was wrong is that the bundled samples could never come
  back: their bytes are the app's own, but "Load sample media" de-duped by name only, so with the
  samples already in the bin (all offline) it answered "already loaded" and never refetched them, and
  a sample-based project has no file on disk to pick in a manual relink. Samples now refetch and
  relink themselves on every restore or project load, and the button refetches offline samples instead
  of dead-ending. Imported files still need one manual relink, for the honest reason that the browser
  no longer has their bytes.
- **The monitor now says why a frame is black.** While the playhead sits on a clip whose media is
  offline, the preview paints **Media offline** with the file names and a relink hint, so a black
  frame no longer reads as a broken preview. Locked by `offline.test.ts` (per-frame detection) and the
  sample plan tests in `media-pool.test.ts` (fresh adds and offline relinks).
- **A restore or load is one undo step again.** The automatic sample recovery installed the doc first
  and then applied one `relinkMedia` command per refetched file, so a restore left two or three extra
  history entries behind: a single Ctrl+Z dropped one sample back to offline and blacked out the
  preview again. Samples are now merged into the document before it is installed (`hydrateSampleMedia`),
  so the load stays exactly one undoable operation.
- **Overlapping sample loads can no longer leave twin assets.** The media bin's re-entrancy ref only
  guarded one component instance, so a second load (another press landing while the first was still
  fetching, or a restore racing the button) could pass the dedup check and add a second asset with the
  same name and the same bytes. Overlapping calls now share one run, every write re-checks the live bin
  through `sampleImportAction`, and a batch is bound to the project that planned it: opening or
  restoring another project mid-flight drops the rest of the batch instead of writing the old
  project's files into the new one.
- **A relinked asset keeps the bytes the exporter reads.** Both relink sites built their own patch and
  both omitted the source `file` handle, and `mp4.ts` skips every video asset without one: a clip that
  was relinked after a restore played in the preview but silently vanished from an MP4 export. The
  patch fields now live in one place (`media/relink.ts`) and carry the handle.
- **A manual relink no longer recycles the old file's metadata.** The relink patch preserved a
  thumbnail, waveform and audio flag the previous file had produced, so replacing an asset with a
  different file kept the old thumbnail and still claimed to carry sound (which also corrupted the A/V
  split for future imports of the same asset). The manual relink now clears metadata the new file does
  not provide; sample recovery keeps preserving it, because it refetches the same bundled file.
- **A slow project load can no longer clobber a newer one.** While a load's sample hydration was still
  fetching, another open could install a different project first, and the slow load then overwrote it
  on landing, along with a success toast for a project the user had already left behind. All project
  opens now run through one shared coordinator (`openProjectFile`) that numbers each request and drops
  everything but the newest, and every other installer (File > New, session restore) invalidates
  in-flight loads too, so a pending open can never overwrite a project installed by any other means. A
  canceled file picker no longer invalidates a load that is already running, and the toolbar's open
  button no longer makes the user choose the same file twice (the file its input picked goes straight
  to the coordinator instead of triggering a second picker). Sample-recovery failures during a load
  are reported by the coordinator after its staleness check, so a load superseded mid-fetch can no
  longer raise stale error toasts for a project the user already left behind.

## [0.5.2] - 2026-09-22

### Fixed

- **Preview went permanently black after scrubbing during playback.** Every ruler move sought the
  media elements with force, and the drift corrector re-seeked whenever the element lagged the
  master clock by more than 120 ms. A seek is not instantaneous: the readback position updates
  immediately but the decoded frame arrives later (roughly 130 to 300 ms on a scrub longer than a
  second), so each re-seek interrupted the previous one and the element never finished a decode:
  black picture, no audio, playhead advancing, for the rest of the timeline. The engine now leaves
  an element with a seek in flight strictly alone: the seek completes, the frame lands, playback
  and audio resume. The drift threshold also moved above the worst-case seek latency (0.4 s), so a
  landed seek converges instead of reading as fresh drift. Locked by a mocked-browser test that
  models real seek latency.
- **Restored sessions played nothing in the preview even after relinking.** Restored assets have no
  URL until relinked, but the engine still built elements for them (empty sources stuck in
  error-state) and the relink path left elements stuck in the same seek-starvation loop as above.
  Missing assets are now skipped entirely (no phantom elements, no autoplay attempts on empty
  sources), and a relink swaps a live element in on the very next frame. Locked by tests for both
  the missing-asset skip and the relink recovery. The skip covers the paused scrub path too
  (`drawStill`), which still materialized a phantom `<video src="">` after the main fix.
- Scrubbing on the ruler now pauses playback first, as in Premiere. Dragging the playhead with the
  clock running was the one path that injected a force-seek per pointer move, and it could start the
  starvation loop above even with the seek guard in place. Playback state is restored on the next
  play press; the frame under the playhead is drawn while paused.

## [0.5.1] - 2026-09-22

### Fixed

- Splitting an animated clip preserves its curves. Both halves now get the curve's value at the cut as a
  boundary keyframe, so each half evaluates exactly what the unsplit clip did inside its own span. A ramp
  crossing the cut used to freeze on the left half (or fall back to the static value when the half held no
  keyframes), while the right half jumped straight to its first remaining keyframe.
- Auto-ducking holds the music at the ducked level for as long as dialogue is loud, then releases over
  `attackRelease` once it ends. The release ramp used to start back at the duck itself, so the music crept
  back toward full volume through the dialogue and was already at unity when the dialogue ended. The
  release endpoint is clamped to the clip edge (the clamp runs after the millisecond rounding, so a
  fractional clip length cannot round the last keyframe back outside the clip), and a duck still
  active at the edge simply holds the floor instead of stacking two keyframes on the same instant.
- The export audio gain schedule is sorted chronologically before it is handed to the AudioContext.
  No audible change: browsers keep a time-ordered event list regardless of insertion order, so this is
  a contract cleanup, not a bug fix.

## [0.5.0] - 2026-09-21

### Added

- **Keyframes with an Effect Controls panel.** Opacity, position X/Y, scale, volume and the color
  set (exposure, contrast, saturation, brightness, hue) are animatable per clip. The Inspector gains
  a Clip / Effect Controls tab split; each property row has a keyframe diamond (adds/removes at the
  playhead), a value slider and a light graph whose dots drag in time. Keyframe times are clip-local,
  interpolation is linear (an `interpolation` field exists so eased curves can land without a schema
  break), `splitClip` redistributes the curves, and every keyframe drag is one undo step through the
  transient gesture protocol.
- **Auto-ducking.** The Effect Controls audio section can compute a volume-keyframe curve for a
  music clip that dips under overlapping dialogue, estimated from the imported waveform peaks
  (`ducking.ts`), with a dialogue-source picker. The generated curve is undoable like any edit.
- **Audio shaping: pan, 3-band EQ, compressor** per clip, all native Web Audio nodes
  (`StereoPannerNode`, three biquads at 200 Hz / 1 kHz / 4 kHz, `DynamicsCompressorNode`) in both
  the preview graph and the offline export mix. The preview bakes these settings into a per-clip
  chain and rebuilds it when any of them changes, so an edit is audible without restarting playback.
- **Clip speed and reverse.** A per-clip speed scalar (0.25x..4x) with an Alt-drag rate-stretch
  gesture on either clip edge (`decideRateStretch`: source span fixed, speed re-derives, clamped)
  plus an Inspector slider. Reverse is a per-clip toggle; the export renders it frame-accurately,
  the preview shows a stepped approximation (video elements cannot play backwards in realtime), and
  reversed audio is dropped, as Premiere does. Clips show speed and reverse badges on the timeline.
- **Offline MP4 export via WebCodecs (Mediabunny).** The MediaRecorder/WebM pipeline is retired.
  The new exporter walks a pure frame plan (`export/offline.ts`), decodes source frames
  frame-accurately with `VideoSampleSink` (which is also what makes reverse and exact speed work),
  composites the animated/keyframed doc onto an offscreen canvas, encodes H.264 through
  Mediabunny's `CanvasSource`, and mixes audio through an `OfflineAudioContext` into an AAC track,
  falling back to Opus where the browser cannot encode AAC (desktop Linux, Firefox). Export needs
  no tab focus and no realtime capture, and produces a real MP4 with a correct duration header.
  Every track is opened before the output starts, which Mediabunny requires. Text overlays render
  through the same `drawTextClip` the preview compositor uses, and crossfade audio ramps ride a
  separate gain node so an exported dissolve blends exactly like the preview mix.
- **Color pass.** Per-clip exposure/contrast/saturation/brightness/hue applied through `ctx.filter`
  in both preview and export, so what you see is what you render. `buildFilter` skips the filter pass
  entirely at neutral values.
- **`MediaAsset.file`** keeps the source File for the session so the export can read frame-accurate
  data (object URLs cannot); it is stripped by serialization like the URL.

### Changed

- The README's feature list, limitations and export section now describe the MP4/WebCodecs pipeline
  (the WebM duration-header quirk is gone with the old exporter). The export dialog says the same:
  an offline frame-accurate render whose wall time tracks source decode, not playback speed.

### Fixed

- Reverse reads source frames backwards in the preview and in the export. The plan and the preview
  both used a forward source position, so a reversed clip rendered forward; the mapping now lives in
  one place (`sourceTimeAt`) and mirrors the source span for reversed clips.
- A clip that starts at 0:00 no longer exports silent. The mix scheduled a zero gain on the same
  instant as the clip's own gain, which muted the whole clip; the automation is now a pure schedule
  (`clipGainSchedule`) with the pre-start guard only applied to later clips.
- Text overlays now export. The frame plan already carried text draws, but the composite step skipped
  any draw without a decoded frame, and text clips have none.
- The export audio mix follows the preview's crossfade ramps again (`clipCrossfadeSchedule`), so a
  dissolve no longer hard-cuts in the exported audio.
- Project save/load keeps the 0.5.0 fields. Speed, reverse, pan, EQ, compressor, `animStatics` and
  keyframe curves are hydrated, clamped and sanitized on load instead of silently dropped, so an
  autosave restore no longer loses animation or re-timing work.
- EQ, compressor and pan edits are audible in the preview as soon as they change, instead of waiting
  for the clip's audio chain to be rebuilt for some other reason.
- A keyframe dot drag is one undo step again: the dot snapshots the transient base on pointerdown and
  commits on release, rather than pushing a history entry that undoes to the already-moved curve.
- Splitting a reversed clip keeps the source traversal: the right half keeps the original `inPoint` and
  the left half moves up by the right half's source span, so both halves read the same frames the
  unsplit clip did (forward clips are unchanged).
- A scaled clip (or title) grows from the frame center in the preview and the export: the offsets are
  computed from the scaled size instead of the fitted size, so a 2x scale no longer drifts right/down.
- A speed change reaches a clip that is already playing instead of waiting for the next pause.
- Volume, pan, EQ and compressor edits on one half of an A/V pair are routed to the audio twin, which
  is the pair's sound carrier; before, editing the video half wrote settings nothing could hear.
- Export waits for image decodes before the first frame (a still-decoding image left early frames
  blank) and closes each frame's decoded surfaces as it moves on, instead of holding every bitmap
  until the render ends.

## [0.4.5] — 2026-09-20

### Changed

- **The TypeScript configuration now matches the "strict" claim.** `noImplicitAny` is on,
  `typescript.ignoreBuildErrors` is removed from `next.config.ts`, and `reactStrictMode` is enabled
  (double-render issues in the engine path can no longer hide). No implicit-any errors surfaced: the
  codebase was already typed as if strict were fully on.
- **The verification gate is honest about what it is.** There is no CI server; docs now say "the
  verification gate" instead of implying a CI system exists. `bun run check` remains the golden
  rule after any change.
- **The timeline's gesture logic is now pure and tested in Node.** Lane hit-testing, cross-lane
  compatibility, snap edge choice, trim clamping and selection-partner shifting moved from
  `ClipView` into `src/lib/editor/clip-gesture.ts` with injected geometry (24 new tests). The
  component keeps rendering and DOM wiring; behavior is unchanged.

### Added

- **First React-render tests in the gate.** `timeline-panel-ui.test.tsx` (jsdom + Testing Library)
  renders `TimelinePanel`, asserts lanes and clip markup, and locks the drag commit contract:
  a whole gesture becomes exactly one undo entry, and a cancelled gesture leaves no history.
- **A docs drift lock.** `docs-drift.test.ts` parses the test-count claims in README, testing.md,
  structure.md and AGENTS.md and fails the gate when they disagree with the real suite. Repo-wide
  totals must match exactly; the scoped `src/lib/editor/__tests__` directory counts are compared
  against the real directory contents; unnamed scoped claims get an internal-sanity range. This is
  the mechanical version of testing.md's own "update the counts" convention, which had drifted twice.

### Fixed

- **Two snap-vs-clamp bugs in the extracted gesture math** (`clip-gesture.ts`): a snap point within
  the snap threshold but past the media boundary could override the raw clamps. On tail-trim the
  clip could extend past the asset's end; on head-trim the start could be pushed outside the legal
  window (revealing trimmed source or shrinking below the minimum duration). Snap results are now
  accepted only inside the same bounds the raw path clamps to; both locked with regression tests
  proven to fail on the unfixed code.
- `docs/testing.md`: the `compositing-ui.test.ts` inventory row was glued onto the `av-links.test.ts`
  line (second occurrence of this bug class; now prevented by the drift lock).
- `docs/testing.md`: the E2E battery was described as "28 steps"; it runs 29.
- Removed the orphaned `tailwind.config.ts` (Next starter default, unreferenced; Tailwind 4 tokens
  live in `globals.css`).
- Removed `rethrowFriendly` in `store.ts`, a catch block that rethrew the same error unchanged, so
  the surrounding try/catch did nothing.

## [0.4.2] — 2026-09-20

### Changed

- **Session cookies are no longer signed with the password itself.** The HMAC key is now derived from
  two materials: the new `GATE_SECRET` (independent, machine-generated — `openssl rand -base64 32`)
  and `GATE_PASSWORD`, via `sessionKey()`. Neither value alone can mint or verify a cookie; a stolen
  cookie can no longer be brute-forced for the password offline (the attacker lacks the secret);
  rotating the password still invalidates every live session at once. This revises 0.4.1's recorded
  decision, on review: the cost is one more env var, and it removes a whole attack category instead
  of arguing likelihood.
  - **Production refuses to boot without `GATE_SECRET`** — a silent password-only fallback there
    would quietly reopen the hole. Local dev without the secret falls back to password-only signing
    and prints a one-time warning, so the repo stays contributor-friendly.
  - The password never signs anything directly — it authenticates logins (`verifyPassword`) and is
    one of the two inputs to the signing-key derivation (`sessionKey(secret, password)`), so rotating
    it still rotates the key; the raw password is never the HMAC key itself.
  - 11 new tests: both-materials derivation, legacy-cookie rejection (old-scheme cookies do not verify
    and vice versa), rotation invalidation, cross-material rejection, and the full env-resolution
    matrix (open / both-set / production-throws / dev-fallback) plus init-caching semantics — the
    gate resolves once per process at init (a production misconfiguration surfaces at boot, not on a
    user's first request), the gate-open result is memoized correctly (a `??=` would have re-resolved
    it forever, caught by test before it shipped), and the dev-fallback warning fires exactly once.
    306 → 317 tests.

## [0.4.1] — 2026-09-20

### Fixed

- The gate proxy's asset bypasses matched by **prefix** (`startsWith('/icon')`), so a future route
  named like an asset (`/icon-admin`, `/favicon-api`) would have skipped the gate silently. The
  bypass set is now exact paths only (`/gate`, `/api/gate-login`, and Next's dev-only hot-reload
  endpoint); static assets stay handled by the matcher's exact exclusions. Locked by a static-source
  test that fails if a `startsWith` ever returns to the proxy's path logic.
- `docs/testing.md` was missing the `gate.test.ts` row from the per-file inventory (totals said
  27 files / 304 tests with only 26 rows listed); row added, totals updated to 27 / 306.
- `docs/deployment.md` claimed "the only route served without one [a session]" — inaccurate, since
  the login POST and static assets are also reachable unauthenticated. Reworded to name the real
  bypass set.

### Security decisions (reviewed, declined on purpose)

- **Server-side throttle store.** The failure counter lives in a signed cookie, so a client can reset
  it by clearing cookies or replaying an older value — any client-held state is client-controlled by
  definition. The real fix is server-side state, i.e. an external service for a friction feature on a
  private deployment. Declined: the password's entropy is the actual security boundary; the ramp only
  slows casual guessing. Revisit if the deployment ever becomes a target.
- **Independent signing secret.** The session cookie is signed with the password itself, so an
  attacker holding one valid cookie could brute-force the password offline from it. A second random
  env var mixed into the HMAC key would close that — but the scenario requires already possessing a
  valid cookie, which on HTTPS + HttpOnly means the attacker is effectively in anyway. Declined in
  favour of a strong password; cheap to add later if the threat model changes.

## [0.4.0] — 2026-09-20

### Added

- **Access gate** — a password-protected entry zone for public deployments (e.g. Vercel). Next 16's
  `src/proxy.ts` (the renamed middleware convention) checks a signed session cookie on every request;
  without one, only `/gate` — a minimal, token-styled password screen with zero client JS — is ever
  served, so the app bundle never reaches an unauthenticated visitor.
  - Password comes from the `GATE_PASSWORD` environment variable (`.env.example` documents it; unset
    means the gate is open, so a checkout without the variable is not a mystery outage). It is never
    committed to the repo.
  - Sessions last 24 hours (daily re-login), HttpOnly + SameSite=Lax + Secure in production, signed
    HMAC-SHA256 with the password itself — rotating the password invalidates every live session.
  - Constant-time password comparison; failed attempts counted in a second signed cookie with an
    escalating delay ramp (3 free tries, then 15 s doubling to a 15 min ceiling).
  - 11 unit tests for the sign/verify/expiry/tamper/throttle primitives (`src/lib/gate.test.ts`);
    verified against the production server with a real browser: stranger redirect, blocked deep
    routes, wrong/right password, throttle lockout even for the correct password, expiry, and the
    editor loading after login.
  - E2E battery gains a gate-login step (`g0`) and runs 29/29 against the gated build.

### Fixed

- Login redirects use relative `Location` headers. Absolute URLs built from `nextUrl` normalise the
  origin (e.g. `127.0.0.1` → `localhost` behind the standalone server or a reverse proxy), which
  stranded the fresh session cookie on the wrong host and re-fired the gate right after a correct
  login — found by the battery, not by reading code.

### Changed

- `.gitignore` exempts `.env.example` from the `.env*` rule so the documented variable ships with the
  repo; docs (`deployment.md`, `testing.md`, `AGENTS.md`) describe the gate, the battery login step,
  and the new inventory counts (27 files, 304 tests).

## [0.3.5] — 2026-09-20

Makes the timeline's layers behave the way a layers panel is expected to: a clip can be dragged onto
any layer, a layer can be deleted, an empty layer does not linger, and adding a layer no longer hides
the clips you meant to move onto it. Every claim below was reproduced against the running UI before it
was fixed; 293 unit tests, typecheck, the production build and the 28-step E2E battery are green.

### Added

- **A track-header context menu** (`TimelinePanel.tsx`): Rename Track…, Mute/Unmute Track, Delete
  Track. `renameTrack` and `removeTrack` existed in the command set but were dispatched by nothing, so
  neither was reachable from the UI at all. Delete is disabled for the last remaining lane (the model
  forbids removing it) and renaming is also on double-click.
- **Empty layers are removed by the edit that empties them** (`tracks.ts`, wired into the store). The
  clip move that takes a lane's last clip takes the lane with it, in the same history entry, so one undo
  restores both. A lane that was ALREADY empty is never removed — that is what keeps "add a layer, then
  fill it" working — and the last lane always survives.
- **Drag edge auto-scroll** (`timeline-scroll.ts`, `ClipView.tsx`): holding a dragged clip near the top
  or bottom of the track area scrolls it, ramping from 1px to 14px per frame with depth, so a clip can
  be dropped on a lane that is outside the visible rows.
- **Refused drops explain themselves**: a clip dragged over a lane of the wrong kind marks that lane
  while the pointer is over it and toasts the reason on release, instead of snapping back in silence.
  The refusal is total — the drag keeps applying the legal half of the gesture (the time shift, on the
  original lane) while the pointer sits over the blocked lane, so the drop cancels the transient edit
  rather than committing it and landing the clip at a new time under a toast saying the drop was
  invalid.

### Fixed

- **A clip drag went dead at the first lane it crossed** — the real reason "I cannot move the audio to
  another layer". A clip that changes lane is rendered inside THAT lane's clip list, so React unmounted
  the component mid-gesture: its pointer capture, its handlers and its gesture state died with it. The
  clip landed on the first lane it crossed into and every later pointer move was ignored, so a
  multi-lane move silently became a one-lane move. The gesture is now driven by listeners on `window`
  that outlive the element (and remove themselves when it ends), so a drag follows the pointer across
  as many lanes as it visits and commits as a single undo step.
- **Adding a track hid the lanes you were looking at.** A new lane takes its slot above the other lanes
  of its kind, pushing everything below it down by one row — and with only about two rows visible at a
  typical window height, the lane holding your clips scrolled out of view, which is what made the new
  layer look unusable. The timeline now scrolls by exactly the height of the inserted row, cancelling
  the shift; the browser clamps it, so when every lane still fits nothing moves at all.
- **The auto-scroll loop compounded into runaway scrolling.** Replaying the move inside a frame called
  back into `syncAutoScroll` with the handle already cleared, queueing a second loop on top of the
  running one — the scroll rate grew every frame (178px in under half a second). The next frame is now
  queued before the replay, and the rate holds at 1px per frame near the inner edge.
- **A second drag could steal the history base of the one already running.** `beginTransient()`
  snapshots the doc, and there is only one snapshot: the gesture start guarded against another drag
  with a per-INSTANCE ref, so a drag begun on a different clip (a different `ClipView`, with its own
  ref) was invisible to that check and overwrote the base — leaving the first gesture to push a base
  that was not its own. The shared store flag (`isTransientActive()`) is now consulted, and a second
  drag is refused while the first is live (the click still selects, it just cannot start a drag on top
  of one).
- **The "commit any dangling gesture" safety net pre-empted the gesture it was meant to back up.**
  `EditorShell` registers it on `window` at mount, so in the bubble order it ran BEFORE the drag's own
  pointerup listener and committed the edit before the gesture could decide anything — a refused drop
  that must roll back was frozen into history instead. The gesture's end handler is now capture-phase,
  which the DOM always dispatches before bubble listeners, so the owner decides first and the net only
  ever sees a closed transient.
- **Stale lane geometry resolved drops onto the wrong lane.** The lane boxes were captured at
  pointer-down and never refreshed, so any scroll — auto-scroll, a wheel, a resized timeline — left them
  pointing at the wrong rows. They are re-read on every move.
- **Choosing "Rename Track…" swallowed every keystroke.** The rename field mounts as the menu closes, and
  Radix hands focus back to the header just after, so the field was on screen but never focused — the
  name you typed went nowhere and Enter committed nothing. Only the menu path was affected (double-click
  rename has no menu to fight); the menu's close-focus restore is now suppressed for that one item and
  the field takes focus a frame later.

### Notes

- `removeTrack`, `renameTrack`, `addTrack` and the clip-move command were all correct; the failures
  reproduced here were reachability and gesture-lifetime defects in the timeline UI, not in the state
  core. No command semantics changed.
- The E2E battery gained no steps: the new behaviour is covered by `tracks.test.ts`,
  `timeline-scroll.test.ts` and the source-wiring locks in `compositing-ui.test.ts`, which is where this
  repo already keeps the assertions that need real layout to mean anything.
- The docs moved with the code: `structure.md` and `architecture.md` gained the two new modules (plus
  the prune invariant), `flows.md` the layer-management and drag flows, `design-system.md` the new
  blocked-lane state, and `testing.md` / `README.md` the new inventory totals.

## [0.3.1] — 2026-09-20

Three follow-ups: the dev server now reports failures honestly, the UI layer keeps only the components
the editor actually uses, and the 28-step UI battery scrolls each control into view before clicking it.
No editor behavior changed — 266 tests, typecheck and the production build are green. The battery passes
28/28 with identical results across runs; before the harness fix it reported 25/28 on the same app code.

### Fixed

- **The `dev` script reported success when the server failed to start** (`package.json`).
  `next dev … 2>&1 | tee dev.log` returns `tee`'s exit status, so a boot failure (port already in use,
  a startup crash) still exited 0. It now runs under `set -o pipefail`, matching `start`. Proven by
  occupying the dev port: the old pipeline exited 0, the new one exits 1.
- **The UI battery clicked off-screen controls** (`e2e/battery.sh`), failing three steps on a short
  viewport. The Inspector and the timeline are scroll areas shorter than their content, so a control
  below the fold has no clickable coordinates and the blind click lands on whatever is painted at that
  point instead — the Timeline header for the Inspector switches, the app footer for the audio clip.
  `f03 crossfade`, `f05 mute` and `f05 gain` all failed this way, and `click_clip` was silently missing
  its target in `f07 export prep` (a step that returns success unconditionally, so it never surfaced as
  a failure). Every target is now scrolled into view before it is touched — `insp()` for Inspector
  controls, `click_clip()` / `delete_clip()` for clips, and the spinbutton fills. This was a harness
  defect only: the app was verified correct by scrolling and clicking the same controls live, and the
  battery now reports 28/28 with byte-identical results across runs.

### Removed

- **30 unused shadcn/ui primitives** (`src/components/ui/`), leaving the 18 that app code actually
  reaches: badge, button, context-menu, dialog, dropdown-menu, input, label, menubar, progress,
  resizable, select, separator, slider, switch, textarea, toast, toaster, tooltip. The set was trimmed
  as a transitive closure, so a primitive imported by a kept primitive (or by app code outside `ui/`)
  was never removed; `bunx shadcn add <name>` restores any of them.
- **23 dependencies that existed only to back those primitives**: the `@radix-ui/*` packages those
  files imported, plus `recharts`, `embla-carousel-react`, `cmdk`, `vaul`, `input-otp`,
  `react-day-picker`, `react-hook-form`, `sonner` and `next-themes`.
- **17 dependencies that were already dead** — unreferenced by `src/`, the root config files or
  `globals.css`: `framer-motion`, `next-auth`, `next-intl`, `zod`, `uuid`, `date-fns`, `sharp`,
  `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `@hookform/resolvers`,
  `@tanstack/react-query`, `@tanstack/react-table`, `@mdxeditor/editor`, `react-markdown`,
  `react-syntax-highlighter` and `@reactuses/core`. (`sharp` is safe to drop because the app uses no
  `next/image`.) Runtime dependencies go from 63 to 23.

### Changed

- `theme.test.ts`'s portal-primitive guard drops its `popover.tsx` entry, since that file was removed
  with the trimmed primitives. The guard still covers menubar, dropdown-menu, select and dialog.
- Documentation re-synced with the code after the trim: the ui-primitive count (48 → 18) in
  `design-system.md` and `structure.md`; the menu action-id count (28 → 36) in `architecture.md`; the
  `setClipOpacity` row that was missing from the README's command table; and the `framer-motion`,
  `next-themes`, `sonner` and `popover` references that no longer exist in the project. The shadcn
  restoration command reads `bunx shadcn add <name>`, matching the project's Bun-only tooling.

## [0.3.0] — 2026-09-20

Repository hygiene pass: the project no longer carries any leftovers from the scaffold it was
bootstrapped from — unused vendor tooling, branding assets, and dead backend scaffold are gone. The
documentation set is complete and cross-linked, and a single `bun run check` gate now mirrors CI. No
editor behavior changed — the 266 tests stay green and the production build is unchanged.

### Removed

- **Vendor traces from the starting scaffold.** An unused vendor SDK dependency, its remote favicon,
  and the bundled vendor logo (`public/logo.svg`) are gone.
- **Deployment scaffolding** that never ran in this app: `.zscripts/` (nine template build/dev/start
  scripts), `Caddyfile`, and `tests/*runtime*.sh`.
- **Unused example and inbox folders**: `examples/websocket/` (it imported `socket.io`, which was never
  a dependency), `upload/`, `download/`, and `mini-services/`.
- **Unused backend scaffolding**: `prisma/`, `db/custom.db`, `src/lib/db.ts`, the hello-world
  `src/app/api/route.ts`, the `@prisma/client` + `prisma` dependencies, the `db:*` scripts, and the
  leftover `.env` (a single empty `DATABASE_URL`). The app is client-only and never used any of them.
- The internal `worklog.md`; its history is folded into the `0.2.1` entry below.

### Added

- **`bun run check`** — the full CI gate in one command (`format:check → lint → typecheck → test →
build`), plus the `typecheck` script (`tsc --noEmit`) it calls. Ordering rationale is documented in
  [docs/deployment.md](docs/deployment.md).
- **A complete documentation set** under `docs/`: an index hub, plus architecture, structure, flows,
  testing, and design-system references that cross-link to each other and to the README.
- A local `src/app/icon.svg` favicon coded to the editor's timeline palette, replacing the removed
  remote icon.

### Changed

- `.gitignore` rewritten: dropped the leftover scaffold entries, and added `*.log`, e2e result
  artifacts, and the local agent/editor workspaces (`.claude/`, `.kilo/`, `.freebuff/`).
- ESLint and TypeScript now exclude `.kilo/` (an agent worktree checkout) so the gate inspects only the
  project's own sources.
- The [README](README.md) now links to the docs set, and its stale limitations (single-selection,
  no ripple editing) and test counts were corrected.

### Fixed

- **`bun run start` reported success even when the server crashed** — the `… 2>&1 | tee server.log`
  pipeline returns `tee`'s exit status, so the server's non-zero status was swallowed. The script now
  runs with `set -o pipefail` (environment, redirection, and logging behavior unchanged).
- Two pre-existing type errors in the test suite that `next build` had been hiding via
  `typescript.ignoreBuildErrors`: a nullable `EditorCommand[]` access in `av-links.test.ts` and a
  canvas `getContext` cast in `browser-mocks.ts`. The new `typecheck` step now enforces them.

## [0.2.1] — 2026-09-19

The editor MVP: a browser-based multi-track video editor with a command-driven state core, a
canvas/Web Audio playback engine, Premiere-style editing UX, and WebM export. Reconstructed from the
project's build log, newest work first.

### Added

- **State core** — the `Doc` model (`{ project, media }`, all times in seconds), 22 validated commands
  applied through `applyCommand`, whole-document snapshot undo/redo capped at 100 entries, transient
  gestures that collapse a drag into one history entry, snapping, and crossfade math shared by the
  compositor and audio mixer.
- **Playback engine** — `PlaybackCore` with an `AudioContext` master clock, a per-clip media element
  pool, drift correction (120 ms), a per-clip Web Audio gain graph (`gain × clip mute × track mute ×
crossfade alpha`), and canvas compositing (bottom-to-top, contain-fit, styled text, opacity).
- **Timeline** — move, trim, split, duplicate, delete, cross-track drags, snapping, canvas ruler
  scrubbing, ctrl/wheel zoom, and a playhead-following scroll.
- **Cross-dissolve transitions** — per-clip `transitionOut` with a real overlap, clamped at render time.
- **Text overlays** — text tracks and clips with full styling, plus drag-to-position directly in the
  program monitor with a dashed outline.
- **Export** — `MediaRecorder` capture with low/medium/high bitrates, progress, cancel, and inline
  preview.
- **Persistence** — `.veproj.json` save/load (object URLs stripped), 800 ms debounced localStorage
  autosave, and a restore-or-discard banner.
- **Premiere-style editing UX** — a menu bar with no dead items or fake shortcuts; a resizable,
  collapsible, persistent panel workspace; a verified Premiere keyboard map (razor on `C`, Add Edit on
  `Ctrl+K`, ripple delete on `Shift+Del`, `Ctrl+L` link toggle, `J`/`K`/`L` shuttle).
- **A/V links** — videos with audio land as a linked video + audio-only pair that selects, moves,
  splits, duplicates, deletes, and pastes as one unit, with the engine shadowing the embedded audio to
  prevent double playback.
- **Multi-selection** — Shift/Ctrl click with link-group-aware group operations, a full clip context
  menu (cut/copy/paste/split/duplicate/link/unlink/ripple delete), and group-aware keyboard shortcuts.
- **Layer compositing** — per-clip opacity that stacks with crossfade alphas, and drop-between-tracks
  with a live `+ V2`/`+ A2` insertion indicator that places a new layer at the exact z-position.
- The `e2e/battery.sh` UI battery (28 steps) and the mocked browser-API harness used for A/B
  verification of the engine.

### Changed

- **New projects default to Full HD (1920×1080 @ 30fps)**, up from 1280×720, in both the factory and the
  deserialization fallback. Existing files keep their stored dimensions.
- `addTrack` inserts a new track at the head of its kind's group, so the newest track stacks on top
  (Premiere semantics).

### Fixed

- **Export cancel deadlocked** — cancelling paused the core without resolving `playbackDone`, so the
  recorder kept recording and the poll interval leaked. Found by the mocked harness, fixed by resolving
  in both the frame callback and the cancel guard.
- **The playhead painted over the sticky track headers** when the timeline scrolled, and left two
  magenta dots from row borders; fixed by splitting the line/diamond and confining them to the track
  rows with a documented z-scale.
- **The media bin and inspector could not scroll** — `PanelShell`'s content wrapper was a plain block
  box, so the panels grew to content height and were clipped; it is now a `flex min-h-0 … flex-col`
  wrapper.
- **The preview transport was clipped** when panels were resized; the panel is a flex container, the
  transport is `h-12 shrink-0`, and the volume slider keys off the panel width via a container query.
- **Load sample media could spam duplicates**; loading is now idempotent with clear feedback.
- **Unlinking silently skipped the audio twin**, and **pasting forged false link bonds**; both were
  caught by tests and fixed (the unlink loop no longer destroys its own anchor mid-iteration, and paste
  re-links per original group).
