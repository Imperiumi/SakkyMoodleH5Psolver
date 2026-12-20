# Moodle H5P Autosolver (Firefox)

Autocompletes H5P exercises on Moodle (`mod_h5pactivity` and `mod_hvp`) and other H5P pages.

## Install

You need Firefox 142 or newer, or a Firefox-based browser such as Floorp. Floorp 12+ (Firefox 142+ base) is supported.

### Option A — one command (easiest)

Requires [Node.js](https://nodejs.org/) (LTS is fine). Run in a terminal:

```bash
git clone https://github.com/Imperiumi/SakkyMoodleH5Psolver.git
cd SakkyMoodleH5Psolver
npx --yes web-ext@latest run --source-dir .
```

This opens Firefox with the extension already loaded. It stays loaded in that Firefox window until you close it. If you run the command again it reloads the add-on automatically.

If Firefox isn't found automatically, point at it:

```bash
npx --yes web-ext@latest run --source-dir . --firefox "/path/to/firefox"
```

On Windows that is usually `--firefox "C:\Program Files\Mozilla Firefox\firefox.exe"`.

### Option B — manual temporary install

1. Download the repo: **Code → Download ZIP** on GitHub, or `git clone`, then extract the folder.
2. In Firefox open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…**.
4. Select `manifest.json` inside the extension folder.

Temporary installs unload when you close Firefox. Re-load them the same way next session (or use Option A).

At install Firefox will ask to access all websites — that is required because the extension has to inject its solver into whichever site hosts the H5P exercise. It makes no network requests.

### Option C — permanent install (signed add-on)

Firefox stable only keeps permanently installed add-ons that are signed by Mozilla. You can sign it yourself for free with a Mozilla Add-ons (AMO) account:

```bash
npx --yes web-ext@latest sign --source-dir . --channel=unlisted --api-key=YOUR_AMO_KEY --api-secret=YOUR_AMO_SECRET
```

Get the key/secret from https://addons.mozilla.org/developers/addon/api/key/ and create an AMO API credential for your account. The command writes an `.xpi` into `web-ext-artifacts/`. Install it in Firefox via `about:addons` → gear icon → **Install Add-on From File…**.

Development builds (Firefox Developer Edition / Nightly with `xpinstall.signatures.required = false` in `about:config`) can install an unsigned build: run `npx --yes web-ext@latest build --source-dir .` and install the generated zip/xpi from `about:addons` → gear → **Install Add-on From File…**.

### Floorp and other Firefox forks

The same extension runs in Floorp, LibreWolf, Waterfox and other Gecko browsers. Install it in that browser separately — extensions are not shared with Firefox.

**One command (launches Floorp with the add-on loaded):**

```bash
npx --yes web-ext@latest run --source-dir . --firefox "/path/to/floorp"
```

On Windows the Floorp binary is usually:

```powershell
npx --yes web-ext@latest run --source-dir . --firefox "C:\Program Files\Floorp\floorp.exe"
```

**Manual temporary install:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `manifest.json`, same as Firefox.

**Permanent unsigned install:** build the package, then install the `.xpi`/`.zip` from `about:addons` → gear → **Install Add-on From File…**:

```bash
npx --yes web-ext@latest build --source-dir . --artifacts-dir web-ext-artifacts
```

Floorp normally accepts unsigned add-ons. If it refuses, open `about:config`, set `xpinstall.signatures.required` to `false`, and install again. (Firefox stable does not honor that preference — use the signed route above there.)

### Download a prebuilt XPI

Open the repository's **Releases** page: https://github.com/Imperiumi/SakkyMoodleH5Psolver/releases

- `moodle_h5p_autosolver-*-unsigned.xpi` — install in Floorp / LibreWolf via `about:addons` → gear → **Install Add-on From File…**. Works without Node or a terminal.
- A signed `.xpi` without `-unsigned` appears once AMO credentials are configured; that is the one for stock Firefox.
- Temporary installs also accept any `.xpi` through `about:debugging#/runtime/this-firefox`.

## Use

- Toolbar button → **Solve this page** or **Show solution**, or
- **Alt+Shift+S** on the page, or
- the dock that appears in the top-right of an H5P activity page: **Solve**, **Show solution**, **Auto** checkbox.
- Tick **auto-solve on load** in the popup or dock to solve every H5P activity as it opens.

**Show solution** is read-only: it never clicks or fills anything in the exercise. It draws an SVG overlay on top of the page:
- DragText — curved arrow from each word to its dropzone, word label on a pill above the target.
- DragQuestion — arrows from draggable elements to their correct dropzones.
- MultiChoice / TrueFalse / MarkTheWords / Summary / SingleChoiceSet — colored box around the correct answer (or `✓` badge when no label fits).
- Blanks — box around each input with the accepted answer on a pill.
- Crossword — each grid cell filled with a solid patch showing its solution letter.
- Flashcards — box around the current card's answer input with the accepted answer on a badge.
- InteractiveBook / Column / RowColumn — nested children are solved and annotated the same way as standalone exercises.
- QuestionSet — works through the live instances/frames; the overlay repaints on scroll, resize and question change.

Press **Show solution** again to clear it. Starting **Solve** also clears the overlay. If nothing can be drawn (unsupported type), it falls back to printing the text answer list into the dock log.

## Supported content types

| H5P library | Strategy |
|---|---|
| `H5P.MultiChoice` | Reads `params.answers[].correct`, matches DOM options by text (survives randomAnswers), clicks the right option(s), then the Check button |
| `H5P.TrueFalse` | `params.correct` is `"true"`/`"false"`; clicks the first/second `.h5p-true-false-answer` button, then Check |
| `H5P.Blanks` | Parses `*answer*`, `*alt1/alt2*` and `*answer \+feedback \-feedback*` markers from `params.questions`, fills `.h5p-text-input` fields, then Check |
| `H5P.DragText` | Drives the live H5P.DragText instance: `inst.drop(draggable, droppable)` matching draggable text to dropzone text |
| `H5P.DragQuestion` | Drives the live H5P.DragQuestion instance: `correctDZs` map + `draggable.addToDropZone(index, element, zone)` |
| `H5P.MarkTheWords` | `params.textField` `*marked*` words; clicks matching `span.h5p-word-selectable` |
| `H5P.Summary` | For each panel, the correct claim is `summaries[i].summary[0]`; clicks the matching `li` in the visible `ul.h5p-panel` |
| `H5P.SingleChoiceSet` | Picks `choices[i].answers` where `correct`, matches `.h5p-sc-alternative` by text, handles autoadvance and Next button |
| `H5P.QuestionSet` | Walks sub-questions (`params.questions[i].library`), runs the matching solver, clicks Next between questions |
| `H5P.Crossword` | Drives the live `content.table.cells` grid: `cell.getSolution()` → `cell.setAnswer(letter)` for every cell, then Check once |
| `H5P.Flashcards` | Reads `options.cards[].answer` (first `/` alternative, `\/` for a literal slash), fills each card's `.h5p-textinput`, clicks its Check button, and advances with `instance.next()` |
| `H5P.InteractiveBook` | Walks `chapters[i].instance` and solves each sub-instance (Blanks, Crossword, Column, etc.) |
| `H5P.Column` / `H5P.RowColumn` | Flattens `getInstances()` and solves each child instance |

For any other library the solver reports `no solver for <library> — try "Show solution"`, and Show solution prints the offline answer summary for the libraries it knows.

## Architecture

- `content/common.js` — `makeKit(win)`: DOM helpers bound to a target window (visible check, synthetic mouse events, click, drag simulation, text input setter, button finder, blank-marker parser).
- `content/solver.js` — one solver per H5P machine name. Reads `H5PIntegration.contents[...].jsonContent` (Moodle `core_h5p` stores the filtered parameters there as a JSON string; plain H5P uses `json`). Walks same-origin and `about:blank` child frames itself from the top frame, because Moodle's activity page nests the content in a written `about:blank` iframe.
- `content/panel.js` — top-frame dock UI (Solve / Show solution / Auto / log), Alt+Shift+S hotkey, listens for popup messages, auto-runs after 1.5 s when Auto is on.
- `popup/` — toolbar popup: Solve, Show solution, auto-solve toggle, status.
- `icons/icon.svg` — icon.

`common.js` and `solver.js` are declared in the manifest with `"world": "MAIN"`, `"all_frames": true`, `"match_about_blank": true`, `"run_at": "document_start"`: they need the page's real `H5PIntegration`, `H5P.instances` and live H5P instance objects, which are not visible from the isolated content-script world. `panel.js` stays isolated and talks to the solver over `window.postMessage` (`{__h5psolve:'cmd'}`, answers `{__h5psolve:'report', tree, ok, logs}`).

Because the extension matches all HTTP(S) pages, Firefox asks for access to all sites at install. On pages with no H5P content the dock script exits immediately; the MAIN-world helper only wraps `H5P.newRunnable` if an `H5P` global appears.

**QuestionSet and nested child instances.** `H5P.QuestionSet` / `H5P.InteractiveBook` / `H5P.Column` build sub-questions with `H5P.newRunnable`, which does not add them to `H5P.instances`. At `document_start`, `common.js` polls briefly until `window.H5P` exists, wraps `H5P.newRunnable`, tags each returned instance with `libraryInfo.machineName` if missing, and keeps them in `window.__h5psolveRegistry`. `listInstances(win, machine)` reads both `H5P.instances` and that registry. The `DragText` solver then restricts to instances whose `$taskContainer` is visible, so only the current sub-question gets pieces dropped into it before `Tarkista` is clicked.

## Notes

- The solver clicks the exercise's own Check button, so attempts are graded through the site's normal flow.
- Text-match fallback order: exact normalised text, then substring, then index pairing when counts match.
- Re-running Solve after a question is checked may not re-grade immediately if H5P is showing feedback; use **Retry** in H5P or reload the activity to start clean.
- `H5P.DragQuestion` relies on the instance's own `draggables` / `correctDZs` maps and `addToDropZone` API; if a future H5P version renames them the log says `cannot read instance maps`.
- `H5P.Crossword` relies on `inst.content.table.cells[row][column]` with `getSolution()` / `setAnswer()`; the overlay letters are drawn from the same live cells and never call `setAnswer`.
- `H5P.Flashcards` relies on `inst.options.cards` plus the rendered `.h5p-card` inputs and `.h5p-theme-check` buttons; advancing calls `inst.next()` to clear the 3.5 s auto-advance timer.
- Nested containers (`InteractiveBook`, `Column`, `RowColumn`) are discovered through `chapters[i].instance` and `getInstances()`, in addition to the `H5P.newRunnable` registry.
- Cross-origin content iframes are not walked.
- The extension has no network calls; everything runs locally against the page DOM and H5P instance state.
