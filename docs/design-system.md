# Design System — Web Video Editor

Tokens, theming, layout, and UI conventions. Sibling docs: [docs index](README.md) ·
[architecture.md](architecture.md) · [structure.md](structure.md) · [flows.md](flows.md) ·
[testing.md](testing.md) · [deployment.md](deployment.md).

## Theming

- **Dark base, curated palettes.** `src/app/layout.tsx` puts `className="dark"` on `<html>`, so every
  Radix portal (menu, select, dialog, tooltip, toast), which mounts at `document.body` outside any
  component tree, resolves the dark tokens. Do not add a `dark` wrapper inside the shell.
- **Tokens live in CSS.** `src/app/globals.css` declares `:root` (light reference plus the shared
  `--radius`) and `.dark` (the default applied theme). A `@theme inline` block maps each CSS variable
  to a Tailwind utility (`--color-background` → `bg-background`, etc.), and `@custom-variant dark
(&:is(.dark *))` wires the `dark:` variant. This is Tailwind 4's CSS-first configuration; there is
  no `tailwind.config.ts`.
- **Native widgets follow the theme.** `.dark` sets `color-scheme: dark` so number-input spinners,
  scrollbars, and checkboxes render dark chrome instead of flashing white.
- **Palettes layer on top.** View > Appearance stores an allowlisted id under
  `web-video-editor:theme:v1` and sets `data-palette` on `<html>`. The boot effect in
  `src/components/editor/EditorBoot.tsx` applies it behind the opaque preloader. The `:root[data-palette='<id>']` blocks
  override only the 17 chrome tokens below. Default is the absence of the attribute, so no
  `data-palette="default"` block exists.
- **No theming dependency.** No `next-themes` or other theme library is installed; the switch is CSS
  custom properties plus `localStorage`.

## Palettes

The curated set is Default plus thirteen tinted palettes, ordered by hue from Garnet 350, Blush 15,
Ember 45, Honey 75, Olive 105, Forest 150, Lagoon 180, Ocean 210, Steel 230, Midnight 255, Indigo 275,
Plum 305, and Orchid 330. The full ids and labels live in `THEMES`. Every block declares the same 17
tokens:

`--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--popover-foreground`,
`--primary`, `--primary-foreground`, `--secondary`, `--secondary-foreground`, `--muted`,
`--muted-foreground`, `--accent`, `--accent-foreground`, `--border`, `--input`, `--ring`.

They leave the fixed chrome alone: clip kind colours, playhead and selection rose, snap amber,
marker swatches, the monitor and scopes zinc, the boot splash, `--destructive`, and the
chart/sidebar/radius tokens. The release-notes emerald accents stay fixed too.

`theme.test.ts` locks the unique ids and labels, the block set, the exact token set per block, and the
contrast floors: 4.5:1 for foreground, muted foreground, primary text, and destructive text, and 3:1
for the focus ring.
The destructive text pair is declared explicitly (`--destructive-foreground`), so warning text does
not inherit a tinted `--foreground`. Palette borders and inputs stay at the fixed 10% and 15% alpha
whites, which the token test also locks. The dialog caps itself at `calc(100vh - 2rem)` and scrolls,
so short windows never clip; the list is a two-column grid and native radios keep arrow-key order.

The boot splash stays pure black with the violet wordmark focus pull. A tinted palette contrasts
with it at reveal; that is accepted, not a defect.

## Tokens

| Token                                          | Meaning                                                      |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `--background` / `--foreground`                | page surface and default text                                |
| `--card` / `--popover` (+ `-foreground`)       | raised surfaces and portaled surfaces                        |
| `--primary` / `--primary-foreground`           | primary buttons and accents                                  |
| `--secondary`, `--muted`, `--accent` (+ `-fg`) | subtle fills, disabled text, hover states                    |
| `--destructive` (+ `-foreground`)              | destructive actions, errors                                  |
| `--border`, `--input`, `--ring`                | borders, form fields, focus rings                            |
| `--chart-1..5`                                 | chart palette (unused by the editor, kept for shadcn parity) |
| `--sidebar-*`                                  | unused sidebar tokens (shadcn parity)                        |
| `--radius`                                     | corner radius; `--radius-sm/md/lg/xl` derive from it         |

All colours are authored in `oklch()`. Use the semantic utilities (`bg-background`, `text-foreground`,
`border-border`, `text-muted-foreground`, …) — never hardcode hex values for surfaces or text.

## Typography

- **Geist Sans** for UI (`--font-geist-sans` → `--font-sans`) and **Geist Mono** for timecodes,
  shortcut hints, and numeric readouts (`--font-geist-mono` → `font-mono`), loaded via
  `next/font/google` in `layout.tsx`.
- **Instrument Serif** is the public-site display face (`--font-instrument-serif` →
  `--font-display`). It is loaded in `src/app/(site)/layout.tsx` and scoped there, so the editor keeps
  Geist Sans for controls and panels.

## Public site

The public site at `/` shares the editor's dark base, rose playhead, and amber secondary accent, but it
is not the editor shell. It is a server-rendered landing page with its own header, footer, hero,
product proof, privacy story, FAQ, CTA, and legal pages.

- **Site palette.** `.site-theme` in `globals.css` scopes the marketing palette: `--site-bg` (#080512),
  `--site-panel`, `--site-border`, the muted text pair, and the rose, pink, amber, orange, violet, and
  emerald accents. These are the public-site exception to the editor's semantic tokens. Use the
  `--site-*` variables for landing surfaces instead of hardcoded hex values.
- **Composition.** A cinematic "editing room at 2 a.m." direction: near-black surfaces, rose and
  violet radial glows, a CSS-only grain overlay, and one angled timeline card. The card uses the
  editor's kind colours (emerald video, amber audio, violet text), exactly one rose playhead, a
  right-side orange rim, and a concentrated orange glow at its bottom right. It sits on a darker
  offset back plate with a warm edge, a top-edge highlight, and a deeper contact shadow so it reads
  as a physical slab rather than a flat panel. A small lavender "Your edit, in real time." note with
  a thin violet SVG arrow sits above the card, floating clear of its top edge. Amber stays a small
  secondary accent, never a second playhead.
- **Sections.** The landing page is one server-rendered composition in `Hero.tsx`: hero, four-item
  feature strip, product showcase, full-bleed gradient tools band, privacy panel, FAQ, and closing
  CTA. The hero is at least `100svh` minus the header, so the product section starts below the fold.
  The feature strip follows the hero copy with a small gap. A minimal scroll cue sits under the
  strip and links to the product section; its chevron bobs with motion-safe and the click scrolls
  smoothly, or jumps instantly when reduced motion is requested. The FAQ follows the privacy panel,
  and the CTA closes the page after it.
- **Display type.** Instrument Serif is the documented public-site exception. The hero H1 uses
  `font-display` at `clamp(4.5rem, 8.5vw, 7.625rem)` with a tight `0.72` line height and a
  pink-to-orange gradient on the italic line. The FAQ and CTA headings also use `font-display`; body
  text stays Geist Sans. Do not apply the serif to editor controls.
- **Wordmark.** The header and footer pair transparent favicon bars with the Instrument Serif wordmark
  inside the same home link. The favicon keeps its dark tile; the header mark has no tile. The bars are
  decorative, 32px in the footer and 36px in the header, with no separate accessible name.
- **Feature strip.** Four promises sit in a `gap-px` grid: the outer white/6 surface shows through as
  a one-pixel divider, and each item uses the dark site panel. The strip is four columns on desktop,
  two on tablet, and one on mobile.
- **Product showcase.** The real `src/assets/editor-screenshot.png` capture at 1921x1079 sits in the
  wide right column with `next/image`, explicit dimensions, `sizes`, `loading="lazy"`, and descriptive
  alt text. The 0.18.0 capture uses the Climbing-Vlog project: one video track with filmstrips, two
  audio tracks with waveforms, a text track, the climb in the program monitor, and the Effect
  Controls inspector. There is no third-party credit. The checked-in capture still shows the
  v0.18.0 badge and predates the 0.19.0 panel model; it is due for a recapture before the next
  public release. Recapture it when the editor chrome or demo project changes.
- **Replacing the capture.** Replace `src/assets/editor-screenshot.png` at 1921x1079 and update
  `SCREENSHOT_ALT` and the `width`/`height` in `ProductShowcase.tsx`. The static import emits a
  content-hashed URL, so a new file gets a new URL automatically and cannot reuse the old optimized
  WebP variant. Rebuild the production output after the swap (`bun run check` or `bun run build`).
- **Tools band.** A self-contained full-bleed gradient band with the sampled purple-to-red palette, a
  warm glow at the top right, a field of small coloured particles with a few larger drifting motes,
  and five gradient-bordered tiles. The particle field lives on the band's `::before`; the blurred
  motes live on `::after` and drift on an 18s `motion-safe` loop. The tile borders use the
  padding-box/border-box technique; each tile sets `--tile-a`, `--tile-b`, and its icon colour. It is
  its own section, with no cross-section fade.
- **Privacy panel.** The panel carries a faint dot grid, two device cards, dashed connectors with
  emerald checks, and a gradient shield. The shield uses the same lucide Shield silhouette as the
  "Your data is yours" feature icon, scaled up, with a smaller copy of the same path inset as the
  inner shield. It is rendered at 170x180 so it reads as a security shield, not a crest. The copy
  keeps the local-media promise and discloses optional analytics; the footer carries the visible
  analytics opt-out control.
- **FAQ.** The visible FAQ is a two-column definition list with bordered rows. It stays on the page
  because the home route emits FAQPage JSON-LD; do not move the questions behind a client-only
  accordion or remove them without removing the structured data.
- **CTA border.** The closing panel's 2px border is a warm rose-pink-orange-amber conic gradient
  with a brighter highlight band, driven by the `--cta-border-angle` custom property. The highlight
  keeps the slow rotation visible. The 8s loop drifts slowly for 2s, surges for 0.7s, then settles
  for the rest of the cycle. Reduced motion keeps the border static.
- **Primary CTA.** The header, hero, and closing "Open editor" links share `.site-cta-button`: a
  `--site-cream` pill with a 2px `--site-rose` rim and a 2px `--site-bg` inset ring. On hover or
  keyboard focus the fill floods to solid rose over 200ms and the rim pops outward as a fading ring.
  The label stays dark until 140ms, then switches to cream over 70ms, so it never blanks during a
  fast hover. Nothing shifts: the header and hero are text-only, and the closing CTA keeps its
  single arrow. The release takes 240ms. Reduced motion makes the state change instant and
  suppresses the ring pop.
- **Motion.** Every animation class is `motion-safe:`. The hero rises, clips settle with a stagger, and
  the playhead sweeps once in a loop. Reduced motion leaves the same composition static. There is no
  bare animation fallback.
- **Grain.** The grain is a CSS pseudo-element with a tiled SVG noise data URI and low opacity. It is
  decorative, pointer-events-none, and sits behind content.
- **Focus and keyboard.** The site layout starts with a skip link to `#main`. Primary CTAs use the
  `.site-cta-button` outline (2px `--ring` at a 3px offset); secondary CTAs keep
  `focus-visible:ring-2`. Plain links keep the browser focus outline. Navigation uses plain anchors,
  so no router test scaffolding is needed.
- **Responsive.** The hero stacks below `lg`; the feature strip is four, two, then one column; the
  product showcase, tools band, privacy panel, FAQ, and CTA stack below `lg`. The tools tiles stay
  five across but shrink, the tools heading wraps below 360px, and the privacy panel becomes a
  vertical stack. The privacy heading wraps below `xl` and stays on one line at `xl`, where the left
  column widens. The header wraps rather than clipping.
- **No editor chrome.** The public site never imports the editor store, media, playback, or export
  modules. It does not reuse the resizable workspace shell.

## Editor chrome (deliberate exceptions)

The video surfaces stay dark regardless of the palette, the way an NLE's monitor does. The appearance
palettes change only the 17 chrome tokens above; these surfaces and semantic accents do not follow
them:

- The program monitor and transport bar use fixed zinc (`bg-zinc-950`, `border-zinc-800`,
  `text-zinc-300`) so the preview canvas reads as a monitor, not a page.
- **Sequence range and safe zones.** The ruler work-area bar always spans the full sequence until a
  mark is set. It sits in the lower ruler as a rose bar with a three-line grip in the center and
  In/Out handles at both ends, so the range is visible and draggable before any mark exists.
  Dragging the center slides the whole range without moving the playhead; dragging an end sets that
  mark. The time ruler above the bar still scrubs. Both use the same rose family as the playhead and
  selection. The monitor's safe-zone overlay is two dashed white rectangles (90 percent action at
  `border-white/40`, 80 percent title at `border-white/25`) and is toggled from the scopes header as
  a view option, never saved and never burned into an export.
- **The clip palette is intentionally colour-coded by kind**, mirroring Premiere-style track colours:
  - video → emerald, audio → amber, text → violet, shape → sky, adjustment → slate
  - selection ring and playhead → rose; snap guide → amber-300
  - drop indicators take the dragged media's kind colour (`+ V2` emerald, `+ A2` amber)
- **Filmstrip layer.** Video and image clips paint a `Filmstrip` layer at the bottom of the clip
  body: sampled source cells for video, the image itself for an image, and the poster behind while a
  strip loads. Only the visible tile of a long clip is generated, at layout density. A top and
  bottom black scrim keeps the label readable. The layer never takes pointer events; the label,
  badges, waveform, trim handles, and markers stay above it, and the strip is clipped by the clip's
  rounded border. While a strip is generating, a thin progress bar sits at the clip bottom after
  300 ms, and the timeline header carries the global `Thumbnails 12/24` readout.
- **Transform gizmo (0.24.0).** A selected visual clip draws a rose box and handles over the monitor,
  matching the selection signal: a 2px `stroke-rose-400` quad with non-scaling stroke, square corner
  scale handles filled rose with a white rim, and a round rotation handle (white fill, rose rim) on a
  stem above the top edge. Dragging inside the box dims it with `fill-rose-400/10`. The box follows
  the clip's position, per-axis scale, rotation, and the measured text box for text clips. The
  visible dot is a 5px CSS radius and the invisible hit circle a 12px CSS radius (12 / 24px
  diameters), measured from the canvas's CSS scale, so the overlay stays usable and small at any
  monitor size; an unmeasured rect falls back to `Math.max(5, projectWidth * 0.007)` and
  `Math.max(10, projectWidth * 0.014)`. A snapped monitor move draws full-height and full-width
  `stroke-amber-400` guides, matching the timeline snap amber, with `pointer-events: none`. A locked
  lane renders no gizmo at all.
- **Font picker and upload (0.25.0).** The text Inspector's Font control is a standard shadcn Select
  with a compact outline Upload button beside it. Built-in families group above project fonts; the
  trigger shows the display name, never the generated CSS family. The upload dialog is a small
  `sm:max-w-md` form (file, display name, weight, style) with one primary Upload action and a ghost
  Cancel; errors use the existing destructive toast. No font-manager page.
- **Shape controls (0.25.0).** The Shape section uses the same 2-column grid as Text style: kind and
  fill in the first row, an outline checkbox plus stroke color, then stroke width, corner radius
  (rectangle), or point count (star/polygon). Controls reuse `NumberField`, `Input type=color`, and
  the standard Select, so focus, locked-lane notices, and undo behavior match every other Inspector
  section. Shape clips use the sky palette on the timeline with their kind as the label. Adjustment layers use the fixed slate palette with an `ADJUSTMENT` label; the colour is fixed chrome and does not follow the appearance palette.
- **Sticker picker (0.25.0).** A compact dialog with a 3-column grid of bundled SVGs on the muted
  surface, a per-tile spinner while the import runs, and one ghost Close. The tiles are real buttons
  with descriptive accessible names; the dialog never links out or loads a remote image.
- **Track group chip (0.26.0).** A grouped header carries a 20px ghost layers button in the sky
  accent, with the group name as its title and accessible name. Its dropdown holds the batch
  controls (select, mute, solo when audio members exist, hide, lock, rename, remove, delete); a mixed
  flag appends a muted `mixed` label. The chip stays in the existing header row instead of adding a
  second row or a collapse control.
- **Brand palette (0.26.0).** Saved colors are 16px rounded swatches directly under the text/shape
  color input, with data-driven inline backgrounds (content, like marker swatches) and one dashed
  plus button to save the current value. The manager dialog lists color names with a swatch and hex
  readout, and the same dialog manages font references. No new token.
- **Template gallery (0.26.0).** A `sm:max-w-2xl` scrollable dialog: built-ins in a three-column card
  grid with name, one-line description, and one outline Apply; saved templates in full-width rows
  with an editable name, Apply, and a trash action; then the save-current form. Keeping the cards
  text-only avoids a thumbnail pipeline and any remote asset.
- **Recording dialog (0.27.0).** A `sm:max-w-md` dialog with device selects, a one-source audio
  select for screen capture, a rose recording dot, a tabular timer, a thin sky level bar, and a
  destructive Stop. No new token.
- **Automation envelopes.** Audio-bearing clips paint volume as a 1.5px white line with
  `stroke-white/90` and 6px white dots inside 12px hit targets; picture clips use the same component
  for opacity, mapped 0..100% instead of the dB domain. The curve is deliberately not the selection
  rose: rose stays the selection/playhead signal. The plot spans the full clip height, is inset 8px
  from the trim handles, sits above the waveform and below the label and z-10 trim handles, and only
  the dots and the 10px transparent hit path take pointer events. Dot centers sit on the value line
  at the clip edges, and the 12px hit target is clamped fully inside the endpoints. A muted clip dims
  the volume layer to 50% but keeps it editable; opacity is not an audio property and never dims on
  mute. On a solo video under the Pen the opacity instance owns the line and the volume overlay sets
  `dotsOnly`: the visible volume path is hidden and only its dots stay live. The shared
  `KeyframeGraph` draws the same volume curve in its dB mode, with 7px `-inf`, `-6 dB`, and `0 dB`
  labels over the muted graph background. The graph defaults to 80px for dB and 40px for linear,
  resizes 32..240px per property from its bottom handle, and stores that height in the workspace
  rather than the Doc. Its dots and easing handles read the same dB mapping as the curve, so a unity
  point sits on the 0 dB line.
- **Marker swatches** use the eight-colour Premiere palette (`MARKER_COLOR_VALUES` in
  `markers.ts`, Tailwind 500-family values) applied as an inline `backgroundColor`. They are content
  data (the colour the user picked) and stay fixed across themes.
- The fixed chrome keeps its literal palette values: clip kind colours, the rose playhead and
  selection, the amber snap guide, the marker swatch palette, the monitor and scopes zinc, the boot
  splash, `--destructive`, the chart/sidebar/radius tokens, and the release-notes emerald. Code
  accents stay fixed too: image teal, missing-media red, effect-dot amber, and the recording sky
  bar. Surfaces, text, and controls still use tokens.
- **The boot splash** is a fullscreen exception in the monitor's spirit: a pure black field
  (`bg-black`) with a white `videoh` wordmark and a violet focus rig (`hsl(270, 100%, 50%)` for the
  glow and rule, `#d8b4fe` for the brackets and needle). Rose (`#fb7185`) and blue (`#2d5bff`)
  ghost copies start scaled, rotated, and soft, then settle into the white mark. No token expresses
  those fixed brand colors, so they stay literals, the way the monitor stays zinc. The pull plays
  once, keeps its depth convergence at the original speed for 2.4s, holds that
  frame while the shell mounts behind it, and starts the strip exit on the
  bloom peak around 2.44s; it does not loop. Holding the split frame keeps the
  glow and line alive until the exit can start. The settled lockup is
  drawn once per uneven band from the first frame, so at 2.44s the six black strips can feather
  and slide away over 1s while the mounted editor racks from soft and scaled into focus behind a
  soft vignette. The handoff is one shot and adds no load time; the full reveal lands at about
  3.44s. The mounted shell stays inert and input-gated until reveal. Reduced motion skips the exit
  and reveals the editor at 2.44s, never a paused first frame.

## Layout conventions

- **Panels are flex chains.** Every panel root is `flex min-h-0 min-w-0 flex-1 flex-col`, and
  `PanelShell`'s content wrapper is `flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`. This matters:
  react-resizable-panels renders its `Panel` as a plain block box, so a child that does not opt into
  `flex` never inherits the panel height and gets clipped instead of scrolling.
- **Fixed-height transport.** The preview transport is `h-12 shrink-0`; the canvas area above it is the
  only part that gives up space (`flex-1 min-h-0`). This keeps the transport visible at every panel size.
- **Container queries, not viewport queries, inside panels.** The master-volume slider shows at
  `@lg:flex` against the panel's own width (`@container` on the preview section), so a narrow panel
  hides the slider rather than clipping the transport buttons.
- **Responsive shell.** At ≥768 px the shell is the resizable panel workspace; below 768 px it falls
  back to a fixed stacked layout. Panel sizes and visibility persist via `workspace.ts`. Every
  desktop panel header carries a panel menu with `Close Panel`; the Window menu restores it. A solo
  group fills its row, and the empty state replaces the workspace when all five panels are closed.
  Double-click a resize handle to reset its neighbor, or use Window > Reset Workspace Layout; the
  action is enabled whenever the layout deviates from the default.
- **The Source monitor is one of the five workspace panels** (`panel-source`, the upper row is
  `media | source | preview`), built like the inspector: a `PanelShell` plus a `HandleWithReset`
  inside the upper `ResizablePanelGroup`. The Source Monitor sits before the Program Monitor because
  the preview is the row's auto-sized remainder; the observer maps Media and Source by their visible
  order. It follows the flex-chain rule above.
  Its root is `flex min-h-0 flex-1 flex-col`, the preview host is `aspect-video shrink-0`, and the
  transport/marks rows sit under it. Desktop-only: the mobile `CompactLayout` mounts no workspace
  panels. Empty state is muted text ("No source selected"); the marked-span readout turns
  `text-rose-400` and sets `data-invalid` on an inverted or sub-floor range. A timed asset gets the
  singleton `<video data-testid="source-preview">`; a still renders as
  `<img data-testid="source-image">` inside the same `aspect-video` black host instead, because a
  `<video>` cannot decode a PNG (left alone it showed a black box with a demuxer error).
- **The bottom row is the timeline alone.** The timeline spans the full width under the top row, and
  `sizes.timeline` keeps the bottom group's vertical share (15 to 72 while both rows are visible).
  The Captions cue list is a third tab in the Media panel (`Media | Project | Captions`, with
  `panel-captions` on the tab host) instead of a bottom-row panel, so the Inspector and the cue list
  can be visible together and the timeline never narrows. The tab strip is compact and horizontally
  scrollable at the 12 percent Media minimum; `Window > Captions Workspace` sets Media 40 and hides
  Source for comfortable editing. It follows the flex-chain rule above.
- **Reference geometry.** The desktop panel tree is `(media | source | preview | inspector) over
timeline`, with the inspector in the top row. Panel defaults are `PANEL_BOUNDS` shares
  of their own group: media 32 (about 24% of the full viewport beside the 26% inspector), source 24,
  inspector 26 (top row), timeline 50 (stacked workspace height). The Captions tab has no stored
  size; the default tab is Media, and the Captions workspace uses a 40 percent Media share. The Program Monitor
  uses the same 28px `PanelShell` header as the other panels, with its canvas, scopes, and transport
  inside `PreviewPanel`.
  Track rows are 44px video, 40px audio, and 36px text, with a 168px sticky header. The header holds
  the kind icon, the truncated name, and three 24px controls: visibility/mute on video and text lanes,
  or `M`/`S` text buttons on audio lanes, plus the lock button everywhere. The clip count and a header
  target button are deliberately absent (targeting lives in the context menu). The header uses
  `gap-1.5` so the name keeps readable width beside the controls, and hit targets never shrink below
  24px.
- **Playhead scrub.** The 1px rose playhead paints under the sticky headers and carries per-lane 9px
  transparent grab strips. Dragging one scrubs like the ruler, so pressing the line never starts a
  clip drag underneath. The strip covers the full lane; only a lane whose clip-marker tab overlaps
  the playhead keeps its bottom inset, so that marker stays clickable.
- **Solo and lock controls.** Audio `M`/`S` are pressed-state text buttons: mute tints rose, solo tints
  amber. The lock button shows `LockOpen` in the muted-foreground token and `Lock` in amber with a
  translucent amber fill when set, so a locked lane is visible without hovering. The header and lane
  carry `data-locked`, and the lane is NOT dimmed as a whole: a locked lane is still inspectable, and
  dimming would read as disabled. The context menu mirrors both as checkbox items (`Solo Track` on
  audio only, `Lock Track` on every lane) beside Target Track.
- **Track eyeball dims the whole lane.** The header eye (video/text lanes only) toggles `visible`;
  the lane div carries `data-visible` and dims with the header, so a hidden lane reads as one unit.
  Audio lanes get no eye; muting stays on the track mute toggle.
- **Editor wordmark.** A compact `videoh` link sits before the File menu, outside `role="menubar"`,
  and points at `/`. It hides below `md` so the File through Help triggers keep their room; the
  full-screen button and version stay pinned at the right edge.
- **Media cards.** The thumbnail is 64x40 (`h-10 w-16`, `object-cover`) from the existing 160px JPEG,
  followed by the truncated file name and one muted line with kind and duration or dimensions plus
  proxy state. The selected ring, offline styling, and hover actions (add, remove, proxy, relink)
  stay unchanged.
- **The media organization toolbar (0.34.0) is a one-off pattern, not a reusable primitive.** It
  composes the existing `Input`, `Button`, `Dialog`, and `DropdownMenu` primitives with compact native
  `<select>` controls for dense filters, plus folder chips as `aria-pressed` toggle buttons. The
  toolbar wraps at narrow widths and the folder-chip row scrolls horizontally; the media list keeps
  the panel's `min-h-0 flex-1` scroll chain. Promote it to a shared primitive only if another panel
  needs the same control cluster.
- **The Mixer tab (0.35.0, track FX in 0.37.0) is a one-off dense console pattern.** Each strip also has a collapsible FX row: three compact EQ sliders (`L`/`M`/`H`, -24..24 dB), `CMP` and `DN` toggle buttons, and an active dot when any track effect is on. A slider drag is one undo gesture; the release sends the complete EQ and both switch values.
- **The Mixer tab (0.35.0) is a one-off dense console pattern.** Channel strips use full-height vertical `NamedSlider` faders with a dB ruler, compact pan sliders with L/C/R value text, `M`/`S` toggle buttons, and paired L/R post-fader peak bars. The bars show the active-sequence track bus peak, not a per-clip count: `--chart-2` below -12 dBFS, `--chart-4` from -12 to -3, and `--destructive` above -3. Bars are `aria-hidden`; the L/R text readout is the accessible value. The fixed master strip shares the store volume. Pan-unavailable notes use the muted text token. Do not promote this layout to a reusable primitive without a second dense-panel consumer.
- **Status bar.** The left side shows the project name, resolution and fps, and the compact timeline
  duration. The right side shows the multi-selection count or the single-clip range
  (`00:00–00:04.2` with an en dash) plus its duration (`4.2s`), video and audio track counts for the
  active sequence (text tracks omitted, `hidden xl:inline`), and the always-visible autosave
  indicator. `px/s` and undo-step counts are debug data and stay out of the footer.
- **Time formats.** The transport uses padded total minutes (`00:02.7`, `61:01.2`); the ruler uses
  padded `mm:ss` under an hour and `h:mm:ss` at or over it. Everything else (status duration,
  inspector, markers, tooltips, export dialog) keeps the compact `formatTime` form.
- **The placement-mode control is a segmented group, not three tool buttons.** It renders as one
  `role="group" aria-label="Placement mode"` bordered box with three square-cornered `Button`s
  (`placement-mode-place|insert|overwrite`); the active one takes `variant="secondary"` and
  `aria-pressed="true"`, the others stay `ghost`. It is session-only state, so the control never
  implies persistence, and the one-shot `,` / `.` keys work regardless of the toggle. The group is
  `shrink-0`; below 1280 px Export is icon-only and the toolbar scrolls horizontally when needed, so
  Overwrite never clips.
- **Toolbar tooltips open below.** Every custom toolbar tooltip sets `side="bottom"` on its content,
  so the bubble stays clear of the menu bar and uses the room under the top toolbar. Panel-header
  controls use native `title` tooltips and keep browser-managed placement.
- **The proxy badge is a state, not a control.** The Media bin row shows `proxy` / `proxy…` /
  `proxy failed` in the existing status line, and the build action is a ghost `IconMiniButton` (the
  `Gauge` icon) shown only for a live heavy source. `View > Use Proxies` is a checkbox menu item, so the
  on/off posture sits where every other session toggle lives.
- **Scrollbars.** Editor scroll containers use the `.editor-scroll` class (thin dark thumb).
  `[data-timeline-scroll]` disables text selection while dragging clips.
- **Tool cursors.** The razor sets `cursor-crosshair` on the clip body. Slip sets
  `cursor-ew-resize` on the body and falls the edge handles back to the default cursor, because
  they do not trim. Ripple keeps `cursor-ew-resize` on the edge handles; the body does not move.
  The Pen keeps the normal pointer over the clip body and falls the edge handles back to the default
  cursor, because it only selects; its line hit path shows `cursor-crosshair`. Razor, ripple, and
  slip make the automation envelope inert, so the modal tool owns the pointer. The Pen keeps its
  target curve live and leaves a solo video's volume dots directly draggable.
- **Blocked drop target.** `[data-drop-blocked='true']` outlines a lane in `--destructive` with a
  `not-allowed` cursor — set by `ClipView` for the duration of a drag whose clip cannot land on that
  lane. It is the only lane-level state style; the outline is drawn inside the lane (`outline-offset:
-1px`) so the row geometry, and therefore the drop maths, does not shift.
- **Effects stack cards reuse inspector rows.** The Applied Effects section lists one card per entry
  (enable toggle, expand, delete, reset); static params render as the same labelled-slider rows the
  color and transform sections use, so effect controls never invent their own spacing. The Add effect
  picker is a menu, with the track-matte sources as a submenu listing only video/text lanes above the
  clip.
- **Blend mode sits under Opacity.** The `Clip blend mode` dropdown lives in the Clip tab directly
  below the opacity control (Premiere placement), Normal default, clearing back to absent.

## Components

- `src/components/ui/` holds the **18 shadcn/ui** primitives the editor uses (style `new-york`, base
  colour `neutral`, icons from `lucide-react`, per `components.json`). The preinstalled 48-primitive
  set was trimmed to exactly these; `bunx shadcn add <name>` restores any of them on demand.
  **Use them; do not hand-edit them.**
- Class merging goes through `cn()` in `src/lib/utils.ts` (`clsx` + `tailwind-merge`).
- Editor-specific components live in `src/components/editor/` and compose the primitives.
- Icons come from `lucide-react` only.
- A compound clip wears a `COMPOUND` badge on its timeline body and opens on double-click; the timeline
  shows a breadcrumb above the lanes only while a child sequence is open, and each crumb is a plain
  button in the standard muted/foreground token pair.
- An audio decode failure wears an amber `AUDIO MUTED` badge on the failing sound carrier and on its
  linked video half. It is a fixed accent (the same amber as audio and snap), stays visible until the
  clip actually recovers or is removed, and its click retries without starting a clip drag.

## Accessibility

- **Icon-only buttons carry `aria-label`s**; regions are labelled (`aria-label="Preview"`,
  `aria-label="Inspector"`, the timeline scroll surface) so the E2E battery and screen readers can
  address them.
- Keyboard support is first-class: the resize handles are focusable and arrow-resizable
  (react-resizable-panels), transport controls are real buttons, and the inspector uses labelled Radix
  primitives.
- The keyboard map is documented in the [README](../README.md); shortcuts are ignored while typing in
  inputs, textareas, selects, and content-editable elements.
- **Sliders are named on the thumb.** Radix reads a thumb's accessible name from the thumb's own
  props (the element with `role="slider"` is the thumb, not the labelled root), and the generated
  shadcn Slider spreads root props onto the root only. The editor's `NamedSlider` composes the
  primitive with the same markup and puts the caller's `aria-label` on the thumb of a single-value
  slider, so `src/components/ui/slider.tsx` stays untouched. Tests and the E2E battery address those
  sliders by role and name; a CSS walk into the root would pass even while the control stayed
  unnamed.
