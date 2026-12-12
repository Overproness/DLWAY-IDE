# 03. Data engine, files and where data lives

**Goal.** Datasets stay in Rust. Files go from disk to the engine without passing through the page. The page gets only
what is on screen (a page of rows, a summary). Every file format is read natively, with no size limits set by browser
memory.

**Size XL.** Removes: B1 (see the README's three bottlenecks). (release-build measurements, import by path, the realm copy).

## Today

- **The engine is native** (decision D-11):
  - `src-tauri/src/domain/studio/engine.rs`, behind the web's `EngineHandle`
    (`src/studio/desktop/overrides/lib/dataHub/engine/index.ts`, `platform/engine/native.ts`).
  - Data read in place over the network (buckets, Hugging Face, links) moves to the WebAssembly engine
    (`platform/engine/remoteFallback.ts`).
- **Data in the page.**
  - Datasets up to **200,000 rows are held as JavaScript arrays** (`LEGACY_INLINE_MAX_ROWS`, 1,000,000 until 10 December 2026,
    `lib/dataHub/model/toLegacyDataSource.ts`), in the data registry that `StudioApp.tsx` passes to Data Hub, PrepFlow,
    Model Builder, Dashboard and Fine-Tune.
  - Only larger ones are "cursor" sources that query the engine.
- **Reading files.**
  - `TauriFileHandle.getFile()` (`src/studio/desktop/platform/fs/handles.ts`) reads the whole file into the page, up
    to 512 MB.
  - The engine then gets a copy: by path when the file is unchanged on disk (`engine_copy_in`, fast); otherwise the
    bytes go back to Rust in 8 MB slices.
- **Formats DuckDB does not read are parsed in page workers,** limited to **16 MB and 200,000 rows**
  (`lib/dataHub/engine/readableTable.ts`, `lib/dataHub/workers/*`, `parse/*`):
  - spreadsheets and data files: xlsx, Arrow, Avro, SQLite, SPSS;
  - scientific arrays and models: HDF5, NetCDF, npy/npz, safetensors, ONNX;
  - documents: PDF, docx;
  - 3D meshes: ply, obj, stl, gltf/glb;
  - archives: zip and tar, unpacked by `archive.worker`.
- **Hashing** of every stored file is in the page (`crypto.subtle`, `lib/dataHub/storage/opfs.ts`).
- **Profiling** runs SQL in the engine from JavaScript (`lib/dataHub/engine/profile.ts`): one aggregate query, then one
  query per column, each a round trip. Parsed tables are profiled in a worker (`lib/ml/preprocessing/profile-worker.ts`).
- **Transfer speed** between the page and Rust, debug build: about 45 to 85 MB/s from the IDE window. From the Studio
  frame it is slower, because the shim (`src/studio/desktop/shims/tauri-core.ts`, `inParentRealm`) copies every byte
  array into the IDE window's realm before sending.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | **Measure a release build** (`npm run build:tauri`, or `cargo build --release` with the test config): IPC write and read speed, engine benchmark (`scratchpad` scripts → move into `scripts/bench/`, plan 11) | Numbers in `docs/mvs/spikes.md`; decide whether step 3 is needed |
| 2 | **Import by path.** A command `studio_import_file(project, path)`: streams the file once, hashes it (SHA-256), copies it into `.dlway/store/projects/<id>/blobs/`, detects the format, and returns what the web's import needs to write its records. Use it from: the Open dialog (the picker returns paths), drag and drop (below), and folder ingest (`lib/dataHub/ingestFolderDataset.ts`) | Importing a 2 GB CSV: no bytes enter the page (check the frame's memory), time recorded |
| 2b | **Drag and drop.** `tauri.conf.json` has `"dragDropEnabled": false`, so today the WebView hands the page `File` objects (bytes in the page). Enabling Tauri's drag and drop gives paths instead, but then the page's own drop events stop for files. Spike: with it enabled, forward Tauri's drop event (paths, position) to the Studio's drop target as path-backed files (`TauriFileHandle`, whose `getFile()` is never called for import). Check the editor and Explorer still accept drops | Drop of a file, several files and a folder works in Data Hub and in the IDE; large file never read into the page |
| 3 | **Remove the realm copy** in the frame's `invoke` shim for byte arrays: send from a buffer created in the parent's realm, or move large transfers to a custom protocol (`dlway-data://`, streamed with `fetch`) | Frame upload speed equals the IDE window's |
| 4 | **Rust parsers** (`domain/studio/formats/`), each writing Parquet that the engine then reads: xlsx/xls/ods `calamine`; Arrow `arrow-ipc`; Avro `apache-avro`; SQLite `rusqlite`; npy/npz `npyz`; safetensors `safetensors`; docx `zip` + `quick-xml`; meshes `ply-rs`, `tobj`, `stl_io`, `gltf`. HDF5, NetCDF and SPSS need C libraries: use Python (`h5py`, `netCDF4`, `pyreadstat`) through plan 06 when present, else keep the web parser | Each format: same table as the web parser on its test file (`lib/dataHub/parse` fixtures); 1 GB xlsx/Arrow file opens |
| 5 | **Profile in one call.** `engine_profile(session, from, columns)` runs the aggregate and per-column queries in Rust and returns the same JSON shape `engine/profile.ts` builds (override that file to call it) | Same profile as today on 5 datasets; time on 1M rows recorded |
| 6 | **Remote data (decision N-7).** Rust fetches through `egress` (allowlist, secrets, SSRF checks) into `~/.dlway/cache/remote/<sha>`, with a size limit and the ETag check `registerRemote.ts` does. Spike first whether DuckDB's own HTTP reader can be allowed for exact URL prefixes while the rest stays locked (`allowed_paths`); if yes, ranged reads without download | Hugging Face Parquet and a public bucket file profile without the WebAssembly engine; remove `remoteFallback.ts` once both pass |
| 7 | **Every dataset a cursor source.** Lower the inline limit (override `toLegacyDataSource.ts`) step by step, as each consumer reads through the engine instead of `rows`: Data Hub grid (already), Dashboard (plan 05), PrepFlow (plan 04), Model Builder and Fine-Tune (plan 02 sends a dataset reference to the runner, not rows) | Page memory with a 1M-row dataset open stays under 200 MB. **Built 10 December 2026 (D-48):** the limit is 200,000, the Dashboard, PrepFlow, Model Builder (a 50,000-row sample), Fine-Tune and the Code editor read a larger dataset through the engine or stop with the reason, and the heap is 98 MB above an empty project in a window. **Open:** training and export on the whole of a table above 200,000 rows (plan 19 Part D) |
| 8 | **Cancel and limits.** `engine_cancel(session)` (DuckDB `interrupt`), wired to the Studio's stop buttons where the web has them; memory limit and spill folder already set | A runaway query stops within a second |
| 9 | **Hashing and garbage collection in Rust:** `fsx_hash(path)` (streaming); the blob GC job (`lib/jobs/handlers/gc.ts`) lists unreferenced blobs from `project.db` (plan 01) | No page hashing on import |

## State on 4 December (evening)

- **Step 2 (part) and 9 (part):** `fsx_hash` and `fsx_copy_hashed` (`domain/studio/fsx.rs`; the page's own hash scheme:
  `sha256-` under 8 MiB, else `mrkl-` of the chunk digests; a test checks both and the chunk edge). The Data Hub's
  `putBlob` (build patch) stores a file read from disk by a Rust copy that hashes it: checked in the real window on a
  10.9 MB CSV, the stored hash equals the page's `hashBlob`. Files over 8 MB are handed to the page as a Blob fetched
  through the asset protocol (scope extended with each allowed folder), not as bytes in page memory; the engine copies
  them by path. Not yet: an import command that writes the records without the page, the file picker and folder ingest
  by path.
- **Step 2, a 2 GB file (5 December):** importing a 2 GB CSV ended the app: Tauri's asset protocol reads a request for
  a whole file into one buffer in the app's process (Windows reported an out-of-memory exception, `0xe0000008`).
  `platform/fs/handles.ts` now fetches files over 256 MB in byte ranges (the protocol answers at most ~1 MB per range;
  the browser keeps the parts), so the app never holds more than one range. The 2 GB file then opened as a `File` in
  48 s (about 43 MB/s) with the app still running. The Data Hub's own import of it then got through indexing (~50 s)
  and parsing (~70 s) and stopped at "Storing…" with **"Invalid string length"**: the web keeps a large CSV's row
  index as one JSON text (`JSON.stringify(index)` in `DataHub.tsx`), and 56 million offsets are longer than the
  longest string JavaScript allows. The same happens in a browser, so a CSV of roughly 45 million rows or more cannot
  be imported in the page at all. First native step, same day: such a file (a CSV, TSV or JSON-lines file over 512 MB
  from the disk whose first megabyte says it has more than 40 million rows) is converted to Parquet by native DuckDB
  (`engine_convert_parquet`, `domain/studio/convert.rs`, into `<DLWAY home>/cache/imports/`, cleared after a day) before
  the Data Hub sees it, from "Open in Data Hub" and from the Data Hub's own file picker (build patch on `DataHub.tsx`,
  `overrides/lib/desktop/largeTables.ts`). Real window: the 2 GB file was in the Data Hub in **15 s** as
  `big56m.parquet` (138 MB) instead of failing after two minutes. The Data Hub imports a large Parquet file as its
  first 100,000 rows and keeps the whole file, so files it can still index (fewer rows) are left as they are. Still
  to do for this step: datasets that are engine-backed in full (step 7), so the page never holds the rows.
- **Step 2b, drops and the file picker (5 December).** Not with Tauri's drag and drop: on Windows, turning it on turns
  off the page's HTML drag and drop, which the IDE and the Studio use everywhere (tabs, the Builder's layers, the
  Explorer). Instead, WebView2 tells the host the path of a `File` the page posts with
  `chrome.webview.postMessageWithAdditionalObjects`, but only for a file that came from the disk, so the page cannot
  make one up. The Studio frame watches every drop and file-input change (capture phase,
  `platform/fs/pickedPaths.ts`) and posts the files; `src-tauri/src/application/picked_paths.rs` allows each one as a
  file the person picked (fsx and the asset protocol) and answers with its path and stat. The drop or the input goes on
  to the Studio unchanged; whatever needs the path first waits for the answer (`diskOriginSettled` in `handles.ts`:
  the engine's copy, the store's hashed copy, the large-table conversion). Two catches found on the way: Vite does not
  see edits made from WSL (restart it), and WebView2 calls no further message handler once one fails, which wry's IPC
  handler does for any message that is not a string, so the request is a string shaped as a Tauri request with an
  invoke key that is not Tauri's (Tauri drops it). Real window (drag through CDP's `Input.dispatchDragEvent` with
  files from disk, and `DOM.setFileInputFiles` for the picker): a dropped 37 MB CSV and a chosen CSV went into the
  store by Rust's hashed copy (`fsx_copy_hashed`) instead of the page's write; a dropped **659 MB CSV of 45 million
  rows** was converted to Parquet natively and was in the Data Hub in **4 s**, where the page's own import stops at
  "Invalid string length". Only files of 1 MB or more are asked about (500 at most per drop or choice): a path saves
  little for a small file, and every file asked about joins the files the Studio may open. Folders dropped as
  folders still go through the page; Linux and macOS keep the page's read (their WebViews do not give the host a
  path).
- **Step 3:** the shim now hands the IDE window a view of the frame's buffer (no copy). Measured in the debug dev
  build: 37–39 MB/s either way, so the copy was not the cost there (the dev build uses the postMessage IPC); the
  release-build number is still to measure (step 1).
- **Step 1:** measured on a release build (`docs/mvs/spikes.md`, "Release build: IPC and the native engine"): IPC writes
  ≈ 50 MB/s and reads ≈ 87 MB/s through the custom protocol; the 1M-row engine suite runs in tens of milliseconds per
  query. Step 3 needs nothing more: large files go by path (step 2), not through IPC.
- **Step 5:** `engine_profile` runs the web's profiling SQL in Rust in one call; `overrides/lib/dataHub/engine/profile.ts`
  builds the same `ColumnProfile[]` (labels in TypeScript, so they match). Real window: identical to the web's result
  on iris and a 400,000-row CSV except the order of top values with equal counts, which DuckDB returns in any order;
  Rust now breaks such ties by value. Time: 151 → 123 ms (iris), 1,052 → 1,008 ms (400k rows): the queries dominate.
- **Step 8:** `engine_cancel` (DuckDB interrupt, test: a long query stops, the connection still works); a native
  handle closed while a query runs stops it.

## Benchmarks (plan 11 keeps them)

- **Import:** a 2 GB CSV and a 500 MB xlsx. Time to "ready", plus peak memory of the page and of the app.
- **Grid:** open a 10-million-row dataset and scroll to the end. Time per page of rows.
- **Profile:** 1M and 10M rows.
- **Engine:** the 1M-row suite from 3 December (group by, sort, join, Parquet), now in the release build.

## Risks

- **Data in the page is assumed in many places.** Step 7 goes one consumer at a time, never by flipping the limit for
  all.
- **Drag and drop.** Turning on Tauri's handler changes behaviour for the whole IDE. Step 2b checks the editor and
  Explorer.
- **C-library formats** (HDF5, NetCDF, SPSS) are not worth bundling now. Python or the web parser covers them.
