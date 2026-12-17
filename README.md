# Moodle H5P Autosolver (Firefox)

Autocompletes H5P exercises on Moodle (`mod_h5pactivity` and `mod_hvp`) and other H5P pages.

## Install (temporary add-on)

1. Open Firefox → `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and pick `manifest.json` in this folder.
3. Open any H5P exercise on a Moodle site or standalone H5P page.

Temporary add-ons unload when Firefox closes. For a permanent install, sign the extension with `web-ext sign` (AMO account required) or use a developer build with `xpinstall.signatures.required = false`.

Firefox 142+.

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
- Nested containers (`InteractiveBook`, `Column`, `RowColumn`) are discovered through `chapters[i].instance` and `getInstances()`, in addition to the `H5P.newRunnable` registry.
- Cross-origin content iframes are not walked.
- The extension has no network calls; everything runs locally against the page DOM and H5P instance state.
