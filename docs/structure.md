# Structure — Web Video Editor

A map of the repository. For behavior read [flows.md](flows.md); for the module-level API read
[architecture.md](architecture.md). Sibling docs: [docs index](README.md) ·
[testing.md](testing.md) · [design-system.md](design-system.md) · [deployment.md](deployment.md).

## Repository root

```text
.
├── src/                     # all application code
├── public/
│   ├── google80671fa4533bcad3.html  # Search Console verification file
│   ├── ort/                 # generated ONNX runtime assets (gitignored, predev/prebuild)
│   └── robots.txt           # allow all plus the sitemap URL
├── e2e/
│   ├── battery.sh           # scripted UI battery (90 steps) driven by agent-browser
│   ├── fixtures/            # committed battery media, parity project, and provenance
│   ├── run-battery.sh       # runner: dev server, shard sessions, strict verdict
│   └── run-battery-pair.sh  # concurrent dev + artifact runner, four shards per leg
├── docs/                    # this documentation set, including seo.md
├── scripts/                 # build-time assets: copy-ort-wasm.mjs generates public/ort/
├── next.config.ts           # output: "standalone", preview X-Robots-Tag
├── vitest.config.ts         # node env, @ alias, coverage include + thresholds
├── eslint.config.mjs        # eslint-config-next flat config
├── postcss.config.mjs       # @tailwindcss/postcss
├── components.json          # shadcn/ui CLI config (new-york, neutral, lucide)
├── tsconfig.json            # strict, noEmit, "@/*" → "./src/*"
├── package.json             # scripts, dependencies, MIT license (run with Bun)
├── bun.lock                 # dependency lockfile
├── LICENSE                  # MIT license
├── CONTRIBUTING.md          # Bun setup, checks, contribution terms
├── README.md                # product overview + keyboard map
├── ROADMAP.md               # Premiere gap analysis
├── CHANGELOG.md             # release history
├── AGENTS.md                # AI coding-agent instructions
├── .env.example             # optional public analytics template
└── .prettierrc              # no semicolons, single quotes, 100 cols
```

There is no data backend or database. The editor runs entirely in the browser (object URLs, canvas,
Web Audio, WebCodecs). The public site is server-rendered at `/`, and the editor is a client-only boot
at `/editor`. The only optional integration is GoatCounter analytics, configured by
`NEXT_PUBLIC_GOATCOUNTER_URL`.

## `src/app/` — Next.js App Router

```text
src/app/
├── (site)/
│   ├── layout.tsx          # public header/footer, skip link, Instrument Serif display variable, page-view beacon
│   ├── page.tsx            # indexable hero at / plus both JSON-LD blocks
│   ├── about/page.tsx
│   ├── privacy/page.tsx
│   ├── terms/page.tsx
│   └── contact/page.tsx
├── editor/page.tsx    # server wrapper with noindex metadata around EditorBoot
├── layout.tsx        # root metadata: Geist fonts, dark <html>, <Toaster>
├── sitemap.ts        # MetadataRoute.Sitemap from INDEXABLE_ROUTES
├── opengraph-image.tsx # 1200x630 social card
├── globals.css       # Tailwind 4 entry + tokens + public-site motion + editor scrollbars
└── icon.svg          # favicon (Next.js file convention)
```

## `src/assets/` — imported media

`editor-screenshot.png` is the real 1921x1079 editor capture imported by `ProductShowcase.tsx`.
Next emits a content-hashed URL, so replacing the file invalidates the old optimized variants.

## `src/components/` — UI

```text
src/components/
├── site/                         # public site, no editor store or browser-engine imports
│   ├── SiteHeader.tsx            #   transparent favicon bars + wordmark, About, GitHub, tracked gradient Open editor CTA
│   ├── SiteFooter.tsx            #   public links, real contact mailto, MIT license, VectorMedia credit, local-media tagline
│   ├── Hero.tsx                  #   landing composition: hero, feature strip, product, tools, privacy, FAQ, CTA
│   ├── TimelineHero.tsx          #   angled CSS timeline card on an offset back plate, one rose playhead, bottom-right orange glow
│   ├── FeatureStrip.tsx          #   four promises in a gap-px segmented strip
│   ├── ScrollDownLink.tsx        #   minimal animated scroll cue that jumps to the product section
│   ├── ProductShowcase.tsx       #   real editor screenshot + narrow feature checklist
│   ├── ToolBand.tsx              #   full-bleed gradient tools band with five gradient-bordered tiles
│   ├── PrivacyPanel.tsx          #   device cards, dashed checks, and the redrawn gradient shield
│   ├── CtaPanel.tsx              #   closing CTA after the FAQ
│   ├── FaqSection.tsx            #   visible FAQ after privacy, before the closing CTA
│   ├── LegalPage.tsx             #   shared legal page shell
│   ├── TrackedLink.tsx           #   plain anchor that calls trackClick
│   ├── AnalyticsToggle.tsx       #   visible `skipgc` opt-out in the footer and privacy page
│   └── PageViewBeacon.tsx        #   visit-scoped page view plus the one `#toggle-goatcounter` hash alias
├── editor/                       # editor UI (see architecture.md for responsibilities)
│   ├── EditorBoot.tsx            #   client-only shell import, wordmark preloader + strip exit, retry/reload
│   ├── EditorShell.tsx           #   panel workspace layout + autosave/restore + gesture safety net + release-notes auto-open after reveal
│   ├── MenuBar.tsx               #   Premiere-style menu bar + dialogs + right-edge fullscreen toggle + version label
│   ├── AppearanceDialog.tsx      #   View > Appearance palette picker, applies and persists immediately
│   ├── apply-theme.ts            #   writes/removes `data-palette` on `<html>`
│   ├── ReleaseNotesModal.tsx     #   welcome modal: last five versions, Help > What is new
│   ├── Preloader.tsx             #   boot wordmark focus pull and six-band strip exit
│   ├── PanelShell.tsx            #   resizable panel frame: header, panel menu, content wrapper
│   ├── PanelMenu.tsx             #   header Close Panel menu + DOM-order focus handoff
│   ├── NamedSlider.tsx           #   slider wrapper that names the thumb and forwards aria-valuetext
│   ├── Toolbar.tsx               #   tools, history, tracks, save/open, export
│   ├── MediaBin.tsx              #   Media/Project/Captions/Mixer tabs, import, relink, drag source, bin row selection
│   ├── MixerPanel.tsx            #   track strips, faders, pan, meters, master, mixer statuses
│   ├── ProjectItemsPanel.tsx     #   Project tab: generated text/shape/compound rows, select and seek
│   ├── SourcePanel.tsx           #   source monitor: preview, transport, mark In/Out
│   ├── PreviewPanel.tsx          #   program monitor + transport + click-select, snapping, text drag, gizmo, overlays
│   ├── TransformGizmo.tsx        #   monitor gizmo overlay: box, CSS-sized handles, amber snap guides
│   ├── FontPicker.tsx            #   built-in/project font select + upload dialog
│   ├── BrandKitPanel.tsx         #   saved colors and font references editor
│   ├── BrandColorSwatches.tsx    #   saved swatches beside every text/shape color control
│   ├── TemplateGallery.tsx       #   built-in and IndexedDB-saved template cards, apply/save/rename/delete
│   ├── RecordingDialog.tsx       #   voiceover, screen, and camera capture with one audio source
│   ├── StickerPicker.tsx         #   bundled sticker grid, imports through the image path
│   ├── ColorFilterDefs.tsx       #   hidden SVG grade/LUT filter host
│   ├── ScopesPanel.tsx           #   histogram, RGB balance, waveform, vectorscope
│   ├── InspectorPanel.tsx        #   clip properties / project settings
│   ├── effect-controls/
│   │   ├── EffectControlsPanel.tsx   # keyframes, graph, audio shaping, speed/reverse
│   │   └── AppliedEffectsSection.tsx # effect stack, picker, matte/keyer controls
│   ├── CaptionsPanel.tsx         #   Captions tab: cue list, SRT import/export, VTT export, New Cue, Generate entry
│   ├── CaptionGenerationDialog.tsx # shell-level setup/generate dialog: 107 MB prompt, ready, progress, remove
│   ├── StatusBar.tsx             #   pinned footer
│   ├── ExportDialog.tsx          #   export: quality, progress, preview, download
│   └── timeline/
│       ├── TimelinePanel.tsx     #   lanes, playhead, drop targets, zoom, track menu
│       ├── Ruler.tsx             #   canvas time ruler + scrubbing
│       ├── ClipView.tsx          #   clip: move/trim gestures, context menu, link badge, envelope layer
│       ├── AutomationEnvelope.tsx #  on-clip volume/opacity curve, draggable dots, add/remove/keyboard gestures
│       ├── Filmstrip.tsx         #   sampled source cells / image draw / poster fallback under the clip
│       ├── SequenceMarkers.tsx   #   ruler marker tabs + drag/edit menu
│       ├── ClipMarkers.tsx       #   clip marker tabs (source-anchored)
│       ├── MarkerDialog.tsx      #   marker name/color/notes editor
│       └── Waveform.tsx          #   per-clip waveform canvas
└── ui/                           # 18 shadcn/ui primitives (trimmed to what the editor uses)
```

`src/components/ui/` is generated by the shadcn CLI — use the primitives, don't hand-edit them. The
preinstalled set was trimmed to the 18 the editor actually reaches; `bunx shadcn add <name>` restores
any of them. The editor's own components live in `src/components/editor/`.

## `src/hooks/`

```text
src/hooks/
├── editor/useEditorKeyboard.ts   # global keyboard map (Premiere-verified); see README
├── editor/action-context.ts      # browser-bound adapter filling the pure executor's snapshot/callbacks
├── editor/useKeyframeGraphDrag.ts # keyframe dot pointer lifetime + transient token, math in keyframe-graph-gesture.ts
├── editor/useCaptionGeneration.ts # caption run state machine, mix/worker lifecycle, staleness, import
├── editor/gesture-state.ts       # isAutomationGestureLive: the tool-change guard shared with the toolbar
├── use-mobile.ts                 # responsive breakpoint hook (shadcn)
└── use-toast.ts                  # toast store (shadcn)
```

## `src/lib/`: outside the editor core

```text
src/lib/
├── releases.ts           # hand-curated release notes for the welcome modal (version-locked to package.json)
├── seo.ts                # site constants, canonical, pageMetadata, INDEXABLE_ROUTES, JSON-LD
├── analytics.ts          # page-view and event beacons, `skipgc` opt-out, first-export marker
└── utils.ts              # shadcn `cn()` class-merge helper
```

## `src/lib/editor/` — the editor core

The heart of the app. Everything here is plain TypeScript with no React dependency except the zustand
stores. This is the layer that unit tests target.

```text
src/lib/editor/
├── types.ts              # Doc / Project / Track / Clip / MediaAsset / TextStyle / PendingRestore
├── constants.ts          # all tuning constants and limits
├── factories.ts          # uid + create* constructors, finders, compatibility checks, sourceTimeAt
├── time.ts               # clamp, formatTime/Timecode, frame stepping, rulerStep
├── commands.ts           # the 92 EditorCommand variants + applyCommand(s, options), the relink patch boundary, direction-aware split spans, LOCK_RULES, assertStructuralIdFree
├── clip-invariants.ts    # shared shape/compound field invariants used by the command layer and hydration
├── trim.ts               # pure trim/split math: source-fitting bisection, timeScale curve rebases
├── snap.ts               # snap-point computation and application
├── srt.ts                # SRT parse/serialize + the caption cue collector (pure)
├── caption-generation.ts # pure Whisper word/segment to SRT cue pipeline, languages, pinned 107 MB size, cache names
├── caption-dialog-store.ts # shell-level open flag and request counter for the caption setup dialog
├── vtt.ts                # WebVTT serialize (escape, timestamps, document) over shared SrtCue (pure)
├── clip-gesture.ts       # pure clip-gesture decisions: lane drop, insert boundaries, move/trim/rate-stretch math, partner shifts
├── ripple-trim.ts        # pure same-track ripple planner: anchored-start head trim, shared end delta, transition overlap
├── slip.ts               # pure Slip planner: source-window bounds, shared linked-pair delta
├── pen.ts                # pure keyframe Pen helpers: property selection, sampling, add/remove/nudge (0.16.0)
├── sequence-ops.ts       # insert/overwrite placement planner + source in/out range helpers (pure)
├── sequence-browser.ts   # pure sequence rows/path labels, first path, duplicate command plan
├── audio-mixer.ts        # track gain/pan normalization, path/key math, pan labels, meter display
├── placement.ts          # shared lane-drop / Source-monitor batch planner: lanes, A/V pair, source window (pure)
├── marquee.ts            # marquee (box) selection: lane-space rect math + group resolution (pure)
├── markers.ts            # markers: source-anchored clip mapping, navigation, colors, selection (pure)
├── keyframes.ts          # keyframe evaluation (linear + eased, from exact data or preset names), sanitize/clamp, split redistribution
├── keyframe-graph-gesture.ts # pure keyframe-graph dot drag/nudge math (0.20.0)
├── ease-segment.ts       # per-segment easing DATA: bezier quad storage + exact de Casteljau subdivision
├── bezier.ts             # pure cubic-bezier timing solver for the easing presets
├── ducking.ts            # auto-duck keyframe analysis from waveform peaks
├── color.ts              # the shared ctx.filter builder, the temperature/tint matrix, the scope samplers (pure)
├── lut.ts                # `.cube` parsing/storage/budget (pure) + the 3D trilinear pixel pass
├── frame-blend.ts        # sub-frame-rate blend math: the partner read + the pair weight BOTH render paths share
├── filmstrip.ts          # pure strip planner: cell centers, capped buckets, cache key
├── volume-automation.ts  # dB display mapping, curve sampling, keyframe helpers, audible-carrier rule (pure)
├── offline.ts            # offline-media detection for the monitor (pure)
├── transition.ts         # transition span + alpha math (crossfade, dip to black) + spatial geometry (wipe, slide, push)
├── effects.ts            # effect-stack math: order rule, sample derivation, crop/matte/blur geometry, blend set (pure)
├── chroma-key.ts         # Ultra-Key-lite math: chroma distance, key ramp, despill, mask values (pure)
├── links.ts              # multi-selection / A/V link-group helpers
├── clipboard.ts          # copy / cut / paste (module memory, outside undo)
├── actions.ts            # multi-command UI actions (add media/text/shape, group ops, ripple delete)
├── action-executor.ts    # policy-free dispatch for the menu, toolbar, and keyboard (pure)
├── store.ts              # zustand store: doc, history, transients, selection, playhead, zoom
├── serialization.ts      # .veproj.json v14 (v1 to v13 still load): serialize / parse / hydrate, folders, favorites, fonts, shapes, stretch, media content hash
├── persistence.ts        # debounced localStorage autosave; readValidAutosave returns a typed PendingRestore
├── workspace.ts          # panel + keyframe-graph layout state and the persisted library tab (pure)
├── workspace-store.ts    # zustand wrapper over workspace.ts (layout, library tab, graph heights)
├── theme.ts              # appearance palette ids/labels + preference read/write (pure)
├── menus.ts              # menu bar model (pure)
├── history-labels.ts     # exhaustive command-batch undo labels (pure)
├── shortcuts.ts          # keyboard registry, combo normalization, conflicts (pure)
├── retention.ts          # snapshot/recent count+byte retention and dedupe keys (pure)
├── effect-presets.ts     # portable effect preset schema, parser, matte mapping (pure)
├── shortcut-store.ts     # zustand shortcut overrides + localStorage
├── autosave-history-store.ts # browser-bound IndexedDB snapshot ring
├── recent-projects-store.ts  # browser-bound IndexedDB recent list
├── effect-preset-store.ts    # browser-bound IndexedDB preset library
├── project-io.ts         # save claim, open/rehydrate, import-media, bundle export/import, and the one install path; holds the project lock
├── project-bundle.ts     # bundle manifest, path rules, limits, entry planning, and media/font matching (pure)
├── bundle-zip.ts         # dependency-free store-only ZIP writer/reader with CRC-32 and hostile-archive checks
├── timeline-drop.ts      # drop-target geometry for drop-between-tracks
├── tracks.ts             # solo audibility + lock checks, removes the tracks an edit leaves empty (prune)
├── timeline-scroll.ts    # drag edge auto-scroll geometry + the shared zoom step (pure)
├── proxy.ts              # pure proxy planning: dimensions, bitrate, eligibility
├── freeze-plan.ts        # pure Freeze Frame plan (visible/offline scan) and the still batch
├── transform.ts          # the ONE clip Motion trigonometry: rotation/flip matrix, gizmo geometry
├── fonts.ts              # pure project-font metadata: generated family, validation, file magic/size checks
├── shapes.ts             # pure shape primitives: six path kinds, bounds, hit testing, hostile-value sanitize
├── track-groups.ts       # pure group membership, mixed-state flag planning, hydration normalization
├── brand-kit.ts          # pure brand color/font validation and lenient kit hydration
├── templates.ts          # local template schema, strict parser, fresh-id sequence planning
├── template-store.ts     # browser-bound IndexedDB library for user-saved templates
├── text-animations.ts    # four built-in text animation curves, keyframe generation, property labels (pure)
├── media-cleanup-plan.ts # pure cleanup reference set: doc, both history stacks, autosave slot, claim gate
├── media-library.ts      # pure media query: used ids, filters, fixed sorts, duration buckets, folder lookups
├── media/
│   ├── probe.ts          # importFile: probe duration/size, thumbnail, waveform peaks, hasAudio
│   ├── recorder.ts       # capture capabilities, MIME selection, duration repair, caps, stream cleanup
│   ├── filmstrip-cache.ts # runtime-only strip cache: one job, LRU budget, hidden video per asset, progress events
│   ├── thumbnail-cache.ts # per-asset source-time cache: split reuse, bounded runs, Input ownership
│   ├── relink.ts         # isNativeFile guard + relinkPatchFrom: patch fields a relink carries (file handle included)
│   ├── elements.ts       # ClipMediaPool: per-clip media elements, source nodes, the parked blend partner
│   ├── keyframes.ts      # verified video keyframe lookup for decode recovery (mediabunny)
│   ├── proxies.ts        # session proxy build/revoke and effective media URL
│   ├── media-store.ts    # OPFS store keyed by SHA-256: media + font namespaces, promote, quarantine, sidecar, claims, recovery, clean, clear
│   ├── installed-registry.ts # durable install-id registry that tells a crashed bundle claim from a completed install
│   ├── persist.ts        # asset-to-store bridge, claim writes, clean orchestration, in-flight counter
│   ├── font-store.ts     # font bytes in OPFS, FontFace registry per project, staged upload, export wait
│   ├── stickers.ts       # bundled local sticker manifest + same-origin fetch into an image File
│   ├── recorder.ts       # capture capabilities, MIME selection, duration repair, caps, stream cleanup
│   ├── rehydrate.ts      # rebuild File + object URL from stored bytes before install
│   ├── transcribe-worker.ts # Whisper pipeline worker: single-threaded WASM q8, prepare/transcribe, progress
│   ├── caption-cache.ts     # model/hash Cache Storage checks and removal for the setup dialog
│   ├── project-lock.ts   # shared Web Lock per open project; exclusive clean refuses a second tab
│   └── freeze-frame.ts   # two-pass compositor render to an opaque PNG still
├── playback/
│   ├── monitor-geometry.ts # pure monitor box source: base rect, quad, topmost pick, canvas snap targets
│   ├── core.ts           # PlaybackCore: clock, media pool, drift correction, Web Audio graph, live rate, blend partner, decode recovery, audio retry
│   ├── compositor.ts     # drawFrame + the draws the exporter shares: contain-fit geometry, text, crossfade, blends, the 3D LUT pass
│   ├── denoise.ts        # noise-reduction biquad chain, shared by the preview mixer and the export mix
│   ├── audio-chain.ts    # shared shaping builder: EQ, denoise, always-on panner (before compressor), compressor, track mix stage
│   ├── scrub-source.ts   # WebCodecs paused/scrub frame source (worker or main-thread sink)
│   ├── scrub-worker.ts   # module worker behind scrub-source: Inputs, CanvasSinks, coalesced decode
│   ├── preview.ts        # preview engine singleton (attach/detach, audio mute toast + retry action)
│   ├── source-preview.ts # source monitor element singleton (attach/detach, one owner of sourcePlayhead)
│   ├── engine-ref.ts     # PlaybackController ref shared by all UI
│   └── text-box.ts       # text-box measurement (twins the compositor's text renderer)
├── export/
│   ├── offline.ts        # pure frame/audio export plan + gain/crossfade schedules (Node-testable)
│   ├── options.ts        # pure container matrix, output bounds/bitrate, contain fit (Node-testable)
│   └── mp4.ts            # WebCodecs export pipeline: MP4/MOV/MKV/WAV/MP3/M4A + downloadBlob
└── __tests__/            # 168 test files (4978 tests) in `src/lib/editor/__tests__/`: see testing.md
    └── mocks/
        └── browser-mocks.ts   # FakeAudioContext / media elements / canvas / presented-frame queue
```

`src/lib/utils.ts` holds the shadcn `cn()` class-merge helper.

## Conventions

- Tests are colocated under `src/lib/editor/__tests__/` and named `*.test.ts(x)`. Component behavior
  uses jsdom render tests plus static-source locks for code-shape guarantees (see
  [testing.md](testing.md)).
- The pure state core must stay browser-free so it runs in Vitest's Node environment. Browser APIs
  live in `media/`, `playback/`, and `export/`, plus the browser-bound `persistence.ts`,
  `project-io.ts`, and `analytics.ts` helpers. Their tests use mocked storage, File inputs, or mocked
  analytics APIs; the DOM-only persistence and project-io paths are covered by the battery, and the
  analytics DOM paths are covered in jsdom.
- Nothing under `src/lib/editor/` imports from `src/components/`.
