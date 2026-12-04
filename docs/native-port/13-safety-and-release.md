# 13 — Safety faults and release blockers

Written 4 December 2026, from the audit in [../mvs/STATUS.md](../mvs/STATUS.md). **Do this plan first.** Every fault here
was read from the code and not yet reproduced, so each step starts by reproducing it. Size: **M**. Paths are from the
repository root; `platform/` and `host/` mean `src/studio/desktop/platform/` and `src/studio/desktop/host/`.

**State on 4 December (evening).** Steps 1 to 4 are built and checked in the real window (docs/mvs/spikes.md, "Safety,
AI keys, This computer"); decisions D-15 and D-16. Step 5: the workflow and the strict asset copy are done; the local
installer build and install are recorded below the step.

## Step 1: a project folder must not run code by being opened (S)

**Today.** `.dlway/project.db` (decision D-14) holds the project's pipeline definitions and revisions, including each
trigger (schedule) and, for code steps, the "trusted" mark: `trust.codeHash` inside the step's own settings
(`vendor/lib/pipelines/adapters/runCodeAdapter.ts`, `code/codeSnapshot.ts` `isCodeTrusted`). `platform/records/sync.ts`
`load()` copies rows into the app's database unchanged. `host/services.ts` starts the pipeline scheduler, which runs an
overdue schedule once. So a folder received from someone else can run its own Python as soon as a Studio module is
opened in it.

**Do.**

1. Reproduce: in a test project, make a pipeline with a Python Run Code step that writes a file, trust it, give it an
   every-minute schedule, publish. Copy the folder, open the copy with an empty app profile, open Data Hub.
2. In `sync.ts`, when records come from a folder this computer did not last write (the same test that makes "the folder
   wins": no saved state, another path, or another generation), before copying rows: set every `trigger.enabled` to
   false and delete every `trust` field in pipeline definitions and revisions. Tell the person in a message: schedules
   are off and code steps need to be trusted again.
3. Check the other paths that start work by themselves when a project opens: `lib/jobs/persist.ts` (queued jobs with a
   handler run again), `lib/research/workflow.ts` `installResearchRecovery`, `lib/pipelines/runtime/recovery.ts`,
   agent runs. Drop or hold the queued ones in a foreign folder.

**Check.** A unit test in `platform/records/__tests__/records.test.ts`: a foreign database with an enabled, overdue
trigger and a trusted code step loads with the trigger off and no trust mark; the app's own folder keeps both. Then
repeat the reproduction: nothing runs.

**Built.** `platform/records/foreign.ts` (called from `sync.ts` `load()`); "foreign" is decided per folder: this computer
never saw that folder at that generation (the state now keeps every folder of a project, so switching between two of
your own copies does not count). Queued and running jobs are held (`pause: 'paused'`). Checked: `lib/pipelines/runtime/
recovery.ts` never re-runs anything; research recovery republishes figures (data only, no code); agent runs do not
resume. The notice is repeated after the Studio reloads with the folder's records. Tests: 14 in `records.test.ts`.

## Step 2: workspace trust gates (S to M)

The IDE already asks "do you trust this folder" (`src/components/WorkspaceTrustBanner.tsx`, kept as
`workspace.trusted:<root>` in localStorage), but nothing that runs code looks at the answer (plan 03 N-13).

- Gate in Rust, so no page code can skip it: `kernel_start`, `pyenv_install*`, `pyenv_run`, the portable runner's
  start, and using an interpreter or `.venv` that comes from inside the folder.
- Do not start the pipeline scheduler in an untrusted folder.
- Keep the list of trusted folders in the app's own data (not in the folder).

**Check.** In an untrusted folder with a `.venv` and `.dlway/studio-desktop.json`: no Python process starts, and the
module says the folder must be trusted first. After trusting, it works.

**Built.** `domain/workspace/trust.rs` + `application/commands/trust.rs` (`workspace_trust_status|list|request|revoke`;
`request` shows a native dialog, so only the person grants trust). Gates in `commands/pyenv.rs` (kernels, runs,
installs, environment creation and selection, listing in-folder environments), `commands/portable.rs` (`python_for`),
`commands/terminal.rs` (environment on `PATH`), workspace hooks (`commands/workspace.rs`). Refusals come back as
`untrusted|<folder>|<message>`; `infrastructure/tauri/untrusted.ts` shows the banner again and gives screens the
sentence. The Studio's scheduler runs under `host/trustGate.ts`. Not gated: a folder's steering documents still reach the
agent's prompt (the agent's own approvals apply).

## Step 3: AI keys out of browser storage (S)

`src/store/inferenceSlice.ts` writes the LiteLLM and Azure keys to localStorage; the Studio's
`vendor/lib/ai/credentials.ts` does the same when "remember" is on (not reachable until plan 14 adds a setup screen).

- Use the keychain commands that Kaggle uses (`domain/studio/secrets.rs`). Move existing values on first start and
  delete the localStorage copies. Override `lib/ai/credentials.ts` for the Studio.
- On Linux with no keyring, say so; plan 03 N-2 suggests a file readable only by the user.

**Check.** After saving a key, no localStorage value contains it, and it still works after a restart.

**Built.** `domain/services/ai_keys.rs` behind `get_api_keys`/`save_api_key(s)` (keys were not saved at all before: the
command was a stub and the page sent the wrong arguments), the engine and tools read the keychain; `store/inferenceSlice.ts`
and the Settings panel move old copies out of page storage; the Studio's `overrides/lib/ai/credentials.ts` keeps only a
stand-in (D-16). Linux without a keyring: saving fails with "The system keychain is not available"; a file fallback is
not built.

## Step 4: CI that runs (S)

- Add `master` to the push triggers of `.github/workflows/mvs.yml` (and `agent-core-ci.yml`, or delete that file).
- Push the workflows and read the first run's results. **The user pushes; do not push for them.**

**Done** (4 December): `master` added to `mvs.yml` and `agent-core-ci.yml`; `mvs.yml` also runs the trust and AI-key
tests. Waiting for the user's push.

## Step 5: an installer with everything in it (S to M)

`release.yml` does not check out the web repository, so `src/public/duckdb/`, `pdfjs/`, `runtime-assets/` and
`deploy-runtime/vendor/` would be missing, and `scripts/studio-assets.mjs` only warns.

1. Check out `Overproness/DLWAY` in the release job (as `mvs.yml` does, with `WEB_REPO_TOKEN`).
2. Make `studio-assets.mjs` fail when a release build lacks the web repository (an environment variable set by the
   workflow), and add the four folders to the workflow's "is everything there" check. Run `studio:check` too.
3. Build the Windows installer on this computer once, install it, and run import, a chart, a deployment preview and a
   Python run. **No installer has ever been built from this tree.**

**Check.** The installed app, with no web repository on the computer, passes those four.

**Done 4 December.** `release.yml` checks the web repository out next to this one (`WEB_REPO_TOKEN`), installs it,
runs `npm ci` with `DLWAY_RELEASE=1` (`studio-assets.mjs` then fails on any missing runtime file) and `studio:check`, and
the "is everything there" step lists DuckDB, pdf.js, the offline libraries and the deployment runtime with its pinned
TF.js and ONNX Runtime. A Windows installer was built on this computer for the first time (release build 18.5 minutes,
`DLWAY Test_0.1.0_x64-setup.exe`, 83 MB, built with `scripts/real/tauri-installer-test.conf.json`: its own identifier,
product name and deep-link scheme), installed silently, and checked: every runtime file is served from the app
(DuckDB 36 MB, pdf.js, offline libraries, deployment runtime, TF.js 4.22), a CSV imports in the Data Hub, the Dashboard
opens, Python runs in the project's environment; then uninstalled cleanly. Not checked in the installed app: a chart
drawn and a deployment preview (both verified in a packaged build on 3 December). Found: the installer also carries
`dump_specs_errors.exe` and the two `kortex-*-cli.exe`; the silent installer closes running `dlway.exe` processes.

## Later, for the owner

Linux AppImage and `.deb` jobs ([../mvs/06-linux.md](../mvs/06-linux.md)), signing, the updater's keys (plan 15), the
licence steps in [../mvs/40-quality-and-release.md](../mvs/40-quality-and-release.md) Q-5, and whether the in-tree code
named Kortex (`src-tauri/src/kortex_gac/`, `kortex_kvcache/`, `commands/kortex.rs`, the `aim_*` agent tools) stays.
