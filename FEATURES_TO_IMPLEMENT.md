# Features to implement

A working checklist of editor capabilities. `[x]` means shipped, `[ ]` means open. The detailed sections below cover the open work and keep shipped context. This is a planning document, not a commitment or a release plan. It was written against `v0.31.4` on 2026-12-01 and updated for the `v0.33.0` sequence range and delivery presets release.

The analysis is based on the current code, not only on the roadmap. Each item names the existing surface it would extend, so the work can start without another survey.

## Checklist

- [x] On-device auto captions (shipped in v0.32.0)
- [x] Timeline in/out and delivery presets (shipped in v0.33.0)
- [ ] Media organization and a sequence browser
- [ ] Shape masks
- [ ] A real audio mixer
- [ ] Silence detection and auto cut
- [ ] Adjustment layers
- [ ] Auto reframe and background removal

Check an item only when it ships. The priority table and sections below explain the open work.

## Where the codebase is now

- Branch `updates`; the v0.32.0 caption MVP, the v0.32.1 captions left-dock patch, and the v0.32.2 landing copy patch are committed, and the v0.33.0 sequence range release is the current release.
- 148 test files and 4,417 tests. Documented coverage is 98.93 statements, 98.56 branches, 98.76 functions, and 99.40 lines against a 98.5 floor.
- The browser battery is 76 steps. The project format is version 10.
- The v0.33.0 release adds the root sequence In/Out range, delivery presets, and project-frame safe zones. The rest of the list below is workflow and organization work.
- The Premiere gap tiers in `ROADMAP.md` are marked complete. What remains there is a short list of deliberate non-goals.

The editing core is strong: multi-track timeline, links, compound clips, effects and keyframes, text and captions, on-device auto captions, recording, offline MP4 export, durable media, and project bundles. The missing pieces are workflow and organization around that core.

## What is already strong

Keep these in mind when scoping new work. The gaps below are real, but most of them have an existing foundation to build on.

- **Timeline editing:** selection, razor, ripple trim, slip, pen, multi-select, marquee, track targeting, ripple delete, close gaps, join clips, insert and overwrite placement, and three-point editing.
- **Effects and color:** transitions, opacity, blend modes, crop, chroma key, track mattes, motion blur, easing, grading, scopes, and LUTs.
- **Text and captions:** styled text, fonts, text presets, shapes, stickers, SRT import, a Captions tab in the Media panel, SRT/VTT download, and on-device auto captions.
- **Audio:** per-clip gain, pan, EQ, compressor, denoise, volume automation, auto-ducking, track mute and solo, and a master volume.
- **Recording:** voiceover, screen, and camera capture through the normal media path.
- **Delivery:** offline H.264 and AAC export, audio-only export, MOV and MKV, custom resolution and bitrate, a sequence In/Out range, delivery presets, and project bundles.
- **Persistence:** durable OPFS media, autosave with restore, cross-tab ownership, and relinking.

## Priority order

| Rank | Feature                                   | User impact     | Relative size   |
| ---- | ----------------------------------------- | --------------- | --------------- |
| 1    | Media organization and a sequence browser | High            | Medium          |
| 2    | Shape masks                               | Medium to high  | Large           |
| 3    | A real audio mixer                        | Medium          | Medium          |
| 4    | Silence detection and auto cut            | Medium          | Medium          |
| 5    | Adjustment layers                         | Medium          | Medium to large |
| 6    | Auto reframe and background removal       | High, but later | Large           |

The sizes are relative, not estimates in days. The order is a recommendation, not a fixed plan.

## 1. Media organization and a sequence browser

**Why it matters.** The media bin is a flat list, and the project has one main timeline. Both are fine for a five-asset test and painful for a real project. Users cannot find an asset by name, group related footage, or keep two independent cuts in one project.

**What exists.** `src/components/editor/MediaBin.tsx` has a Media tab and a Project tab and renders a flat list with no search, sort, filter, bins, folders, or favorites. `Project.sequences` exists in `src/lib/editor/types.ts`, but in practice it holds compound clips and template-created children. The `addSequence` command exists at `src/lib/editor/commands.ts:895` and has no production caller. `src/components/editor/ProjectItemsPanel.tsx` lists generated items in the active sequence only. There is no sequence browser.

**What to build.**

- Search by name, filter by kind, duration, and used or unused, and sort by name, date added, or duration.
- Bins or folders for grouping assets without moving the bytes.
- Favorites or a pinned section for assets used repeatedly.
- A Sequences panel with new, duplicate, rename, switch, and delete.
- Per-sequence settings and export of a chosen sequence.
- Duplicate Sequence as the clean path to aspect variants and review versions without duplicating the project.

**Dependency note.** A sequence browser would make per-sequence In/Out ranges and export targets first-class; the root range ships independently and remains the one export window today.

**Relative size.** Medium.

## 2. Shape masks

**Why it matters.** Crop is a rectangle, chroma key needs a color, and a track matte needs a second track. There is no ellipse, rectangle, or bezier mask to isolate a face, vignette a shot, or build a split screen. This is the most conspicuous creative hole left for prosumer users.

**What exists.** The effect union at `src/lib/editor/types.ts:227` is crop, chroma key, track matte, and motion blur. The compositor already paints soft rectangles and builds alpha mattes for track mattes, and preview and export share that path. What is missing is mask authoring.

**What to build.**

- A mask effect with rectangle, ellipse, and bezier points.
- Feather, expansion, and invert controls.
- Keyframeable mask shape, with the same easing and graph behavior as other properties.
- A monitor gizmo with point handles and real-path hit testing.
- One shared mask render for preview and export, reusing the existing alpha mask surfaces.

**Relative size.** Large.

## 3. A real audio mixer

**Why it matters.** Per-clip audio tools are strong, but there is no track-level gain or pan. Fixing a noisy track or balancing an interview means selecting every clip on the lane. There is also no meter surface beyond the monitor.

**What exists.** `Track` in `src/lib/editor/types.ts` has `muted`, `solo`, `locked`, `visible`, and group membership, but no gain or pan fields. `src/components/editor/PreviewPanel.tsx` has a master volume. Per-clip gain, pan, EQ, compressor, denoise, and volume automation all exist and are shared by preview and export.

**What to build.**

- Track gain in dB and track pan, serialized and hydrated with validation.
- A mixer panel with track faders, pan controls, and level meters.
- A master meter and master fader.
- Optional per-track effects, if the shared audio chain can carry them without branching.
- One undo entry per gesture, matching the existing slider and drag rules.

**Relative size.** Medium.

## 4. Silence detection and auto cut

**Why it matters.** Removing dead air from talking-head footage is one of the highest-value repetitive tasks, and there is no silence analysis in the editor today.

**What exists.** Waveform peaks, auto-ducking, and a shared decoded-audio path for export. Nothing scans for gaps or silence.

**What to build.**

- An analysis pass over the decoded audio for a clip, track, or sequence.
- Threshold, minimum silence, and padding controls.
- A preview of detections as markers or highlighted ranges before applying.
- Apply as ripple deletes or trims, with one undo entry.
- Refuse locked tracks and report the reason, matching the existing command rules.

**Relative size.** Medium.

## 5. Adjustment layers

**Why it matters.** Effects are a per-clip stack. A consistent look means copying the same grade onto every clip, and changing it later means doing it again. There is no adjustment clip that applies an effect stack to everything below it across a time range.

**What exists.** Effects live on `Clip.effects`. There is no adjustment clip type. The compositor and export share the effect evaluation path, which is the right base for this work.

**What to build.**

- A clip kind that contributes no picture but applies its effect stack to the composited result below it, within its span.
- A clear rule for nesting and for tracks above the adjustment clip.
- Preview and export parity, including track mattes and masks.
- A visible timeline representation that cannot be confused with media.

**Dependency note.** This is not just another effect entry. It changes compositing order, so it needs a deliberate model decision before implementation.

**Relative size.** Medium to large.

## 6. Auto reframe and background removal

**Why it matters.** These are the two AI-adjacent features that would most change what users can do, and both are expensive. Auto reframe fills a vertical frame from horizontal footage. Background removal makes a subject usable without a green screen.

**What exists.** Sequence Settings offers aspect presets, but a different aspect is letterboxed, never reframed. Chroma key is the only segmentation-like tool, and it needs a color key. The transform gizmo, keyframes, and shared render path provide the output side.

**What to build.**

- Auto reframe: subject detection and tracking, converted to transform keyframes for the chosen output aspect.
- Background removal: per-frame person segmentation, applied as an alpha mask in both render paths.
- Real-device performance measurement before committing to either feature.

**Relative size.** Large. Treat as a later bet, after the workflow gaps.

## Smaller workflow gaps

These are individually small, but together they shape how finished the app feels.

- **Undo history panel.** The store keeps `past` and `future` snapshots, but the UI only has undo and redo buttons.
- **Shortcut remapping.** The map in `src/hooks/editor/useEditorKeyboard.ts` is fixed, and the help dialog mirrors it.
- **Marker list.** Markers have names, colors, and notes, but navigation is keyboard-only, with no panel to scan them.
- **Autosave version history.** There is one autosave key at `src/lib/editor/persistence.ts:33`, so a bad edit plus a save can overwrite the only recovery point. Labeled snapshots or a small version list would help.
- **Recent projects.** There is no recent list; every session starts from the single open document.
- **Effect presets and favorites.** LUTs and text presets can be saved, but an effect stack cannot.
- **Replace clip.** Swap the source of a clip while keeping its effects, trims, and keyframes.
- **VTT import.** The app imports SRT and exports SRT and VTT, but does not import VTT.
- **Export still frame.** A direct PNG of the current frame, separate from Freeze Frame.

## Suggested sequence

1. **Media search and a sequence browser.** This keeps the editor usable as projects grow and enables multiple cuts from one project.
2. **Shape masks and the audio mixer.** The next layer for users who stay past their first video.
3. **Silence detection and adjustment layers.** Workflow depth for interviews, tutorials, and repeatable looks.
4. **Auto reframe and background removal.** Only after the cheaper wins are measured on real hardware.

## Open questions

These need product decisions before implementation. They are not requirements yet.

- Whether sequences become first-class objects with their own browser and export target, or stay a compound-only concept.
- Whether masks are a new effect entry or a new clip type.
- Whether adjustment layers are a clip kind or a track-level effect.
- Whether track-level audio effects belong in the mixer, or stay per clip.
- How much of the AI work is acceptable for the bundle size and the first-run experience.

## Deliberately out of scope

These are already recorded as non-goals, and none of them should be reopened before the gaps above:

- Multicam editing, tape-style media management, productions, shared projects, and hardware I/O.
- ProRes export, because no shipping browser exposes a ProRes encoder.
- HEVC export, a value call rather than a platform limit.
- Spectral or learned noise reduction beyond the fixed broadband chain.
- Cloud transcription or any hosted inference path, which would contradict the local-media promise.

## Constraints to keep

Any implementation should keep the rules the current architecture depends on:

- Every edit goes through a named command in `src/lib/editor/commands.ts`, returns a new `Doc`, and never mutates the input.
- The pure state core stays browser-free. Browser APIs belong in `media/`, `playback/`, `export/`, or the explicitly browser-bound files.
- Preview and export must render the same result from the same plan.
- Document and command times remain floating-point seconds. `SrtCue` keeps its integer-millisecond representation, converted to seconds by `captionImportPayload`.
- New state that must undo belongs in `Doc`.
- A new dependency needs a clear reason. Auto captions shipped with one; segmentation is the likely remaining exception and still needs a deliberate decision because of the download and bundle cost.
