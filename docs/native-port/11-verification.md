# 11. Verification and benchmarks

**Goal.** Every port is proven to give the same answers as the code it replaces, to be faster (or needed for another
stated reason), and to work in the real app: in `tauri dev` **and in a packaged build**, on Windows and Linux.

**Size M, then ongoing.** Proves that B1, B2 and B3 (the README's three bottlenecks) are really removed.

## 1. Parity: same answers as the website

- **The JavaScript is the oracle.**
  - A Node script imports the vendored function, runs it on fixtures, and saves its output as JSON:
    `scripts/parity/<area>/*.json`.
  - The native implementation's test (Rust `#[test]`, or pytest for Python steps) reads the same fixtures and compares.
- **Tolerances:** exact for integers and strings; 1e-9 relative for deterministic floating point; stated per test for
  fitted or randomised results (compare metrics, not weights).
- **The engine** was checked once with 23 SQL type queries (3 December). The script `parity.mjs` is still in the
  scratchpad; its native half (a small Rust program that ran a JSON list of queries through `engine.rs` and wrote each
  result as Arrow) was removed with the scratch crate on 4 December. First step of this plan: recreate it inside the
  repository (an ignored test or example in `src-tauri`) and move the script to `scripts/parity/engine.mjs`.
  - Known differences: `INTERVAL` columns, and seeded samples above about 120,000 rows (docs/mvs/decisions.md D-11).
  - **Done 4 December:** `scripts/parity/engine.mjs` (+ `bench`), native half `src-tauri/src/domain/studio/engine_parity.rs`
    (an ignored test run through cargo). 23 of 23 identical or known. The real-window helpers are in `scripts/real/`
    (`lib.mjs`, `cdp.mjs`, test configuration, `run-packaged.ps1`, README) and the benchmarks in `scripts/bench/`.
- **The parity scripts in `scripts/parity/`** (run them after a change to the web code they read, then `npm run studio:sync -- --accept`):
  `engine.mjs` (native engine against DuckDB-WASM), `prep-sql.mjs` with `prep-sql-cases.mjs` (each PrepFlow / Transform step that folds to SQL:
  JavaScript = DuckDB-WASM, and it writes the fixtures `src-tauri/tests/fixtures/prep_sql_cases.json`, which the Rust test
  `prep_steps_fold_to_the_same_rows_natively` holds the native engine to, and `prep_pandas_cases.json`, which `prep-pandas.py` runs in a real pandas),
  `analytics-golden.mjs` and `analytics-cases.mjs` (the Rust text and vision ports), `formats-golden.mjs` (the file-format readers), `classical.mjs`.

## 2. Benchmarks: faster, by how much

- Scripts move from the scratchpad into `scripts/bench/`: `loadtime.mjs` (module open and switch), the engine suite
  (`scripts/parity/engine.mjs bench`), the in-app engine runs (`real-engine.mjs`, `real-engine-native.mjs`), IPC throughput (`real-ipc.mjs`),
  start-up (`startup.mjs`) and the training engines (`train-engines.mjs`). Each plan adds
  its own.
- **Always measure both builds.** A debug build under-states native speed. Record the release-build number as the one
  that counts.
- Record results in `docs/mvs/spikes.md`, giving the date, the build, the machine and the data size.

## 3. The real app

**Run a separate test instance,** so the user's own `tauri dev` is never disturbed:
- Vite on port 5199 with file watching off (`--config` pointing at a copy of `vite.config.ts` with
  `server.watch: null`). Otherwise other sessions' edits hot-reload the test window mid-test.
- The app built with `TAURI_CONFIG` = a test configuration with its own identifier, then copied out of the target
  folder and run with:
  - `DLWAY_TEST_INSTANCE=1`;
  - its own `DLWAY_HOME`;
  - `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333 --remote-allow-origins=*"`.

**Drive it over the DevTools protocol.** Frame code runs in the Studio frame's execution context. Dev module URLs are
relative to `src/` (`/store/index.ts`).

**Packaged build** (`cargo build --features tauri/custom-protocol` after `npm run build`, or `npm run build:tauri`):
- assets are embedded and the security policy applies;
- the browser profile is fresh, so first-run dialogs appear: skip them by their buttons.

Run every plan's acceptance in both.

**Traps found so far:**
- **No security policy under `tauri dev`.** A packaged app could not write files (`ipc:` missing from `connect-src`).
- **Vite lists `public/` once at start.** Restart it after adding files there.
- **A button labelled "Close" also matches the window's close button,** and clicking it quits the app.
- **With "modules open as pages", clicking an activity icon twice toggles the page closed.** Open modules with
  `openStudioModule` in scripts.
- **Data Hub rows are not `<tr>` elements.** Find them by text.
- **Radix menus ignore synthetic clicks.** Use real mouse input (`Input.dispatchMouseEvent`).
- **Other sessions edit the tree.** Re-read before editing; restart the test server after their edits if needed.

**Never run.** The 4 December audit found most module and IDE acceptance checks never run through. They are the rows
marked "Not checked" in the tables at the end of each plan in `docs/mvs/` and `docs/mvs/modules/`
([../mvs/STATUS.md](../mvs/STATUS.md)). When one passes or fails, write the date and result in its row. Run a module's
rows before porting it, so the port has a known starting point.

## 4. Linux

Run the Rust tests in WSL (Ubuntu 24.04) for every new Rust module. The app itself on a Linux desktop is still
untested: docs/mvs/06-linux.md.

## 5. Before calling a plan done

- Parity tests green.
- Benchmark recorded (release build).
- Acceptance passed in the real window **and** a packaged build.
- `npm test`, `npm run typecheck`, `npm run studio:check`, `npm run build` and `npm run studio:smoke` green.
- `cargo test --lib` for the touched modules, on Windows and in WSL.
- Docs updated: the plan's step table, `docs/mvs/spikes.md`, `docs/mvs/decisions.md` for any decision taken.
