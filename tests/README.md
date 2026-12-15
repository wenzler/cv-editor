# CV Editor DOM Tests

Zero-dependency browser DOM tests for the CV editor. They run the real `index.html` + `app.js` in headless Chromium, drive the UI with DOM events, and assert on rendered DOM + persisted `localStorage`.

## Run

From the repo root:

```bash
node tests/run-dom-tests.mjs
# or
npm test
```

The runner:
- serves the repo over a local static HTTP server (needed for ES/module and same-origin iframe loading)
- launches headless Chromium with `--no-sandbox --disable-gpu`
- opens `tests/harness.html?autorun=1`
- collects JSON results POSTed back by the harness
- prints a pass/fail summary and machine-readable JSON (`JSON_RESULTS_START`/`JSON_RESULTS_END`)
- exits non-zero on any failure

### Environment options

- `CVEDITOR_CHROME=/path/to/chrome` (or `CHROME_PATH` / `PUPPETEER_EXECUTABLE_PATH`) to override browser discovery.
- `CV_TEST_TIMEOUT_MS=60000` to adjust the overall timeout.
- `CV_TEST_VERBOSE=1` to stream Chromium stdout/stderr.

## Files

- `tests/run-dom-tests.mjs` - Node runner (server + Chromium + result collection).
- `tests/harness.html` - browser harness page; loads the app in an iframe.
- `tests/tests.js` - test cases.

## How tests work

Each test creates a fresh iframe pointing at `../index.html` and clears `localStorage` before load, so tests start from the sample CV state. Tests use real DOM events (`input`, `change`, `click`) and wait for async UI work (`requestAnimationFrame`, debounced persistence where needed).

Helpers in `tests.js`:
- `createAppFrame()` / `cleanupFrame()` - fresh app instance per test.
- `waitFor(fn, {timeout,label})` - polling wait.
- `dispatchInput(el, value)` / `dispatchChange(el, value)` / `click(el)` - event helpers.
- `getStorage(win)` / `activeVariant(db)` - read persisted app DB (`cv-editor-db-v2`).

## Adding a test

Add a `test('name', async () => { ... })` block in `tests/tests.js`.

Guidelines:
- Use a fresh frame (`createAppFrame`) so state is isolated.
- Prefer asserting persisted state (`cv-editor-db-v2`) for structural changes; the app persists structural edits via `persistNow()`, but text inputs use debounced save (wait ~300ms or use `waitForPersist`).
- For add/move actions that call `requestAnimationFrame` or smooth scroll, add a small `sleep(100-200)` or `waitFor(...)`.
- Keep selectors tied to stable attributes/classes in the app (`#btnOpenAddSection`, `.section-card[data-section="work"]`, `.entry-card`, `[data-preview-section="..."]`).
- Clean up is automatic, but avoid leaving dangling timers/promises.
