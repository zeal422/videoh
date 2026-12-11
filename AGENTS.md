# AGENTS.md: Instructions for AI Coding Agents

Browser-based multi-track video editor. Everything the editor does runs client-side (object URLs,
canvas, Web Audio, WebCodecs); there is no data backend or database. The only environment
configuration is the optional public analytics endpoint (`NEXT_PUBLIC_GOATCOUNTER_URL`).
The public hero is at `/`, and the client-only editor boots from `src/components/editor/EditorBoot.tsx`
at `/editor`.
Stack: Next.js 16 App Router +
React 19 + TypeScript strict (`noImplicitAny` on, build-time type errors not ignored) + Tailwind 4 (tokens in `src/app/globals.css`) + shadcn/ui +
zustand 5 + Vitest. Run with **Bun**, never npm/pnpm/yarn.

Docs: [README.md](README.md) and the [docs/ index](docs/README.md) (architecture, structure, flows,
testing, design-system, deployment, seo). Read [CHANGELOG.md](CHANGELOG.md) for release history; notable
changes must be documented there ([Keep a Changelog](https://keepachangelog.com/en/1.1.0) format).

## Commands

```bash
bun install          # install dependencies
bun run dev          # dev server :3000 (output mirrored to dev.log)
bun run check        # FULL gate: format:check → lint → typecheck → test → build
bun run test         # Vitest only (NOT bare `bun test`; Bun's runner ignores vitest.config.ts)
bun run test:coverage # Vitest with enforced coverage thresholds
bun run typecheck    # tsc --noEmit
bun run lint         # ESLint
bun run format       # Prettier write (src, docs, root config)
bun run build        # production build (standalone)
```

Golden rule: after any change run `bun run check`. If any step is red you are
not done. `build` uses `output: "standalone"` (see `next.config.ts`; don't break it).

Running the suite (these are the steps agents get wrong):

- `bun run check` takes minutes (the build dominates); read the tail of the
  output, failures print there. Don't set tool timeouts under ~5 min.
- Vitest flags (`--coverage`, `-t`, single files) must go through
  `bun run vitest run ...`. Bare `bun test` ignores `vitest.config.ts`, and so
  do its coverage include-list and thresholds.
- Coverage scope is the explicit include-list in `vitest.config.ts`. A new pure
  module is unmeasured until you add it there and to the coverage-scope sentence in
  `docs/testing.md`; a new test file also needs an inventory row there. The counts in
  README/testing/structure are drift-locked by `docs-drift.test.ts`, and all three
  move together; the same test checks this file's battery step count.
- `docs-drift.test.ts` failures after adding/removing tests or changing the battery
  step count are the intended signal: update the docs, never the drift test.
- After `bun run format`, re-run `bun run check`: Prettier can glue markdown
  table rows together, which docs-drift then counts as broken cells.
- Battery: `bun run battery` (`bash e2e/run-battery.sh`, see
  [docs/testing.md](docs/testing.md)) and `bun run battery:pair`
  (`bash e2e/run-battery-pair.sh`). The single runner starts a dev server only when
  the default port is free, closes its browser sessions, and stops only a server it
  started, so nothing is left behind. Browser downloads go to a per-run
  `AGENT_BROWSER_DOWNLOAD_PATH` that the battery creates and removes; never let
  `agent-browser` use the real `~/Downloads`. The pair runner runs each leg as four
  shards by default (`PAIR_SHARDS=4`), each in its own browser session with the
  registry order, seeds, and one collapsed console row preserved; `PAIR_SHARDS=1`
  is the sequential rollback. `SHARDS=4 bun run battery` is the dev-only
  four-shard run; per-shard results, timing, and logs carry `.s<n>` before the
  extension, and a single shard failure still fails the leg: every shard must
  exit 0 and the battery aggregate must contain all 90 steps with no FAIL. The pair runner starts only the standalone
  artifact on `:3100`, requires `:3000` free for the dev leg, and stops only the
  artifact server it started.
  It runs minutes (1080p export included) and needs `agent-browser`. On this machine Bun installs it
  at `~/.bun/bin/agent-browser`. The runners resolve `$BUN_INSTALL/bin`, `~/.bun/bin`, and
  `node_modules/.bin` before their preflight, so an omitted Bun global bin directory does not fail a
  fresh clone. Install it once with `bun add -g agent-browser`. A bare `command -v agent-browser`
  failing inside your own shell is still not proof it is missing; check those paths, or run manual
  sessions with the path prepended:
  `PATH="$HOME/.bun/bin:$PATH" agent-browser ...`. The pair runner also needs
  `.next/standalone/server.js` from `bun run build` (or the build step of `bun run check`) and free
  ports 3000 and 3100. For the SHIPPED
  artifact, build and serve it yourself (`bun run build && bun run start`) and run the battery: it
  reuses the server already on the port. Dev-green does not imply prod-green (minified chunks, copied
  `.next/static` + `public`).
  **Use `DETACH=1` whenever the harness may clean up background children**: a
  session ending mid-run kills the dev server and the battery with it, and the
  17 lines that did pass look exactly like a result. The verdict is strict, so a
  killed run cannot pass: fewer result lines than `step` lines in
  `e2e/battery.sh` exits nonzero with INCOMPLETE. Never report a battery result
  that did not come from a full run. Syntax-check edits with
  `bash -n e2e/battery.sh && bash -n e2e/run-battery.sh && bash -n e2e/run-battery-pair.sh`.
  If the user started the dev server, leave it running.
  Full battery runs are the release verdict only, never the iteration loop:
  iterate with unit tests, manual `agent-browser` sessions, or prefix runs
  (use `BATTERY_SH` with a copy that comments out trailing `step` lines, or
  restore the lines before `bun run check`; the canonical step count is
  drift-locked). Reserve full dev plus artifact batteries for the final gate.

## Map

- `src/lib/editor/`: the state core. Types, constants, factories, commands, track-groups, brand-kit,
  templates, snap, transition, links,
  clipboard, actions, placement, action-executor, keyframe-graph-gesture, tracks, timeline-scroll,
  store, serialization, persistence, workspace, menus, history-labels, effect-presets, retention,
  shortcuts. Pure TypeScript (no React, except the zustand
  stores); this is what unit tests target. See [docs/architecture.md](docs/architecture.md).
- `src/lib/editor/media|playback|export/`: browser APIs live here (media elements, Web Audio, canvas,
  WebCodecs), plus the explicitly browser-bound `persistence.ts`, `project-io.ts`, `workspace-store.ts`,
  `template-store.ts`, `autosave-history-store.ts`, `recent-projects-store.ts`,
  `effect-preset-store.ts`, `shortcut-store.ts`, and `src/lib/analytics.ts` helpers.
- `src/components/editor/`: the UI. `src/components/editor/timeline/` holds the timeline.
- `src/components/ui/`: preinstalled shadcn/ui: use them, never modify by hand.
- `src/hooks/editor/`: the verified Premiere keyboard map (`useEditorKeyboard.ts`), the browser-bound
  executor adapter (`action-context.ts`), the keyframe dot drag hook (`useKeyframeGraphDrag.ts`),
  and the five-minute checkpoint hook (`useAutosaveHistory.ts`).
- `src/app/`: root `layout.tsx` (dark `<html>`, fonts, Toaster), the public `(site)` route group
  (which mounts `PageViewBeacon`), `editor/page.tsx`, `globals.css` (tokens and public-site motion),
  `icon.svg`, `sitemap.ts`, and `opengraph-image.tsx`.
- `src/components/site/`: public header, footer, hero, timeline strip, legal shell, tracked anchor,
  `PageViewBeacon`, and `AnalyticsToggle`. It never imports the editor store or browser engines.
- `src/lib/seo.ts`: site constants, canonical URLs, page metadata, sitemap routes, and JSON-LD.
- `src/lib/editor/__tests__/`: all tests (`*.test.ts(x)`), plus the mocked browser harness in `mocks/`.
- `e2e/battery.sh`: 90-step UI battery, first step loads the public hero and its editor link (needs the
  dev server + `agent-browser`). Drive it through `e2e/run-battery.sh` (`bun run battery`), which owns
  the server, the sessions, and the strict verdict; four shards per leg is the pair default, and
  `SHARDS=1` keeps the registered sequential order. `e2e/run-battery-pair.sh` (`bun run battery:pair`)
  runs the dev and artifact legs concurrently; it is a clean-gate command and exits 9 when `:3000` is
  occupied.
- `e2e/fixtures/`: committed battery media, the parity project, and `PROVENANCE.md`.
- `public/google80671fa4533bcad3.html`: Search Console verification. Keep it public.
- `src/assets/editor-screenshot.png`: hero screenshot; replacement and recapture steps are in
  [docs/design-system.md](docs/design-system.md).

## Critical rules

1. **Edit actions mutate only through commands.** Menu, toolbar, and keyboard edit actions dispatch
   through the shared `executeAction` executor; command batches it returns are applied through the
   store, and other edits call `store.apply` directly with commands. UI-owned dialogs, panel toggles,
   and help rows stay in `MenuBar.tsx` and do not route through `executeAction`. Commands clone,
   validate, and return a new `Doc`. Never edit `doc` fields in place. If new state must be undoable,
   it lives inside `Doc`.
2. **Keep the pure state core browser-free** so it runs in Vitest's Node environment. Browser APIs
   belong in `media/`, `playback/`, and `export/`; in the explicitly browser-bound `persistence.ts`,
   `project-io.ts`, `workspace-store.ts`, `template-store.ts`, `autosave-history-store.ts`,
   `recent-projects-store.ts`, `effect-preset-store.ts`, `shortcut-store.ts`, and `analytics.ts`
   helpers; or in the browser-bound hooks under `src/hooks/editor/` (`action-context.ts`,
   `useKeyframeGraphDrag.ts`, `useAutosaveHistory.ts`).
3. **Style through design tokens** (`bg-background`, `text-muted-foreground`, `border-border`, …) with
   [docs/design-system.md](docs/design-system.md). The fixed chrome it documents (clip kind colours,
   rose playhead/selection, amber snap guide, marker swatches, monitor/scopes zinc, the boot splash,
   and the other fixed accents) is the deliberate exception; never hardcode surface hex values.
4. **All times are seconds (floats).** Canonical frame conversion helpers live in `time.ts`;
   playback/export frame-domain math stays local. `tracks[0]` is the topmost layer; the compositor
   draws last-to-first.
5. **Layout: panels must be flex chains.** A panel root is a flex column with `min-h-0` and `flex-1`,
   and `PanelShell`'s content wrapper is `flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`. Without
   the wrapper, content is clipped instead of scrolling (react-resizable-panels renders plain block
   boxes).
6. **Tests.** Add tests under `src/lib/editor/__tests__/`. A regression test must fail on the unfixed
   code before it counts as proof. Behavior that is about code shape (z-order, CSS, mounted markup) is
   locked with static-source assertions; runtime engine behavior uses the mocked harness.
   **Validate both directions at trust boundaries.** A value the UI constrains (slider bounds, unique
   names, reserved ids) must be re-validated when it arrives from a file, a command payload, or
   hydration, not just when the UI produces it. Regression tests must include hostile input
   (out-of-range numbers, colliding ids, untrimmed names), not only the values your own controls emit.
7. **Grep is an indicator, not truth.** Open the cited code and verify before writing any factual claim,
   in code, docs, or commit messages. Report problems regardless of when they were introduced. In a
   review, list verified pre-existing findings separately and notify the user; treat them as report-only
   unless the current task explicitly includes fixes or the user asks for them.
8. **Dev server:** check first (`curl -s --max-time 3 http://localhost:3000`), never start a duplicate,
   and read the `dev.log` tail for state. If you started it, stop your own process group when done;
   never `pkill -f 'next dev'`. If the user started it, leave it running.
9. **Clean up browser sessions.** Headless browsers (`agent-browser`, puppeteer-style debug runs)
   leak processes that hold inotify instances and file descriptors; enough of them exhaust the
   system's 128-instance watch limit and crash Turbopack with `Too many open files`. Close every
   session you open; the owning tool's exit/stop command, never a bare `pkill chrome` (the user's real
   browser is Chrome too).
10. **Do not edit without explicit go-ahead.** Vague approval is not edit permission, and one task's
    approval doesn't extend to the next. Once approved, execute end-to-end without re-asking.
11. **Surgical changes only.** No drive-by refactors, no new dependencies when the existing stack
    suffices, no config flags to make errors disappear. Simplicity first.
12. **Fix-request lists (e.g. `TO_FIX.md`):** verify every finding against the current code before
    fixing; skip invalid ones with a reason; ask before product decisions; add regression tests; keep
    docs in sync; run the full `bun run check`.
13. **No em dashes. Never, in anything you write to the user: replies, docs, commit messages, code
    comments.** Use a period or a comma instead. If a thought needs separation, end the sentence.
    (Also from the unslop skill: no curly quotes, no decorative emoji, sentence-case headings, and
    prefer plain words over AI-vocabulary like "delve", "showcase", "leverage".)
14. **A version bump is one atomic change, never `package.json` alone.** In the SAME change edit every
    place the version lives: `package.json` (`version`); `src/lib/releases.ts` (a new head entry with its
    ISO `date` and four or more highlights, `CURRENT_VERSION` derives from `releases[0]`); `CHANGELOG.md`
    (a new `## [x.y.z] - <date>` entry, required); the roadmap, while the repo still keeps one; and any
    doc that records the running version. Update `README.md`,
    `docs/architecture.md`, `docs/flows.md` and `docs/design-system.md` when the release changes what
    they describe. `releases.test.ts` fails `bun run check` when `releases[0]` or `CURRENT_VERSION` lags
    `package.json`, but it does not check the changelog or the roadmap, so those are on you.
15. **Never assume or assert an unstated detail.** If a requirement is ambiguous, missing, or unstated,
    ask before acting. Do not present an assumption as a fact or as the user's requirement. When in
    doubt, ask.
16. **A question is not an order.** Answer questions; never change, delete, move, restore, or rename
    a file because the user asked whether it was possible or advisable. Do it only after a clear
    instruction, and only for what that instruction or the approved task actually requires.
17. **Never use subagents or multi-agent orchestration unless the user explicitly asks for it in the
    current request.** A general request to implement, review, or verify is not permission to
    delegate. Do not infer it from task size or from a skill. If delegation seems useful, ask first.

## Workflow

For implementation work (a bug fix, any multi-step change), load the repo skill
`implementation-discipline` (`.agents/skills/implementation-discipline/SKILL.md`) first. It carries the
working order and gates, the trigger audit to record with the change, and the failure-adaptation loop
that appends lessons beside it in `LESSONS.md`. It complements the rules above and `bun run check`; it
does not replace them.

Read the relevant docs → make the minimal localized change → add or update colocated tests → run
`bun run check` → verify the UI (`bun run dev`, exercise the flow, keep the console clean) → update the
owning doc(s) and `CHANGELOG.md` → **do not commit**: the user commits and pushes. Commit messages, only
when asked, use Conventional Commits with a bullet body listing each notable change.

Manual UI proof: for visual or fullscreen checks, use `agent-browser` with a unique `--session` and
`--headed`; it launches an isolated browser profile, so it never touches the user's Chrome. If the
shell has no `agent-browser`, use `PATH="$HOME/.bun/bin:$PATH"` instead of reporting it unavailable.
Check the
server first (rule 8). Close the session with `agent-browser --session <name> close`. If you started the server, stop it and verify the port is
free; if the user started it, leave it running. Never `pkill chrome`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
