# 01. Project records in the project folder

**Goal.** Everything a project has (datasets and their versions, models, runs, dashboards, pipelines, PrepFlow flows,
deployments, research sessions) appears when the folder is opened on another computer, or by a fresh install, with
nothing else copied. The user asked for this on 3 December.

**Size L.** Removes no bottleneck; makes a project portable.

## Today

- **Files are already in the folder:** dataset copies and model files in `<project>/.dlway/store/` (the OPFS root is
  patched there, `src/studio/desktop/overrides/lib/desktop/storageRoot.ts`), exports in `exports/`, the portable project
  in `dlway.json` + `dlway/`.
- **The records that list them are not.** They live in the app's browser storage (the WebView profile), in the IndexedDB
  database `dlway-studio` (version 4, schema in `src/studio/vendor/lib/idb/schema.ts`), with 29 object stores:

  `projects assets datasets versions trees blobs profiles recipes jobs kv pipelineDefinitions pipelineRevisions
  assetSnapshots pipelineRuns nodeRuns nodeAttempts runEvents agentSessions agentPlans agentRuns agentSteps
  agentApprovals agentEvents researchSessions researchDocuments researchExtractions researchSpecRevisions researchTasks
  researchGenerations`

- 47 web files use the helpers in `lib/idb/db.ts`; 17 also use IndexedDB directly (`.transaction(`, `.objectStore(`,
  `IDBKeyRange`), for example `lib/dataHub/store/datasetStore.ts`, `lib/pipelines/runs/store.ts`,
  `lib/research/repository.ts`, `lib/project-store.ts`. So the plan intercepts at the IndexedDB level and changes no web
  file.
- **Other places that hold project data:**
  - OPFS: `lib/ml/browserCheckpoints.ts` (training checkpoints) is not patched yet.
  - localStorage: per-project keys such as `dlway:entry-rules:${datasetId}`, plus several `…(projectId)` keys. 31 web
    files use localStorage; list them in step 1.
- **App-wide, stays in the app:** `dlway-downloads`, `dlway-recorder` (temporary staging), settings, the folder registry
  (`dlway.desktop.folders` in `src/studio/desktop/host/project.ts`).
- **Secrets are mixed in.** The `kv` store holds project data (`activityLog:<project>`, `notifications:<project>`,
  `research:pages:<doc>`…) and also secrets (`huggingface.token`, object store connection keys in
  `lib/objectStore/connections.ts`). **Secrets must never be written into a project folder.**

## Status: steps 1 to 5 and 7 done (3 December 2026)

Built as decision D-14 (docs/mvs/decisions.md), with one change from the design below: instead of mirroring each
IndexedDB operation, the frame rereads the changed stores' rows for the project and writes those whose hash differs
(simpler, and nothing to get wrong with cursors or key ranges). Verified in a packaged build: an empty browser profile,
a copied folder and a folder switch.

**Left:** step 6 (training checkpoints and the per-project localStorage keys); the two-window lock checked by hand (it
is unit tested only); timing a project with 10,000 rows; pipelines, research and agent records checked in the app (the
unit tests cover their scoping).

## SQLite or separate files (the user's question, 3 December)

**How VS Code does it** (checked on this machine): hand-written configuration is **separate JSON files inside the
project** (`.vscode/settings.json`, `launch.json`, `tasks.json`), meant to be read, edited and committed. Everything
the program keeps for itself (open editors, panel state, chat history) is **a SQLite database outside the project**
(`%APPDATA%/Code/User/workspaceStorage/<hash>/state.vscdb`). That state does not travel with a copied folder, which
is the very problem this plan solves, so we put it in the folder.

**One file per record, in the project directory, would mean:**
- *Good:* readable and diffable; shows up in Explorer and Git; merges per item; one damaged file loses one item; works
  well with OneDrive and Dropbox.
- *Bad:* no transaction across files, while the web code writes several record types at once (a dataset, its version
  and its file list), so a crash can leave a half-written state; run events and agent events would be thousands of
  tiny files, slow on Windows; renaming a file by hand breaks references.

**Decided: SQLite** (`.dlway/project.db`). A later, optional step can **also export the human-authored items**
(pipeline definitions, dashboards, PrepFlow flows, model designs) as readable JSON files in the project, the way
VS Code keeps settings as files and state in a database. Not in this plan.

## Design

**The folder is the truth; IndexedDB is the working copy.** The web code keeps using IndexedDB unchanged (fast,
synchronous-looking transactions, every API it relies on). The frame mirrors every committed write of project data to
Rust, which keeps it in `<project>/.dlway/project.db`. When a folder is opened, the working copy is brought in line with
the folder.

**Why not make Rust the store and IndexedDB a facade?** Every read would become a round trip, and IndexedDB's
transaction rules (auto-commit when no request is pending) would have to be reproduced exactly. That is far riskier.
The mirror also gives Rust an up-to-date copy that later native services (plan 07) can read directly.

### On disk (`<project>/.dlway/project.db`, SQLite, WAL mode, via `rusqlite`, already a dependency)

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- format (1), project_id, project_name, generation, studio_db_version (4), written_by (app version), updated_at
CREATE TABLE records (
  store TEXT NOT NULL,          -- object store name, or "localStorage" for the moved keys
  key   TEXT NOT NULL,          -- the IndexedDB key, canonical JSON (arrays for compound keys)
  value BLOB NOT NULL,          -- the value, encoded (below)
  generation INTEGER NOT NULL,  -- the generation that last wrote it
  PRIMARY KEY (store, key)
);
```

**Value encoding:** JSON with tags for what JSON cannot hold: `{"$t":"Date","v":…}`, `undefined`, `NaN`/`±Infinity`,
`BigInt`, `Map`, `Set`, typed arrays and `ArrayBuffer`, and `Blob`/`File`. Binary values up to 256 KB are base64 inside
the JSON. Larger ones go to `.dlway/store/records/<sha256>` and the JSON refers to them. Decoding must give back what
`structuredClone` would.

`.dlway/.gitignore` (written by `prepareFolder` in `host/project.ts`) gains `project.db`, `project.db-wal` and
`project.db-shm` (decision N-5).

### Rust (`src-tauri/src/domain/studio/records.rs` + commands in `application/commands/studio.rs`)

| Command | Does |
|---|---|
| `records_open(root)` | Opens or creates the file and takes a lock (`.dlway/lock` with the process id; refuse and say so when another live process holds it). Returns `{ projectId, generation, rowCount }`, or `exists: false`. |
| `records_apply(root, baseGeneration, ops)` | Applies `put` / `delete` / `clearProject(store)` in one SQLite transaction and returns the new generation. Rejects when `baseGeneration` is not current, and the frame then reloads. |
| `records_read(root, store, afterKey, limit)` | Paged read, to load the working copy. |
| `records_close(root)` | Releases the lock. |

Paths go through `fsx` (the folder must be an allowed root).

### Frame (`src/studio/desktop/platform/records/`)

1. **`scope.ts`.** For each store: `project`, `app` or `never`, and how to find the row's project: the `projectId`
   field, the first element of a compound key (`blobs`, `assetSnapshots`), or the parent row (`profiles` → `versions`,
   `trees` → the version that owns the tree, `agentSteps`/`agentEvents` → `agentRuns`, `nodeRuns`/`nodeAttempts`/
   `runEvents` → `pipelineRuns`, `research*` → `researchSessions`). For `kv`: **an allowlist of key patterns** (deny by
   default); anything matching `token|secret|key|password|credential|session` is never mirrored.
2. **`mirror.ts`.** In the frame only, for the database named `dlway-studio`: wrap `IDBObjectStore.prototype.put`,
   `add`, `delete` and `clear`, and `IDBCursor.prototype.update` and `delete`.
   - Record each operation against its `IDBTransaction` in a `WeakMap`. Compute the key from `store.keyPath` when
     `put` is given none (compound key paths included).
   - On the transaction's `complete`, encode the project rows and send them with `records_apply`. On `abort`, drop
     them.
   - Before sending, write a "dirty" marker (localStorage, per project) and clear it on success, so a crash between the
     two is repaired on the next open.
3. **`load.ts`, called from `bindProject(root)` before anything reads the project.** It must run ahead of
   `initProjectStore` and the data registry, both in normal start-up and when a preloaded frame is activated
   (`StudioApp.tsx` `activate`). The steps:
   - `records_open`, then compare its generation with the working copy's, kept in localStorage as
     `dlway.records.<projectId>.generation`.
   - **Dirty marker present:** send the pending rows first.
   - **Folder has no `project.db`:** write the project's current rows into it. This migrates existing projects.
   - **Folder is newer, or the working copy has never seen this project:** delete the project's rows from every
     project store in IndexedDB, then put the folder's rows in pages, then store the generation.
   - **Equal:** do nothing.
4. **Project identity.** `meta.project_id` wins. A copied folder keeps its project id; register it in the folder
   registry (`rememberProjectFolder`). If the registry maps this path to another id, use the folder's and say so in the
   log.
5. **The other storage places:**
   - OPFS checkpoints (`lib/ml/browserCheckpoints.ts`): patch like `opfs.ts` (`scripts/vite-studio.mjs` PATCHES) to
     `.dlway/store/checkpoints/`.
   - The per-project localStorage keys: wrap `Storage.prototype.setItem`/`removeItem` for the allowlisted patterns,
     store them as `store = "localStorage"`, and restore them in `load.ts`.

## Steps

| # | Step | Done when |
|---|---|---|
| 1 | **Survey.** A script run in the real window lists, for every store: row count, the largest row, and value types found (Blob, typed array, Date, Map…). Also list every `kv` key pattern and every localStorage key in use. Write the scope table from it. | Table checked into `scope.ts` comments; secrets list reviewed |
| 2 | Value encoder/decoder in TypeScript with tests: every value type round-trips to the same `structuredClone` result | vitest green |
| 3 | `records.rs` and its commands, with Rust tests: apply, paging, generation conflict, lock held by a live and by a dead process, corrupted file (renamed to `project.db.broken-<time>` and rebuilt from the working copy) | `cargo test --lib -- domain::studio::records` green on Windows and in WSL |
| 4 | `mirror.ts` | A vitest with an in-memory IndexedDB (dev dependency `fake-indexeddb`, MIT; mention it to the user, another session edits `package.json` too) shows the right ops for put/add/delete/clear/cursor and none for aborted transactions |
| 5 | `load.ts` and the call from `bindProject` and `activate` | Real window: see "Acceptance" |
| 6 | Checkpoints patch, localStorage keys | Training checkpoints appear under `.dlway/store/checkpoints/` |
| 7 | `.gitignore` entries, docs (`docs/mvs/decisions.md`: record N-3/N-5), `RUN_GUIDE.md` note | — |

## Acceptance (real window, then a packaged build)

1. In folder A, create:
   - a dataset (import a CSV, then a Transform version);
   - a PrepFlow flow;
   - a trained model, with its run in Experiments;
   - a dashboard with a chart;
   - a pipeline, run once;
   - a deployment;
   - a research session.
2. Quit the app. Start a test instance with a **new identifier** (an empty browser profile, so nothing is cached) and
   open folder A. All of the above are listed and open: preview rows, the chart draws, the model deploys, the
   pipeline's run history shows.
3. Copy folder A to a new path B and open B: same result, same project id.
4. Make a change in B, quit, and reopen B with the first instance (old cache). The change is there (the folder wins).
5. `grep -ri "token\|secret" project.db` (after decoding) finds no credential. **Fail the step if it does.**
6. Open A in two instances at once: the second says the project is open elsewhere and does not write.
7. Opening a project with 10,000 rows takes under 1 second (measure; record in `docs/mvs/spikes.md`).

## Risks

- **A value type the encoder misses.** Step 1's survey and step 2's tests are the guard. Fail loudly (log and keep the
  working copy) rather than write a wrong row.
- **Secrets in the folder.** Deny-by-default for `kv`, plus acceptance item 5.
- **Large run logs** (`runEvents`, `agentEvents`). Page every read. If opening is slow, keep events in their own table
  and load them lazily.
- **The web bumps `DB_VERSION`.** Store it in `meta`. On a mismatch, load the rows into the new schema's stores by
  name; a removed store is skipped with a log line.
- **Two app versions on one folder.** `meta.format`: refuse newer formats with a message.
