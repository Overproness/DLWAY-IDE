# 15 — The IDE features that were never built

Written 4 December 2026, from the audit in [../mvs/STATUS.md](../mvs/STATUS.md). The full description of each feature is
in [../mvs/04-ide-core.md](../mvs/04-ide-core.md) (C-numbers); this file says what exists now, the order, and the check.
It does not depend on the native-port plans and touches mostly `src/components/`, `src/application/` and
`src-tauri/src/application/commands/`, so it can run beside them. Size of the whole: **XL**.

| Order | Feature | Size | Today | Done when |
|---|---|---|---|---|
| 1 | **C-5 data and binary files** | M | `read_file` uses `read_to_string` (`commands/file.rs`), so Parquet, images, `.npy` and other binary files fail to open; large CSVs load whole into Monaco | No binary file is read as text; Parquet, Arrow and large CSV open as a paged grid answered by the native engine (`domain/studio/engine.rs`), with "Open in Data Hub"; images and PDFs have viewers; model files show a summary |
| 2 | **C-4 run** | S | Only the palette command "Python: Run Python File" (`application/python/runFile.ts`) | A Run button on Python files, a shortcut, run selection in a REPL, a Python entry in the Run panel |
| 3 | **C-13 pyright follows the environment** | S | The language server is not told the project's Python | Imports installed in the project's environment resolve; changing environment updates them |
| 4 | **C-3 Python debugging** | M | `commands/debug.rs` `resolve_debug_adapter` knows Node and C/C++ only; `debugpy` is in the base packages | F5 on a script stops at a breakpoint, steps, shows variables. Offer to install `debugpy` where missing (never into the person's own environment without asking) |
| 5 | **C-2 notebooks** | M, then XL | `.ipynb` opens as JSON text | First: JupyterLab from the project's environment in an editor tab. Later: the IDE's own notebook editor over DLWAY's kernel (`domain/pyenv/kernel.rs`) |
| 6 | **C-10 logs and reports** | S | Console only (`lib.rs`) | Logs in `~/.dlway/logs`, "Report Issue", unsaved files recovered after a crash |
| 7 | **C-6 Welcome and New Project** | M | Welcome has Open Folder, Clone, recent | New Project with the Iris, digits, Python data science and empty templates, an environment choice and `git init` |
| 8 | **C-7 one first-run setup** | M | Two old wizards (`components/onboarding/`) | One flow: theme, AI, Python, Git; "skip AI" works |
| 9 | **C-8 updater** | S | Plugin listed, never started, placeholder address in `tauri.conf.json` | "Check for Updates" finds a test release. Needs a signing key the owner makes and keeps |
| 10 | **C-11 offline help, C-12 keyboard and palette pass** | M | Neither done | Help opens offline from the web's `lib/content/*`; every module and Python action is in the palette |

**State 4 December (evening).** Items 1 to 4 built:
- **1:** `domain/editor/viewer.rs` (kinds, a page of a table through a DuckDB connection locked to that one file, model
  summaries without loading anything; 4 tests), `commands/viewer.rs`, `components/viewers/FileViewer.tsx`; `openFile`
  probes first. Seen in the real window: a 12,000-row Parquet file paged to its last page, PNG, PDF, safetensors
  (131 parameters in 4 tensors), hex of a binary file, a small CSV still as text, "Open in Data Hub" imported the Parquet
  file. Large CSV (over 2 MB) opens as a table. Not yet: notebooks (item 5) and HDF5/npy contents.
- **2:** Run button and Debug button on Python tabs, Ctrl+F5 (run) and F5 (debug), "Python: Run Selection/Line in
  Python Terminal" (Shift+Enter in Python files; a block is sent as one `exec`), "Python" section in the Run panel,
  `launch.json` entries of type `python`/`debugpy`, the Run menu.
- **3:** Rust starts Python language servers with the project's environment first on `PATH` (trusted folders only);
  a change of environment stops the server and starts it again for the open file. Not checked in the real window.
- **4:** `debug_start_python` (debugpy in the project's environment, trust required; offers to install debugpy, saying
  when the environment is not DLWAY's), the DAP order fixed for it (breakpoints and `configurationDone` after
  `initialized`), breakpoints sent per file. Seen in the real window: F5 stopped at a breakpoint in a function, stack
  `add:3`, `<module>:5`, variables `a=40 b=2 total=42`; Continue ran to the end.

Also from plan 05: the package search box, exporting an environment, and making the old ML Studio use the project's
environment (or retiring it, decision N-6 of this folder).

**Checks.** The acceptance table at the end of [../mvs/04-ide-core.md](../mvs/04-ide-core.md), in the real app.
