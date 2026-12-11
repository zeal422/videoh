# Lessons

One entry per failure, wrong assumption, or defect found after a check had
passed. Appended by the implementation-discipline skill during a run; the
checklist itself stays short, this log grows.

Promotion is the point: an entry that stays here is a note; an entry promoted
into `SKILL.md` stops the next run from repeating it.

Format:

    ## <YYYY-MM-DD> - <trigger or phase>
    What happened: <one line, with the command or file>
    Would-have-caught: <the rule>
    Action: promoted to rule <n> | kept as a note

## Entries

## 2026-10-08 - Phase 3, affected tests (a lock added after docs were synced)

What happened: adding 3 call-site locks to `compositing-ui.test.ts` (34 -> 37 cases) left the count
claims stale, so `bun run test src/lib/editor/__tests__/docs-drift.test.ts` went red on the next run
(README and testing.md said 1045, structure.md 1021, the inventory row 34) while the suite I edited
was itself green.
Would-have-caught: trigger 6 read narrowly ("affected tests" = the suites I edited). Any test-count
change makes the count lock an affected test, and the inventory row plus every repo-wide headline
move with the tests.
Action: promoted to rule 6.

## 2026-10-08 - Phase 3, manual proof (harness assumption)

What happened: `agent-browser mouse down right` delivered button=2 to the page but never fired a
native `contextmenu`, so Radix's track menu never opened and the first proof run asserted against an
absent menu (and `find text "Load sample media"` had clicked the empty-state `<em>` instead of the
button, so no samples imported at all).
Would-have-caught: trigger 7 (proof names the action and the observed result) read as asserting the
ACTION's effect, not only the end state, after each step.
Action: kept as a note (the workaround is dispatching a `contextmenu` event and clicking by role);
no checklist rule needs it.

## 2026-10-10 - plan review (fixing one defect introduced another)

What happened: fixing the "proxy drops preview audio" finding, the 0.8.0 proxy plan described the proxy
audio decode as `Input -> getPrimaryAudioTrack() ... the exact pattern mp4.ts:160,505 already uses`.
`mp4.ts` never calls `getPrimaryAudioTrack` (grep is empty); it decodes with `ctx.decodeAudioData` on the
file (`mp4.ts:308`), and `toAudioBuffer()` is on a decoded `AudioSample` (`sample.d.ts:569`), not on an
`InputAudioTrack`. The plan cited a precedent the repo does not have.
Would-have-caught: rule 2 (read before you climb) applied to citations: a "the existing X already does
this" line is a claim about the code, so open X and confirm the exact mechanism before writing it down.
Action: kept as a note. In the plan this became a standing habit: every `file:line` and every
"already does this" is opened before it ships.

## 2026-10-10 - plan claim audit (a "pass" that was hand-counted)

What happened: the plan's Class A audit claimed "pass (37 citations)" but had not opened every line, so
it passed `core.ts:668` where the intended comment sits at `:671` (668 is the `computeGain` signature).
A reviewer's line-by-line pass caught it.
Would-have-caught: rule 7 (proof names the action and the observed result) applied to the audit itself: a
citation check's result is the opened line, not a count of citations.
Action: promoted the wording into the plan's Class A row ("read the named thing on that EXACT line; a
list of line numbers is not a pass until each is opened").

## 2026-10-11 - Feature C source inventory (search root was too narrow)

What happened: the first `project.tracks` inventory searched editor modules and components but omitted
`src/hooks/editor/useEditorKeyboard.ts`, reporting 90 line occurrences in 27 files instead of 92 in 28.
Would-have-caught: rule 4 now requires structural sweeps from the full `src/` root, with test exclusions,
separate line and file counts, and each source location opened.
Action: promoted into rule 4.

## 2026-10-12 - Feature C createCompoundClip depth guard (checked before the edge existed)

What happened: the nesting-depth guard ran `maxSequenceDepth(doc)` after pushing the new sequence but
BEFORE adding the container clip, so the new sequence was unreachable from the root and the walk never
saw the extra edge; a depth-9 compound was accepted. The `compound.test.ts` boundary test caught it.
Would-have-caught: rule 5 (write the lock first and watch it fail) applied to a guard that depends on a
mutation ORDER: the prospective-graph check must run with every edge of the prospective graph present.
Action: kept as a note; the command now adds the container, checks depth, then removes the originals.

## 2026-10-15 - Static-source locks pin import lines (0.8.4 color.test.ts red gate)

What happened: adding `paintSpatialMask` to mp4.ts's compositor import broke the color.test.ts lock
that pins the exact import statement, failing the full gate after all affected suites were green.
Would-have-caught: rule 4 (grep every caller is not enough; grep every QUOTER: static-source tests
quote production lines verbatim, so a new import or symbol must be searched in `__tests__` too).
Action: kept as a note; pre-gate sweep now includes `grep` for the touched symbol across tests.

## 2026-10-15 - Battery insp() needs raw CSS, and blind keypresses corrupt state (0.8.4 t01/t02)

What happened: the new `select_option` helper passed an a11y query (`combobox "Name"`) to `insp()`,
which takes a CSS selector, so nothing scrolled and the clicks missed; the following arrows+Enter
went into the page body with no failure signal, and the later f07/settings/f06 failures were
cascade from that corrupted state. A menu-open guard (fail fast when no listbox appears) now
prevents silent corruption.
Would-have-caught: rule 7 (proof names the action and the observed result): the helper proved
"the run finished" instead of "the menu opened".
Action: kept as a note; battery helpers that drive overlays must assert the overlay opened
before sending keys.

## 2026-10-15 - pkill -f matches the harness itself

What happened: `pkill -f 'next dev'` to stop an own dev server returned a ChildProcess.kill
error against the tool harness; the port check confirmed the server did stop, but the blunt
match is exactly what AGENTS.md rule 8 forbids. `fuser 3000/tcp` only identifies the port
owner; stopping is a separate `kill` of that PID, and only for a server you started yourself
(record the PID or process group at start, never `pkill -f`, and leave a user-started server
running per rule 8).
Would-have-caught: AGENTS.md rule 8, already written; this is a compliance failure, not a gap.
Action: kept as a note.

## 2026-10-15 - A trailing negative grep fails the battery step when the toast is absent (0.8.4 t01)

What happened: the new `snap | grep -q 'Update failed' && { ...; return 1; }` guard sat last
in t01_wipe, so the good case (no toast) exited the function nonzero and failed a green step
with zero output. Restructured to an `if` so absence exits 0.
Would-have-caught: the round-2 lesson directly above (helpers must assert before keying);
a negative assertion as the last line inverts the verdict by construction.
Action: kept as a note; battery steps end with an explicit `return 0` or a positive assertion.

## 2026-10-17 - Browser proof measured a stale dev server (0.8.5 collapse fix)

What happened: a second `setsid bun run dev` died with EADDRINUSE while the
first server kept serving, so a whole proof round (collapse, reload, widths)
measured pre-fix code and "disproved" a working fix. Turbopack also does not
always recompile on edit (single "Compiled" line despite changes), so HMR
cannot be assumed either.
Would-have-caught: trigger 7 (proof names the action and the observed result)
applied to the harness itself: prove WHICH server answers (kill by recorded
PID/group, confirm the port free, start fresh, confirm Ready) before proving
anything through it.
Action: kept as a note; browser proofs start from a known-fresh server, and a
result that contradicts the code on disk triggers a freshness check first.

## 2026-10-18 - 0.8.6 effects implementation (late-found render defects)

What happened: two render defects survived unit tests and were caught only by
live pixel proof: the matte mask loop keyed on its own written white (every
mask fully opaque), and motion-blur accumulation with fixed 1/N alpha
converges to 1-(1-1/N)^N (every blurred frame darkened a third). A third
(hidden matte sources erased the picture instead of masking) survived both
unit tests and the battery, caught only by adversarial review.
Would-have-caught: trigger 7 (prove the fix, not the wiring) applied per
effect with settled frame sums, plus a review pass that re-derives render
math instead of re-reading code shape.
Action: kept as a note.

## 2026-10-20 - Playhead effect-contract docs (wrong total source)

What happened: new tests moved the suite to 1486 vitest tests, and the four
doc claims were updated to 1486 from the vitest total. `bun run check` went
red on docs-drift: the docs pin the DRIFT total (countCases regex, 1474),
not the vitest total (it.each and friends expand past the regex count).
Would-have-caught: trigger 6 read as "the count lock has its own counter".
The drift failure message prints the actual total; copy that number, never
the vitest headline.
Action: kept as a note.

## 2026-10-20 - Motion-blur bypass tests (trailing windows sample before the frame)

What happened: two export mocked-harness tests composited at the helper's
frame 0 with a Motion ramp starting at local 0, so the trailing shutter
windows sampled negative locals where the curve constant-extends flat and
the "animated" fixture bypassed like a static one
(`export-effects.mocked.test.ts` mixed-flag case). Fixed by compositing at
frame 1 (direct `compositeFrame` + `planVideoFrame(d, 1)`, the wipe-test
precedent), where the ramp covers the window.
Would-have-caught: trigger 5 (the lock must fail for its stated reason):
the mixed case passed for the wrong reason until the window placement was
checked against the curve's range.
Action: kept as a note; animated blur fixtures must cover the sampled
window, not just contain keyframes.

## 2026-10-20 - Plan edits on a disputed order (edit-permission failure)

What happened: edited the plan file twice on an order the user later
disputed ("readd the version rule ... DO IT NOW"), then had to revert both
edits. Same session already carried a stale todo list, a recommendation-free
question, and a release buried as a silent non-goal: a pattern of acting on
ambiguous instructions instead of confirming first.
Would-have-caught: AGENTS.md rule 10 (no edit without explicit go-ahead;
vague approval is not permission). An all-caps "DO IT" attached to an
ambiguous target is vague approval: confirm the exact action, then edit.
Action: kept as a note; when the order and the target are in doubt, quote
back the intended action and wait.

## 2026-10-21 - VTT implementation: two self-caught edit mistakes

What happened: (1) wrote a render-test assertion with the wrong cue end time (assumed the captionsDoc fixture's First cue ends at 2.0; it is start 1 plus duration 2, so 3.0); the new test itself caught it on its first green run. (2) an edit whose oldString was a table-row prefix fused the new architecture.md vtt row into the srt row; reading the merged lines back caught it before anything else ran.
Would-have-caught: the plan-implementer rung order (affected tests before the suite) for (1); read-after-write for (2).
Action: kept as a note; fixture numbers come from the fixture, not memory, and row-prefix edits get a read-back before continuing.

## 2026-10-21 - VTT review round: toast-dismiss broke the render file

What happened: added toast.dismiss() to a test file's beforeEach to isolate toast assertions, without checking the export shape; toast is a factory, dismiss lives on the useToast() hook return, so all 40 tests in the file failed with "toast.dismiss is not a function".
Would-have-caught: reading the export (one grep) before editing; the green trio run immediately after.
Action: kept as a note; verify the export shape before calling it, and prefer narrowing the assertion to texts the test itself can produce over harness surgery.

## 2026-10-21 - Battery e06 hard exit hid a flake as INCOMPLETE

What happened: a full dev battery stopped at 38/63 results with INCOMPLETE after an e04 pixel flake. The step framework records FAIL and continues, but e06's dirty-timeline precondition called exit 1, killing the script. Fixed to return 1 with the tradeoff documented (later steps may cascade-fail honestly; verdict still red, nothing hidden), then proved with fault injection: forced e04 failure and forced e06 trip each produced full 63-result red verdicts instead of INCOMPLETE.
Would-have-caught: grepping step functions for bare exit (awk BEGIN exits are subshell-local and fine; only e06 had one).
Action: kept as a note; a step function that calls exit aborts the verdict, a step that returns 1 records it.

## 2026-10-22 - Rebuilding under a running artifact server breaks it

What happened: ran `bun run build` while the standalone artifact server from the previous build still served, then killed only the `bun run start` wrapper pid; the child server.js kept the port, the new server died with EADDRINUSE, and the battery ran against a stale server whose .next files had been replaced mid-run (mass FAILs from the gate step onward on the untouched tree).
Would-have-caught: killing the actual server process (server.js pid, not the wrapper) and verifying the port is free before starting its replacement.
Action: kept as a note; stop the server process itself, confirm the port is free, then rebuild and serve; never rebuild under a live server.

## 2026-10-22 - Same-task DOM reads race React renders in battery evals

What happened: the in-page frame-step dispatch read the transport text synchronously after dispatching; delivery and handling both passed, but the playhead read 0.000 because React batches store updates and the DOM had not re-rendered yet, failing every converted step from f10 onward on the first post-change run.
Would-have-caught: remembering that in-page evals observe pre-commit DOM unless they yield; the settled_sum pattern in the same file already polls for exactly this reason.
Action: kept as a note; any in-page state change followed by a DOM read must poll (async IIFE, which ab eval awaits), never read synchronously after the mutation.

## 2026-10-23 - Radix data-inset={false} still matches data-[inset]:pl-8

What happened: passed inset={hasCheckbox} to MenubarItem; pure-item menus rendered data-inset="false", and Tailwind's data-[inset] variant matches attribute presence, so File and other pure menus widened to pl-8. Live DOM measurement caught it after lint and typecheck were green.
Would-have-caught: remembering data-* attributes render the string "false", which still satisfies presence-based variants; conditional props need || undefined.
Action: kept as a note; pass inset={cond || undefined} so the attribute is absent when false.

## 2026-10-23 - Prettier vs docs-drift on testing.md inventory rows

What happened: lengthening the menubar.test.tsx inventory row, then running prettier --write, appended a stray empty table cell that docs-drift counted as broken; removing the cell made prettier --check fail until the row was rewritten and both tools re-run.
Would-have-caught: the AGENTS.md note that Prettier glues markdown table rows, which docs-drift then counts.
Action: kept as a note; after editing testing.md, run prettier --check and the drift suite separately and reconcile by hand until both pass.

## 2026-10-23 - Attribute battery reds with a pristine-tree run before touching code

What happened: the dev-leg battery failed the same 4 steps (f06 LUT, f07 export, f07 roundtrip, f08 autosave) twice on the changed tree; instead of guessing from the diff, stashed all 11 changed files and re-ran the leg on the pristine tree, which failed identically, exonerating the changes as a pre-existing issue.
Would-have-caught: the trigger audit habit of verifying against the untouched tree, applied to the battery rather than only the unit suite.
Action: kept as a note; when a full-battery red survives one repeat, the next step is a stash-and-rerun attribution leg, not code edits.

## 2026-10-23 - Boot predicate queried innerText for an aria-label

What happened: the battery's post-reload boot check waited on innerText containing "Collapse Media panel", but that string lives only in an aria-label and a title attribute on an icon button, so it can never appear in innerText; when the welcome modal was also absent, boot failed every run, the restore was never clicked, and f07/f06/export all failed downstream on the empty timeline. Four deterministic reds, one dead predicate arm.
Would-have-caught: reading the component that renders the awaited text (PanelShell renders the label into aria-label/title, not into text) instead of trusting the step comment.
Action: kept as a note; readiness predicates must query mounted structure (roles, testids), never the visible-text rendering of a control's accessible name.

## 2026-10-23 - Green jsdom suite hid a dead CSS cascade

What happened: the 10-cell preloader suite passed (100 cells, delays, statics) while the rendered grid sat frozen dim in a real browser. The opacity calc lived in a Tailwind utility but an inline opacity: 0.25 overrode it: CSS animations override inline styles only for the properties they animate (--bo/--bi), not for downstream properties computed from them. Unit tests cannot see cascade precedence.
Would-have-caught: the manual browser proof rung, which ran before the gate was final and moved the calc inline where the animated variables resolve.
Action: kept as a note; when animation-adjacent presentation splits across utilities and inline styles, verify the winning declaration in a real browser before calling the suite green.

## 2026-10-23 - Stale Turbopack CSS survived a dev-server restart

What happened: after changing keyframes in globals.css, the browser ran the OLD percentages (resolved offsets 0/0.1875/0.375/1 instead of 0/0.125/0.25/1) even though the dev server had been restarted after the edit and the file on disk was correct. Only wiping .next forced a fresh compile. Manual timing probes caught it because measured peaks disagreed with the plan math.
Would-have-caught: asserting the resolved keyframes in-browser (getKeyframes offsets) as part of any CSS-animation proof, instead of assuming restart picks up stylesheet edits.
Action: kept as a note; when a browser-measured animation disagrees with source, check getKeyframes before doubting the math, and wipe .next when they differ.

## 2026-10-24 - Preloader double-start was the dynamic boundary, not the component

What happened: the boot grid visibly restarted ~245ms after mount in dev and production. Two suspects were cleared first (StrictMode off still remounted; render made fully deterministic with identical SSR bytes, still remounted), and a mount fade was shipped to mask it. A static route rendering the same component showed zero remounts, proving the cause was next/dynamic's loading boundary replacing its fallback after hydration; the fix was loading the shell chunk in an effect with no dynamic boundary, plus deleting the component's own 1.6s key-change loop cut, which was a second restart by design.
Would-have-caught: trigger 2 (read before you climb) applied to the framework piece: isolate the component from its boundary with a static route before theorizing about hydration or masking with a fade.
Action: kept as a note; a mount-time visual restart gets a boundary-vs-component isolation probe before any masking animation.

## 2026-10-24 - Zone map read of the reference clip was wrong

What happened: the plan's frame-by-frame analysis claimed a four-stage chase (corners, center, middle, outer); on a real screen it played as discrete blocks, not a ripple, and corners-first looked broken. Replaced with the continuous center-out wave the pattern name implies (delay proportional to Euclidean distance, sub-0.2s adjacent steps), with a smoothness lock that fails on any stepped map (proven red against the old zone logic).
Would-have-caught: trigger 7 (prove the fix, not the wiring): the zone read was settled by stills, never by watching the wave move on a screen early.
Action: kept as a note; motion reads get a live screen check before the plan locks them.

## 2026-10-24 - Computed-style-right mask still looked square

What happened: the first radial feather (opaque to 50%, gone at 100% of the corner radius) resolved correctly in getComputedStyle but screenshots still showed a hard square: at 50-100% the edge midpoints kept 42% of their light, so the resting grid and the arriving wavefront both held a visible edge. Tightening to 40-85% plus dropping the resting base 0.12 to 0.07 produced the round melt.
Would-have-caught: trigger 7 (prove the look, not the wiring): a mask is a visual value, so the verdict is the screenshot, never the computed style.
Action: kept as a note.

## 2026-10-24 - Designed hold vs fixed harness sleeps (battery 26/63)

What happened: the first battery on the preloader tree went 26/63 with g0 failing first. The cause was the 3.2s min-show hold outlasting the harness's fixed 2.5s post-navigation sleeps: g0/s02/f11-once asserted inside the preloader window, f01's click then raced the reveal, and every media-dependent step cascaded. Fixed harness-side with a menubar boot poll (60s deadline) at the three navigation points; step count unchanged at 63.
Would-have-caught: trigger 2 (read before you climb) applied to the failing step itself: g0's sleep-vs-hold mismatch was visible in two files before any rerun.
Action: kept as a note; when a feature adds a designed load hold, the harness's fixed post-navigation sleeps must become boot polls in the same change.

## 2026-10-24 - Review findings need per-line verification, not trust

What happened: three pasted review findings (harness wait placement, page import rejection, opacity var fallback) all checked out against the current code, including two the implementer had deferred or never considered; the opacity one (unregistered var invalidates the whole calc) would have shipped a bright grid to exactly the oldest browsers. No finding was followed blindly: each was re-read in its file, two needed new tests, one needed only a move.
Would-have-caught: the standing rule to verify review text as untrusted data before editing.
Action: kept as a note; a pasted finding still gets its evidence line opened and its red run captured before the fix counts.

## 2026-10-24 - Assert nothing, attach the run that proves it

What happened: three review findings survived a "clean" verdict because each rested on an untested assumption (gate always shows, chunk never fails, unknown var reads as 0). The claims were asserted from reasoning, never from a run down that path.
Would-have-caught: trigger 7 applied to negative space: for every claim, name the run that exercised the failure path, not just the happy path. A verdict with no attached failing-then-passing run is a draft, not a result.
Action: promoted into the working order: every "verified" statement in a report names its evidence (log line, probe output, red/green run). No evidence, no claim.

## 2026-10-24 - resetModules duplicates React for dynamic imports

What happened: a review claimed home.test.tsx paired two React copies (static renderer vs post-reset dynamic page import). An identity probe confirmed it: pre-reset and post-reset dynamic imports of react are different objects. The tests passed anyway, but only by accident of shared internals.
Would-have-caught: probing module identity instead of assuming externalized deps are singletons.
Action: kept as a note; any test using vi.resetModules must import the renderer from the same post-reset registry as the unit under test, and an identity probe settles singleton claims.

## 2026-10-24 - Plan locks weaker than the plan text

What happened: a review found the keyframes/@property/hue tests pinned only a subset of what the plan's lock paragraph claimed (missing 0/25/100 stops, the --b peak, syntax/initial-value, and any hue-duration or wrapper assertion). The suite was green while the plan promised more.
Would-have-caught: diffing the lock paragraph against the test file line by line when the plan was written, not after review.
Action: kept as a note; new lock paragraphs get a symbol-by-symbol check against the test file before the plan ships.

## 2026-10-24 - React set-state-in-effect on a dialog open read

What happened: the appearance dialog's `open` effect called `setSelected(readTheme(...))`; `bun run lint` rejected it with `react-hooks/set-state-in-effect`.
Would-have-caught: checking the React Compiler lint rules before choosing an effect to re-read storage on open.
Action: kept as a note; mount the dialog only while open, read storage in the state initializer, and keep the effect for the external DOM sync only.

## 2026-10-24 - failing RTL assertion leaked the mounted preloader

What happened: `home.test.tsx`'s new boot test failed before its inline `rtl.cleanup()`, leaving a mounted preloader whose pending 3.2s timer failed the next three tests.
Would-have-caught: a failure-safe `afterEach` cleanup in any suite that renders a long-lived component with timers.
Action: kept as a note; register the RTL cleanup in the suite's `afterEach`, not only at the end of each test.

## 2026-10-24 - storage getter throws before the method guard

What happened: a review found `window.localStorage` was evaluated at the Home effect and both AppearanceDialog call sites, so a blocked getter escaped before `readTheme`/`writeTheme` could catch the method error. The boot could crash instead of using Default.
Would-have-caught: treating the property access as part of the storage trust boundary, not only the `getItem`/`setItem` calls.
Action: kept as a note; browser storage access goes through `themeStorage`, which returns `null` on a throwing getter, and callers pass that result to the pure helpers.

## 2026-10-24 - a Map hid duplicate declarations from the token-set lock

What happened: the palette token-set test read CSS declarations into a Map, so a duplicate allowed token collapsed and the "exactly 17" contract was not enforced. Borders and inputs were skipped by the contrast loop and never asserted.
Would-have-caught: using the declaration list for count/duplicate contracts, and giving every intentionally skipped value its own assertion.
Action: kept as a note; count locks read declarations, not key sets, and skipped values get explicit locks.

## 2026-10-24 - dev server served a stale palette CSS chunk

What happened: after adding the 0.10.1 palette blocks, the restarted dev server served a stylesheet with only the three 0.10.0 blocks. The picker set data-palette and storage, but the page stayed default; the production build had all 13, so the source was correct.
Would-have-caught: comparing the served stylesheet with the source before treating a browser result as a code failure, and starting the dev server from a clean .next after a CSS-only change.
Action: kept as a note; when a CSS change is not visible in dev, clear .next and recheck the served stylesheet before changing code.

## 2026-10-24 - a capped list did not cap its dialog

What happened: the 0.10.1 picker capped the radio list at 60vh and scrolled it, but the dialog added its header, gap, and padding on top. At a 250px viewport the shipped dialog measured -6 to 256 and clipped.
Would-have-caught: measuring the whole dialog box, not only the list, at a short viewport; a viewport-relative cap belongs on the scroll container that owns the full content.
Action: kept as a note; cap the dialog itself at calc(100vh - 2rem), let it own the scroll, and keep the radio grid unconstrained inside it.

## 2026-10-24 - a native button test rendered without the app's global keymap

What happened: the fullscreen button test rendered `MenuBar` alone and passed Space activation, but in the real app `useEditorKeyboard` preventDefaulted Space on the focused button, so Space toggled playback instead. Manual headed proof caught it after the unit suite was green.
Would-have-caught: rendering the real global keyboard hook in the test that claims native Space activation, and exercising the integration in a headed browser.
Action: kept as a note; a native-control test that competes with an app-level shortcut must include the shortcut's real listener, and manual proof must press the actual key.

## 2026-10-25 - battery boot block replacement

What happened: replacing the boot function block in `e2e/battery.sh` dropped the shared `wait_boot` helper; the first battery run failed 38 downstream steps with `wait_boot: command not found`.
Would-have-caught: after replacing a block in a shell script, list the functions the block contained and grep every helper used by later steps before running the full battery.
Action: kept as a note; the battery is the proof for script structure, not syntax checks alone.

## 2026-10-26 - a storage disclosure that was not exhaustive

What happened: the Privacy page's "What the browser stores" list omitted `releases:lastSeen`, which `EditorShell` reads and writes, so the page's intro read as complete while one stored value was undocumented.
Would-have-caught: inventorying every localStorage key in source before writing a storage disclosure, then locking the disclosure with a render assertion.
Action: kept as a note; a page that says "what the browser stores" gets a key-by-key source sweep and a test for every listed marker.

## 2026-10-26 - a scoped docs lock passed when its line was deleted

What happened: `checkScoped` only validated lines that already contained `__tests__/`; deleting the required README tree line left no match and returned null. The structure line still passed, so the README lock was gone.
Would-have-caught: for every "must exist" claim, assert the expected line exists before validating its content; a loop over matches is vacuous at zero.
Action: kept as a note; presence locks are separate assertions, and the lock test removes the line to prove the failure path.

## 2026-10-26 - a queue-wide retry deadline starved newer events

What happened: `analytics.ts` stored one `queueStartedAt` and dropped the whole queue after five seconds, so an event queued at 4.9 seconds could be discarded 0.1 seconds later.
Would-have-caught: reviewing every bounded queue against the documented promise, and testing a late arrival before accepting the single-timestamp implementation.
Action: kept as a note; bounded retries store the deadline or enqueue time on each item, and the late-arrival test proves an older event expires without killing a newer one.

## 2026-10-27 - the panel-tree move hid media actions from the battery

What happened: moving the media panel into the upper row halved its height. At the battery's default 1280x577 viewport the lower media cards fell below the fold, so the visible-only accessibility refs in `f02_add` skipped the image, `f01b` could not scroll to its Remove button, and the prefix run failed even though the desktop grid was correct.
Would-have-caught: running the prefix battery immediately after the panel-tree change, then auditing every battery step that clicks a media-bin target by snapshot ref instead of assuming the change only affected the two time-format prefixes.
Action: kept as a note; a layout change that shortens a scrollable panel gets a battery audit for visible-only refs, and the affected steps scroll their targets into view.

## 2026-10-27 - a jsdom runtime test could not drive the panel layout observer

What happened: a review asked to replace the `handleUpperRowLayout` source lock with a jsdom runtime test that hides the preview and asserts sizes are not persisted. Rendering `EditorShell`, hiding the preview and pumping the mock frames produced zero `onLayout`/`setSize` calls because `react-resizable-panels` cannot measure layout in jsdom.
Would-have-caught: probing the observer with a mount-time spy before writing the test, then checking the repo's own flakiness rule that jsdom must not be asked to do real layout.
Action: kept as a note; panel-layout persistence gets a static wiring lock plus a browser proof, not a jsdom layout test.

## 2026-10-27 - a video asset on an audio-only clip still planned a filmstrip

What happened: `filmstripSamples` gated on `asset.kind === 'video'` but not `clip.audioOnly`, so the audio twin of an A/V pair drew picture cells. The jsdom audio-clip test caught it.
Would-have-caught: checking every media predicate against the pair's `audioOnly` flag, the way `hasLinkedAudioTwin` and `clipRendersAudio` already do.
Action: kept as a note; the planner rejects `audioOnly` in both the video sampler and the image plan, and the pure test names the case.

## 2026-10-27 - a failed strip stayed failed after relinking its asset

What happened: a seek failure was recorded in `settledKeys`, and relink only disposed cached entries, not that failure marker. The relinked clip reused the same key and never retried.
Would-have-caught: tracing every invalidation path through BOTH the entry map and the failure set, not just the entries.
Action: kept as a note; `settledKeys` is keyed by asset id, `dropAsset` clears that asset's failures, and a relink-retry test locks it.

## 2026-10-27 - a move re-requested the filmstrip through the plan object

What happened: the component's request effect depended on the memoized plan object, which is recreated when the clip object changes on a move. The cache reused the entry, but the effect cleared the ready flag and re-requested after the debounce.
Would-have-caught: depending on the cache key and asset URL, not on an object whose identity changes without the source window changing.
Action: kept as a note; the effect keys on `plan.key` and `asset.url`, and the move-reuse render test fails on the object dependency.

## 2026-10-30 - a post-seek guard assumed every target seeks the element

What happened: the recovery's "seek could not be applied" check compared the element position for every skip target. Audio-only clips are not positioned by `drawStill`, a reverse clip's target at `clip.duration` is outside its active window, and a sequence-end target is intentionally past the clip, so all three false-terminalized once the full suite ran.
Would-have-caught: running the whole playback suite after adding a post-commit guard, and checking the guard against the same active-window and element-kind rules `drawStill` uses.
Action: kept as a note; the guard only runs for a video element whose clip is active at the target with no slack.

## 2026-10-30 - UrlSource over a blob URL timed out the keyframe lookup

What happened: the keyframe helper used mediabunny's `UrlSource` for the element's blob URL. The 127 MB file issued whole-file and tail range requests and hit the 3 s timeout, so the manual proof always took the 6 s fallback even though the next keyframe was known.
Would-have-caught: testing the helper against the actual blob URL in the browser, not only a mocked `UrlSource`, and checking the fetch pattern before accepting the timeout.
Action: kept as a note; a blob URL is fetched once and read through `BlobSource`, which finds the keyframe in about a second; `UrlSource` remains for http(s) sources.

## 2026-10-30 - a keyframe timeout started after the async source setup

What happened: `nextVideoKeyframe` started its 3 s timer only after the blob fetch, the blob read, and `Input` construction. A slow fetch was unbounded, and an `Input` created after the race returned would have leaked.
Would-have-caught: placing the timeout before the first await in the bounded operation, and testing a fetch that resolves after the deadline.
Action: kept as a note; the timer covers the whole lookup, a late `Input` disposes itself, and the slow-fetch test locks both.

## 2026-10-31 - a user pause was overridden by the project-replacement drain

What happened: the recovery finally treated every cancellation with a changed project epoch as a replacement and drained deferred errors. A pause also bumped the recovery epoch, so a pause combined with a project replacement let the stale recovery start a new recovery despite the user's pause.
Would-have-caught: combining pause with project replacement and asserting the pause still suppresses the stale recovery's deferred work.
Action: kept as a note; the finally compares the recovery epoch to distinguish a user pause/seek/play from a project-only change, and only the latter drains.

## 2026-10-31 - a reused clip id hid the new project's error behind the old recovery

What happened: `recoveryInFlight` stored only a clip id. Reopening a project that reused the id made the paused refresh skip that clip, and `handleElementError` ignored its code 3 as a duplicate of the old recovery. The old recovery then exited on the epoch change without syncing the clip, so its error stayed unhandled until another refresh.
Would-have-caught: replacing a project during an in-flight recovery with a document that reuses the clip id, then asserting the new clip is synced and recovered without another action.
Action: kept as a note; recovery ownership now records the project epoch, the refresh guard only skips a current-project recovery, and a stale recovery defers a same-id error for the new project instead of ignoring it.

## 2026-10-31 - a stale recovery cleared the new project's deferred error

What happened: replacing the project while a recovery awaited its keyframe lookup left `recoveryInFlight` set. The new project's first media error was deferred behind it, then the stale recovery's `finally` saw the cancellation and cleared the queue instead of dispatching it, so the paused preview stayed silent until another seek or play.
Would-have-caught: replacing the project during an in-flight recovery and asserting the new project's first error is handled without another user action.
Action: kept as a note; the `finally` distinguishes a project-epoch change from a user cancellation and drains deferred errors for the new project, and the regression test holds the old lookup, replaces the project, and asserts the new clip recovers.

## 2026-10-30 - a resumed failed reload lost its attempt budget

What happened: a failed reload released the element and returned without resuming, so playback stopped silently. Resuming exposed a second issue: `clearPassedRecovery` deleted the record as soon as the playhead passed `failedTo`, which reset the three-attempt budget after a failed reload.
Would-have-caught: resuming on the failure path and tracing the record through the next `syncMedia`, including the no-skip case.
Action: kept as a note; a failed reload resumes when it was playing (not at the sequence end), and only a committed skip clears its record on playback pass.

## 2026-10-31 - a pool teardown load reported a phantom decode

What happened: `ClipMediaPool.release` called `load()` on an empty source before deleting the map entry and before detaching the element's error listener. A synchronous error from that load could reach `handleElementError` as a real code 4 while the element was still pooled.
Would-have-caught: firing an error from the teardown load in the pool test and asserting the pool callback never sees it.
Action: kept as a note; teardown detaches its error listener first, release deletes the map entry before best-effort teardown, and a throwing pause is contained.

## 2026-10-31 - a cancelled recovery still owned its clip

What happened: `recoveryInFlight` stored only the clip id. After a seek recreated the element, or after a user action bumped the recovery epoch, a same-clip error was still treated as a duplicate of the cancelled recovery. The deferred queue was then cleared or drained with the wrong ownership.
Would-have-caught: seeking during a pending recovery, erroring the fresh element, and asserting the new position recovers without another action.
Action: kept as a note; recovery ownership records the element, user-action epoch, and project epoch. A pause discards deferred work, while a seek or play drains it for the new position.

## 2026-10-31 - terminal state outlived its clip and partner

What happened: a terminal clip was still resolved for the compositor, its parked blend partner stayed pooled and could keep playing after an error, and deleting the clip left its recovery record, notice range, and deferred error behind.
Would-have-caught: checking the compositor resolver and every state map after a terminal error, a partner error, and a clip deletion.
Action: kept as a note; the resolver skips terminal elements, terminalization releases the partner, partner errors pause it, and `releaseMissingClips` drops state for clip ids no longer in the doc.

## 2026-10-31 - a verified keyframe inside the still seek dead zone terminalized

What happened: recovery accepted a verified keyframe less than one frame ahead, but the post-commit element check required the element to reach the target within 1e-3. `drawStill` deliberately skips a seek inside `stillSeekEps`, so the element stayed at the error position and the recovery terminalized instead of using the keyframe.
Would-have-caught: testing the keyframe-any-positive-advance rule end to end, including the element position check, not only the source-target arithmetic.
Action: superseded on 2026-10-31 by the forced commit seek. Recovery now seeks the element to the keyframe even inside the dead zone, and the post-commit check requires 1e-3 for both keyframe and fallback targets.

## 2026-10-31 - a stale skip notice outlived its clip

What happened: recovery held its lock while `startPlayback` awaited `prepare()`. An ordinary edit during that window changed neither the recovery epoch nor the project epoch, and refresh skips the recovering element, so a removed or retimed clip could still emit a skip notice for its old timeline range.
Would-have-caught: holding `prepare()` after the commit, deleting or retiming the clip, then resolving the gate. A single-clip timeline hides the removal because the empty timeline ends playback and bumps the epoch.
Action: kept as a note; after the resume, recovery re-runs the pool, active-clip, and terminal guard and compares the source at the committed target with the committed source target before emitting.

## 2026-10-31 - an unexpected recovery throw vanished

What happened: the outer recovery catch was empty by design, so an unexpected throw left playback paused with no notice or diagnostic.
Would-have-caught: injecting a rejected reload and asserting the failure is logged while the lock still releases.
Action: kept as a note; the catch logs `[playback] decode recovery failed` with the clip id and error.

## 2026-10-31 - a forced keyframe commit and a stale record

What happened: the dead-zone tolerance accepted a near-start keyframe when `load()` left the element at zero, so the recovery emitted a skip notice without moving the element. Separately, a retime during the resume bailed without deleting the committed record, so a later error could reuse the old failed range and attempt budget.
Would-have-caught: holding a keyframe 0.01 s from the start with the element at zero, and retiming during the resume then asserting the record is gone.
Action: kept as a note; the commit uses a forced seek and a 1e-3 post-commit check, and a failed source comparison deletes the stale record.

## 2026-11-02 - paused resume re-seeked a parked element

What happened: `PlaybackCore.syncMedia` always called `seekElement` for a paused element. After the 0.18.0 WebCodecs paused path stopped seeking the `<video>` element, resume from 24.1 s with the element at 23.99 s forced a 0.7 s seek and a black canvas while the audio clock advanced; initial play at 0 forced a 0.0001 s seek that took 2.7 s on the 127 MB file.
Would-have-caught: pausing and resuming the real 127 MB file in Chrome and sampling canvas luminance and element `currentTime`, not only the unit tests.
Action: kept as a note; `syncMedia` now guards the paused seek with `START_SEEK_THRESHOLD`, and `primePlayback` warms the active elements (bounded by `PRIME_TIMEOUT_MS`) before the clock starts.

## 2026-11-02 - warmup trusted an in-flight seek and the worker key retry had no bound

What happened: `primePlayback` skipped a new seek when one was already in flight and never re-compared the landed position, so a stale seek could start the clock at the wrong frame. Separately, `scrub-worker`'s keyframe retry ran outside the decode timeout, so a stalled `getKeyPacket`/`getFirstKeyPacket` left `drain` on one clip and a replacement URL never ran.
Would-have-caught: holding a stale in-flight seek and asserting Play corrects it before `playingState`; stalling the key lookup and queuing a replacement URL for the same clip.
Action: kept as a note; `primeElement` waits, compares, and corrects before the clock, and `drain` bounds the complete attempt with a late-frame close.

## 2026-11-02 - a stalled thumbnail decode held the filmstrip lane

What happened: `ThumbnailCache.ensure` awaited `decodeFrame` without a timeout. `generateVideo` awaited `ensure`, `runJob` kept the only active lane, and `drainQueue` refused to start another job while active. A stalled track lookup or timestamp iterator blocked every later strip. `reset()` also left `assetEpochs` and `latestRun` populated.
Would-have-caught: stalling the injected decode and queueing a second filmstrip job; inspecting the two maps after reset.
Action: kept as a note; each decode run is bounded by `THUMBNAIL_DECODE_TIMEOUT_MS` with late frames closed, and reset clears both maps.

## 2026-11-02 - paused WebCodecs scrub dropped the blend pair

What happened: `resolveClip` returned the cached WebCodecs canvas or bitmap with no `blend`, and `drawStill` took the single-frame shortcut even for a sub-frame-rate clip. The compositor draws canvas and bitmap sources directly, so paused scrubbing of a slow clip lost the pair the element path and exporter use.
Would-have-caught: a 0.5x clip with a scrub sink, asserting the scrub request is not made and the primary and partner elements are drawn.
Action: kept as a note; sub-frame-rate clips bypass the scrub shortcut and use the parked element pair.

## 2026-11-02 - a thumbnail lookup outlived its run, and a blend clip blocked the preflight

What happened: `decodeThumbnailFrame` created an `Input` and awaited the track lookup before registering it, so a timeout or reset left that lookup running and a late result installed a dead Input. Separately, the paused render preflight still required a WebCodecs frame for every sink-backed clip, but a sub-frame-rate clip never requests one because it renders through the element pair, so the whole composite could return early.
Would-have-caught: resolving a stalled lookup after the timeout/reset and inspecting the shared map; pausing a 0.5x clip with an empty scrub cache and asserting the element pair still draws.
Action: each decode run now owns its Input across the lookup and disposes it on timeout, reset, or drop; the preflight skips clips with a blend partner, and a blend clip is only recorded as a scrub fallback when its sink is unavailable.

## 2026-11-02 - stale thumbnail cancellation rejected like a decode failure

What happened: a drop or reset cancelled a thumbnail decode and `ensure` rejected with the cancellation error. The only caller treats rejection as a decode failure and falls through to per-frame element seeks, so a run nobody wanted still looked like a fault.
Would-have-caught: cancelling a pending default-decoder lookup with a drop and a reset, then asserting the promise resolves while the Input is disposed and never registered.
Action: cancellation now throws a distinct error, and `ensure` resolves it only when the run is stale. Timeouts and genuine decode failures still reject, and the filmstrip caller stops before its prefetch decode when the job was cancelled.

## 2026-11-04 - audio recovery contract change collided with old fallback locks

What happened: the in-place audio recovery made `an audio-only element uses the source-time fallback` and the deferred-error audio fixture assert the removed six-second skip, so the focused suite went red until both were rewritten around the new contract.
Would-have-caught: trigger 6 read as "a behavior change makes every test that asserts the old behavior an affected test," and trigger 5's rule that a rewritten lock still covers the invariant, not only the new path.
Action: kept as a note; the audio tests now assert no timeline move and a muted fallback, and the deferred-error test still proves one reload and no replay.

## 2026-11-04 - audio-only notice shared the picture-damage slot

What happened: the 0.19.1 toast effect read an audio-only notice from `mediaError`, showed the toast, then called `clearMediaError()`. A terminal video notice written between the render and the passive effect would be erased, leaving a paused preview with no overlay. The review found it after the full gate was green.
Would-have-caught: trigger 2 traced the notice from `PlaybackCore` to the store but stopped at the UI effect; the ownership rule is that a transient toast must not share a slot with a persistent overlay notice.
Action: kept as a note; `preview.ts` now toasts audio-only notices in its `onMediaError` wiring and never calls `setMediaError` for them, and the UI test proves a picture-damage notice survives.

## 2026-11-05 - end-of-playback skip clear and audio error code routing

What happened: `clearPassedRecovery` only cleared after the playhead passed `failedTo` by one second plus a frame, but `tick` stops at the sequence end, so a committed skip inside that window never cleared. Separately, `handleElementError` routed every active `<audio>` error into decode recovery before reading `MediaError.code`, and the toast always said "Audio could not be decoded", so a code 4 source was retried and mislabeled. Both findings survived a green full gate.
Would-have-caught: asserting the last `onMediaError(null)` after a skip near the end, and setting code 2 or 4 on an audio element and checking both the retry decision and the toast title.
Action: kept as a note; the final sync clears committed skips with `atEnd`, audio routes code 1 and 4 to immediate mute, and `preview.ts` maps the code to a cause-specific title.

## 2026-11-05 - audio recovery exception escaped the single-flight contract

What happened: `handleElementError` intentionally routes audio before the video `recoveryInFlight` gate, but the architecture and flow docs described recovery as single-flight without the exception, and no test held a video recovery open while an audio error arrived.
Would-have-caught: trigger 2 traced the branch but stopped at the comment; when a code path deliberately bypasses a shared gate, the documented contract and the test matrix both need an exception line.
Action: kept as a note; the docs now name the audio exception and a lock holds a video recovery open while audio recovers in place.

## 2026-11-07 - `bun update` added transitive tools as runtime dependencies

What happened: `bun update vite source-map-js picomatch browserslist @humanfs/node ajv minimatch` put those packages in `package.json` `dependencies` because Bun 1.3 treats an unknown transitive name as a direct add. The plan forbids runtime dependency changes.
Would-have-caught: trigger 1's baseline plus `git diff -- package.json` immediately after every package-manager command, before any audit or gate work.
Action: removed the added entries, kept dev-only overrides, and verified the 24 direct runtime versions are unchanged against `HEAD:bun.lock`.

## 2026-11-07 - stale artifact server made a battery run invalid

What happened: a manual-pass server from an earlier build was still holding port 3001. The new `PORT=3001 bun run start` failed with EADDRINUSE, but the probe still saw HTTP 200 from the old server. The artifact battery then ran against the old 0.19.3 build and failed nine steps because the 0.19.4 release notes marker no longer matched.
Would-have-caught: trigger 1's server check read as a hard precondition: a non-000 probe before starting means stop and identify the owning process, not proceed. Also verify the release version in the served chunk before the battery.
Action: stopped the stale process group, confirmed 3001 was free, started the fresh 0.19.4 build, and reran the battery to 70/70. The invalid result was not reported.

## 2026-11-07 - Bun 1.3.14 has no nested or version-scoped overrides

What happened: the plan called for parent-scoped overrides for `minimatch`, `brace-expansion`, and `picomatch`. Bun 1.3.14 warns that nested overrides are unsupported and ignores `pkg@^range` keys. Top-level pins would force a cross-major version into `typescript-estree` or Vite.
Would-have-caught: check the installed package-manager version and its override feature set before writing a plan that depends on nested overrides.
Action: kept the safe top-level fixes, documented the remaining three dev-only package families, and deferred the parent-scoped pins to a Bun 1.4 tooling change.

## 2026-11-08 - release commit composition

What happened: the 0.19.4 release bundled CSP enforcement, a dev-tooling
refresh, and four hook fixes in one commit. A reviewer flagged the release as
hard to bisect, though each change was individually correct and the fixes were
forced by the tooling gate.
Would-have-caught: one ticket, one commit, one gate (scope discipline).
Action: kept as a note.

## 2026-11-09 - moving shared logic leaves static-source locks behind

What happened: Wave 2a moved the shaping chain into `audio-chain.ts`, but three
separate static-source locks still asserted the old inline calls in
`core.ts`/`mp4.ts` (`denoise.test.ts`, `effect-controls-ui.test.ts`), and Wave 2b
left `proxy.test.ts` asserting the old per-component revoke/replace order. Each
was caught only by a full `bun run check`, one red rung at a time.
Would-have-caught: trigger 4's caller sweep must include tests that assert on the
moved source text, not only runtime importers. Grep the old call shape across
`src/**/__tests__` before declaring the refactor done.
Action: kept as a note; the gates now assert the shared builder/install path, and
Wave 2b's proxy lock reads the one install implementation instead of each caller.

## 2026-11-10 - sanitizing a clamp changed the shape a static lock asserted

What happened: wrapping the audio EQ clamp in `clampAudioValue` to neutralize NaN
made `effect-controls-ui.test.ts` fail its literal `clamp(clip.eq.<band>, ...)`
source assertion during `bun run check`.
Would-have-caught: the 2026-11-09 lesson applies to any source-shape change, not
only moved modules. Grep the old call shape across `src/**/__tests__` before
running the gate.
Action: kept as a note; the lock now asserts
`clampAudioValue(clip.eq.<band>, EQ_DB_MIN, EQ_DB_MAX)` for all three bands, and
the runtime NaN/infinity cases live in `audio-chain.test.ts`.

## 2026-11-11 - grep -c on a directory still prints 0

What happened: the new `BATTERY_SH` guard test used a directory to exercise the
non-numeric `EXPECTED` case, but GNU `grep -c` on a directory prints `0` and
exits 2, so the script reached the empty-battery branch and the test failed.
Would-have-caught: check the tool's actual output on a hostile input before
asserting which guard catches it; a grep error can still carry a numeric count.
Action: kept as a note; the guard now also requires a regular file (`-f`), and
the numeric `case` stays as the last-resort check for empty output.

## 2026-11-11 - a restricted PATH test still needs the interpreter

What happened: the setsid-absence test set `PATH` to a temp bin with `dirname`
and `basename`, but `spawnSync('bash', ...)` resolved `bash` through that
restricted PATH too, so the child never started and the test saw `status: null`
instead of the script's exit 9.
Would-have-caught: when a test removes a command via PATH, include every
executable the test and the pre-check path need, starting with the shell.
Action: kept as a note; the fake bin carries `bash`, `dirname`, and `basename`,
and `setsid` stays absent.

## 2026-11-11 - battery sharding plan, seed preconditions

What happened: the sharding plan's seeds were incomplete in two shards. Shard B
stopped at the basic document, but `f05_reverse_frame` (e2e/battery.sh:2250)
needs the `0.00 to 1.50` part that `f02_trim` (e2e/battery.sh:1281, step 22 in
shard A) creates. Shard C then lacked the split and trim that `f07_prep`
(e2e/battery.sh:3257) needs before the crossfade shifts the `from 1` label. The
plan's own check passed 24/24 because it verified the claims the plan stated,
not the preconditions the plan omitted.
Would-have-caught: a plan audit must verify the inventory behind each design
decision (every owned step's selectors and preconditions), not only the claims
the plan states. Absence is not visible to claim-checking.
Action: kept as a note; the plan now traces preconditions per shard, B's seed is
the trimmed recipe, C's is the document recipe, and Appendix C records the
corrected costs.

## 2026-11-11 - battery sharding implementation, seed zoom state

What happened: the shard seeds stopped after `zoom_out`, but the sequential path
reloads at `f11_whatsnew_once`, which resets the timeline to the 80 px/s
default. Shard B therefore ran at 41 px/s, and `f05_reverse_frame`'s fixed 40px
tail drag cut 1.50 to 0.52 instead of 1.00; both f05 steps failed on the first
four-shard run.
Would-have-caught: enumerate view state as well as document state when
rebuilding a mid-sequence entry point. Selectors cover the document; a
fixed-pixel gesture also depends on the zoom, which a reload resets.
Action: kept as a note; `seed_basic` now clicks Zoom in twice and asserts the
6s video is 480px wide (80 px/s) before any shard steps run.

## 2026-11-11 - battery sharding implementation, session close listing lag

What happened: the first four-shard dev run showed the last shard's
`agent-browser` session in `session list` immediately after the runner exited.
A retry-on-nonzero cleanup did not change it: the first `close` had returned 0.
A probe showed the stale entry clears by itself within a second.
Would-have-caught: confirm the browser process is alive before treating a
`session list` entry as a leak; the CLI's listing lags its close.
Action: no code change; the browser is closed and the listing catches up.

## 2026-11-13 - 0.22.0 manual proof, a lock that survived its mutation

What happened: the first close-gaps planner test used a crossfade pair whose
next clip ENDED after the outgoing one, so the naive `previous.end` walk and
the occupied-end walk agreed and the test passed with the rule removed.
Would-have-caught: run the mutation on every new lock, not just the first one
and not only the ones you expect to bite. A lock that still passes under the
mutation is decoration (rule 5).
Action: promoted into this run's practice; the test now covers a transition
partner shorter than the outgoing clip, and the mutation fails it.

## 2026-11-13 - 0.22.0 manual proof, agent-browser uploaded a 0-byte file

What happened: `agent-browser --session X upload <selector> e2e/fixtures/sample-video.mp4`
reported `Done` and fired the input's change event, but the File had size 0, so
the import silently produced no media and two manual-proof runs failed at
"media item never appeared". The same command with an absolute path imported
correctly.
Would-have-caught: an untrusted tool result is a claim, not proof (rule 7).
Read the value the page actually received (`input.files[0].size`) before
concluding the UI rejected the input, and use absolute paths for file transfers
(AGENTS.md already says files cross machines as bytes).
Action: kept as a note; the manual proof scripts pass absolute fixture paths.

## 2026-11-13 - 0.22.0 review, a scripted table row split the table

What happened: the roadmap row was inserted with a trailing newline in the
scripted row string, so a blank line landed between the 0.22.0 and 0.21.0 rows
and the rows below it stopped being part of the table. `bun run check` stayed
green because Prettier treats two adjacent tables as valid markdown.
Would-have-caught: after any scripted markdown insert, read the edited region
back (or `git diff -U3` that file) instead of trusting `format:check`. Prettier
cannot see a semantic table break.
Action: kept as a note; the row was re-joined and the region re-read.

## 2026-11-13 - 0.24.0 battery, a new inspector field broke a positional e2e helper

What happened: adding the Transform rotation field gave a selected visual clip
three spinbuttons in the Inspector, but `fill_timing` in `e2e/battery.sh`
required exactly two and returned "no clip selected". Two battery shards failed
during seeding, the run reported 44/70 and `INCOMPLETE`, and only the e2e log
named the count.
Would-have-caught: after adding any control to a panel, grep the battery and UI
tests for count or index assumptions on that panel (`grep -n spinbutton
e2e/battery.sh`), and rerun the battery before calling the release green.
Unit tests and `bun run check` cannot see shell helpers.
Action: promoted to the release gate note; `fill_timing` now needs at least two
spinbuttons and reads the first two by DOM order, with a comment naming the
Transform field that follows Timing.

## 2026-11-13 - 0.25.0 battery, new graphics steps polluted a shared shard state

What happened: the new shape and sticker steps inserted clips at the playhead on
the same video lane the shard-2 seed trims. Later chroma, matte, blur, and
reverse pixel steps sampled the new top clip, so six steps failed on both legs
even though the new features worked.
Would-have-caught: a battery step that mutates the timeline is a seed change for
every later step in that shard. Either place it in a shard with no
pixel-sensitive successors, or undo its insertion before the step returns, and
let a downstream behavioral step prove the cleanup.
Action: both steps now press Ctrl+Z after asserting and the later pixel steps
are the cleanup proof; the pair is 74/74 on both legs.

## 2026-11-13 - 0.25.0 manual proof, FontFace was registered under the fallback stack

What happened: `ProjectFont.family` is the full `videoh-font-id, Arial,
sans-serif` stack, and `new FontFace(font.family, ...)` registered the face
under that whole string. Canvas resolves the first family in the stack, so the
uploaded font never answered it; the manual proof caught it only by measuring
canvas text width against Arial.
Would-have-caught: when a value has two consumers with different grammars, test
each one at its own boundary. The face constructor needs the bare family token,
while the style string needs the fallback stack.
Action: added `fontFaceFamily(id)` and a regression assertion that the
constructed and registered face carries the bare token.

## 2026-11-13 - 0.25.0 coverage, a subprocess guard test needed a real timeout

What happened: `battery-runner.test.ts` "rejects colliding or conflicting pair
inputs" spawns the pair runner once per guard case. It passed in the normal
suite but timed out at the default 5 s twice under v8 coverage.
Would-have-caught: subprocess tests scale with instrumentation and case count;
give them an explicit timeout instead of relying on the default.
Action: kept as a note; the test now has a 30 s timeout and coverage is green.

## 2026-11-14 - review fixes, a -t filter ran the wrong test and sed no-ops hid it

What happened: `vitest -t "hostile payload"` matched the captions test, not
the new shape test, so the "fails unfixed" proof passed vacuously twice. A
probe `sed` with the wrong indentation then no-op'd silently, and its "still
passes" read as confirmation. The exact-name run (`-t "sanitizes a hostile
shape payload on add"`) failed unfixed as required.
Would-have-caught: use the exact test name with -t, and assert every scripted
file edit (a missing oldString must fail the script, never slide through).
`sed -i` always exits 0 whether it replaced anything or not.
Action: kept as a note; the shape proof now uses the exact name and the
python edits assert.

## 2026-11-14 - pair battery, dev-leg s02 boot failure was a flake

What happened: `bun run battery:pair` on the font-race fix tree came back
dev 73/74 (FAIL s02 boot) with artifact 74/74 on the same tree. The dev server
log showed clean 200s and no errors; the failing step runs on a fresh profile
with zero fonts, which the changed code cannot reach.
Would-have-caught: a boot-step failure with a healthy server log and a green
artifact leg on the identical tree points at dev-server boot timing, not the
change. Rerunning the single dev leg is the correct next step, not a code hunt.
Action: reran `bun run battery` alone: 74/74, BATTERY_EXIT=0. No code change.

## 2026-11-14 - red-run toggle scripts, an empty replacement prepends

What happened: the throwaway scripts that reverted a fix to prove its test red
used `str.replace(fixed, '')` and later restored by `str.replace('', fixed)`.
Python inserts an empty needle at position 0, so the restore prepended the
guard to the top of commands.ts and serialization.ts (and later the sticker
keydown handler), turning the file into a parse error and the "still passes"
run into a load failure.
Would-have-caught: a toggle helper whose reverted form is empty must restore
against a sentinel comment, never against '', and a restore step must assert
the sentinel is absent/present before writing.
Action: rewrote the helpers to insert a `removed for the red run` sentinel and
asserted every swap; the affected files were repaired by hand and the suites
went green again.

## 2026-11-14 - schema bump leaves stale version assertions and counts

What happened: raising `SERIALIZATION_VERSION` to 8 failed nine existing tests
that hardcode `toBe(7)` or `SERIALIZATION_VERSION = 7`, then docs-drift failed
on the serialization inventory row and the repo-wide totals.
Would-have-caught: grep the test tree for the old schema literals in the same
pass as the version edit, and treat every inventory row and headline total as
part of the bump rather than a follow-up.
Action: kept as a note; rule 6 already makes count locks part of the change.

## 2026-11-15 - review verdict from a sampled large file

What happened: the first MyRabbit pass on the 0.28.0 tree sampled
`persistence.ts` and `project-io.ts` and returned `safe to merge`; a full read
then found `queuePendingInstallRetry` serializing the live boot doc and
overwriting the autosave slot in `persistence.ts`.
Would-have-caught: trigger 2 (read before you climb) applied to review
coverage: a verdict on a changed file over ~500 lines needs every changed
function opened, or the report must name the uncovered region and withhold the
verdict.
Action: kept as a note; a `safe` verdict names its coverage, and a sampled file
never yields `safe`.

## 2026-11-15 - a fix scoped to one retry path left its siblings unscoped

What happened: the fix for the pending-install retry overwriting another
session's slot guarded `queuePendingInstallRetry`, but the direct bundle slot
write in `openBundleFile` and `queueAutosaveRetry` still wrote a captured
snapshot after a project switch; a later review reproduced both.
Would-have-caught: trigger 4 (grep every caller and sweep the siblings): the
same "captured JSON written after the project changed" pattern lived in three
paths, and only the one named by the first finding was fixed.
Action: kept as a note; when a finding is about a captured payload, fix the
whole family (direct write, every retry queue) and lock each with its own test.

## 2026-11-15 - the captured-state family spans five callbacks

What happened: after scoping bundle retries, a later review round found the
same "decide from state read before an await" family in the direct bundle
write, the retry queue, the same-session claim probe, the coordination restart
branch, and the autosave completion callback; each was verified and fixed with
its own failing test.
Would-have-caught: trigger 4's sibling sweep applied to captured state: grep
every completion callback, restart branch, and queue timer that acts on a
snapshot taken before an await.
Action: kept as a note; a fix about captured state sweeps every consumer of
that state, not only the function named by the finding.

## 2026-11-15 - a content guard compared serialized text with a fresh timestamp

What happened: the stale-retry guard compared `JSON.stringify(serializeDoc(doc))` with the captured JSON, but `serializeDoc` stamps a new `savedAt` on every call, so every targeted retry was dropped and a pending install could never finish after its first failed attempt. The same text comparison also made the import report `pending` after a successful write.
Would-have-caught: trigger 5 applied to time-dependent values: a comparison of serialized output must exclude generated fields (or compare doc identity), and the lock must exercise the second attempt, not only the first.
Action: kept as a note; freshness checks compare content without generated timestamps, and retries are tested across a failed attempt.

## 2026-11-16 - a keep-state claims lock seeded the state it was meant to observe

What happened: the first "keeps the clean-block reason" tests set `mediaCleanBlockReason` directly with `useEditorStore.setState`, so they passed against the pre-change store: zustand merged the unknown key and the no-op save left it alone. The red run initially showed only the clear-state tests failing, which exposed the false locks.
Would-have-caught: trigger 5 applied to keep-state assertions: drive the state through the real flow (the degraded open) and assert the test did not seed it, then assert the action preserves what the flow set.
Action: kept as a note; keep-state locks establish the state through the production path, never through a direct store write.

## 2026-11-16 - a transient gesture skip hid slider paint

What happened: the H1 slider gesture opened a pointerless transient, but the
paused-preview effect skipped every transient, so the f06 and e01 pixel checks
sampled a stale monitor and the pair battery failed eight steps on both legs.
The unit suites were green because they assert the doc, not the painted frame.
Would-have-caught: trigger 6 applied to a preview-path change: a gesture
lifecycle edit needs the battery pixel proof, and an `isTransientActive` skip
must distinguish pointer-owned drags from pointerless preview gestures.
Action: kept as a note; gesture or preview changes run the battery before the
release verdict, not only the Vitest gate.

## 2026-11-16 - a controlled slider committed before it reported the change

What happened: NamedSlider assumed `onValueChange` ran before `onValueCommit`. In
Radix 1.3.6 a controlled slider runs the commit callback inside `updateValues`
and calls `onChange` afterwards, so a keyboard arrow committed the value and
then opened a pointerless transient that paused autosave. The same slider also
never received `onValueCommit` when a drag returned to its starting value.
Would-have-caught: trigger 4 applied to library behavior: read the installed
callback implementation before ordering side effects around it, and test the
keyboard, unchanged-drag, and unmount paths, not only pointer moves.
Action: kept as a note; verify third-party callback order in `node_modules` and
lock every input modality with its own test.

## 2026-11-16 - nested media reservations deadlocked a waiting clean

What happened: `beginMediaActivityWhenIdle` waited for any clean flag even when
the caller already held a reservation. The bundle import holds one across font
staging, so Clear All waited for that reservation while staging waited for the
clear. The race is invisible without a concurrent clear.
Would-have-caught: trigger 4's sibling sweep applied to admission gates: list
every holder of an outer reservation and every nested admission it can reach,
then pair it with the cleanup wait.
Action: kept as a note; an admission that waits for active work must let a
nested admission from the active holder through, and a nested-reservation test
locks it.

## 2026-11-16 - a window blur kept the slider's pointer flag alive

What happened: EditorShell commits a dangling pointer gesture on window blur,
but NamedSlider's local `pointerDown` stayed true because no pointerup or
pointercancel arrived. The next keyboard step was treated as a live drag, so
its preview was never finalized and autosave stayed paused.
Would-have-caught: trigger 4's sibling sweep applied to local interaction
state: list every way the browser can end a drag (pointerup, pointercancel,
capture loss, window blur) and reset the owning ref on each.
Action: kept as a note; a component's local gesture flag has to follow every
loss-of-interaction path, not only the pointer events it handles.

## 2026-11-17 - a slider release still rolled back another gesture

What happened: NamedSlider skipped ending a foreign gesture in its own cleanup,
but its release still called the panel's `onValueCommit`, and `apply` rolls the
LIVE gesture back first. A stale release therefore discarded whatever control
owned the slot now, which the release notes said could not happen.
Would-have-caught: trigger 4 applied to a release claim: list every store call
the component makes on release, not only the ones its own token guards, and
check which of them mutate the live gesture.
Action: kept as a note; when a doc says a control cannot end another control's
edit, audit the commit path as well as the cancel path.

## 2026-11-17 - an activity counter is not a nested-reservation token

What happened: the nested-admission fix let any caller through while
`activeWrites > 0`. That admitted unrelated new imports too, so a stream of new
work could keep Clear All waiting. The counter proved activity existed, not that
the caller belonged to it.
Would-have-caught: trigger 4's identity question: for every bypass, ask "which
specific holder is this caller nested in?", and if the code cannot answer,
replace the global predicate with an explicit token.
Action: kept as a note; pass a reservation token to nested admissions and make
top-level work wait once a clean is requested.

## 2026-11-17 - sanitization ran after a helper read the hostile field

What happened: `setClipKeyframes` passed the raw payload to the reorder helper
before `sanitizeKeyframes` dropped malformed entries, so a null entry threw a
raw TypeError. A separate validator accepted class instances and inherited
fields because "typeof object" is not "plain object".
Would-have-caught: trigger 4 applied to validation order and shape: trace the
first field read on a payload, not the first filter, and test the object shape
the plan names (plain record) rather than only primitive/null rejection.
Action: kept as a note; guard entries before any helper reads them, and make
record validators check the prototype, not only the type.

## 2026-11-17 - JSON.stringify collapsed distinct invalid project ids

What happened: the recovered-id fallback hashed `JSON.stringify(value)`, which
writes null, NaN, and both infinities as `null` and writes -0 as `0`. Two
different malformed projects could therefore share one OPFS directory, claims
record, lock, and install record.
Would-have-caught: trigger 4 applied to a hash input: list the values that must
stay distinct (the plan said two distinct invalid ids) and test the lossy
corners of the serializer (null/NaN/Infinity, -0, nested arrays and objects),
not only the ordinary string and array cases.
Action: kept as a note; a deterministic fallback that keys storage must be
type-preserving, and its injectivity needs hostile-input tests.

## 2026-11-17 - the count lock counted declarations, not runtime cases

What happened: docs-drift counted one `it` declaration for a `for ... of` table,
but the loop expands to 19 runtime tests. The inventory and headline were short
by 18, even though the lock passed.
Would-have-caught: trigger 4 applied to a measuring tool: compare the tool's
count with the runner's count on at least one generated case, and treat a loop
that emits tests as an expansion the counter must model.
Action: kept as a note; the drift check now expands for-of tables, and an
unregistered imported table fails loudly instead of undercounting.

## 2026-11-17 - a clearing list read as exhaustive

What happened: the privacy page said clearing site data "removes the autosave,
stored media and fonts, ..." with no qualifier. The plan asked for wording that
does not claim the list is the whole set, and a new storage item could be added
without updating the sentence.
Would-have-caught: trigger 4 applied to user-facing copy: when a requirement
says "do not imply this is exhaustive", lock the qualifier with a render
assertion, not just the presence of the listed terms.
Action: kept as a note; the paragraph now says "the browser-stored data listed
above, including ...", and the public-pages render test asserts the qualifier.

## 2026-11-17 - a preview frame still wrote into another control's gesture

What happened: NamedSlider refused to commit or cancel a gesture it did not
own, but it still called the panel's `onValueChange` first. A second slider
could therefore write its frame into the first slider's live gesture, and the
first slider's commit would roll the shared base back and drop one edit.
Would-have-caught: trigger 4 applied to an ownership rule: list every store
write the component makes (preview frame, commit, cancel, unmount), not only
the teardown paths, and gate each one on the same token check.
Action: kept as a note; a foreign preview frame is now dropped, and the slider
opens its own gesture after the owner releases.

## 2026-11-17 - the loop counter assumed one declaration per iteration

What happened: the docs-drift loop expansion added `rows - 1`, which is only
correct when the loop body declares one test. A loop with two `it` calls would
be counted as `plain + rows - 1` instead of `plain + 2 * (rows - 1)`. The row
counter also ignored scalar and object rows, so a scalar table counted zero.
Would-have-caught: trigger 4 applied to a count model: test the forms the plan
accepts (tuple, scalar, object) and more than one declaration per iteration,
not only the current file's shape.
Action: kept as a note; the drift scan now counts top-level array elements with
string/comment/nesting awareness and multiplies by the declarations in the
loop body.

## 2026-11-17 - the unreadable-id fallback used generic coercion

What happened: when the recovered-id encoder could not read a value, the
fallback called `String(value)`. Two distinct unreadable objects both became
`raw:object:[object Object]`, and a hostile accessor could make `String` throw
inside the fallback.
Would-have-caught: trigger 4 applied to a fallback: ask what the fallback
proves about distinctness and whether it can throw, instead of only checking
that the happy path does not.
Action: kept as a note; unreadable objects get a per-value WeakMap identity,
and `String` is only used for primitives that cannot throw.

## 2026-11-17 - a comma inside a regex split a table row

What happened: the drift table scanner treated every depth-zero comma as a row
separator. A row like `/x,y/` split into two elements because the scanner did
not recognize a regular-expression literal before the comma.
Would-have-caught: trigger 4 applied to a lexer boundary: list the literal
forms a source scanner must consume (strings, comments, regexes, nested
brackets) and test a comma inside each one, not only the current tables.
Action: kept as a note; the scanner now consumes regex literals with escape
and character-class handling, and a `/,/` plus `/x,y/` regression locks it.

## 2026-11-17 - plan claimed a preservation test passed on old code

What happened: PLAN.md said the stale-slider rewrite would pass on current code
because `finishPreview` returns early. The rewrite failed on the unfixed code:
pointerup also runs `onValueCommit`, which called the panel's `apply` when no
gesture was live and recorded a second history entry.
Would-have-caught: trigger 8 (findings are untrusted) applied to a plan claim:
trace every handler the same event runs before accepting "this passes on old
code".
Action: kept as a note; `NamedSlider` now drops a release whose own preview
token was retired, and the rewritten test proves no second entry.

## 2026-11-17 - beginTransient test audit missed a UI-driven second begin

What happened: the new store refusal invalidated `effect-controls-ui.render.test.tsx`'s
"a second pointer re-grabbing the same dot takes the drag over" test, which the
plan's `beginTransient` audit did not list because it reaches the API through a
pointer event rather than a direct call.
Would-have-caught: trigger 4 (sweep callers) applied to UI callers: a direct-call
grep is not enough when a behavior change reaches the API through a component
handler.
Action: kept as a note; the test now proves the second pointer cannot take over
and the original pointer still commits.

## 2026-11-17 - headed fixture upload failed on the manual proof

What happened: a headed `agent-browser` session could not read an uploaded media
or project fixture ("The requested file could not be read"), while the battery's
headless uploads passed minutes earlier. The manual proof used added text clips
and the automated suite instead of the fixture path.
Would-have-caught: probing a headed upload before planning a file-dependent
manual proof, and treating the battery as the file-path proof when the headed
harness cannot read the fixture.
Action: kept as a note; the manual proof covers the slider history and release
notes, and the battery covers the file import path.

## 2026-11-18 - release sweep stopped at the paths a review named

What happened: the audit named the keyframe dot, the marker releases, and the
envelope releases. A sweep of every production `commitTransient` /
`cancelTransient` caller also found `ClipView.endGesture` and the marker and
envelope pointerdown and unmount cleanup cancels, all of which could end a
replacement gesture.
Would-have-caught: rule 4 applied to the whole store-ending surface: inventory
every commit and cancel caller, including cleanup effects and pointerdown
abandon paths, not only the release handlers in the report.
Action: kept as a note; all release and cleanup paths now compare the captured
token, and nine red-first tests cover them.

## 2026-11-18 - a static import lock failed only in the full gate

What happened: adding `ownsTransient` to `ClipView`'s store import passed the
targeted gesture tests but failed `compositing-ui.test.ts`, whose regex pinned
the exact import list. The full check caught it.
Would-have-caught: after changing an import line, grep the test tree for the
exact import string or run the static wiring suites before the full gate.
Action: kept as a note; the lock now allows Prettier's multiline import and
also asserts the `endGesture` token guard.

## 2026-11-18 - testing inventory prose would reflow the whole table

What happened: `docs/testing.md`'s per-file rows are padded to one fixed width;
appending coverage prose pushed a row past 4178 characters and would have made
Prettier re-pad every row.
Would-have-caught: check the table's current line width before adding prose to
a generated-width markdown table; put behavior detail in architecture and flows
and keep the inventory to count updates.
Action: kept as a note; counts moved and the stale-release behavior is
documented in `docs/flows.md` and `docs/architecture.md`.

## 2026-11-18 - a retry can own a transient with no target

What happened: `AutomationEnvelope`'s pending-press retry began its transient
before looking up the grabbed keyframe. A foreign edit could remove that
keyframe while the retry waited, leaving an owned empty transient and the
pending-press marker until pointerup.
Would-have-caught: rule 4 applied to a retry path: after acquiring ownership,
re-validate the captured identity before acting; if it is gone, cancel the
empty transient and detach.
Action: kept as a note; `abortPendingRetry` cancels the empty transient, clears
the pending press, and a red-first test covers the missing-keyframe retry.

## 2026-11-19 - a reused predicate widened a trust-boundary change

What happened: the 0.28.5 hydration fix reused `clipFitsTrack` for the new
post-assembly lane pass as the plan named it. The predicate also returns false
for a clip whose media no longer resolves and for an empty text clip, so the
pass dropped 46 existing fixtures' media-less clips and changed hydration's
long-standing "clear the dangling id, keep the clip" contract. The full suite
caught it; the pass was narrowed to the material/lane kind mismatch it was
meant to enforce.
Would-have-caught: rule 3's reuse rung read as a semantic check, not a name
check: before reusing a predicate at a new boundary, read every condition it
enforces and list the callers whose contract it defines. A predicate that is
wider than the new boundary's need is a behavior change, not a reuse.
Action: kept as a note; trust-boundary fixes reuse only the part of a predicate
they mean to enforce, and the narrowed rule names both exceptions in a comment.

## 2026-11-19 - a full-monitor overlay swallowed the gesture underneath

What happened: the 0.28.5 text-drag fix was verified by jsdom tests that
dispatch pointer events directly to the canvas, so they could not see that the
transform gizmo's full-monitor SVG root hit-tested every click above it. In the
live browser the canvas text drag never started. A manual pass after the final
gate found it; `pointer-events: none` on the overlay root with the box and
handles opting back in restored both gestures.
Would-have-caught: rule 7 applied to the hit target, not only the handler: a
gesture proof must show the pointer reached the intended element, and a
full-size overlay above a canvas gets a hit-test check in a real browser.
Action: kept as a note; overlay roots do not hit-test, and canvas gestures get
a live `elementFromPoint` plus drag proof, not only a direct-dispatch test.

## 2026-11-19 - a lock keyed by reusable identity is not ownership

What happened: the 0.28.5 audio-recovery lock was a `clipId -> element` map,
and the late `.then` cleared it when both matched. A project replacement can
reuse both the clip id and the element, so an old recovery that settled after a
new one started deleted the new lock. The existing replacement test changed the
media URL, which created a different element, so it never exercised the race.
Would-have-caught: rule 4 applied to ownership: a lock must carry the identity
of the operation that took it, not just the identity of the resource it guards.
When a resource can be reused across an epoch, compare a per-acquisition token.
Action: kept as a note; `audioRecovery` stores `{ el, token }`, the finally
compares the token, and a red-first test holds two recoveries on the same
element and checks the newer lock survives the older timeout.

## 2026-11-19 - cancellation checks were counted per path, not per await

What happened: the first audio-only cancellation patch checked the handle after
the mix only in the video path. The audio-only path still started the encoder
and fed the whole mix before checking. The first attempt to close an unconnected
`AudioBufferSource` on cancel also threw mediabunny's "Cannot call close without
connecting the source" instead of `Export cancelled`; the new test caught both.
Would-have-caught: rule 7 applied to cancellation: enumerate every long await on
the path and prove each one with an observable (no `start`, no `add`, no
`finalize`), not only the final rejection. A cleanup call on an unconnected
resource needs its own proof.
Action: kept as a note; both export paths check after the mix, source creation,
and start, tests assert the encoder never starts and the mix is never fed, and
an unconnected source is dropped instead of closed.

## 2026-11-19 - the changelog named the wrong function

What happened: the 0.28.5 hydration entry said `dispose` drops a lane-incompatible
clip, but the drop happens in `deserializeDoc`. The code was correct; the release
note named a function that never performed the action.
Would-have-caught: rule 7 applied to docs: every named function in a changelog
entry needs the same code check as a bug claim.
Action: kept as a note; the entry now says hydration drops the clip.

## 2026-11-19 - a dev-only battery shard failure before a green rerun

What happened: the first pair run after the 0.28.5 follow-up fixes failed dev
shard 4 on `f05 blend` (the video clip did not select) and `f06 LUT`, while the
artifact leg passed both with the same code. A second pair run passed 74/74 on
both legs. The failing steps touch selection and monitor grading, neither of
which the changed audio-recovery and export-cancel code paths reach.
Would-have-caught: rule 12's single post-recovery rerun applies to a dev-only
shard failure whose artifact counterpart passes; record the first failure and
rerun the full pair before calling it a regression.
Action: kept as a note; a dev-only late-shard failure with a green artifact leg
gets one full pair rerun, and the report states both outcomes.

## 2026-11-19 - a superseded export completion still owned the dialog

What happened: after export A was cancelled and export B started, A's awaited
completion called `setPhase('setup')` and its `finally` cleared `handleRef`.
That replaced B's exporting view with setup and left B's Cancel button pointing
at no handle. The same stale result also wrote `resultContainer` and could toast.
Would-have-caught: rule 4 applied to async ownership: every post-await branch and
the finally must check that the captured handle is still the current one, not
only whether the old handle was cancelled. The finally may clean its own
subscription unconditionally, but clear shared state only when it still owns it.
Action: kept as a note; the completion and catch return when the ref no longer
matches, the finally clears only its own handle, and a held A/B test proves B
keeps its view and Cancel handle.

## 2026-11-19 - release did not revalidate the transient

What happened: the text drag checked the captured clip on pointermove, but the
canvas pointerup committed unconditionally. A selection switch or playhead move
after the last frame therefore committed the stale preview. The existing tests
always sent one more pointermove before release, so they missed it.
Would-have-caught: rule 7 applied to gesture ends: the commit path is part of
the gesture's validity contract. Prove the release with the invalidating change
and no final move, not only the move path.
Action: kept as a note; `textDragStillValid` is shared by move and release, the
release cancels instead of committing when invalid, and two red-first tests cover
selection and playhead changes without a final move.

## 2026-11-19 - addSequence accepted clips hydration would drop

What happened: `addSequence` validated shape/compound fields but not the general
lane rule, so it accepted audio on video, text on audio, and a compound on audio.
The save/reload hydration lane pass then silently removed them. The command
layer and hydration had drifted because the lane predicate lived only inside
`deserializeDoc`.
Would-have-caught: rule 4 applied to a trust boundary: when a command accepts a
document that must later survive hydration, both sides must call one shared
predicate. A local predicate is not shared because it has the same shape.
Action: kept as a note; `laneKindFits` lives beside `clipFitsTrack` in factories,
hydration and `addSequence` both use it, and a save/reload test locks the
dangling-media and empty-text exceptions.

## 2026-11-19 - the shell safety net committed before the drag could cancel

What happened: the canvas pointerup cancelled an invalid text drag, but the
editor shell's window pointerup listener is the safety net for a release that
lands outside the canvas after capture loss. The shell committed the stale
transient before any PreviewPanel handler could see that the playhead had left
the clip. A shell-mounted test with `pointerUp(document.body)` reproduced it.
Would-have-caught: rule 7 applied to global fallbacks: a generic safety net that
finalizes state must not run before the owning gesture has a chance to validate
and cancel. Ordering is part of the behavior, so mount the shell and release
outside the target.
Action: kept as a note; PreviewPanel registers a capture-phase pointerup that
cancels an invalid text drag before the shell's bubble listener, and the shell
test covers both on-canvas and outside-canvas releases.

## 2026-11-19 - test doubles must match the constructor shape they replace

What happened: `FakeAudioBuffer` accepted only positional constructor arguments,
but the exporter creates chunk buffers with the real `AudioBuffer` options
object. Registering the fake as the global silently allocated the wrong shape.
Would-have-caught: rule 7 applied to test infrastructure: a global fake must
implement every constructor form production code uses, and a direct test should
cover the form the exporter actually calls.
Action: kept as a note; `FakeAudioBuffer` accepts the options object and keeps
positional use, with a test for both.

## 2026-11-19 - a pre-delete read can block the delete it measures

What happened: cleanup read the sidecar with `readFileHandle` before deleting the
main entry. A directory-shaped or unreadable sidecar name threw and blocked the
whole cleanup, even though the deletion itself would have succeeded.
Would-have-caught: rule 4 applied to destructive flows: size collection must be
best-effort (`entrySizeQuiet`) and deletion strict (`removeEntryStrict`), so a
measurement failure cannot veto the action. Sweep both clean and clear-all.
Action: kept as a note; both sidecar reads use `entrySizeQuiet`, the OPFS double
models TypeMismatchError, and clean plus clear-all have directory-sidecar tests.

## 2026-11-19 - a shared sequence DAG was walked once per path

What happened: the offline walk recursed into every compound reference. A valid
DAG that references the same sequence and window through several branches did
the identical child scan repeatedly, and it kept walking after the first offline
hit. The sequence validator caps depth but not reference count.
Would-have-caught: rule 4 applied to graph walks: memoize the visited
(sequence, window) key and let the visitor signal completion, then test the
repeated-reference case with a visit counter.
Action: kept as a note; `scanOfflineClips` memoizes identical sequence windows
and stops when the visitor returns true.

## 2026-11-19 - the clock switch was one-way

What happened: the playback tick re-anchored when audio started running but not
when it suspended. The next tick switched to the performance clock using a
performance anchor captured at play start, adding the whole elapsed wall time
and jumping the playhead.
Would-have-caught: rule 7 applied to clock transitions: re-anchor on every state
change, in both directions, and test a suspension between ticks rather than only
a resume.
Action: kept as a note; the tick re-anchors from the current playhead on either
transition, and the red-first test covers suspend and resume.

## 2026-11-19 - a zero-length ramp constant-extended the floor backwards

What happened: a dialogue cue starting at 2 s with `attackRelease: 0` emitted no
unity keyframe because the rounded attack start equaled the floor time. The
first keyframe was then the floor at 2 s, and both `animatedValue` and
`clipGainSchedule` constant-extend the first keyframe, so the music ducked from
the clip head onward.
Would-have-caught: rule 4 applied to generated curves: a boundary case that
removes the ramp must still leave an explicit value for the span before the
event. Test the first keyframe's value at time zero, not only the duck window.
Action: kept as a note; a non-head duck with a zero or sub-millisecond attack
places unity one millisecond before the floor, while a duck at the clip head
still emits only the floor. The test covers the value at 0, 1.9, and 2 s.

## 2026-11-19 - placement accepted a clip hydration classifies as text

What happened: `clipFitsTrack` checked `text` only inside the text-track branch,
so a clip carrying both a video `mediaId` and a string `text` passed placement
on a video lane. Hydration's `laneKindFits` classifies any string text as text
material and drops the clip from that lane, so the clip vanished on reload.
Would-have-caught: rule 7 applied across trust boundaries: compare every live
validator against its hydration counterpart for the same payload, especially
when a field is a type discriminator in one path and an optional extra in the
other.
Action: kept as a note; `clipFitsTrack` now classifies string text as text
material before asset resolution, and the test exercises addClip and moveClip
against a video lane while keeping the clip legal on a text lane.

## 2026-11-19 - a zero-length release held the floor to the clip end

What happened: the entry side handled a zero `attackRelease`, but the release
side still compared the rounded release time against the raw sample time. A zero
release produced `releaseTime === holdTime`, the release key was skipped, and the
music stayed at the floor for the rest of the clip.
Would-have-caught: rule 4 applied symmetrically: when a ramp duration can be
zero, test both the entry and the exit transition. A zero span still needs a
keyframe for each side of the switch, not just the hold.
Action: kept as a note; a zero or sub-millisecond release holds the floor one
millisecond before the switch and snaps to unity at the release, while a release
at the clip edge still holds the floor. The test asserts the full keyframe list
and the value just before and at the release.

## 2026-11-19 - a test lock that searches past its function is not a lock

What happened: the static release lock matched `textDragStillValid(origin)`
anywhere after `const onCanvasPointerUp`, and the window listener below the
handler contains the same call. Removing the canvas check left the test green.
Would-have-caught: rule 6 applied to static-source assertions: bound the slice
to the function or block the claim names, and mutation-check the lock by
deleting the exact line it claims to protect.
Action: kept as a note; the lock now slices from `const onCanvasPointerUp =` to
the next `useEffect(` and fails when the canvas check is removed.

## 2026-11-19 - one branch test does not cover the twin path

What happened: the read-only status branch exists in both the debounced save and
the resumed save. The suite covered only the debounced path, so removing the
resume branch would leave no red test. The same gap existed for the primary
bitmap rejection, which used a different close mechanism than the blend sample.
Would-have-caught: rule 6 applied to duplicated handling: when the same result
or cleanup branch is added to two call sites, test each call site with its own
gating, and mutation-check each new lock.
Action: kept as a note; the resumed-write test holds the slot write's lock,
re-adds a foreign owner, releases it, and asserts `error` plus the untouched
slot. A direct primary-bitmap rejection test asserts the sample closes.

## 2026-11-19 - a memo key in absolute time misses equivalent local windows

What happened: the offline walk deduped compound scans by sequence id plus the
absolute root offset and limit. The same child window reached from root 0 and
root 10 produced different keys and was walked twice; the child's visible span
is local to its own sequence, which always starts at zero.
Would-have-caught: rule 4 applied to memo keys: key a recursive call in its own
coordinate system, not an ancestor's, and test the same local window from two
root positions plus two genuinely different local windows.
Action: kept as a note; `scanOfflineClips` now carries a sequence-local
`windowEnd`, keys by `(sequenceId, windowEnd)`, and derives a child window as
`min(clip.duration, windowEnd - clip.start)`. Both guards are mutation-checked.

## 2026-11-20 - review findings verification (untrusted finding text)

What happened: a 33-item review list mixed valid test-strengthening (per-action callback pairing, staggered debounce/pause timers, slot-failure stub, session-identity assertions, freeze/LUT/serialization/snap guards) with inaccurate expectations (slot-error marker remains durable when the registry success consumes it; reclaim test that stays read-only when the old page answers; removeItem exactly-once when the best-effort retry runs twice; bundle-zip 4GiB reason applied to the CRC-table fallback).
Would-have-caught: trigger 8 (findings are untrusted): open the source for each finding, reproduce the actual behavior with a run, fix only still-valid items and record skips with reasons.
Action: kept as a note.

## 2026-11-20 - 0.29.0 version bump (a green releases test hid a missing changelog entry)

What happened: package.json, src/lib/releases.ts, and ROADMAP.md moved to 0.29.0 and releases.test.ts
passed, so the bump was reported as atomic. CHANGELOG.md had no 0.29.0 entry and was never edited;
git diff --stat CHANGELOG.md was empty. releases.test.ts only compares releases[0] and CURRENT_VERSION
against package.json, as AGENTS.md rule 14 warns.
Would-have-caught: rule 14 lists five places; a green test covers one of them. Treat the release
checklist as the gate, not releases.test.ts, and diff every listed file before calling a bump atomic.
Action: kept as a note.

## 2026-11-20 - coverage audit verification (mutation claims)

What happened: an audit called two tests vacuous. Mutation reproduced the volume one (deleting both
out-of-range guards left the test green) and the effects one (deleting the non-crop skip left it green),
but the audit's "easeOut is filler" claim was wrong: deleting templates.ts:347 fails the test. The first
effects fix used a hostile entry that hydration filters, so the comment overclaimed file reachability.
Would-have-caught: mutate the guard before labelling a test, and check that the hostile input actually
crosses the boundary the comment names.
Action: kept as a note; the mutation checks were recorded in the audit working document.

## 2026-11-22 - 0.29.5 residual register after code insertion

What happened: adding code above documented uncovered branches shifted every later line in
`docs/testing.md`'s residual register. The coverage gate reported the same branches as "extra" and
"missing" at new line numbers, and the count constant still matched, so the failure was easy to
misread as new coverage.
Would-have-caught: treat the register as line-numbered source, not prose. Re-key it after any edit to
a coverage-included module: pair the sorted extra and missing line lists per file, update the switch
case path when a new `case` moves it, and update `RESIDUAL_REGISTER_COUNT`.
Action: kept as a note; the remap is scriptable and the gate confirms it.

## 2026-11-22 - 0.29.5 transient leak across render tests

What happened: one failing assertion ran before `pointerup`, leaving a store transient open. The next
tests' `beginTransient` returned null, so their drags never started and they failed with unrelated
symptoms (undefined values, missing guides).
Would-have-caught: render suites that open gestures should cancel any live transient in `afterEach`,
not only at the end of each successful test. A failure must not poison later tests.
Action: promoted into the checklist: add the `afterEach` cancel guard to new gesture suites.

## 2026-11-22 - 0.29.5 docs counts in the same phase

What happened: new cases changed the per-file and headline counts, and `docs-drift.test.ts` failed at
the phase gate before the final docs pass. The counts live in README, testing, and structure, plus the
per-file rows.
Would-have-caught: after adding or removing cases, run `docs-drift.test.ts` before the full gate and
move the row, the three headline counts, and the test-table totals together.
Action: kept as a note; the phase gate caught it before the tree left the phase.

## 2026-11-22 - 0.29.5 state checks against the wrong scope

What happened: three late review findings survived a green suite. Recovery compared readiness with the
last stamped source instead of the current playhead request; badge cleanup used the active sequence's
id set as if it were the whole document; and a timed-out reload stayed pooled because the retry only
released elements with `error`.
Would-have-caught: for every cleanup, name the scope it must use and test a second scope (another
sequence, a newer playhead, a timeout with no error). A state keyed by a mutable global needs a check
against the current request, not the last write.
Action: kept as a note; the three regression locks name the crossing scope, not only the same-scope
case.

## 2026-11-25 - core browser boundary review phase

What happened: six scanner escapes survived a green full gate. Class and method decorators, enum-member
initializer references, and type-only namespaces were caught by CodeRabbit; computed method and
accessor names fell out of the myrabbit pass. A later pass added merged enum declarations and private
nested namespace identity: matching enum declarations share members only in one lexical scope, and a
non-exported nested namespace is private to its own parent declaration body.
Would-have-caught: when a static walker enumerates scope owners, list every runtime syntax form that
carries an expression outside the obvious declarations and expressions (decorators, computed member
keys, enum member scopes, erased namespaces, merged declarations, private nested bindings) and add a
positive and a negative fixture for each before the first green run.
Action: kept as a note; the computed property key fixture now has concrete and abstract controls, the
decorator expressions fixture covers decorators, and the namespace binding and enum member names
fixtures cover type-only namespaces, enum-member scope including merged declarations, and private
nested namespace roots.

## 2026-11-28 - browser proof closeout

What happened: `pkill -f "next dev"` was used to stop the dev server started for the autosave proof,
which AGENTS.md rule 8 explicitly forbids and which also killed the command shell.
Would-have-caught: rule 8, stop only the server process this work started, through the managed
background job handle or its own process group, never a name pattern.
Action: kept as a note; the harness background job is the handle to stop for browser proofs.

## 2026-11-28 - target-preservation review fix

What happened: a review finding correctly showed that a non-live queued target could replace a live
slot target, but its recommended fix ("preserve the existing target; use the new id only when none
exists") would have dropped the opposite case, where a newer live request follows a non-live target.
Would-have-caught: write the interrupt matrix for both directions of a shared preference before
implementing a review recommendation, not only the direction the reviewer demonstrated.
Action: kept as a note; the fix prefers a live target over either side instead of blindly keeping the
old one, and the regression suite locks both directions.

## 2026-11-28 - pending retry refactor

What happened: changing the absent pending record from `undefined` to `null` made the import-fence condition treat "no pending" as present, so a test wrote a marker it did not expect.

Would-have-caught: sweep every sentinel comparison when changing a nullable value's representation, or use an explicit boolean instead of comparing against two absence sentinels.

Action: kept as a note.

## 2026-11-28 - residual register rekey

What happened: the review fixes added lines and three uncovered branches, so the residual register needed a rekey rather than a uniform line shift.

Would-have-caught: regenerate the register from `coverage-final.json`, pair old and new keys by branch shape and order, then add reasons for the unmatched keys.

Action: kept as a note.

## 2026-12-02 - caption hardening residual line shift

What happened: adding the zero-span guard before the residual-register arm moved `caption-generation.ts` from line 446 to 449, so `bun run test:coverage` failed the gated residual-register check even though the suite and headline counts were green.

Would-have-caught: after editing a module with a residual-register entry, rerun coverage and update the registered line, not only the test inventory and headline counts.

Action: kept as a note.

## 2026-12-02 - async cache readiness in caption tests

What happened: moving the caption result branches to re-read cache readiness made `engineReady` resolve after `phase`, so two happy-path assertions read false even though the check was in flight.

Would-have-caught: when a state flag becomes asynchronous, update the test to wait for that flag instead of asserting it right after the phase transition.

Action: kept as a note.

## 2026-12-02 - removal recovery cache read

What happened: the partial-removal recovery read used the cache-check id allocated before the delete, so a readiness check that started during deletion could discard the recovery and leave readiness true after the files were gone.

Would-have-caught: after an async ownership boundary, reacquire the guard token after the await, not before, and re-confirm the run token before reading derived state.

Action: kept as a note.

## 2026-12-04 - work-area bar did not match the Premiere gesture

What happened: the range shipped with edge handles only, so pressing the band body fell through to the ruler and scrubbed the playhead. The user expected the Premiere gesture: grab the bar center to slide the whole range. The earlier revision also hid the whole control until a mark existed.

Would-have-caught: when a request names a reference product, verify the reference's interaction model, not only its look. Give the control a distinct hit surface that consumes the press, and lock that isolation with a test.

Action: kept as a note.

## 2026-12-04 - playhead grab strip left a bottom dead zone

What happened: the lane strip stopped 16px above the lane bottom to keep clip-marker tabs clear, so pressing the playhead line lower down hit the clip and moved it. The fixed inset protected markers that were not there.

Would-have-caught: a guard added for one overlap must be conditional on that overlap actually existing. Lock the full surface first, then carve only the exception.

Action: kept as a note.

## 2026-12-04 - conditional breadcrumb shifted every row overlay

What happened: the compound breadcrumb is a row between the ruler and the lanes, but the playhead line, grab strips, snap guide, marquee and drop math all used the ruler bottom as the row origin. Inside a child sequence every overlay and lane coordinate was off by the breadcrumb height.

Would-have-caught: when a conditional row can sit between a fixed header and the content, measure its height once and route every content-relative origin through the same `rowsTop`, not the header height.

Action: kept as a note.

## 2026-12-04 - battery sentinel passed a numeric comparison

What happened: the cleared-Out assertion used `awk` `v > 1`, and the `"none"` fallback compared as a string that sorted above `"1"`, so a missing handle could pass.

Would-have-caught: any numeric assertion that has a string sentinel must reject the sentinel with a numeric regex before comparing, then compare against a captured expected value with a tolerance.

Action: kept as a note.

## 2026-12-04 - clamp hid a past-buffer audio source

What happened: an audio source whose window started past the decoded buffer was clamped to the buffer tail and started, so the mix counted as audible and scheduled a silent sliver. A relinked shorter file could mux a silent audio track.

Would-have-caught: a clamp is not a skip. When the raw offset is outside the decoded range, return before starting the source and before the scheduled counter; keep the clamp only for offsets inside the buffer, including negative ones.

Action: kept as a note.

## 2026-12-04 - second pointer replaced or cancelled the first gesture

What happened: a second pointerdown replaced the playhead drag owner, and on the range handles it detached the first listener and cancelled its transient. The first finger then looked broken.

Would-have-caught: every multi-pointer gesture needs an explicit owner pointer and must ignore other pointerIds. A second press must never detach, cancel, or replace the initiator.

Action: kept as a note.

## 2026-12-05 - a skip guard returned from the whole scheduler

What happened: the past-buffer audio guard in `mp4.ts` used `return`, so one skipped source ended `scheduleTracks` and dropped every later clip. The one-clip test expected `[]` and stayed green.

Would-have-caught: a skip inside a loop or recursive scheduler must use `continue`, and the regression case must place a valid item after the skipped one so the failure is observable.

Action: kept as a note.

## 2026-12-07 - exact float equality at the timeline cap

What happened: the exact-fit placement test asserted the emitted duration equalled `MIN_CLIP_DURATION` exactly, but the command derives it as `MAX_TIMELINE_SECONDS - start` (0.10000000000582). The placement was correct; the assertion was not.

Would-have-caught: assert the invariant (duration at least the minimum, end at most the cap) plus save/reload survival, not exact equality on a value derived by subtraction at a cap boundary.

Action: kept as a note.

## 2026-12-07 - the residual register count moved with new tests

What happened: the new tests covered one old residual arm and added one new guard, so `coverage-final.json` had 120 uncovered arms while the register, the intro sentence, and `RESIDUAL_REGISTER_COUNT` still said 122.

Would-have-caught: after any test that changes branch coverage, regenerate the residual register from `coverage-final.json` and move the register count, the docs intro, the branch-floor sentence, and the hardcoded count together. The exact-set check is the lock; the count is data that must track it.

Action: kept as a note.

## 2026-12-07 - reset-then-apply dropped the last valid transient

What happened: the adjustment trim fix called `resetTransient()` and then a swallowing `applyTransient`. A refused frame left the pre-gesture base installed, not the last valid trim, so an over-cap expansion lost the shortened duration and its curves.

Would-have-caught: a destructive transient frame must apply against the gesture base atomically and install only on success. Test a valid frame followed by a refused frame, not only a valid shorten followed by a valid restore.

Action: kept as a note.

## 2026-12-07 - duration-only validation left transition fields drifting

What happened: `addClip` and `addSequence` validated `transitionOut.duration` but installed unknown `type`, `direction`, and `edge` values and a non-finite `feather`, while hydration rewrote or dropped them.

Would-have-caught: a stored record with several fields needs one shared canonicalizer at every boundary, not a per-field guard on the field the previous finding named. Test the install and its save/reload shape together.

Action: kept as a note.

## 2026-12-07 - command guards did not protect the render path

What happened: a NaN transition duration was refused by commands but still reached `getTransitionSpan` through an in-memory doc, returning a NaN span and NaN alphas in the export plan.

Would-have-caught: a renderer that reads in-memory state directly needs its own finite guard at the math site, even when every command boundary rejects the value. Test the span and the plan, not only the command.

Action: kept as a note.

## 2026-12-09 - 0.37.1 coverage include-list expansion

What happened: adding the four browser-bound stores to the coverage include list dropped `bun run vitest run --coverage` from 98.96/98.57/98.97/99.37 to 96.93/96.61/95.23/97.42, dominated by `effect-preset-store`'s untested IndexedDB paths.

Would-have-caught: the include list is an explicit policy boundary, not a one-line completeness fix. Measure the gate before committing to the expansion, and treat a test-integrity note as separate infrastructure work when covering it would require a new fake-IDB suite.

Action: kept as a note.

## 2026-12-09 - 0.37.1 battery f16 alpha contract

What happened: changing the test-only PNG decoder to report `alpha=false` for RGB made `f16_still_frame` fail on both legs. The export is RGB, and the battery's `alpha` means "fully opaque", not "has an alpha channel".

Would-have-caught: run the battery before calling a decoder-output change done, and preserve the output contract at the call site. The meaningful strengthening was a `uniform=false` assertion on the normal still, not redefining RGB opacity.

Action: kept as a note.

## 2026-12-09 - 0.37.1 stale removal finally

What happened: CodeRabbit found that `StorageDialog.removeUnreadable`'s `finally` reset `phase` even when its visit had been retired by a close or reopen, which could enable controls while a newer removal was working.

Would-have-caught: every async operation that captures a visit token and sets shared state after an await needs the same token check in its `finally`, not only on its success and error paths.

Action: kept as a note.

## 2026-12-10 - 0.37.1 VTT stray `<` regression

What happened: the linear `nextTag` scan advanced past the first `>` after a non-tag `<`, so `<i>a < b</i>` lost the closing italic tag and parsed as `a`. The existing bare `a < b` test had no later `>` to consume.

Would-have-caught: when replacing a forgiving regex with a hand-written scanner, test a malformed opener followed by a valid tag and closing marker. A text-preservation test needs both the stray character and the tag that shares its span.

Action: kept as a note.

## 2026-12-10 - 0.37.1 recovery-lock guard asymmetry

What happened: the replaced-element loop deleted `audioRecovery` only when the element matched, while the stale-mute loop deleted it by clip id. A replacement source that already owned a recovery could lose its lock.

Would-have-caught: when two loops perform the same cleanup from different state, apply the same ownership predicate to both. Test the replacement source with a recovery already in flight, not only the old source.

Action: kept as a note.

## 2026-12-10 - 0.37.1 visit tokens can lag an async continuation

What happened: the removal flow checked a `scanVisit` token that is incremented in a `useEffect`. A promise continuation can run before that effect, so a same-project document swap could still publish the previous document's key and failure state.

Would-have-caught: a token bumped in an effect does not close a window that starts at the store update. Compare the durable identity from the live store at the decision point as well.

Action: kept as a note.

## 2026-12-10 - L14 preset-store fake row typing

What happened: the new preset-store suite stored `EffectPreset` values in a `Record<string, unknown>[]` fake table, so `tsc` rejected the valid fixtures and `bun run check` went red before the final gate. The first fix added an eslint-disable for a rule the repo turns off, which then failed the lint warning gate.

Would-have-caught: a fake store that intentionally holds null, corrupt, and valid rows needs one deliberately loose row type at the harness boundary; typecheck and lint a new test file before the full gate, and do not add a suppression for a rule the config already disables.

Action: kept as a note.
