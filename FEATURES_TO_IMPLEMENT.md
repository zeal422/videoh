# Features to implement

A working checklist of editor capabilities. `[x]` means shipped, `[ ]` means open. The detailed sections below cover the open work and keep shipped context. This is a planning document, not a commitment or a release plan. It was written against `v0.31.4` on 2026-12-01 and updated for the `v0.34.0` media organization and sequence browser release.

The analysis is based on the current code, not only on the roadmap. Each item names the existing surface it would extend, so the work can start without another survey.

## Checklist

- [x] On-device auto captions (shipped in v0.32.0)
- [x] Timeline in/out and delivery presets (shipped in v0.33.0)
- [x] Media organization and a sequence browser (shipped in v0.34.0)
- [ ] A real audio mixer
- [ ] Adjustment layers

Check an item only when it ships. The priority table and sections below explain the open work.

## Where the codebase is now

- Branch `updates`; the v0.32.0 caption MVP, the v0.32.1 captions left-dock patch, the v0.32.2 landing copy patch, and the v0.33.0 sequence range and delivery presets release are committed, and the v0.34.0 media organization release is the current release.
- 153 test files and 4,504 tests. Documented coverage is 98.96 statements, 98.56 branches, 98.88 functions, and 99.39 lines against a 98.5 floor.
- The browser battery is 78 steps. The project format is version 11.
- The v0.34.0 release adds flat media folders, favorites, search and fixed sorts, and a compound-sequence browser. The rest of the list below is workflow and creative work.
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

| Rank | Feature            | User impact | Relative size   |
| ---- | ------------------ | ----------- | --------------- |
| 1    | A real audio mixer | Medium      | Medium          |
| 2    | Adjustment layers  | Medium      | Medium to large |

The sizes are relative, not estimates in days. The order is a recommendation, not a fixed plan.

## 1. Media organization and a sequence browser (shipped in v0.34.0)

**Why it mattered.** The media bin was a flat list, and the project had one main timeline. Both were fine for a five-asset test and painful for a real project.

**What shipped.** The Media tab now has trimmed search, kind/usage/duration/favorites/folder filters, fixed Date added/Name/Duration sorts, flat project folders, and favorites. The Project tab lists compound sequences with escaped, ordinal-disambiguated path labels, Current and Unused states, Open, Rename, Duplicate, New from selection, and delete-unused. Folder and favorite state persists in project format v11. The command layer owns the folder, favorite, rename, and removal boundaries.

**What stays out.** Sequences remain a compound-only concept. There are no standalone empty sequences, per-sequence settings, per-sequence In/Out ranges, or sequence export targets. The root sequence In/Out range remains the one export window. Duplicate is the clean path to aspect variants and review versions without duplicating the project.

## 2. A real audio mixer

**Why it matters.** Per-clip audio tools are strong, but there is no track-level gain or pan. Fixing a noisy track or balancing an interview means selecting every clip on the lane. There is also no meter surface beyond the monitor.

**What exists.** `Track` in `src/lib/editor/types.ts` has `muted`, `solo`, `locked`, `visible`, and group membership, but no gain or pan fields. `src/components/editor/PreviewPanel.tsx` has a master volume. Per-clip gain, pan, EQ, compressor, denoise, and volume automation all exist and are shared by preview and export.

**What to build.**

- Track gain in dB and track pan, serialized and hydrated with validation.
- A mixer panel with track faders, pan controls, and level meters.
- A master meter and master fader.
- Optional per-track effects, if the shared audio chain can carry them without branching.
- One undo entry per gesture, matching the existing slider and drag rules.

**Relative size.** Medium.

## 3. Adjustment layers

**Why it matters.** Effects are a per-clip stack. A consistent look means copying the same grade onto every clip, and changing it later means doing it again. There is no adjustment clip that applies an effect stack to everything below it across a time range.

**What exists.** Effects live on `Clip.effects`. There is no adjustment clip type. The compositor and export share the effect evaluation path, which is the right base for this work.

**What to build.**

- A clip kind that contributes no picture but applies its effect stack to the composited result below it, within its span.
- A clear rule for nesting and for tracks above the adjustment clip.
- Preview and export parity, including track mattes.
- A visible timeline representation that cannot be confused with media.

**Dependency note.** This is not just another effect entry. It changes compositing order, so it needs a deliberate model decision before implementation.

**Relative size.** Medium to large.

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

1. **A real audio mixer.** The next layer for users who stay past their first video.
2. **Adjustment layers.** Workflow depth for repeatable looks.

## Open questions

These need product decisions before implementation. They are not requirements yet.

- Whether adjustment layers are a clip kind or a track-level effect.
- Whether track-level audio effects belong in the mixer, or stay per clip.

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
- A new dependency needs a clear reason. Auto captions shipped with one.
