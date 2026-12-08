# Features to implement

A working checklist of editor capabilities. `[x]` means shipped, `[ ]` means open. Completed items stay here for context; the open items below are the remaining work in this document.

## Next to implement

- [ ] **Undo history panel.** The store keeps `past` and `future` snapshots, but the UI only has undo and redo buttons.
- [ ] **Shortcut remapping.** The map in `src/hooks/editor/useEditorKeyboard.ts` is fixed, and the help dialog mirrors it.
- [ ] **Marker list.** Markers have names, colors, and notes, but navigation is keyboard-only, with no panel to scan them.
- [ ] **Autosave version history.** There is one autosave key at `src/lib/editor/persistence.ts:33`, so a bad edit plus a save can overwrite the only recovery point. Labeled snapshots or a small version list would help.
- [ ] **Recent projects.** There is no recent list; every session starts from the single open document.
- [ ] **Effect presets and favorites.** LUTs and text presets can be saved, but an effect stack cannot.
- [ ] **Replace clip.** Swap the source of a clip while keeping its effects, trims, and keyframes.
- [ ] **VTT import.** The app imports SRT and exports SRT and VTT, but does not import VTT.
- [ ] **Export still frame.** A direct PNG of the current frame, separate from Freeze Frame.

## Open question

- [ ] Whether track-level audio effects belong in the mixer, or stay per clip.

## Completed

- [x] On-device auto captions (shipped in v0.32.0)
- [x] Timeline in/out and delivery presets (shipped in v0.33.0)
- [x] Media organization and a sequence browser (shipped in v0.34.0)
- [x] A real audio mixer (shipped in v0.35.0)
- [x] Adjustment layers (shipped in v0.36.0)
