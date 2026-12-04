# 01 — Groundwork (P0)

> **Audit, 4 December 2026.** G-1, G-5 and G-8 done; G-2, G-4 and G-6 partly; G-3 and G-7 not done. All items: [STATUS.md](STATUS.md).

Goal: a clean, committed, CI-checked starting point with the licence blockers out of the way and nothing experimental on screen, before any Studio code arrives. Estimate: **8–10 developer-days**, both developers, sprint S1.

---

## G-1 Commit the working tree (0.5 d)

On 2026-12-01 `git status` shows 82 changed or new files on `master` (licensing files, theme work, keybindings, extension safety, search, agent changes). Nothing in this plan should be mixed into them.

- [ ] Split them into a few commits by topic (licensing docs; theme engine + `theme-light.css`; keybindings; extensions; agent and onboarding; search), each building on its own.
- [ ] Check no secrets are in the new files (`.env*`, tokens in `src/assets/`).
- [ ] Tag the result `pre-mvs`.

## G-2 Branch and repository layout (0.5 d)

- [ ] Create `mvs` from `master` after G-1. All MVS work merges into `mvs` by pull request; `master` gets `mvs` at the end of each sprint once CI is green.
- [ ] Both repositories must sit side by side (`D:\GitHub\DLWAY\DLWAY` and `D:\GitHub\DLWAY\DLWAY-IDE`) because `studio:sync` reads `../DLWAY`. Write this into `RUN_GUIDE.md`, with the override `DLWAY_WEB_DIR` for other layouts.
- [ ] Add `src/studio/vendor/` to `.gitattributes` as `linguist-vendored` and `-diff` so reviews and language stats skip it (it is still committed, so a build never needs the web repo).

## G-3 CI that actually checks `mvs` (1 d)

`.github/workflows/agent-core-ci.yml` runs on pushes to `windows`, `main` and `macos` and pull requests to `windows` and `main`. The repository's branch is `master`, so **CI does not run on it today**. It also never runs `npm test` (the architecture check and vitest).

- [ ] Trigger on `master` and `mvs` (push and pull request).
- [ ] Jobs: `npm run typecheck`, `npm test`, `npm run test:rust` (Windows), `npm run build`. Add `npm run studio:test` and `npm run studio:typecheck` once P1 creates them.
- [ ] Run once on the `pre-mvs` tag and record which tests fail today in `docs/mvs/baseline.md`; fix the cheap ones, mark the rest `skip` with a reason. The MVS must not inherit a red baseline.
- [ ] Keep the macOS jobs but make them non-blocking for the MVS (Windows is the target).

## G-4 Licence blockers (3–4 d)

These blocked any installer. Closed on 2026-12-03; what is left is in [40-quality-and-release.md](40-quality-and-release.md) Q-5.

**kortex out of the build** (all paths under `src-tauri/src/` unless they start with `src/`):

- [x] (2026-12-03, `domain/tools/compile_check.rs`) `domain/tools/web_edit.rs` `verify_implementation`: replace `harness.verify_candidate` with our own check: write the candidate to a temp copy of the crate and run `cargo check --message-format=json` with a timeout, return the diagnostics. Written without reading kortex's code.
- [x] (2026-12-03, replaced rather than deleted: `domain/indexing/path_fingerprint.rs`) `domain/indexing/context_indexer.rs`: the `PythagoreanEmbedder` use and the never-read `geometry_map`.
- [x] (2026-12-03, replaced rather than deleted: `domain/workspace/attachment_gist.rs`; the `gist` field stays, "Add Selection to Chat" uses it) `domain/workspace/attachment_manager.rs`: `GistInjector`/`VECTOR_DIM`.
- [x] Delete the never-called `verify_code_change`, `get_dlway_harness`, the `ReasoningLoop` field in `domain/ai/engine/sentient.rs`, and `execute_agent_step`/`validate_verity` in `domain/ai/dlway_harness.rs`.
- [x] Remove `libaim`, `daemon` and `dlway-harness` from `src-tauri/Cargo.toml`; delete `kortex/`; fix `.vscode/settings.json` (points into `kortex/llama.cpp`).
- [ ] Also check the Rust modules `src-tauri/src/kortex_gac/`, `src-tauri/src/kortex_kvcache/`, `commands/kortex.rs` and the frontend `src/kortex/`: if they only serve kortex, delete them in the same change.

**claurst unbundled** (not being done: kept as an optional engine, decided 2026-12-03; the installer carries its GPL text and source):

- [ ] Remove its build from `scripts/prebuild-release.ts` and `scripts/release.ps1`; remove it from `.github/workflows/release.yml`.
- [ ] Delete `src-tauri/binaries/claurst.exe` on every build machine (the installer takes all of `binaries/`).
- [ ] Hide the choice in `src/components/settings/panels.tsx` and `src/components/copilot/TopBar.tsx`; move anyone who chose it back to the built-in agent.
- [ ] Decide on the `claurst/` folder (recommended: delete; it stays GPL if kept).

**The rest of the list**:

- [x] PortableGit (GPL-2.0): not shipped. When the computer has no Git, DLWAY downloads Git for Windows' portable build on first start, checked against a SHA-256 (`domain/workspace/ide_shell.rs`; decided 2026-12-03).
- [x] Delete `LICENSE-CLIENT-MIT.txt` (2026-12-03).
- [x] Delete `claude-map/` (2026-12-03).
- [ ] Ask the upstream author (H4D3ZS/vscodium-rust) to confirm the MIT licence covers the July 2026 copy.
- [ ] Update `LICENSE.md`, `docs/licensing.md`, run `node scripts/third-party-notices.mjs`.

## G-5 Delete experimental surfaces — done 2026-12-01 (D-3)

The upstream project left companion/"digital life" experiments wired into the IDE. They were deleted on 1 December 2026 instead of hidden (decision D-3). `npm run typecheck`, `npm test` (59 files, 652 tests; the 6 deleted test files only tested deleted code) and `npm run build` pass afterwards.

**Deleted**

| What | Files |
|---|---|
| Airi avatar and companion | `src/airi/` (12 files), `src/airi_agent_bridge.ts`, `src/application/chat/airiCompanion.ts`, `src/application/agent/tryActivateAiriCompanion.ts`, `src/application/agent/bootstrapHeavyFeaturesDefaults.ts`, `src/components/AiriPanel.tsx`, `AiriOverlay.tsx`, `AiriConversation.tsx`, `ThoughtProcess.tsx`, `VisionPanel.tsx`, `agent/SentientAvatar.tsx`, `src/assets/sentient_avatar/`, the avatar section of `AgentSettingsView.tsx`, the Airi stage in `copilot/CopilotPanel.tsx`, Airi toggles in `copilot/TopBar.tsx`, the 3D mode, sentient header, companion start-up and neural sync in `RightSidebar.tsx` (classic chat panel), the "AIRI Core" settings panel, `Modelfile.airi`, `airi-optimized.ps1`, the Airi model step of `setup-ollama.ps1`, the `dev:airi` script, the `@pixiv/three-vrm`, `@react-three/*` and `three` packages |
| "Life" code | `src/consciousness.ts`, `biology.ts`, `digital-life.ts`, `sentient-core.ts`, `cognitive-core.ts`, `autonomous-agent.ts` |
| Kortex frontend | `src/kortex/` (6 modules + their tests), `KortexInferencePanel.tsx`, `AimViewer.tsx` and the `.aim` tab type, the "Kortex / AIM" settings panel, Kortex/KV-cache/CCET/AIM settings in `store/settingsSlice.ts`, the AIM "brain" injection in `agent.ts` and `system_prompt.ts`, the Kortex boot steps in `bootstrapOfflineAgentStack.ts`, the classic panel's Kortex tab |
| Dead files | `src/dlway-ollama-service.ts`, `src/llama-cpp-service.ts` (no importers) |

**Renamed (they were real features with Airi names)**: `isAiriPanelOpen`/`openAiriPanel`/`closeAiriPanel`/`toggleAiriPanel` → `…ChatPanel…` (the chat side panel); the "AIRI" activity terminal → "Agent Activity"; the assistant's name in prompts and UI "AIRI" → "DLWAY AI"; "Fix with AIRI" → "Fix with AI"; `--airi-*` CSS tokens → `--dlway-*`, `has-airi-wallpaper` → `has-theme-wallpaper` (Doki theme wallpapers kept); the Ollama tag helper moved to `src/infrastructure/agent/ollamaModelTags.ts`; custom agent modes now saved under `agent.customModes` (old key still read). Tests that did not test Kortex moved out of `src/kortex/__tests__/`.

**Still to remove (not in the 1 December request)**

| What | Where | When |
|---|---|---|
| Rust kortex crates and in-tree kortex code (`libaim`, `daemon`, `dlway-harness`, `kortex_gac/`, `kortex_kvcache/`, `commands/kortex.rs`), the AIM agent tools (`aim_query_spans`, `aim_pack_context` in `src/tool_registry.ts` and `domain/ai/engine/sentient.rs`), the Rust `airi_vision_analyze_screen` command | `src-tauri/` | G-4, D1 of the two-week plan (licence blocker) |
| Voice/TTS with its anime voice presets ("airi", "kawaii", …), ElevenLabs | `voice.ts`, `chatVoice.ts`, `ChatToolbar.tsx`, `AgentSettingsView.tsx` | Decide after the MVS |
| Hermes and Claurst bridges, ANE panel, Ghost runtime, Antigravity hooks | `src/hermes/`, `src/claurst/`, `AneAccelerationPanel.tsx`, `GhostRuntimePanel.tsx`, `AntigravityHooksPanel.tsx` | Claurst with G-4; others after the MVS |

## G-6 Developer setup (0.5 d)

- [ ] `RUN_GUIDE.md`: both repos side by side; Node ≥ 23.6; Rust stable; MSVC build tools; WebView2; Python 3.10–3.12 for the Studio's Python features; an NVIDIA driver for the GPU path.
- [ ] One command to get a working dev setup after cloning: `npm install && npm run studio:sync -- --from-lock && npm run dev:full` (the lock file makes sync reproducible without the web repo checked out at the same commit; P1 builds this).

## G-7 Baseline measurements (0.5 d)

Measure on the reference laptop (the RTX 3050 machine the portable runner was tested on) and record in `docs/mvs/baseline.md`, so P5 can show the Studio did not make the IDE slower:

- [ ] Cold start to interactive workbench (ms), idle memory of the app and WebView processes (MB), installer size (MB), `npm run build` time, `cargo build --release` time.

## G-8 Record the decisions (0.5 d)

- [ ] Write the answers to the master plan's §10 into `docs/mvs/decisions.md` with dates. Every later plan refers to them.

---

## Exit criteria for P0

| Check | Result |
|---|---|
| `mvs` branch exists, CI runs on it and is green (or every skip has a reason) | Not done (4 Dec): no `mvs` branch; the workflows do not trigger on `master` |
| kortex gone from `Cargo.toml` and the tree; claurst not bundled | Partly (4 Dec): the third-party crates are gone; in-tree `kortex_gac/`, `kortex_kvcache/`, `commands/kortex.rs` still compile. claurst is kept by decision |
| G-5 deletions done (1 Dec); kortex Rust code gone with G-4 | Partly (4 Dec): G-5 done; the in-tree Kortex code remains |
| Baseline numbers recorded | Not done |
| Decisions recorded | Done |
