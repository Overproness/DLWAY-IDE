# 21 — Settings

> **Audit, 4 December 2026.** Not built. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/settings/SettingsView.tsx` + 36 files (~4,200 lines): account dialogs and sections, Copilot provider, local model, editor, keyboard shortcuts, packs, data saver, agent mode, compute/offline, privacy |
| Desktop approach | **Not vendored as a view.** The IDE's settings page (`src/components/SettingsPage.tsx`, `src/components/settings/panels.tsx`) gains a **DLWAY Studio** group. Web settings that matter on the desktop are re-expressed there; the Studio code reads them through overrides |
| Estimate | **2.5 d** |

## 1. Where each web setting goes

| Web setting | Desktop |
|---|---|
| Account, profile, two-factor, sign-out, billing | Gone (no accounts, 02 H-10) |
| AI provider and model (`CopilotProviderCard`, `ProviderConnectionList`) | IDE Settings → AI (existing), shared with the Studio (modules/20) |
| Local model (WebLLM) | Gone (off); Ollama in IDE AI settings covers local models |
| Editor settings, keyboard shortcuts | IDE's own (the Studio has no editor of its own on the desktop) |
| Agent mode | IDE agent settings |
| Packs (icon packs), appearance of the web Explorer | Gone |
| Data saver, EDA mode | DLWAY Studio → Data (the web stores them in `localStorage`; the override reads the IDE setting) |
| Compute: remote Jupyter server, offline Studio | DLWAY Studio → Python (the local server is automatic; an option to attach a **remote** Jupyter server instead stays available, as on the web) |
| Privacy (analytics opt-out) | Gone (no analytics on the desktop) |
| Kaggle and Hugging Face keys (Data Hub dialogs on the web) | DLWAY Studio → Accounts for data sources (also still enterable from the Data Hub dialogs) |

## 2. The DLWAY Studio settings group

| Section | Settings |
|---|---|
| **Python** | Environment for this project (C-1 picker); "Start the Python kernel automatically" (on); remote Jupyter server URL and token (off by default); DLWAY base packages: install/repair |
| **Compute** | Preferred device for GPU runs (auto, CUDA, CPU); in-app training backend (auto, WebGPU, WebGL, CPU); warn when an in-app run and a GPU run overlap |
| **Data** | Large-file threshold for linked sources (default 256 MB); EDA mode; data saver; where downloads go (default `<project>/.dlway/downloads/`) |
| **Data sources** | Kaggle username/key (keychain); Hugging Face token (keychain); database connections (opens the Connections screen) |
| **AI in the Studio** | Shows the IDE provider in use; per-feature switches (canvas suggestions, Dashboard Ask, Research analysis) |
| **Experimental** | `dlway.experimental` (01 G-5) |

Settings are stored the IDE's way (user settings, workspace settings for per-project values such as the environment, which also lands in `.dlway/studio-desktop.json`, N-9). Secrets never go into settings files.

## 3. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-ST-1 | DLWAY Studio settings group in `settings/panels.tsx` with the sections above | 1 d |
| M-ST-2 | Overrides that make the Studio read these settings (data saver, EDA mode, thresholds, remote Jupyter, training backend) | 1 d |
| M-ST-3 | Settings search finds them; links from Studio "set up" prompts land on the right section | 0.5 d |

## 4. Acceptance

| Check | Result |
|---|---|
| Changing the large-file threshold changes how the Data Hub imports a 300 MB file | Not built: comes with linked imports (native-port plan 03 step 2); the Data Hub has no threshold to set yet |
| Attaching a remote Jupyter server instead of the local one routes Studio Python there | Not checked. The Studio's own "Connect compute" dialog (Model Builder, Research) works as on the web, for the window's session; not repeated in Settings |
| Kaggle key entered in Settings works in the Data Hub without re-entering | Done (4 Dec, real window; Settings → DLWAY Studio → Data Sources) |
| Data Hub overview (EDA) mode and Studio AI switches set in Settings reach an open Studio | Done (4 Dec, real window: the Data Hub's `edaMode` followed Off/Complete/Quick without a reload; turning All Studio AI off reached the frame's AI gates and its settings route) |
