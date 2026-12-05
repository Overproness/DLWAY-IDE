# 22 — Code editor, Search and Source Control

> **Audit, 4 December 2026.** The IDE's editor, search and git are in use. The git and workspace overrides are not built. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/CodeEditor.tsx` (2,890 lines) + `explorer/` (22 files), `search/`, `sourceControl/` (7 files), `lib/git-service.ts` (isomorphic-git in IndexedDB), `lib/workspace-store.ts`, `hooks/use-pyodide.tsx`, `hooks/use-tfjs.tsx`, `hooks/use-js-sandbox.tsx` |
| Desktop approach | **Not vendored.** The IDE's Monaco editor, ripgrep search and real git replace them. This plan covers the web features worth keeping and how the vendored code that touches these areas is answered |
| Estimate | **2 d** |

## 1. Web features and their desktop equivalents

| Web feature | Desktop |
|---|---|
| Multi-file Monaco editor, tabs, split, command palette, shortcuts | IDE editor (better: LSP, debugging) |
| Explorer with templates | IDE Explorer; templates feed the New Project wizard (04 C-6) |
| Run Python (Pyodide), Run JavaScript (sandbox), Run TF.js | Run Python File (04 C-4) in the project environment; notebooks (C-2); Node via terminal |
| "Libraries" (offline Python package cache for Pyodide) | Packages view (C-1) |
| Integrated ANSI terminal | IDE PTY terminal |
| Generated code from Model Builder, PrepFlow, Deployment, Research | Written into the workspace and opened in Monaco (02 H-13) |
| Live parameter-count / memory estimates for TF.js model code | Post-MVS (the Model Builder's estimator covers designs) |
| Search | IDE search (ripgrep) |
| Source Control (isomorphic-git, browser repository) | IDE SCM with real git |
| `.dlway/` mirror of the project manifest | Kept: the project store writes it through the polyfill (02 H-8) |

## 2. Vendored code that reaches these areas

| Web file reached by vendored modules | Why | Desktop answer |
|---|---|---|
| `lib/repro/capsule/git.ts` `readProjectGit()` | Each run's reproducibility capsule records the project's commit, branch and dirty state, from the browser repository | **Override**: read the real repository through the IDE's git commands (`commands/git.rs`: head, branch, status). Runs on the desktop then record the true commit, which is better than the web |
| `lib/git-service.ts`, `lib/git-store.ts`, `lib/git-relay.ts` | Reached through the capsule and Copilot tools | Override `git-service.ts` with the few functions the capsule needs, backed by the IDE; anything else throws "Use Source Control in DLWAY" (the web Copilot that uses the rest is not mounted, modules/20) |
| `public/pyodide-worker.js`, spawned directly by `lib/dataHub/pyodideBridge.ts`, `lib/ml/tune/pythonSession.ts`, `lib/ml/preprocessing/sandboxBridge.ts`, `lib/pipelines/ml/codeRun.ts` | Python inside modules | Replaced by the kernel-backed worker (02 H-12, 03 N-10). (`hooks/use-pyodide.tsx` and `use-python-runtime.tsx` are only reached from the web's `CodeEditor`, which is not vendored) |
| `public/js-sandbox-worker.js` via `lib/ml/preprocessing/sandboxBridge.ts`, `lib/pipelines/ml/codeRun.ts` | JavaScript steps | Report "not available on Desktop" (02 H-12) |
| `lib/workspace-store.ts` (reached through `lib/runtime/remoteRuntimeStore.ts`) | The live editor session (open files, buffers) that some modules read or write (e.g. generated files, Research's "open code") | Override: forward "open file"/"write file" to the IDE (open in Monaco, write through `fsx`); reads come from disk |

## 3. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-CD-1 | Overrides of `repro/capsule/git.ts` and `git-service.ts` on the IDE's git; capsule test (a run records the real HEAD and dirty flag) | 1 d |
| M-CD-2 | `workspace-store.ts` override: module actions that open or write files land in the IDE editor | 0.5 d |
| M-CD-3 | Check every "Open code" / "Show in editor" action in the vendored modules opens the IDE tab at the right file | 0.5 d |

## 4. Acceptance

| Check | Result |
|---|---|
| A run's capsule shows the project's real git commit; dirty when there are uncommitted changes | Done (4 Dec, real window; app state folders do not count as changes) |
| Research "Open code" and Model Builder "Generate code" open files in the IDE editor | Partly checked (4 Dec): PrepFlow's "Python" wrote and opened its file in the IDE; the Builder writes `generated_model.js` without opening it (on purpose: it rewrote the editor on every change). Research not checked |
| No module tries to load Pyodide or isomorphic-git (network log and memory check) | Not checked |
