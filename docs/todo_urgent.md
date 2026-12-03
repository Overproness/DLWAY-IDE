# Urgent: licensing work before any release

Written 2026-12-01. **Until sections 1 and 2 are done, do not give anyone an installer and do not make this repository public.**

The DLWAY desktop app is under the DLWAY two-licence model ([LICENSE.md](../LICENSE.md)), but that cannot cover `kortex` or `claurst`.

## 1. Remove the three kortex pieces

Why: [kortex/LICENSE](../kortex/LICENSE) reserves all rights, and the author's published version is AGPL-3.0. Neither allows it inside an app under the DLWAY licences.

It is compiled in through three lines in `src-tauri/Cargo.toml`: `libaim`, `daemon` and `dlway-harness`. Paths below are under `src-tauri/src/` unless they start with `src/`.

- [ ] **Code check** (the only part that does something useful): `domain/tools/web_edit.rs`, `verify_implementation` calls `harness.verify_candidate` to test-compile a Rust change. Replace it with our own compile check.
- [ ] **File fingerprint:** `domain/indexing/context_indexer.rs` uses `PythagoreanEmbedder`. The result (`geometry_map`) is never read. Delete.
- [ ] **Attachment gist:** `domain/workspace/attachment_manager.rs` uses `GistInjector` and `VECTOR_DIM`. Delete, along with the `[Gist-1536]` text in `src/agent.ts` and the `gist` field in `src/application/chat/chatAttachments.ts`.
- [ ] **Never called:** `verify_code_change`, `get_dlway_harness` and the `ReasoningLoop` field in `domain/ai/engine/sentient.rs`, and `execute_agent_step` and `validate_verity` in `domain/ai/dlway_harness.rs`. Delete.
- [ ] Remove the three dependency lines, then delete the `kortex/` folder. `.vscode/settings.json` points into `kortex/llama.cpp`.

`libaim` is listed as a dependency but the app never calls it.

Write any replacement **without reading kortex's source**: work from what the app needs.

## 2. Stop bundling claurst

Why: it is GPL-3.0, so shipping it means shipping its licence and source. It is off by default.

- [ ] Remove the claurst build step from `scripts/prebuild-release.ts` and `scripts/release.ps1`.
- [ ] Delete `src-tauri/binaries/claurst.exe` on every machine that builds. The installer takes everything in `binaries/`, so a leftover copy still ships.
- [ ] Remove claurst from `.github/workflows/release.yml` (the Rust cache and the check for bundled tools).
- [ ] Hide the claurst choice in `src/components/settings/panels.tsx` and `src/components/copilot/TopBar.tsx`, and move anyone who picked it back to the built-in agent.
- [ ] Decide whether to delete the `claurst/` folder. If it stays, it stays GPL.

## After either change

- [ ] Update `LICENSE.md`, `docs/licensing.md` and `scripts/third-party-notices.mjs`, then run `node scripts/third-party-notices.mjs`.

## Also before the first release

- [ ] Ask the author of [H4D3ZS/vscodium-rust](https://github.com/H4D3ZS/vscodium-rust) to confirm that its MIT licence covers our copy from July 2026 (their licence file was added in September).
- [ ] PortableGit (GPL-2.0): provide its source next to the download, or stop bundling it.
- [ ] Include the licence texts in the installer.
- [ ] Delete `LICENSE-CLIENT-MIT.txt`: an old template that contradicts the two-licence model.
- [ ] Delete `claude-map/` (not in git): it looks like a copy of Claude Code's source.
