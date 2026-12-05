# 06 — Linux

> **Audit, 4 December 2026.** Only the Rust modules and the NVIDIA window setting are done. No release job, AppImage or `.deb`, secrets fallback, Windows-only code audit, spike S-7 or QA. All items: [STATUS.md](STATUS.md).

The MVS ships on **Windows and Linux** (decision D-6). Linux has not been built or run so far: `release.yml` only builds the Windows NSIS installer on `windows-latest`, and the bundled language servers in `src-tauri/binaries/lsp/` are Windows builds. This plan makes Linux a first-class target. Estimate: **3 d (Muntazar)** for the MVS, plus fixes found in QA.

## 1. Targets

| | MVS (15 Dec) | Later |
|---|---|---|
| Distribution | Ubuntu 24.04 x86_64 | Ubuntu 22.04, Fedora, Debian; arm64 |
| Package | AppImage | `.deb` (and `.rpm`, already in `bundle.targets`) |
| GPU | NVIDIA with the proprietary driver | AMD with ROCm PyTorch wheels |

Build on **Ubuntu 22.04** in CI (older glibc, so the binary also runs on 24.04).

## 2. Build (`.github/workflows/release.yml`, new `linux` job)

- [ ] `runs-on: ubuntu-22.04`; install Tauri's Linux dependencies: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev patchelf build-essential curl wget file libxdo-dev`.
- [ ] `node scripts/fetch-lsp-binaries.ts` and `node scripts/fetch-ripgrep.ts` (both already handle Linux) instead of the committed Windows binaries; the uv sidecar for `x86_64-unknown-linux-gnu` ([05](05-managed-python.md) §2).
- [ ] No PortableGit, no claurst on Linux (they are Windows-only bundles; G-4 removes claurst everywhere).
- [ ] `npx tauri build --bundles appimage` (then `deb`); upload the artefact.
- [ ] The existing CI typecheck/test jobs run on Ubuntu already; add `cargo test` on Ubuntu (today Rust tests run on Windows and macOS only).

## 3. Runtime differences (WebKitGTK instead of WebView2)

| Area | Linux behaviour | What to do |
|---|---|---|
| Blank or white window on NVIDIA proprietary drivers (a known WebKitGTK + DMA-BUF issue) | The app opens empty | Set `WEBKIT_DISABLE_DMABUF_RENDERER=1` in `main` before the webview is created, on Linux only |
| WebGPU | Not available | TF.js uses WebGL (the web Studio already falls back) |
| WebAssembly under the CSP (`'wasm-unsafe-eval'`) | Supported by current WebKit; check the version on 24.04 | Spike S-7 |
| OPFS (the Studio's caches) | Supported in recent WebKitGTK; check | Spike S-7; if missing, the caches that use it (browser checkpoints, download parts) are best effort |
| `@scope` CSS (the Studio's scoped preflight, 02 H-7) | WebKitGTK 2.44+ | Spike S-7; fallback: load the preflight only while a Studio tab is open |
| File dialogs | GTK dialogs through the Tauri dialog plugin | None |
| Secrets (03 N-2) | Secret Service (GNOME Keyring / KWallet) via the `keyring` crate | If no Secret Service is running, store in `~/.dlway/secrets.json` with mode 0600 and say so in Settings |
| `dlway://` links | Registered through the `.desktop` file for `.deb`; AppImage needs runtime registration | `.deb` first for links; AppImage registers on first run (deep-link plugin) |
| Terminals | PTY with the user's `$SHELL` | Check `portable-pty` default shell selection |
| Git | Almost always installed | Same detection and prompt as Windows (D-4) |
| Python | uv-managed builds (glibc 2.17+) | As Windows ([05](05-managed-python.md)) |
| GPU | `nvidia-smi` on `PATH` with the driver | As Windows |

## 4. Code that assumes Windows

- [ ] Audit Rust for `.exe`, `cmd.exe`, `powershell`, `\\` path joins, `Scripts\` venv layout, drive letters, `CREATE_NO_WINDOW` without `cfg(windows)`: `rg -n '\.exe|cmd\.exe|powershell|Scripts\\\\|\\\\\\\\' src-tauri/src`.
- [ ] Audit TS for path handling that splits only on `\\` or hard-codes `C:`.
- [ ] `portable.rs` already checks both `.venv/Scripts/python.exe` and `.venv/bin/python`; reuse that pattern in `domain/pyenv/`.
- [ ] Case-sensitive file systems: the Studio's paths and the `fsx` path guard must not lower-case paths.

## 5. Spike S-7 (D1–D2, on an Ubuntu 24.04 VM or machine)

Build the dev app on Linux and check: the window paints (with the DMA-BUF variable), DuckDB-WASM `SELECT 42`, TF.js WebGL backend, a module Web Worker, `@scope` styling, OPFS availability, file dialog, PTY terminal. Record results in `spikes.md`.

## 6. QA on Linux

The demo script ([00-two-week-mvs.md](00-two-week-mvs.md) §6, steps 1–5) from the AppImage on a clean Ubuntu 24.04 with no Python; GPU training on a Linux machine with an NVIDIA GPU if one is available (dual-boot the reference laptop if not).

## Status (3 December 2026)

The Rust modules the MVS adds (project files, secrets, network, PostgreSQL, managed Python and its kernel) compile and pass their tests on Ubuntu 24.04 (57 tests, run in WSL), and the PostgreSQL integration test passes against a real server there. `keyring` builds with the Secret Service backend (vendored D-Bus), so no extra system package is needed for it. **Not yet done on Linux**: running the desktop app on a Linux desktop (WebKitGTK; spike S-7), the AppImage/`.deb` build, and the one-time download of uv and Python on a clean machine. `.github/workflows/mvs.yml` runs the Rust tests, the TypeScript checks and (with a token for the web repository) the build and module smoke test on Ubuntu and Windows.

## Status (4 December 2026, evening)

- **Spike S-7, first part:** the desktop app builds for Linux with no change and runs on WebKitGTK 2.52.6 (WSLg): the
  window, the Studio's Data Hub, the native engine's profile and a PTY terminal work (`spikes.md`, "Linux desktop,
  first run"). TF.js WebGL, file dialogs, OPFS and GPU runs are still to check on a real Ubuntu desktop.
- **Release:** `release.yml` has a `linux` job (Ubuntu 22.04): Tauri's packages, the Linux language servers and
  ripgrep, the Rust tests, `tauri build --bundles appimage,deb`, artefact upload and the files added to the draft
  release. Not run yet (it runs when a tag is pushed). The Linux job adds the AppImage (and its signature) to the
  Windows job's `latest.json` (`scripts/updater-manifest.mjs --merge`), so an installed AppImage updates itself; a
  `.deb` is updated by installing the new one.
- **Secrets:** without a Secret Service, keys go to `<DLWAY home>/secrets.json` (mode 0600; `SystemStore` in
  `domain/studio/secrets.rs`, test `the_file_store_keeps_secrets_for_the_user_only`), and Settings → DLWAY Studio →
  Data Sources says so.
- **Windows-only code:** the new code paths normalise both separators; unsaved-file backups no longer fold letter case
  on Linux.

