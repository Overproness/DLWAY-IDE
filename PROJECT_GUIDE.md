# Project Guide

DLWAY is a desktop IDE built with a TypeScript/React frontend and a Rust/Tauri backend. The app focuses on code editing, local and cloud AI assistance, terminals, Git workflows, language servers, project search, memory/indexing, extension modules, ML tooling, visual analysis, and workflow automation.

## Repository Layout

- `src/`: React frontend, Zustand store slices, editor/workbench UI, agent chat, settings, extension/module panels, research helpers, ML and visual tooling.
- `src-tauri/src/`: Rust backend commands and domain services for files, Git, terminal, LSP, indexing, AI orchestration, tools, extensions, memory, workspace, and app infrastructure.
- `src-tauri/resources/`: runtime resource metadata used by the desktop app.
- `src-tauri/binaries/`: bundled language-server and helper binaries.
- `catalog/`: module catalog data for optional DLWAY modules.
- `scripts/`: release, setup, LSP download, and ML helper scripts.
- `claurst/`: the optional agent engine's sources (shipped with its GPL text, see `LICENSE.md`).
- `src/studio/`: the DLWAY Studio inside the app (below).

## The DLWAY Studio inside the IDE

The Studio's modules (Data Hub, Connections, PrepFlow, Model Builder, Experiments, Pipelines, Research, Dashboard,
Deployment, Fine-Tune) are the web Studio's own code, run in a same-origin frame (`studio.html`) so the two apps'
styles cannot touch each other. The IDE shows one module at a time as a page or a tab (Settings → Layout).

- `src/studio/vendor/`: a copy of the web repository's code (`../DLWAY`), made by `npm run studio:sync` from
  `src/studio/manifest.json`. **Never edit it**: `npm run studio:check` fails when a file differs from `VENDOR.json`.
- `src/studio/desktop/overrides/`: desktop versions of web files, resolved in place of the vendored ones by
  `scripts/vite-studio.mjs`, which also holds small build patches (`PATCHES`) to web files. `studio-sync` stops when
  the web changes a file that is overridden or patched, until the change is reviewed (`--accept`).
- `src/studio/desktop/`: the frame's host. `StudioApp.tsx` mounts the modules and answers the IDE (`window.__dlwayStudio`,
  typed in `bridge.ts`); `api/` serves the web's `/api/studio/*` routes inside the page; `platform/` replaces browser
  services with Rust ones (files, network through `egress`, Python through a local kernel); `host/` connects the
  modules to the IDE (Train on PyTorch, native classical training, the pipeline clock, settings shared with the IDE,
  the capabilities the IDE's agent can call).
- `src/application/studio/`: the IDE's side: opening modules (`studioViews.ts`), the bridge the frame calls
  (`ideBridge.ts`, `window.__dlwayDesktop`), Explorer actions (`openInDataHub.ts`), the Jobs panel's Studio jobs, and
  the agent's `dlway_*` tools (`studioAgentTools.ts`).
- Rust: `domain/studio/` (the native DuckDB engine, file access, egress, keychain secrets, the project's records),
  `domain/infer/` (ONNX Runtime scoring, embeddings, the local model endpoint), `domain/ml/classical/` (the Model
  Builder's classical algorithms, matching the web's scripts exactly), `domain/portable/` (projects exported for
  training, the runner's runs), `application/portable_cli.rs` (the `dlway` command), `commands/pipelines.rs` (the
  pipeline clock and folder watcher).

What differs from the web for the person using it: `docs/desktop-differences.md`. The plans behind this work:
`docs/native-port/`. Optional add-ons (the module catalog) are listed in `catalog/MODULE_SOURCES.md`; three of them
overlap a Studio module and are kept as add-ons: Pipeline Export (Kubeflow / TFX), MLflow / W&B Runs and Model Serving
(`docs/mvs/30-consolidation.md`). The PyTorch ML Studio was removed; the Studio's Model Builder trains with PyTorch
(`docs/mvs/decisions.md` D-23).

## Frontend Notes

The frontend renders the workbench, editor, terminal panels, agent UI, settings, ML panels, visual lab, extension management, module installation, browser-assisted research, and right sidebar. Normal desktop filesystem access goes through Tauri IPC in `src/tauri_bridge.ts`.

Important frontend areas:

- `src/agent.ts`: agent runtime, slash commands, tool calling, streaming events, and workflow integration.
- `src/system_prompt.ts`: mode-specific system prompt builder.
- `src/store/`: Zustand slices for workspace, editor, terminal, inference, settings, modules, Git, and agent state.
- `src/components/`: reusable UI panels and workbench surfaces.
- `src/application/`: frontend application services for agent bootstrap, research, testing, terminal, enterprise policy, and extension hosting.
- `src/domain/`: frontend domain models for agent tools, settings, modules, MCP catalog, skills, tests, symbols, and workspace concepts.

## Backend Notes

The backend exposes Tauri commands and agent tools for local development workflows. Tool registration should stay aligned between Rust schemas and frontend tool definitions.

Important backend areas:

- `src-tauri/src/lib.rs`: process runner and Tauri command registration.
- `src-tauri/src/application/commands/`: IPC command modules for file, Git, terminal, LSP, AI, MCP, PyTorch, visual tooling, remote helpers, and system utilities.
- `src-tauri/src/domain/tools/`: tool schema, registry, dispatch, filesystem, browser, Git, terminal, and editor helpers.
- `src-tauri/src/domain/ai/`: AI engine, streaming, model routing, tool invocation, and local inference.
- `src-tauri/src/domain/editor/`: LSP bundle resolution and editor services.
- `src-tauri/src/domain/extensions/`: extension host, module registry, skill install review, and extension metadata.
- `src-tauri/src/domain/workspace/`: workspace services, attachment handling, and project context.

## Development Notes

- Keep frontend and backend tool names synchronized when adding or removing tools.
- Keep module catalog entries neutral and tied to current product features.
- Generated assets and bundled third-party data should not be hand-edited unless the app surfaces them directly.
- Prefer targeted tests and static checks for the subsystem being changed.
- The Vite dev server has an Ollama development proxy for local inference transport.
