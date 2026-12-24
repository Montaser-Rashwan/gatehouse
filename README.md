# Gatehouse

Thirteen measured gates against a build, and a verdict that cannot lie:
**PASS**, **FAIL**, or **INCOMPLETE**. `NOT-RUN` is never counted as a pass; any
NOT-RUN gate makes the verdict INCOMPLETE (or FAIL when another gate failed).
Done may only be claimed by quoting a PASS verdict with zero not-run gates.

No backend, no login. Static single-page app + Chrome DevTools extension panel +
standalone report reader.

## Screenshots

| Home | Broken sample: FAIL | Clean sample: PASS |
| --- | --- | --- |
| ![Gatehouse home](docs/screenshots/gatehouse-home.png) | ![Broken sample FAIL](docs/screenshots/gatehouse-broken.png) | ![Clean sample PASS](docs/screenshots/gatehouse-clean.png) |

| Broken report | Report reader |
| --- | --- |
| ![Broken report](docs/screenshots/gatehouse-broken-report.png) | ![Report reader](docs/screenshots/gatehouse-report-reader.png) |

## Run it

Gatehouse must be served over HTTP (it fetches the build and the bundled spec;
`file://` will not work).

```bash
cd gatehouse
npm run serve          # http://127.0.0.1:4173
# or: python3 -m http.server 4173
```

Open the page and click **Run sample-broken** or **Run sample-clean**. Both use the
bundled spec (`samples/spec.md`) against the built-in builds:

- `samples/sample-broken.html` is purposely broken and must **FAIL every gate G1–G13**
  (missing/reordered screen, slider ignoring drag + programmatic assignment, NaN/null
  in UI and storage, no persistence and no invalid-storage recovery, contrast < 3:1,
  console error + warning, hotlinked image + flat grey placeholder, no empty state,
  delete with no confirm and no undo, clipped chip / overflow / primary below the fold
  at 390x844 / small tap targets / overlapping fixed bars, untranslated strings and no
  dir switching, seeded first-run leak, lorem ipsum).
- `samples/sample-clean.html` must **PASS every gate with zero not-run**, at
  390x844, 768x1024 and 1440x900, in English and Arabic with dir switching.

For your own build: paste the build URL, run name, locale pair and spec (paste
Markdown or load a `.md` file), click **Parse plan**, confirm the plan once, then
**Confirm plan & run gates**. The plan executes in order with no skipping; an
unreachable screen is NOT-RUN with the nav path that was tried.

## The spec format

Markdown sections; the bundled `samples/spec.md` is the reference example:

```markdown
## Screens
- home: #screen-home nav=[data-nav="home"]
## Controls
- budget: #budget type=range screen=home
- name: #name type=text screen=home
## Locales
- primary: en
- secondary: ar
## Viewports
- phone: 390x844
## Destructive
- delete: [data-action="delete"] screen=items confirm=[data-action="confirm-delete"] cancel=[data-action="cancel-delete"] undo=[data-action="undo"]
## Persistence
- keys: my-state
- first-run: [data-first-run]
- first-run-items: 0
- item: [data-item]
- add: [data-action="add"]
- theme-toggle: [data-action="theme"]
## Images
- photo: [data-photo]
## Empty state
- empty: [data-empty] screen=items next=[data-action="add-empty"]
## Primary action
- primary: [data-primary] screen=home
## Design tokens
- --bg: #FBF7EE
## Expected console warnings
- none
```

The spec is hashed with SHA-256; the hash is the **spec-version** on every report
and verdict. Change one character of the spec and the version changes.

Localized strings are compared through `[data-i18n]` keys: identical strings across
locales (except brand/language names) and leftover primary script fail G11.

## The gates

| Gate | What is measured |
| --- | --- |
| G1 | Every spec screen reachable in spec order, screenshot per screen/locale |
| G2 | Real input only: pointer/touch slider drag, keystrokes, taps, scroll. Programmatic value assignment without a preceding input event is detected and fails |
| G3 | Rendered text/inputs/aria/title scanned for NaN, null, undefined, Infinity, [object Object], empty units; storage diff for null/NaN numeric fields |
| G4 | Persistence across reload, locale and theme; invalid storage seeded twice, recovery required |
| G5 | Contrast from rendered computed styles with alpha compositing; fail < 4.5 (body < 24px), < 3 (large), with text/colors/ratio as evidence |
| G6 | Console errors/warnings, exceptions, rejections, failed network per screen; warnings fail unless the spec lists them as expected |
| G7 | Images same-origin/local, natural size > 0, request ok, real rendered area; hotlinks, broken/zero images and flat placeholders where a photo is required fail |
| G8 | List driven empty through its own controls; empty state must show copy + a working next action |
| G9 | Delete: confirm required, cancel removes nothing, confirm removes, undo restores the original item |
| G10 | 390x844 / 768x1024 / 1440x900: horizontal overflow, clipped chips, primary below the fold with no scroll affordance, tap targets < 44px, overlapping fixed bars, text selection on drag |
| G11 | Both locales: lang/dir correct, no leftover primary script, no identical strings except brand/language |
| G12 | Storage/cookies cleared, then the spec first-run state must show with no seeded leak |
| G13 | Placeholder scan: lorem, TODO, TBD, FIXME, placeholder, sample, coming soon, repeated phrase |

Every check carries evidence: gate id, screen, locale, viewport, state, check name,
measured JSON, expected value, screenshot path, console and network entries.
**No evidence means NOT-RUN** — the core forces it.

The plan runs **twice** under fixed viewports, DPR, input model, seeded RNG and
locale pair; the two executions are diffed and a check whose state differs is
FLAKY, which counts as NOT-RUN.

## Outputs

- Human report, worst first: screen, what is wrong, measured vs expected, the
  required fix, and the screenshot. Exportable as standalone HTML.
- Machine verdict, copyable, exact shape:

```text
GATEHOUSE VERDICT
report: gh-<id>
spec-version: <sha-256>
build: <url>
harness: gatehouse-harness/1.0.0
gates: pass <n> / fail <n> / not-run <n>
state: PASS | FAIL | INCOMPLETE
failures:
- G<id> <screen> <locale> <viewport> - measured <json> vs expected <text>
blocking: <gate ids>
issued: <ISO timestamp>
Rule: done may only be claimed by quoting a PASS verdict with zero not-run gates. ...
```

- Report JSON export; open it later in `report.html` (same UI, standalone reader).
- A run can be acknowledged only on PASS with zero not-run gates; the button stays
  disabled while any gate FAILs or is NOT-RUN.

## Chrome DevTools extension

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** and select the `extension/` folder.
3. Open DevTools on the page you want to judge; use the **Gatehouse** panel.
4. Paste the spec and click **Run gates on inspected page**.

The panel drives the inspected page through
`chrome.devtools.inspectedWindow.eval` (real dispatched PointerEvent/KeyboardEvent/
wheel input inside the page) and `chrome.devtools.network` for failed requests.
It measures the page at its current viewport and locale. Gates that need other
viewports/locales, reloads, storage clearing, destructive flows or pixel
screenshots are NOT-RUN in the panel with the reason recorded — so a panel verdict
is FAIL or INCOMPLETE unless every gate genuinely executed. Use the standalone app
against a same-origin build for the full thirteen.

`extension/core.js`, `extension/render.js` and `extension/styles.css` are copies of
the root files (an extension cannot load files outside its folder). Re-copy them
after editing the root versions:

```bash
cp core.js render.js styles.css extension/
```


## Command-line runner (any origin, no extension)

`cli/gatehouse-cli.js` drives a real Chrome over the DevTools protocol, so a build on
any origin is judged with no extension and no same-origin requirement. It reuses the
gate code in `gates.js` (the same phases the standalone app runs) and `core.js` (the
same verdict rules); it owns only navigation, viewport emulation, storage clearing and
screenshots. The gates run against the page's own DOM, styles, storage and console.

```bash
node cli/gatehouse-cli.js --url https://example.com --spec cli/specs/nasaq.spec.md \
  --viewports 390x844,1440x900 --locales ar,en --executions 2 --out out/example
```

- node 22 and `google-chrome` on the PATH, or `CHROME_PATH` pointing at a Chrome
  binary; nothing to install. Chrome is launched
  headless with a remote-debugging port and spoken to over the built-in WebSocket.
- `harness.js`, `core.js` and `gates.js` are injected before the page's own scripts on
  every load (`Page.addScriptToEvaluateOnNewDocument`), so console/error capture, the
  seeded RNG and the gate code are present in the target document itself.
- Storage is cleared with the app gone (`about:blank` first), because a client-rendered
  build can flush its state on unload and write it straight back after a clear.
- Screenshots are compositor pixels (`Page.captureScreenshot`, PNG) written to
  `<out>/screenshots/`. The app's own driver keeps its DOM-render SVG artifact.
- Writes `<out>/<report-id>.json` (full report), `<out>/<report-id>.verdict.txt`,
  `<out>/summary.txt` (verdict, gate table, every NOT-RUN with its reason) and prints
  the same summary.

Spec keys the CLI uses beyond the sample format (all optional, all measured, none
assumed):

```markdown
## Navigation
- back: [aria-label="Back"]           # the build's own back control
## Locales
- setup-en: [aria-label="Skip"]>[aria-label="English"]>[aria-label="Start"]
- toggle-en: [aria-label="English"]   # the build's own language control
```

`setup-<locale>` is a `>`-separated tap path run after each load to put the build into
that locale through its own UI; `toggle-<locale>` names the control itself for the
locale-persistence check. A screen's `nav=` may also be a `>`-separated path, and the
runner retries a path once from `back` when the build is sitting on a pushed screen.

## Honesty limits — read this before trusting a verdict

- **Gates whose spec input is absent are NOT-RUN, not FAIL.** No declared theme toggle,
  empty state, item list or locale control means that facet cannot be measured; the
  reason is recorded. A declared control that is missing from the DOM is still a FAIL.
- **A single-screen app has no DOM screen order to measure.** When fewer than two spec
  screens are in the DOM at once, G1's order check is NOT-RUN with that reason; it is
  never inferred from the spec.
- **Text over a photo, and an ARIA slider with no `aria-valuenow`, are not judged.**
  Contrast skips elements whose backdrop is image pixels (counted in the evidence), and
  G2 reports NOT-RUN for a slider that exposes no numeric value to measure.
- **The repeated-phrase rule counts identical 4-word phrases in rendered text.** A data
  list that repeats its row labels (a budget table, a set of room cards) trips it; that
  is a known false positive for list-heavy screens, recorded with the exact phrases.
- **Cross-origin builds cannot be driven from a standalone page.** Gatehouse fetches
  the build and drives its DOM in an instrumented iframe, so the build must be
  same-origin or CORS-readable. If it cannot be read, every gate is NOT-RUN with the
  attach failure as the reason. Nothing is simulated or inferred. Use the DevTools
  panel for pages you are inspecting.
- **Input is dispatched, not trusted.** Pointer/Keyboard/wheel events are real
  dispatched events at real coordinates, and text goes through the browser's
  `insertText` editing command — the runner never assigns a control's value. But
  synthetic events are untrusted (`isTrusted=false`): a control that only responds
  to trusted input will fail G2 here even if a human could use it. The input model
  is recorded in every report's determinism block.
- **Screenshots are DOM renders**, not compositor pixels: computed styles are inlined
  into an SVG foreignObject image (drawing foreignObject to canvas taints it in Chrome, so the SVG is the artifact). Cross-origin images are omitted
  from the render and labelled. The browser cannot write files, so evidence carries
  a logical screenshot path (`screenshots/G1-home-en.svg`) plus the embedded image
  in the report JSON/HTML export.
- **Storage clearing is scoped** to the spec's persistence keys plus session storage
  and cookies for the Gatehouse origin, because the target runs in a same-origin
  iframe. The cleared keys are recorded in G12 evidence.
- **Locale injection** sets `window.__GH_LOCALE` before the build's scripts run and
  also tries the build's own `[data-locale]` toggle for persistence. A build that
  reads locale from neither will render its default and fail G11 — correctly.
- Contrast is measured on elements with direct rendered text; text inside canvas,
  images or shadow DOM is not measured and is not claimed.
- Timezone and browser locale are recorded, not forced; the RNG is seeded and the
  viewports/DPR are fixed. Flakiness between the two executions is reported, not hidden.

## Tests

```bash
npm test   # node --test tests/core.test.js
```

Unit tests cover the verdict serializer (NOT-RUN blocks PASS), spec parser and
SHA-256 hashing, contrast calculation with alpha compositing, numeric-token scan,
storage scan and placeholder scan.

## Deploy

Static site; `vercel.json` ships security headers (CSP allows framing/fetching
https builds for judging; sample pages are `noindex`). Any static host works.

## Running it from GitHub Actions

`.github/workflows/gatehouse.yml` is a `workflow_dispatch` job: give it a build URL and
it runs the CLI on `ubuntu-latest` with the runner's own Chrome (`CHROME_PATH`), writes
the verdict into the run summary and uploads `out/` as an artifact. It needs no server
and no secret; the repo must be checked out, so the workflow lives in the repo.

## Layout

```text
index.html / styles.css / app.js   the app (left runs, main gates, right verdict)
core.js                            pure logic: parser, hash, contrast, scans, verdict
runner.js                          iframe driving + gates G1-G13, executed twice
harness.js                         injected instrumentation (external file: CSP-safe)
render.js                          shared report rendering (app, reader, panel)
report.html / report.js            standalone report reader, same UI
samples/                           spec.md + sample-clean/sample-broken (.html/.css/.js)
extension/                         DevTools panel (manifest, devtools, panel)
gates.js                           the thirteen gates, shared by the app and the CLI
cli/gatehouse-cli.js               command-line runner: real Chrome over DevTools
cli/specs/nasaq.spec.md            example spec for a single-screen app
tests/core.test.js                 Node unit tests
docs/screenshots/                  proof screenshots from a real run
```

## License

MIT — see [LICENSE](LICENSE). Use it, fork it, ship it; keep the copyright notice.
