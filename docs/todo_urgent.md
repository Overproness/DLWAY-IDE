# Urgent: licensing work before any release

Written 2026-12-01, updated 2026-12-03. **Until the open items in sections 1 and 2 are done, do not give anyone an installer and do not make this repository public.**

The DLWAY desktop app is under the DLWAY two-licence model ([LICENSE.md](../LICENSE.md)), but that cannot cover `kortex` or `claurst`.

## 1. kortex

Removed from the working tree on 2026-12-03. Replacements were written from what the app needs, without opening kortex's source:

- [x] Compile check: `src-tauri/src/domain/tools/compile_check.rs` (`cargo check` on a copy of the project)
- [x] File fingerprint: `src-tauri/src/domain/indexing/path_fingerprint.rs` (nothing reads the value yet)
- [x] Attachment gist: `src-tauri/src/domain/workspace/attachment_gist.rs` (outline, columns or image note)
- [x] Never-called functions deleted, three dependency lines removed, `kortex/` deleted
- [ ] **kortex is still in the git history, which is pushed.** Before the repository is made public, rewrite the history (`git filter-repo --path kortex --invert-paths`, then force-push) or publish a fresh repository.

## 2. claurst

Decided 2026-12-03: keep it as an optional engine, never the default (OpenCode is the other one).

Being optional does not change the GPL duties: they come from shipping it, and the installer currently ships `claurst.exe`. Either do these, or stop bundling it (then users install it themselves; DLWAY still finds it on PATH or through `CLAURST_BIN`):

- [ ] Add the full GPL-3.0 text (`claurst/src-rust/LICENSE` only has the preamble and notice) and include it in the installer.
- [ ] Publish the source of the exact `claurst.exe` that is shipped, next to the download.
- [ ] Rebuild `src-tauri/binaries/claurst.exe` from the committed source before a release, so the two match.

## After either change

- [ ] Update `LICENSE.md`, `docs/licensing.md` and `scripts/third-party-notices.mjs`, then run `node scripts/third-party-notices.mjs`.

## Also before the first release

- [ ] Ask the author of [H4D3ZS/vscodium-rust](https://github.com/H4D3ZS/vscodium-rust) to confirm that its MIT licence covers our copy from July 2026 (their licence file was added in September).
- [ ] PortableGit (GPL-2.0): provide its source next to the download, or stop bundling it.
- [ ] Include the licence texts in the installer.
- [ ] Delete `LICENSE-CLIENT-MIT.txt`: an old template that contradicts the two-licence model.
- [ ] Delete `claude-map/` (not in git): it looks like a copy of Claude Code's source.
