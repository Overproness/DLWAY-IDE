# 18. The page's memory, and the fixes from the 6 December report

Written 6 December 2026, at the user's request, from the follow-ups listed at the end of plan 17's work. Two parts:

- **Part M, the page's memory (first, and urgent).** "The page's own 1M-row text steps (chi²) crash the renderer …
  we immediately need to fix this. Think of a good way to handle this so we don't consume so much memory."
- **Part X, twelve fixes.** Each is small to medium and independent of the others.

The larger work the same report listed (web items, triggers, the cloud providers' tools) is
[19](19-web-items-triggers-cloud-tools.md). Build this plan first: Part M, then Part X in the order of the table at the
end. **Delete this file when everything in it is built** (the user, 6 December); record what was measured in
`docs/mvs/spikes.md` and what was decided in `docs/mvs/decisions.md` first, so nothing is lost with it.

**Rules** (as in the README): do not commit or push; other sessions edit this tree (targeted edits, re-read before
editing, never revert what you did not write); the web repository (`../DLWAY`) may be changed (targeted edits, never
committed); never install into a person's own Python environment without asking; vendored web code
(`src/studio/vendor`) changes only through `src/studio/desktop/overrides/`, a build patch in `scripts/vite-studio.mjs`
(fails loudly when its anchor moves) or a web edit followed by `npm run studio:sync -- --accept`; test in the real
window and in a packaged build ([11](11-verification.md); `/root/dlway-helpers/*.sh`; memory `dlway-dev-environment`
for the Vite and build traps).

**First, sync the web.** On 6 December the web repository's only uncommitted changes are line endings
(`git diff --ignore-cr-at-eol` is empty: `lib/portable/runner/python/*`, `lib/runtime/computeOptions.ts`,
`public/version.json`), and its last commits hold the `medianFilter` fix (smooth.ts), SQLite connections and the
dashboard toolbar work. So `npm run studio:sync` is possible again: run it, review the override changes it reports,
then `-- --accept`, then `studio:check`, `studio:typecheck`, `studio:test`. Check whether `studio:test`'s `runnerFiles`
failure was only those line endings (the test compares `lib/portable/runner/files.generated.ts` with the Python files);
if so, say so in the report and leave the line endings to the user (they are not ours to rewrite).

---

## The user's question first: Tag Text, and the rows that run in the page

**Tag Text** is the PrepFlow step (category text, `tag-text`, web `lib/text/tagging.ts`) that finds things in text
without a trained model: **named entities** (people, organisations, places, dates, times, money, percentages, e-mail
and web addresses, phone numbers), **parts of speech** for English (noun, verb, adjective … per word), and a
**dictionary tagger** (labels every phrase of a list the person writes, such as `widget = PRODUCT`). Its result is one
column of tagged text or one row per thing found. It is used to pull structure out of free text: who and where a
review or ticket mentions, amounts in invoices, product names in comments.

Measured 6 December (the web's step in Node 24, 1,000,000 rows):

| Tag Text | Time | Peak memory over the table |
|---|---|---|
| Entities, short reviews | 6.0 s | +100 MB |
| Entities, entity-rich texts (6 per row) | 15.4 s | +450 MB |
| Parts of speech | 14.1 s | +250 MB |
| Dictionary | 2.2 s | +130 MB |

**Would porting it pay?** A little, and at a real risk. A Rust port might take the 14–15 s cases to 2–3 s. But its
rules are JavaScript regular expressions with look-behind, `\b` and `\w` read the JavaScript way, over the gazetteer
of `lib/geo`; Rust's `regex` has no look-behind, and `fancy-regex` reads several of these constructs differently, so
"the same answers as the website" would need every pattern rewritten by hand and a large golden set. **Recommended:
not ported.** It is not where the crash is (it peaks far below the text steps that crash, table above), and Part M
makes its page run safe.

**"CJK, Thai, Lao, Khmer and Burmese rows run in the page."** Chinese, Japanese, Thai, Lao, Khmer and Burmese write
words without spaces between them. To split such text into words, the page's `Intl.Segmenter` uses the dictionaries
and models of the browser's ICU. Rust's segmenter (ICU4X) has different ones and split 6 of 40 Chinese test sentences
differently, so to keep the desktop's answers identical to the website's, any text with those scripts is split in the
page (`tokenize::page_only` in Rust; `sendable()` in `overrides/lib/desktop/textKernelRows.ts`).

- *Per-row steps* (Text Tokens, Detect Language): only those rows go to the page; the rest are native. Fine.
- *Steps over the whole column* (chi-squared and word pairs in Extract Keywords, Topic Model, Text Similarity): one
  such row sends **the whole step** to the page today. That is the real cost: a 1,000,000-row English column with one
  Chinese review runs entirely in the page, slowly and at the memory risk of Part M.
- **Would porting pay?** Not the way the question suggests: an exact port is impossible (even Chrome's own ICU changes
  between WebView2 updates). What pays is M3 below: the page splits only those few texts and hands Rust their words,
  so a corpus step never falls back whole. A column mostly in those languages still splits in the page (as fast as
  today, with Part M's memory fixes). An opt-in setting "split Chinese/Japanese/Thai natively (fast; a few words may
  split differently from the website)" is possible later; not recommended now.

---

## Part M: the page's memory (do first)

### What is known (6 December)

- In the real window, plan 17's test harness ran 1M-row text steps in the page; the WebView2 renderer reached about
  10 GB, and chi-squared (and a second page run in one session) crashed it. The Studio frame is same-origin, so it
  shares the IDE window's renderer: **a crash takes the whole window**, not just the Studio.
- That harness held more than a person's flow does (its generated table, the page's results and Rust's results at
  once). The web's steps alone, measured in Node 24 on 1,000,000 short reviews (the vendored code,
  `C:\Users\resea\AppData\Local\Temp\dlway-claude-tests\text-mem.mjs`, one step per process, peak resident memory; the
  table itself is 375 MB):

  | Step | Time | Peak | Over the table |
  |---|---|---|---|
  | Text Tokens (stop words) | 34.8 s | 799 MB | +424 MB |
  | Detect Language | 12.9 s | 533 MB | +158 MB |
  | Score Sentiment | 5.6 s | 543 MB | +168 MB |
  | Extract Keywords, RAKE per row | 5.0 s | 515 MB | +140 MB |
  | Extract Keywords, RAKE over the column | 4.3 s | 1,736 MB | **+1,361 MB** |
  | Extract Keywords, word pairs | 31.1 s | 1,450 MB | **+1,075 MB** |
  | Extract Keywords, chi-squared | 24.3 s | 1,333 MB | **+958 MB** |
  | Topic Model (20 passes) | 34.7 s | 1,464 MB | **+1,089 MB** |

- Node has no 4 GB cap in practice; a Chromium renderer's JavaScript heap does (pointer compression: one heap of at
  most 4 GB, and WebView2 may set its limit lower). The Studio's own copies (the dataset as JavaScript arrays up to
  1,000,000 rows, `LEGACY_INLINE_MAX_ROWS`; each PrepFlow node's result; the inspection and profile workers' copies)
  sit in the same budget. So a step needing +1 GB on top of a Studio already holding two or three copies of a large
  table runs out.
- `lib/text/tokenize.ts` makes a **new `Intl.Segmenter` for every text** (`words()` and `sentences()`). In Node that
  costs time, not memory: 300,000 texts take 8.8 s with a new segmenter each time and 3.0 s with one kept per locale
  (`seg-mem.mjs`, same results). Whether WebView2 frees the ICU objects behind them as promptly is part of M1.

### M1. Measure the real flow (half a day)

In the relvite build (release Rust, front end from Vite), with a CDP script (`scripts/real/lib.mjs`):

1. A project with a 1,000,000-row CSV of reviews (text + label; generate it once into the test project, as plan 17's
   `s51.mjs` does in the page, but written to disk so the table goes through the real import).
2. Record, at each stage, the renderer's JavaScript heap (`Performance.getMetrics`: `JSHeapUsedSize`,
   `JSHeapTotalSize`; and `performance.memory.jsHeapSizeLimit` in the frame) and the WebView2 processes' private bytes
   (PowerShell, the app's child `msedgewebview2.exe` processes; note which one is the renderer):
   after start; Data Hub open with the dataset; PrepFlow with the dataset attached; after a text step **in the page**
   (add a developer switch first, M2.5, so the native path can be turned off); after a second page step.
3. Do it for chi-squared, word pairs, Topic Model, RAKE over the column, and Text Tokens.
4. Take one heap snapshot (`HeapProfiler.takeHeapSnapshot`, to a file under the scratchpad) after PrepFlow has the
   dataset, before any step: it shows how many copies of the table the Studio keeps and where (store, node results,
   workers). List them in `docs/mvs/spikes.md`.

**Done when:** a table in `spikes.md` says, for each stage, heap used, heap limit and process memory, and names the
copies of the table the page holds. If process memory is far above the JavaScript heap, the segmenters (or another
native allocation) are the suspect: repeat one step with M2.1 applied to confirm.

### M2. Exact fixes in the web's text library (1 day)

Each keeps the outputs **identical** (same values, same order): the golden test (`node scripts/parity/analytics-golden.mjs
--check` and the Rust `domain::analytics::golden`, which holds the 347 text cases) must still pass unchanged, and
each change gets a web unit test comparing the old and new function on the golden corpus plus a generated one. Web
files, then `studio:sync`:

1. **One segmenter per locale and granularity** (`lib/text/tokenize.ts`): a module-level `Map` of
   `Intl.Segmenter`s. About 3× faster tokenising; frees whatever per-call ICU state the renderer keeps.
2. **Word pairs** (`topNgrams`, `lib/text/keywords.ts`): the `docs: Set<number>` per n-gram becomes `lastDoc` and a
   `documents` count (documents are visited in order, so "the last document I was counted in" is enough). Removes a
   set entry per n-gram per document.
3. **Chi-squared** (`chiSquareTerms`): `termDocs: Map<term, Set<doc>>` becomes, per term, its document count and an
   `Int32Array` of counts per class (built in one pass: for each document's distinct terms, `count[term][class(doc)]++`).
   The 2 × 2 tables need nothing else (`a` = the class's count, `b` = documents − `a`, the class sizes once). Also
   removes `[...docs].filter(...)` per term and class (an array as long as the term's documents, for every class),
   which is quadratic-ish for common words. Keep the term order: the `Map`'s insertion order (first occurrence) and
   the final sort are unchanged.
4. **RAKE over the column**: today `texts.join(".\n")` (a string as large as the column), then `toLowerCase`, `split`,
   and every phrase of the whole column as an array of arrays. Do it text by text: frequency and degree accumulate
   per word, and phrases are kept as a `Map` from the phrase's text to `{ count, words }`, scored once at the end.
   Prove it equal to the joined form (the separator `.\n` is itself a phrase break, and lower-casing a text alone
   equals lower-casing it inside the join, Greek final sigma included, because `.` then `\n` end the word context);
   the unit test must include texts that start with `- `, end with `-`, contain `Σ` at an end, and empty texts.
5. **Topic Model** (`fitLda`, `lib/text/topics.ts`): the documents' word ids, topic assignments and per-document
   counts as flat typed arrays with offsets (one `Int32Array` of all tokens, one of assignments, one `Float64Array`
   or `Int32Array` of `n × K` counts) instead of an array per document; the random draws and arithmetic in the same
   order. And in the step (`textTools.ts`), turn each text's tokens into ids as they are made instead of keeping all
   token strings first: this needs the vocabulary first, so two passes over the column (count, then ids), each
   tokenising again, or one pass keeping strings: measure both, keep the lower peak if time stays within 20%.

**Done when:** the golden and the new unit tests pass; the Node spike above (`text-mem.mjs`) shows the peaks of
M2.2–M2.5's steps down (target: each within +400 MB of the table) and the times equal or better; the Rust port
(`src-tauri/src/domain/analytics/text/`) needs no change (it already counts; check `keywords.rs` does not keep
document sets either, and fix it the same way if it does).

### M2.5. A developer switch for the text kernels (an hour)

`localStorage['dlway.native.text'] = 'off'` makes `runPrepared` (`overrides/lib/desktop/textKernels.ts`) return
without asking Rust, and likewise `dlway.native.vision` for `visionKernels.ts`. README rule 3 asks for one; M1 and
M5 need it.

### M3. No whole-step fallback on the desktop (1 day)

Today a corpus step goes to the page whole when one of its texts cannot be sent (`sendable()` false: marks
`\0 \x01 \x1e \x1f`, a lone surrogate, or a page-only script). Instead:

1. The page tokenises **only those texts** with the web's own `cleanTokens` (same options), and sends their word lists
   with the request: a second section of the body, `index \x1e word \x1f word …` per text, with words escaped the way
   the reply fields are (or as a JSON array when a word itself contains a mark).
2. Rust (`domain/analytics/text/batch.rs` and the `analytics_call` corpus functions in `commands/analytics.rs`) uses
   the given words for those indices instead of splitting the text, for chi-squared, word pairs, Topic Model and Text
   Similarity. `tokenize::page_only` stays the rule for which texts the page splits.
3. A text with a lone surrogate: the JSON path fails on it today (serde, "unexpected end of hex escape"). Send such a
   text's words through the same section (the page has them), never the raw text.

**Done when:** the A3 identity checks (plan 17's `s51.mjs` in `compare` mode: page result = native result, at
200,000 rows with every variant, the table *with* the page-only rows, marks and lone surrogates) pass, and the
1,000,000-row column with 1% Chinese/Thai rows runs chi-squared and Topic Model natively (time recorded).

### M4. A guard before the page runs a large step (1 day)

Even after M2 and M3 the page path runs on the website, on the desktop for a step Rust does not do, and when Rust
fails. A crash must become a sentence.

1. **Raise the renderer's heap limit if M1 shows it below ~3.5 GB:** `additionalBrowserArgs` for the main window in
   `tauri.conf.json` (`--js-flags=--max-old-space-size=3584`, keeping the arguments Tauri already passes; check what
   `wry` sets by default so they are not dropped). Measure `jsHeapSizeLimit` before and after.
2. **A memory estimate per heavy step** (web, `lib/ml/preprocessing/`, shared by both apps): before the step runner
   calls a step on more than 100,000 rows, estimate its extra memory from its input (for the text steps: total
   characters of the text column × a factor per step, from the M1/M2 measurements; for others, rows × columns × 16
   bytes as a floor) and compare with what the page has left (`performance.memory.jsHeapSizeLimit −
   usedJSHeapSize`, where the browser has it). If it does not fit with a 25% margin: on the desktop, run it natively
   when Rust has the step (whatever the row thresholds say), else stop with "This step needs about 1.2 GB more than
   the page has left (0.6 GB). Run it on a sample, or on fewer rows." The website says the same (without the native
   part).
3. **Free what the Studio need not keep.** From M1's heap snapshot: for example, a PrepFlow node result that is only a
   preview, or a worker's copy kept after its job. Each such change is a web change with its own test; take only the
   ones M1 shows to matter (over 200 MB at 1M rows).

**Done when:** in the real window, every text step over the 1,000,000-row column in the page path (switch off) either
completes or stops with the sentence, twice in a row, without the renderer crashing; with the switch on, all run
natively. The same on a packaged build (one step, to see the arguments are applied there too).

### M5. Record

`spikes.md`: the M1 table, before and after M2–M4. `decisions.md`: a row for the memory guard (what is estimated,
the margin, what the page says). `docs/desktop-differences.md`: the desktop runs a step natively when the page would
run out of memory.

---

## Part X: the fixes

### X1. The first native call waits 3–7 s (dev and relvite builds) — S

Seen in plan 17 A3: the first text step after start sometimes waited 3 to 7 s before Rust started. Both builds where
it was seen serve the front end from Vite; the step runner reaches the kernels through
`await import("@/lib/desktop/textKernels")` (build patches in `scripts/vite-studio.mjs`), which Vite compiles on first
request, together with every module it imports that the page has not loaded yet. The packaged build (one bundle, no
compiling) was not timed for it.

1. Measure where the time goes: `performance.mark` around the dynamic import, the `invoke`, and the reply in
   `textKernels.ts`; an `eprintln!`/log line with a timestamp when `analytics_text_rows` starts and ends in Rust. Run
   the first text step after a fresh start, in relvite and in a packaged release build.
2. If it is the import: load the kernels when the Studio is idle after start (`requestIdleCallback(() =>
   import('@/lib/desktop/textKernels'))` in `host/services.ts`), and add the modules to Vite's `server.warmup`
   (`scripts/real/vite.test.config.mjs` and the dev config). If it is Rust (first use of the ICU segmenter data, the
   blocking pool's first thread, the stop-word sets): warm them on a background thread at start.
3. If the packaged build shows no wait, say that it is a dev-only cost in `spikes.md` and still do the idle preload.

**Done when:** the first call after start is within 300 ms of the second in both builds (numbers in `spikes.md`).

### X2. The isolation forest takes 23 s over 1,000,000 rows — S

The user owns the web repository, so the web's `fitIsolationForest` (`lib/ml/anomaly.ts`) is ours to change. The
earlier note proposed a partial shuffle, which changes the trees for every seed. **Not needed:** measured 6 December
(`iforest-shuffle.mjs`, `iforest-parts.mjs`), the fit takes 4.3 s and the scores 9.7 s, and both can be made faster
with **bit-identical results**:

1. The sample: the full Fisher–Yates shuffle with the same random draws, in one reused `Int32Array` and a plain
   swap instead of `Array.from` and destructuring: 100 shuffles of 1,000,000 numbers, 4.5 s → 0.43 s, same samples.
2. The scores: `pathLength` recurses and calls `averagePath(node.size)` (a logarithm) at every leaf of every tree for
   every row: 100 million calls. Store each leaf's `depth + averagePath(size)` once when the forest is made (the same
   expression, so the same double), walk the trees with a loop, keep the sum over trees in tree order.
3. Profile the whole step (`node --cpu-prof` on the A4 spike, `a4-spike.mjs iforest`) for the other ~9 s (building
   the points, the threshold) and fix what shows, the same way.
4. Before changing anything, add isolation-forest cases to the analytics golden (`scripts/parity/analytics-cases.mjs`:
   `fitIsolationForest` + `isolationScores` on a seeded table with ties and constant columns) so the change is held to
   the old outputs exactly.

**Done when:** the golden passes unchanged; the step over 1,000,000 rows takes under 5 s in Node (record before and
after); no Rust port (A4 stays "not built": it would no longer pay).

### X3. SQLite and Arrow files of 100,000 to 200,000 rows — S

The page's readers keep the first 100,000 rows of a SQLite table or Arrow file (`DEFAULT_ROW_LIMIT` in
`lib/dataHub/parse/sqlite.ts` and `arrow.ts`); the native reader takes over only past 200,000 rows or 16 MB
(`nativeFormat` in `overrides/lib/desktop/largeTables.ts`). Between the two, the import silently keeps 100,000 rows,
and a native pipeline run reads the whole table, so the two disagree (plan 17, J2).

1. In `nativeFormat`: SQLite and Arrow go native past the page's own limit (more than 100,000 rows), workbooks keep
   200,000. Check `.npy`'s page limit the same way and use it.
2. Measure a 20,000-row SQLite file both ways; if the native import is as fast or faster, send every SQLite and Arrow
   file natively (sql.js loads the whole database into the page to read one table).
3. The readers (`overrides/lib/dataHub/engine/readableTable.ts`) use the same rule.

**Done when:** a 150,000-row SQLite table imports with 150,000 rows (profile and PrepFlow) and a native pipeline run
and a frame run of the same plan save identical files; vitest for the rule.

### X4. Research names Ollama "Custom OpenAI-compatible" — S

The desktop gives the Studio a provider profile named "Ollama (this computer)" (`host/aiProfiles.ts`), but Research
shows the provider type's label: `readProvider()` in web `components/studio/research/useResearch.ts` uses
`PROVIDERS[settings.provider].label`, and `VisionDialog.tsx` shows the same.

1. Web: the summary's `label` is the active profile's name when there is one (`activeProviderProfile(stored)?.name`),
   else the type's label. Look for other places that show `PROVIDERS[…].label` for the active provider (the canvas AI
   bar, Dashboard Ask, Settings) and use the same helper (`lib/ai/settings.ts`, `activeProviderName()`).
2. `studio:sync`.

**Done when:** Research says "Ollama (this computer) · qwen2.5:7b" and "Sends the text of the included sources to
Ollama (this computer)"; a web unit test for the helper.

### X5. Train rewrites (and rereads) 10,020 files — M

A Train of the MNIST design (10,000 pictures) says "Prepared 10,020 files in 67 s … Wrote 7 files (10,013 unchanged)
in 59 s" every time: two minutes before PyTorch starts, though nothing changed.
(`overrides/lib/desktop/training/pytorch.ts` → web `buildPortableProject` (`lib/portable/export.ts`,
`data/exportVersion.ts`: every picture read from the project store into the page and hashed) → `writePortableProject`
(`lib/portable/write.ts`: `planWrite` reads every file on disk back through the File System Access polyfill, one IPC
call each, to hash it).)

1. **Pictures by reference.** The store keeps pictures by content hash (`resolveMediaRef` → `getBlobByHash`). Find
   out whether the media ref *is* the SHA-256 of the bytes the export writes (the export writes the stored bytes as
   they are). If yes, `exportDatasetVersion` can take a `knownImage(ref) → { sha256, size }` hook and skip reading the
   bytes; the file entry carries `source: { mediaRef }` instead of `bytes`.
2. **Write natively.** A Rust command `portable_sync_files(root, entries)` (in `commands/portable.rs`): for each entry
   `{ path, sha256, size, bytes? | storePath? }`, compare with the file on disk (size first, then a hash computed in
   parallel with `rayon`), copy from the store or write the bytes only when different, and return the same report
   (`written`, `unchanged`, `kept` for files the person edited: the index's recorded hash ≠ the file's hash). A build
   patch has the desktop's write call it instead of `writePortableProject`'s per-file loop for files without
   conflicts; edited files keep the web's decision flow.
3. **Skip the whole data folder when nothing changed:** the index (`dlway.json`) records the dataset export's
   `contentHash`; when the design's dataset version and that hash are unchanged and the folder's files are as the
   index says (one native stat pass), write nothing.

**Done when:** a second Train of the unchanged MNIST design reaches "Started on cuda" within 5 s of pressing Train
(record before/after in `spikes.md`); a changed picture set rewrites only what changed; editing `runner/train.py` is
still kept and reported; web unit tests for the hook; a Rust test for `portable_sync_files`.

### X6. AutoML, Pipeline Export and Model Serving use the system Python — S

`domain/modules/automl.rs`, `pipelines.rs` and `serving.rs` call `pytorch_commands::resolve_python()` (the first
`python` on the PATH), so these IDE modules ignore the project's environment, which every other Python path uses
(`portable.rs` around line 215: the project's choice `pyenv::config::selected_env(root)`, then `DLWAY_PYTHON`, then a
`.venv` in the folder, then the PATH).

1. Move that resolution into `domain/pyenv` (`project_python(root) -> Result<String>`), used by `portable.rs` and the
   three modules; their commands take the workspace root (the front ends in `src/application/modules/{automl,
   pipelines}/service.ts` and the serving panel pass the open folder).
2. Package checks (`python_module_importable`) run against that Python. Any "install FLAML" offer installs only into a
   DLWAY-managed environment, or asks first (the rule for a person's own environment).
3. The panels say which Python they use ("Python: <path> (this project's environment)").

**Done when:** with the test project's environment selected, AutoML's detection reports that environment's
packages, and a pipeline's Python step runs with it (real window); Rust tests for `project_python`'s order.

### X7. The Welcome screen's Model Builder entry — S

`BrandedWelcomeScreen.tsx` handles `dlway.modelBuilder` itself (`openStudioModule('model')`). Never clicked in the
real window. Check: no folder open (what should happen: the Studio asks for a project folder, or the Welcome says
"Open a folder first" — pick the behaviour the other module entries have); a folder open, in page mode and in tab mode;
a folder not yet trusted. Fix what fails; add the entry to the palette as "DLWAY: Open Model Builder" if it is not
there (it is: `dlway.open.model`; the Welcome could just run that command). **Done when:** each case seen in the real
window (screenshots of the DLWAY window only).

### X8. "0 ms from the DLWAY server" — S

Web `components/studio/dataHub/database/ConnectionsScreen.tsx`: `LATENCY_HINT` ("Round trip from the DLWAY server to
your database …") and the browse header "· N ms from the DLWAY server". On the desktop there is no server: the time is
from DLWAY on this computer, and for a SQLite file it is the time to open the file. With the desktop define the web
already uses for SQLite (`NEXT_PUBLIC_DLWAY_DESKTOP`): "N ms from this computer" (a database) and "opened in N ms" (a
file); the hint likewise. Web edit, `studio:sync`. **Done when:** seen in the real window for SQLite and PostgreSQL.

### X9. The connection catalog lists engines the desktop cannot use — S

`engineMeta.ts`'s `ENGINE_ORDER` lists MongoDB, Snowflake, BigQuery, SQL Server, HTTP and vector stores; the desktop
connects PostgreSQL, Redshift (PostgreSQL's protocol), MySQL/MariaDB and SQLite (`SUPPORTED` in
`src/studio/desktop/api/database.ts`); choosing another engine fails only at "Test".

On the desktop (the same define), show the others greyed out at the end of the catalog, each with "On the website for
now" and no "connect →"; a stored profile of such an engine (imported from the website) shows the same sentence instead
of failing. Web edit + `studio:sync`. **Done when:** real window screenshot; vitest that the desktop catalog offers
exactly the supported engines.

### X10. Workbook readers: `.xlsb` compact cells, SheetJS `.xls` allocation tables — M

From plan 17 F: calamine skips `.xlsb` compact cell records (`BrtShort…`, written by newer Excel) without a word, so
`domain/studio/formats/binary.rs` detects them and refuses the file natively (the page reads it, only below its 16 MB
and 200,000-row limits); and SheetJS-written `.xls` files have an allocation table padded with end-of-chain marks that
calamine's compound-file reader refuses, which `binary.rs` mends in memory before calamine reads it (that one works).

1. Check the newest calamine release for `BrtShort*` support; if it has it, upgrade (re-run the 46-case golden,
   `scripts/parity/formats-golden.mjs`).
2. Otherwise read those records ourselves: calamine's xlsb cell loop is small; patch it with `[patch.crates-io]` to a
   copy under `src-tauri/vendor/calamine/` (licence MIT; add to `THIRD_PARTY_NOTICES.md`), adding the compact records
   (`BrtShortBlank`, `BrtShortRk`, `BrtShortError`, `BrtShortBool`, `BrtShortReal`, `BrtShortSt`, `BrtShortIsst`: the
   same payloads as the long records without the column, which is the previous cell's column + 1). Make a test
   workbook with them (Excel writes them for plain values; if no Excel is at hand, write the records with a small
   generator, checked against SheetJS's reading of the same file).
3. Move the `.xls` allocation-table mend into the same patched copy (tolerate end-of-chain padding), so it is one
   reader, not a mend before it. Offering both patches upstream to calamine is the user's call: ask before opening
   anything on GitHub.

**Done when:** the golden gains an `.xlsb` with compact cells and a SheetJS `.xls`, both read natively and equal to the
page; `binary.rs`'s refusal is gone.

### X11. The Rust dev profile is slow — S

`[profile.dev]` optimises only DuckDB and the workbook crates (`src-tauri/Cargo.toml`). Generic code instantiated in
the `dlway` crate (calamine's, ICU4X's, serde's) is compiled at the dev level, so the dev app reads a 1M-row workbook
in 24 s against 11 s in a release build, and the analytics are several times slower.

Measure three settings, each from a clean target folder and then an incremental build after touching one file in
`domain/`:

| Setting | Measure |
|---|---|
| Today | full build, incremental build, 1M-row workbook read, text tokens over 1M, the engine suite |
| `[profile.dev.package."*"] opt-level = 2` | same |
| that, plus `[profile.dev] opt-level = 1` | same |

Keep the one with the best runtime whose incremental build is at most 30% slower than today's; record the table in
`spikes.md` and the choice in `decisions.md`. **Done when:** recorded and applied; the dev app's workbook read within
1.5× of release.

### X12. Stale test leftovers and names — S

From plan 17 J: the test project (`D:\dlway-claude-proj-a`) holds test pipelines and recipes made while building J2–J5
(the "bad" recipes used to make a plan blocked), so `dlway-cli pipelines D:\dlway-claude-proj-a` lists several plans of
the same name and `run-pipeline` by name says "several pipelines are called …". `plan::find` itself is right (an id
always works; a name must be unique).

1. Delete those test pipelines and recipes through the Studio (records), not by hand in `.dlway`; their plans go with
   them (the frame removes a plan whose pipeline is gone).
2. `dlway-cli pipelines` shows each plan's id and when it was last written, so a stale or duplicate name is plain.
3. Re-read the test recipes in [11](11-verification.md) and `scripts/real/README.md` against today's scripts; fix
   names that changed.

**Done when:** `dlway-cli pipelines` on the test project lists only live pipelines, one per name.

---

## Order and size

| # | What | Size |
|---|---|---|
| 0 | Sync the web (above) | S |
| M1–M5 | The page's memory | M (3–4 days) |
| X2, X3, X4, X7, X8, X9 | Small fixes, any order | S each |
| X1, X6, X12 | | S each |
| X5 | Train's files | M |
| X10 | Workbook readers | M |
| X11 | Dev profile (needs two full builds; start it in the background early) | S |

Each item: tests, a real-window check, docs (`spikes.md`, `decisions.md`, `desktop-differences.md` where a person
sees a difference), a line in `PROGRESS.md`. At the end: a packaged release build with the whole of Part M and X
checked once (M4's guard, X3, X4, X5, X8, X9), then delete this file.

## Risks

- **M2's rewrites must not change a single output.** The golden is the guard; add cases first when a function has
  none (RAKE over a column, n-grams over many documents).
- **Raising the heap limit (M4.1)** only helps up to V8's 4 GB cage, and a larger heap makes a crash later, not
  impossible: the guard (M4.2) is the real fix.
- **X5 touches the portable project format.** The index must still describe every file the folder has, so the website
  and the `dlway` command read the folder as before; run the portable tests (`__tests__/portable/*`) and a Train on the
  website build after the change.
