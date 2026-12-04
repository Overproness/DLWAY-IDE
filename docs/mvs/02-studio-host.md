# 02 — Studio host (P1)

> **Audit, 4 December 2026.** The host is built and all ten modules open. Missing: override contract tests, the upstream changes, the size budget, the project tree and Explorer menus, and reading or writing the web's project files. Item by item in [STATUS.md](STATUS.md). All items: [STATUS.md](STATUS.md).

How the web Studio's code gets into the IDE and runs there. This is the foundation every module plan stands on. Estimate: **about 38 developer-days**, sprints S1–S4: developer A about 25 (sync tool, build, router, identity, host, binding, tests), developer B about 13 (spikes, file polyfill with N-1, theme, runtimes and CSP, size budget).

Read [00-master-plan.md](00-master-plan.md) §3–4 first: the decision (vendor, override the seams) and the target layout are explained there.

| ID | Task | Estimate |
|---|---|---|
| H-0 | Spikes: prove the risky assumptions in week 1 | 3 d |
| H-1 | `studio-sync`: the vendoring tool | 4 d |
| H-2 | First vendor drop | 1 d |
| H-3 | Dependencies and assets | 2 d |
| H-4 | Shims for Next.js and `process.env` | 1.5 d |
| H-5 | Build configuration: resolver plugin, tsconfig, architecture check | 2.5 d |
| H-6 | Override contract tests | 1 d |
| H-7 | Theme and styles | 3 d |
| H-8 | File System Access polyfill and storage overrides | 4 d (+ N-1 in Rust) |
| H-9 | Desktop API router (skeleton and local routes) | 2 d |
| H-10 | Identity, plans, analytics, feature map | 1.5 d |
| H-11 | Upstream enabling changes in `DLWAY/` | 2 d |
| H-12 | Runtimes, workers and CSP | 2 d |
| H-13 | StudioHost, Studio tabs, DLWAY side bar, commands | 4 d |
| H-14 | Project binding (folder ⇄ Studio project) | 2 d |
| H-15 | Size and performance budget | 1 d |
| H-16 | Test harness | 1.5 d |

---

## H-0 Spikes (3 d, week 1)

Each spike is a throwaway branch with a yes/no answer written into `docs/mvs/spikes.md`. If one says no, the plan changes before anyone builds on it.

| # | Question | How to test | If no |
|---|---|---|---|
| S-1 | Does WebView2 (in our Tauri build) give us WebGL2, WebGPU, OPFS, module Web Workers, `@scope` CSS, and WASM under our CSP with `'wasm-unsafe-eval'`? | A test page in the dev build probing each API; DuckDB-WASM `SELECT 42` | WebGPU: TF.js falls back to WebGL (fine). Others: stop and rethink |
| S-2 | Can DuckDB-WASM read a 2 GB local Parquet file through a URL on Tauri's asset protocol with HTTP range requests, without loading it whole? | `registerFileURL` with `convertFileSrc(path)`; watch process memory while `SELECT count(*)` and a filtered query run | Read through the polyfill with a size cap (1 GB) and a clear message; move native DuckDB earlier |
| S-3 | Do Tailwind 4 utilities + preflight inside `@scope (.dlway-studio)` render a shadcn dialog, select and popover correctly, portalled, without changing any IDE surface? | Vendor `components/ui/{button,dialog,select,popover}.tsx` into a test tab | Prefix-free fallback: load preflight unscoped but only while a Studio tab is open (worse) |
| S-4 | Can the WebView open a WebSocket to a Jupyter Server on `127.0.0.1:<port>` started by Rust, with a token and `allow_origin` set to our origin? | Rust spawns `python -m jupyter_server`; the page runs `print(1)` through `lib/runtime/jupyter/*` | Relay the kernel channel through Rust (`tokio-tungstenite` is already a dependency) |
| S-5 | Do the dashboard's `srcdoc` chart frames run D3 from a local `/runtime-assets/...` copy under the app CSP? | Vendor one chart generator; render a bar chart offline | Inline D3 into the frame's `srcdoc` |
| S-6 | **Done 1 Dec: `dragDropEnabled` is now `false`; check the result.** Do files dragged from Windows Explorer reach the Studio's drop zones (`components/studio/datahub/DropZone.tsx`)? Tauri 2 intercepts OS file drops by default (`dragDropEnabled` is on and the IDE never sets it), so the WebView gets no HTML5 `drop` with files | Set `"dragDropEnabled": false` on the main window; drop a 1 GB CSV on the Data Hub; check the `File` is lazy (memory flat) | Keep Tauri's handling, listen to `onDragDropEvent` in the host and import by path through the polyfill |
| S-7 | Does the Studio run in **WebKitGTK** on Ubuntu 24.04: window paints (with `WEBKIT_DISABLE_DMABUF_RENDERER=1` on NVIDIA), DuckDB-WASM under the CSP, TF.js WebGL, module workers, `@scope`, OPFS? | See [06-linux.md](06-linux.md) §5 | Each missing piece becomes best effort on Linux |
| S-8 | Can the bundled **uv** create a venv with a downloaded Python 3.12 into `~/.dlway/python` and install `numpy` on Windows and Linux, with no Python on the machine? | `uv python install 3.12`, `uv venv`, `uv pip install numpy` with `UV_PYTHON_INSTALL_DIR`/`UV_CACHE_DIR` set | Fall back to python.org installers (Windows) and the system Python (Linux) for the MVS |

## H-1 `studio-sync`: the vendoring tool (4 d)

`scripts/studio-sync.mjs`, run as `npm run studio:sync`. It is the only thing that writes `src/studio/vendor/`.

**Inputs**: `src/studio/manifest.json`:

```jsonc
{
  "web": "../DLWAY",                         // or env DLWAY_WEB_DIR
  "entries": [                               // what the desktop renders or calls
    "components/studio/DataHub.tsx",
    "components/studio/PrepFlowPanel/index.tsx",
    "components/studio/ModelBuilder.tsx",
    "components/studio/experiments/ExperimentsView.tsx",
    "components/studio/Pipelines.tsx",
    "components/studio/Dashboard.tsx",
    "components/studio/Deployment.tsx",
    "components/studio/FineTune.tsx",
    "components/studio/Research.tsx",
    "components/studio/jobs/JobCentre.tsx",
    "lib/studio/views.ts", "lib/studio/projectRequests.ts", "lib/studioNavigation.ts",
    "lib/project-store.ts", "lib/jobs/runner.ts",
    "lib/portable/export.ts", "lib/portable/read.ts", "lib/portable/importRuns.ts"
  ],
  "alsoCopy": ["app/globals.css", "components/ui/**", "lib/content/docPages.ts", "__tests__/setup.ts"],
  "tests": "__tests__/**",                   // copied only if every import of the test is inside the vendored set
  "public": ["duckdb/", "pdfjs/", "schemas/", "samples/", "examples/", "runtime-assets/", "deploy-runtime/",
             "tfjs-worker.js", "pyodide-worker.js", "js-sandbox-worker.js", "papaparse.min.js", "icon-packs/"],
  "serverOnly": ["next/server", "next/headers", "node:*", "firebase-admin", "mongoose", "mongodb", "stripe",
                 "nodemailer", "bcrypt", "pg", "mysql2", "mssql", "snowflake-sdk", "@google-cloud/*", "ws"],
  "exclude": ["app/api/**", "components/marketing/**", "lib/analytics/server/**"]
}
```

**What it does**, in order:

1. Reads the web repo's commit (`git rev-parse HEAD`) and refuses a dirty tree unless `--allow-dirty` (then records `dirty: true`).
2. Builds the import closure of `entries` with the **TypeScript compiler API** (`ts.resolveModuleName` with the web's `paths`), both runtime and type-only imports, plus `new Worker(new URL(…, import.meta.url))` and `import.meta.glob`. (The sizing script [scripts/closure.mjs](scripts/closure.mjs) uses regular expressions and is not precise enough for this.)
3. For each file in the closure that imports a `serverOnly` module: if an override exists at the same path under `src/studio/desktop/overrides/`, fine; otherwise **fail** with the list, so nobody ships a server import by accident.
4. Copies the closure, `alsoCopy` and qualifying tests to `src/studio/vendor/` (deleting files that left the closure), and the `public` items into `src/public/` (failing on a name clash with the IDE's own `src/public/assets`, `codicons`, `vs`). Then copies `src/studio/desktop/public-overrides/*` over the public items (the desktop's own `pyodide-worker.js`, H-12) and records them like source overrides, with the base hash of the web file each one replaces.
5. Writes `src/studio/VENDOR.json`: web commit, date, every vendored file with its sha256, and for every override the sha256 of the web file it replaces **at the time the override was written** (`overrides.<path>.base`).
6. **Stale overrides**: if a replaced web file's hash differs from its recorded base, print "override stale: <path> (web changed since the override was written)" and exit 1 unless `--accept-stale`. Reviewing the web diff and updating the base hash (`--rebase-override <path>`) is a normal sync task.
7. **npm diff**: collects every package the closure imports, compares with the IDE's `package.json`, prints the `npm install name@<web version>` lines needed, and exits 1 if any are missing.
8. Prints a summary: files added/changed/removed, lines, new overrides needed, new npm packages, new `/api/*` routes reached (each must exist in the desktop router, H-9).

**Other modes**:

- `npm run studio:check` (CI): recompute hashes of `src/studio/vendor/**` and compare with `VENDOR.json`; fails if anyone hand-edited vendored code.
- `--dry-run`: report only.
- `--entries-only <name>`: sync a subset while debugging.

**Tests**: the tool's resolver and hash/stale logic against a small fake web tree in `scripts/__tests__/fixtures/`.

## H-2 First vendor drop (1 d)

- [ ] Run the sync at the web commit current in S1 (`2da7e7f7` was `HEAD` on 2026-12-01). Expect about 2,000–2,300 files.
- [ ] Commit `src/studio/vendor/`, `src/public/` additions and `VENDOR.json` in **one commit with no other change**, so later syncs show as clean diffs.
- [ ] Record the sync in `docs/mvs/sync-log.md` (date, web commit, files, stale overrides, notes).
- [ ] Policy: one sync per sprint, at the start, by whoever owns H-tasks that sprint; ad-hoc syncs only to pick up a fix.

## H-3 Dependencies and assets (2 d)

- [ ] Install what the sync reports, pinned to the web's versions. Known list from the closure on 2026-12-01: `@duckdb/duckdb-wasm`, `@huggingface/hub`, `@huggingface/transformers`, `@tensorflow/tfjs`, `onnxruntime-web`, `@xyflow/react`, `apache-arrow`, `hyparquet`, `hyparquet-compressors`, `papaparse`, `xlsx`, `h5wasm`, `netcdfjs`, `avsc`, `geotiff`, `pdfjs-dist`, `mammoth`, `tesseract.js`, `fflate`, `fast-xml-parser`, `sql.js`, `zod`, `@tanstack/react-virtual`, `cmdk`, `sonner`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react` (already), `framer-motion`, `react-resizable-panels`, `react-rnd`, `react-colorful`, `recharts`, `html-to-image`, `topojson-client`, `us-atlas`, `world-atlas`, `@tmcw/togeojson`, `turndown`, `@mozilla/readability`, `utif2`, `picomatch`, about twenty `@radix-ui/react-*` packages, and `tailwindcss` + `@tailwindcss/vite` (dev).
- [ ] Packages the closure reaches but the desktop must not load (`@azure/msal-browser`, `firebase`, `isomorphic-git`, `@isomorphic-git/lightning-fs`): satisfy with overrides of the importing files (H-10, modules/22) rather than installing them, if the importers are few; otherwise install and never call.
- [ ] Version conflicts with the IDE: `diff` (IDE 8, web 9), `vitest` (IDE 3, web 4), `three` (IDE 0.183, web 0.185, not vendored). Move the IDE to the web's versions after checking its own uses compile; keep `reactflow` 11 (IDE) beside `@xyflow/react` 12 (Studio): different package names, no clash.
- [ ] Assets made by the web's `postinstall` (`scripts/postinstall-duckdb.mjs`, `postinstall-pdf.mjs`, `postinstall-tesseract.mjs`, `postinstall-tfjs.mjs`, `runtime-assets.mjs`): vendor those scripts to `scripts/studio-assets/`, point their output at `src/public/`, and run them from the IDE's `postinstall`. Pyodide, WebLLM and the GLM OCR model are **not** installed for the MVS (features off, H-10).
- [ ] Check `npm run build` still produces the IDE with the Studio code split into lazy chunks (H-15).

## H-4 Shims for Next.js and `process.env` (1.5 d)

`src/studio/desktop/shims/next/`:

| Module | Shim |
|---|---|
| `next/link` | An `<a>` that, on click, routes `/studio/...` paths to the Studio navigation bridge (H-13), `/docs/...` and `/tutorials/...` to the vendored docs (opened in the system browser at dlway.org for the MVS), and anything external through the opener plugin |
| `next/navigation` | `useRouter()` (`push`/`replace`/`back`/`refresh` → navigation bridge), `usePathname()` and `useSearchParams()` from the host's current Studio location, `redirect`/`notFound` throw a handled error |
| `next/dynamic` | `React.lazy` plus `Suspense` honouring `{ loading }`; `ssr` ignored |
| `next-themes` | `useTheme()` returns the IDE theme kind (`light`/`dark`); `setTheme` changes the IDE theme |
| `next/server`, `next/headers` | Not shimmed: reaching them means a server file leaked into the closure; the sync fails (H-1 step 3) |

`process.env.NEXT_PUBLIC_*`: the closure reads 18 of them. Add a `define` block to `vite.config.ts` (generated by the sync into `src/studio/desktop/env.generated.ts` and imported by the config) that sets each one to a literal: `NEXT_PUBLIC_DUCKDB_BUNDLE`, `NEXT_PUBLIC_STUDIO_RUNTIME_ASSET_BASE`, `NEXT_PUBLIC_OWN_COPY_BASES` to the local asset paths; the Firebase, Google Drive, Microsoft and HF OAuth ids to `undefined` (features off); `NEXT_PUBLIC_DLWAY_OFFLINE_DEV` to `undefined`. `process.env.NODE_ENV` is defined from Vite's mode.

## H-5 Build configuration (2.5 d)

**Vite** (`vite.config.ts`): a small plugin, `src/studio/desktop/build/studioResolver.ts`:

- For an import whose importer is under `src/studio/`: `@/x` resolves to `src/studio/desktop/overrides/x` if that file exists (any of `.ts`, `.tsx`, `/index.ts`), else `src/studio/vendor/x`.
- A **relative** import from a vendored file is resolved normally, then, if the result is under `vendor/`, redirected to the matching path under `overrides/` when one exists. (Without this, a web file importing `./storage` would bypass the override.)
- `next/*` and `next-themes` resolve to the shims.
- Add `@tailwindcss/vite` with its scanning limited to `src/studio/` (H-7).
- `worker: { format: 'es' }` for the Studio's module workers.
- Keep the existing `manualChunks`; add none for the Studio (let Rollup split by dynamic import, H-15).

**TypeScript**:

- The IDE's `tsconfig.json` excludes `src/studio/`.
- New `tsconfig.studio.json`: `strict: true`, `allowJs: true`, `isolatedModules: true`, `jsx: react-jsx`, `moduleResolution: bundler`, `incremental: true`, `paths: { "@/*": ["./src/studio/desktop/overrides/*", "./src/studio/vendor/*"], "next/link": [...shim], ... }`, `include: ["src/studio/**/*", "src/application/studio/**/*"]`. It does **not** use the IDE's `verbatimModuleSyntax` and `erasableSyntaxOnly`, which the web code does not follow.
- `npm run typecheck` runs both projects; `npm run studio:typecheck` runs only the Studio one (it is the slow one).

**Architecture check** (`scripts/check-architecture.mjs`):

- Add `src/studio/vendor/**` and `src/studio/desktop/**` to the checked folders, allowing `invoke`/`@tauri-apps/api` only in `src/studio/desktop/platform/**`.
- Forbid IDE code (`src/components/**`, `src/store/**`, `src/application/**`) from importing `src/studio/vendor/**` or `src/studio/desktop/**` except through `src/application/studio/` with dynamic `import()` (keeps the Studio out of the IDE's start-up bundle).

## H-6 Override contract tests (1 d)

For every file under `src/studio/desktop/overrides/`, the sync generates `src/studio/desktop/__tests__/contracts.generated.ts`:

```ts
import type * as Web from '../../vendor/lib/dataHub/storage/opfs';
import type * as Desk from '../overrides/lib/dataHub/storage/opfs';
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const opfs: Same<typeof Web, typeof Desk> = true;
```

`studio:typecheck` fails if an override's exports drift from the web original's. Overrides may add exports, never drop or retype them.

## H-7 Theme and styles (3 d)

> **Changed after spike S-3 (1 Dec):** the Studio runs in a same-origin iframe (`src/studio.html`), so the scoped preflight and portal container below are not needed; the theme bridge writes the IDE's colours into the frame (`src/studio/desktop/host/theme.ts`). See [spikes.md](spikes.md).

**`src/studio/desktop/theme/studio.css`**, imported by the StudioHost chunk only:

```css
@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/utilities.css" layer(utilities);
@source "../../vendor";                 /* scan only Studio code for classes */

@scope (.dlway-studio) {
  /* contents of tailwindcss/preflight.css, so resets apply only inside Studio surfaces */
}

/* app/globals.css from the vendor folder, with `@import "tailwindcss"` and the
   landing-page rules removed (the sync writes this file: theme/web-globals.generated.css) */
@import "./web-globals.generated.css";

.dlway-studio { font-family: var(--font-ui); font-size: 13px; color: hsl(var(--foreground)); background: hsl(var(--background)); }
```

**Theme bridge** (`theme/themeBridge.ts`): the web's components read shadcn variables (`--background`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`, `--chart-1…5`, plus DLWAY tokens; `globals.css` has 171 custom-property declarations across its light and dark sets) as HSL triplets. On start and whenever the IDE theme changes (`src/theme_engine.ts` / `application/theme`):

1. Read the IDE's resolved colours from `getComputedStyle(document.documentElement)` (`--vscode-editor-background`, `--vscode-foreground`, `--vscode-focusBorder`, `--vscode-button-background`, `--vscode-input-background`, `--vscode-panel-border`, `--vscode-errorForeground`, `--vscode-descriptionForeground`, `--vscode-list-hoverBackground`, …).
2. Convert each to an `H S% L%` triplet and set the shadcn variables on every `.dlway-studio` root.
3. Toggle `.dark`/`.light` on those roots from the theme kind (the web's `@custom-variant dark` and its `.dark` rules depend on it).
4. Keep DLWAY's brand accents (iris violet primary) as the `--primary` default when the IDE theme is the DLWAY default theme; follow the theme's button colour otherwise.

**Portals**: Radix renders dialogs, popovers and menus into `<body>`, outside `.dlway-studio`. The host appends `<div id="dlway-studio-portals" class="dlway-studio">` to `<body>` and wraps every Studio view in the web's own `PortalContainerProvider` (`components/ui/portal-container.tsx`) pointing at it, so portalled content gets the scoped styles and variables. Z-index: the portal container sits above the IDE's overlays (`--z-panel-overlay` is 900).

**Fonts and density**: the web is designed at 14–16 px; the IDE at 12–13 px. Start with `font-size: 13px` on `.dlway-studio` and adjust in QA. Do not restyle vendored components.

**Acceptance**: with the Dark+, Light+ and DLWAY default themes, a dialog, a select, a toast and the Data Hub table follow the theme; no IDE surface changes appearance when a Studio tab opens (screenshot diff of the explorer, tabs and status bar before/after).

## H-8 File System Access polyfill and storage overrides (4 d)

The web reaches the disk through the File System Access API (folders picked with `showDirectoryPicker`, handles kept in IndexedDB) and keeps dataset bytes in OPFS. Implement that API over Rust once, and the web's disk code works unchanged.

**`src/studio/desktop/platform/fs/`** (calls the Rust `fsx_*` commands, N-1):

| Web API | Desktop implementation |
|---|---|
| `window.showDirectoryPicker()` | Tauri dialog (folder) → `TauriDirectoryHandle(path)` |
| `window.showOpenFilePicker({ types, multiple })` | Tauri dialog (files, filters from `types`) → `TauriFileHandle[]` |
| `window.showSaveFilePicker({ suggestedName, types })` | Tauri save dialog → `TauriFileHandle` (created on first write) |
| `handle.kind`, `name`, `isSameEntry()` | from the path |
| `queryPermission()` / `requestPermission()` | `"granted"` inside the workspace roots, `~/.dlway/studio/` and paths the person picked this session; otherwise a native confirm once |
| `dir.getDirectoryHandle(name, { create })`, `getFileHandle(name, { create })`, `removeEntry(name, { recursive })`, `resolve()`, `keys()`/`values()`/`entries()`/`for await` | `fsx_stat`, `fsx_list`, `fsx_mkdir`, `fsx_remove` |
| `file.getFile()` | `fsx_read` returning raw bytes (`tauri::ipc::Response`, no JSON/base64) → `File` with the real name, size, `lastModified` and MIME type |
| `file.createWritable({ keepExistingData })` → `write()` (data or `{type:'write'/'seek'/'truncate'}`), `seek()`, `truncate()`, `close()`, `abort()` | A Rust write session on a temp file in the same folder, renamed over the target on `close()` (atomic, as the spec intends) |

Install the pickers on `window` when the StudioHost loads. Do **not** polyfill `navigator.storage.getDirectory()`: the real OPFS stays for caches the web keeps there (browser checkpoints in `lib/ml/browserCheckpoints.ts` and `public/tfjs-worker.js`, download parts in `lib/net/downloads/`).

**Overrides that need it**:

| Web file | Why | Override |
|---|---|---|
| `lib/idb/diskHandles.ts` | Stores handles in IndexedDB by structured clone; a polyfill object loses its methods when cloned | Store `{ path }`; rebuild a `TauriDirectoryHandle` on read |
| `lib/dataHub/storage/opfs.ts` (`openScratch`) and `lib/dataHub/storage.ts` | Dataset blobs live in OPFS, inside the WebView profile, invisible to Python and git | Root them at `<project>/.dlway/blobs/` (projects stay self-contained); write `.dlway/.gitignore` with `blobs/` |
| `lib/studio/folderSupport.ts` | Says whether folders are supported | Always yes |
| `lib/storage/browserBreakdown.ts`, `lib/dataHub/quota.ts` | Quota is the browser's | Report free disk space of the project's drive (`fsx_disk_free`) |

**Downloads**: the web saves files by clicking an `<a download>` on a blob URL, through `lib/download.ts` `downloadBlob()` (14 importers) and directly in about 50 other files. In WebView2 that goes to the browser's own download manager with no say over the folder. The host adds one capture-phase click listener on `document`: a click on an anchor with a `download` attribute and a `blob:`/`data:` URL is cancelled, the blob is fetched, and the person gets a native "Save as" dialog (defaulting to the project folder) through the polyfill's `showSaveFilePicker`. As a backstop, Rust registers the webview's `on_download` handler and sends anything that still reaches it to the project's `exports/` folder with a toast.

**Large files**: `getFile()` reads the whole file through IPC. For files above a threshold (start at 256 MB), the Data Hub registers them with DuckDB by URL (`convertFileSrc` on the asset protocol, range reads, spike S-2) instead of as a `File`. Above 1 GB without S-2 passing: refuse with "This file is too large for the MVS's in-app engine; open it with Python (notebook) instead", and log it for the native-DuckDB work.

**Not supported in the MVS**: posting handles to workers (structured clone again). Audit: `lib/dataHub/integrity/versionScan.ts` posts `{ input, deep }` to its worker; check `input` holds no handle. The sync's step 8 lists every `postMessage` site in the closure for this audit.

## H-9 Desktop API router (2 d here; the Rust handlers are 03)

Web code calls `fetch('/api/studio/…')` in at least 21 places directly (not through one helper), plus `/api/auth/*`, `/api/user/me`, `/api/analytics`, and Jupyter's `/api/kernels` paths.

**Interception**: when the StudioHost loads it wraps `window.fetch`: a request to the app's own origin whose path starts with `/api/` goes to `desktopApi.handle(request)`; everything else goes to the real `fetch`. Requests from Web Workers are not intercepted (audit: no worker calls `/api/` today; the sync's step 8 lists any that appear).

**Router** (`src/studio/desktop/api/`): a table of `{ method, pattern, handler }`; each handler takes a `Request` and returns a `Response`. Streaming responses (AI relay, Jupyter output) are `ReadableStream`s fed by a Tauri `Channel`. An unmatched route returns `501` with `{ error: "This feature is not available in DLWAY Desktop yet." }` so the web's error handling shows a sentence, not a crash.

| Web route | MVS | Handler |
|---|---|---|
| `auth/*`, `user/me` | Yes | Local: the single local user (H-10) |
| `analytics`, `feedback`, `contact`, `waitlist`, `stripe/*`, `admin/*` | Yes | Local: `204`, nothing sent |
| `studio/kaggle/credential`, `credential/test`, `datasets/search`, `datasets/[owner]/[dataset]`, `datasets/download`, `datasets/download-range` | Yes | Web route ported to TS, network through `egress` with the key from the keychain (03 N-3, N-4) |
| `studio/huggingface/credential`, `models/search`, `models/detail` | Yes | Ported to TS; token in the keychain (03 N-5) |
| `studio/database/connections` (+ `[id]`, `test`, `schema`, `preview`, `count`, `aggregate`, `query`) | Yes (Postgres, MySQL, SQLite) | Rust drivers + ported TS handlers (03 N-6) |
| `studio/database/connections/[id]/write`, `writes`, `datasets/token`, `datasets/batch` | No | `501` |
| `studio/ai/settings`, `models`, `test`, `completion`; `studio/copilot`, `copilot/agent`, `copilot/web-fetch`, `copilot/web-search`; `studio/ai/agent/turn`, `agent/approvals` | Yes | Ported to TS on `egress`, provider and key from the IDE settings (03 N-7) |
| `studio/ai/policy`, `policy/members` | Yes | Local: "no company policy" |
| `studio/research/arxiv`, `research/ocr`, `research/task` | Yes | Ported to TS on `egress` and the AI relay (03 N-8) |
| `studio/runtime/jupyter` | Yes | TS handler talking to the local Jupyter Server directly (03 N-10) |
| `studio/extensions/marketplace` | No | `501` (the IDE has its own extensions) |

## H-10 Identity, plans, analytics and the feature map (1.5 d)

| Web file | Override |
|---|---|
| `lib/account-store.ts` | Always signed in as one local user (`id: "local"`, name from the OS user, no email), a constant access token `"desktop"`, `rehydrate()` resolves at once, sign-out does nothing |
| `lib/plans.ts` | Every limit off |
| `lib/analytics/` client entry (the file that posts to `/api/analytics`; the sync names it) | `track()` and friends do nothing |
| `lib/feedback.ts` | Opens the GitHub issues page in the browser |
| `lib/ai/policy-state.ts` / `components/studio/ai/AiFeatureGate.tsx` | AI features allowed when the IDE has a provider configured; otherwise the gate shows "Set up an AI provider in Settings" with a button to the IDE's AI settings |
| Cloud drive and Microsoft sign-in (`lib/cloudDrive/`, `@azure/msal-browser`, Firebase) | Provider registries return none; the Data Hub's "Add data" hides those sources |

**Feature map** (`src/studio/desktop/features.ts`): one object listing every web capability and whether the desktop offers it (`on`, `off`, `best-effort`), with the reason. Overrides and the host read it; QA uses it as the checklist of what to test. Initial values: accounts off, billing off, analytics off, cloud drives off, cloud buckets off, extensions marketplace off, company policy off, JS sandbox off, Pyodide off (Python goes to Jupyter), WebLLM off, GLM OCR off, device capture best-effort, Hugging Face OAuth popup off (token paste on).

## H-11 Upstream enabling changes in `DLWAY/` (2 d, web repo)

Small changes in the web repo that make the desktop simpler and cost the web nothing. Make them in S1–S2, then re-sync.

1. **Extract the shell's state from `StudioShell.tsx`** (most valuable). The 1,700-line shell owns the active project, the data registry (`dataRegistry`/`setDataRegistry`), the active dataset, the visited views, navigation events and the generated-code hand-off, and passes them as props to each view. Move that state into a hook, `lib/studio/useStudioShellState.ts`, used by `StudioShell` unchanged in behaviour. The IDE's host then uses the same hook instead of copying the logic.
2. **One accessor for `NEXT_PUBLIC_*`** (`lib/env.ts`), replacing the 18 scattered reads. The desktop overrides one file instead of a `define` list.
3. **One function for Studio API calls** (`lib/studioApi.ts`) used by the 21 raw `fetch('/api/studio/…')` sites. Optional while the fetch interceptor works; it makes the routes greppable.
4. **A "launch on desktop" hook point**: `lib/portable/desktop.ts` `launchDesktop()` is the only place "Scale to GPU" hands off. Keep it the only place (the desktop overrides it, modules/13).
5. **Type-only hubs**: where a small file imports a type from a heavy module (the reason `fromBuilderGraph.ts`'s type closure is 1,364 files), move the type to a `types.ts` beside it. Do these opportunistically when the sync's type closure is the problem.

## H-12 Runtimes, workers and CSP (2 d)

| Web runtime | Desktop MVS |
|---|---|
| `public/tfjs-worker.js` (TF.js training) | On. Served from `src/public/`; TF.js backends from local runtime assets |
| DuckDB-WASM (`lib/dataHub/engine/duckdb.ts`, `eh` bundle at `/duckdb/`) | On. Assets in `src/public/duckdb/` |
| `public/pyodide-worker.js` | **Replaced** by a desktop worker of the same name (`src/studio/desktop/public-overrides/pyodide-worker.js`, copied over the vendored one by the sync) that speaks the same five messages (`run`, `interrupt`, `parse-dataset`, `check-syntax`, `install`) but executes them on a kernel of the local Jupyter Server (03 N-10). The module code that spawns Pyodide directly (`lib/dataHub/pyodideBridge.ts`, `lib/ml/tune/pythonSession.ts`, `lib/ml/preprocessing/sandboxBridge.ts`, `lib/pipelines/ml/codeRun.ts`) then runs native Python unchanged. Pyodide itself is never downloaded |
| `public/js-sandbox-worker.js` | Off: it needs `'unsafe-eval'`, which the web grants per route (`proxy.ts` `SANDBOX_WORKER_CSP`) and Tauri cannot scope. A desktop stub of the same name (a public override) answers every request in the web worker's message format with "JavaScript steps are not available in DLWAY Desktop yet", so callers show a sentence instead of hanging |
| ONNX Runtime Web, transformers.js | On; model files from Hugging Face (CSP below) |
| `public/serial-worker.js`, WebUSB | Best effort |
| `public/webllm-worker.js`, `public/glm-ocr-worker.js` | Off |
| `public/sw.js`, `dlway-python-cache-sw.js` (service workers) | Never registered on the desktop (override the registration call) |

**CSP** (`src-tauri/tauri.conf.json` `app.security.csp`), additions only:

- `script-src`: `'wasm-unsafe-eval'` and `blob:`.
- `connect-src`: `ws://127.0.0.1:*` (Jupyter), `https://huggingface.co https://*.huggingface.co https://*.hf.co` (range reads, model files), `blob: data:`, the asset protocol origin (`asset:`/`http://asset.localhost`) for range reads.
- `img-src`, `media-src`: `blob:`.
- `frame-src`: `blob:` and `about:` for chart frames and the deployment preview.
- Nothing else. Kaggle, databases and AI providers are reached from Rust, not the WebView.

## H-13 StudioHost, Studio tabs, DLWAY side bar, commands (4 d)

> **Built 1 Dec** (iframe version): `src/studio/desktop/StudioApp.tsx`, `src/components/dlway/`, `src/application/studio/`. Still to do from this section: the project tree in the side bar and the Explorer context-menu entries.

**Loading**: IDE code reaches the Studio only through `src/application/studio/index.ts`, which `import()`s `src/studio/desktop/host/` on first use. Start-up of the IDE does not change.

**StudioHost** (`src/studio/desktop/host/StudioHost.tsx`), mounted once when the first Studio tab opens:

- Installs the fetch interceptor (H-9) and the file pickers (H-8); loads `studio.css`; starts the theme bridge (H-7).
- Calls the web's `initProjectStore()`, starts the web job runner (`lib/jobs/runner.ts`) and the pipeline scheduler (modules/15).
- Holds the shell state through `useStudioShellState` (H-11 item 1): active project, data registry, active dataset.
- Provides the portal container, the web's toaster (`sonner`) inside it, the tooltip provider.
- Listens to the web's navigation events (`OPEN_VIEW_EVENT` from `lib/studioNavigation.ts`, `PROJECT_REQUEST_EVENT` from `lib/studio/projectRequests.ts`) and turns them into IDE actions: open or focus a Studio tab, open a file, open settings.

**Studio tabs**:

- `EditorTab.type` gains `'studio'` with `studio: { view: StudioView, assetId?: string }` and `path: 'dlway://studio/<view>'` (`src/store/editorSlice.ts`, `src/store/types.ts`).
- `openStudioTab(view, opts)` in `src/application/studio/openStudioTab.ts`: one tab per view (focus it if open); later, one per dashboard or design.
- `Workbench.tsx`: when the active tab is a Studio tab, the editor area shows `StudioTabsHost`, which renders **every** open Studio tab and hides the inactive ones (`display: none`), because web views assume they stay mounted. Closing a tab unmounts its view.
- The split editor works with Studio tabs on either side (two views at once, e.g. Data Hub beside Dashboard).
- Each view gets its props from the shell state exactly as `StudioShell.tsx` passes them (`dataRegistry`, `onDataRegistryChange`, `sharedDataset`, `projectId`, `active`, `onGenerateCode`, …).

**DLWAY side bar** (`src/components/studio-shell/DlwaySidebar.tsx`, a new `dlway-view` in `ActivityBar.tsx` and `Sidebar.tsx`):

- "Modules": one row per module, opening its tab.
- "Project": a tree of the project's assets from the web project store (`getProjectAssets`, `subscribeProject`): Datasets (with versions), Recipes, Designs, Runs, Pipelines, Dashboards, Deployments, Research. Click opens the module with that asset selected (via `setActiveAsset` and the view's own selection events). Right-click: rename, delete, reveal in Explorer.
- Header: project name, Python environment (click to change, C-1), GPU state.
- When the open folder is not a DLWAY project: "Make this folder a DLWAY project" (H-14).

**Commands** (`src/commands.ts`, category `DLWAY`): Open Data Hub / PrepFlow / Model Builder / Experiments / Pipelines / Dashboard / Deployment / Fine-Tune / Research / Projects; New DLWAY Project…; Make This Folder a DLWAY Project; Import Data…; Select Python Environment; Train on GPU; Show Jobs.

**Explorer context menu** (`src/explorer.ts` / Sidebar explorer): "Open in Data Hub" on data files; "Open DLWAY Project" on `dlway.json`; "Open in Model Builder" on `.dlway/model/graph.json`; "Open in Dashboard" on `.dlway/visualizations/*.json`.

**Generated code**: the shell's `onGenerateCode(code, filename)` writes the file into the workspace (asking before overwriting) and opens it in Monaco.

## H-14 Project binding (2 d)

When the IDE's `activeRoot` changes (`src/application/workspace/`):

1. Flush the previous project (`flushPendingProjectWrites()`).
2. Read `<root>/dlway.json` and `<root>/.dlway/project.json` through `fsx`.
3. **A DLWAY project**: take its id (from `dlway.json` `id`, else the manifest); if the WebView's IndexedDB copy is missing or older than the file, `importProjectManifest` from the file; store the folder (`putDiskHandle(id, TauriDirectoryHandle(root))`, through the H-8 override); `setActiveProjectId(id)`; refresh the side bar.
4. **Not a DLWAY project**: Studio tabs show an empty state with "Make this folder a DLWAY project": `createProjectId(name)`, `ensureProject`, write `.dlway/project.json` and a minimal `dlway.json` (`format: "dlway-project"`, `formatVersion: 1`, `writer.app: "desktop"`), create `.dlway/.gitignore`.
5. **Multi-root workspaces**: bind the first root that is a DLWAY project, else the first root (MVS).
6. **Register** the project in the portable registry (`portable_registry` in Rust) so `dlway://open?project=<id>` links from the web find it.

Edge cases: the folder is read-only (show the reason, open the Studio read-only); `project.json` is newer than the IDE understands (`projectCompatibility` says read-only); two IDE windows on one folder (the web's tab lock, `lib/tabLock.ts`, already handles it per origin).

## H-15 Size and performance budget (1 d)

- [ ] After `npm run build`, a script reads Vite's manifest and fails if any file under `src/studio/` is in the entry chunk or its static imports.
- [ ] Budgets on the reference laptop: IDE cold start within 10% of the G-7 baseline; first Studio tab interactive in under 2.5 s (warm) / 5 s (cold); idle memory with Data Hub open under baseline + 350 MB.
- [ ] Installer size: report the delta by folder of `src/public/` and the JS chunks; drop assets of features that are off (Tesseract language data, WebLLM, GLM OCR, Pyodide) from the bundle.

## H-16 Test harness (1.5 d)

- [ ] `vitest.studio.config.ts`: the same resolver as H-5 (as Vite aliases), the web's `__tests__/setup.ts` (vendored), `fake-indexeddb`, `jsdom` where a test asks for it. `npm run studio:test` runs vendored web tests and `src/studio/desktop/__tests__/`.
- [ ] Vendored web tests that fail on the desktop are listed in `src/studio/desktop/__tests__/known-failures.json` with a reason; the runner skips them; the list is reviewed each sync.
- [ ] Desktop tests: the polyfill against a mocked `invoke` backed by Node's `fs` in a temp folder; router routing and `501`s; each override's behaviour; a smoke test that renders each Studio view inside the host in jsdom with a mocked platform and asserts it does not throw.
- [ ] CI runs `studio:check`, `studio:typecheck`, `studio:test`.

---

## Exit criteria for P1

| Check | Result |
|---|---|
| `npm run studio:sync` reproduces the vendor folder byte for byte; `studio:check` green in CI | Partly: `studio:check` passes locally (4 Dec); CI does not run on `master` |
| Every module in the master plan §5 opens as a tab without an error boundary showing (with "not available yet" placeholders where a P2 seam is missing) | Passed 3 Dec for the ten modules; there is no Projects module |
| Opening a folder binds or offers to create the Studio project; the side bar shows its assets | Partly: a folder binds by itself; there is no side bar tree (D-12) |
| A CSV imported through Data Hub lands in `<project>/.dlway/blobs/` and appears in the project tree after reopening the IDE | Passed 3 Dec: stored in `.dlway/store/`, listed again after reopening |
| Theme switch Dark+ ⇄ Light+ updates open Studio tabs; no IDE surface changes when a Studio tab opens | Not checked |
| No Studio code in the IDE's start-up chunk; cold start within 10% of baseline | Not measured |
| `typecheck`, `studio:typecheck`, `test`, `studio:test` green | Partly (4 Dec): `typecheck` and `test` pass; `studio:typecheck` has 3 errors in a web file; there is no `studio:test` |
