# 19 — Research (paper to running project)

> **Audit, 4 December 2026.** Opens. Cannot go further: the Studio's AI provider cannot be set ([STATUS.md](../STATUS.md), fault 5). All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/Research.tsx` + `research/` (27 files, ~7,400 lines: `shell.tsx`, the stages `SourcesStage`, `ReviewStage`, `ConfigurationStage`, `GenerateStage`, `ResultsStage`, `EvidenceReader`, `BaselinesPanel`, …); logic in `lib/research/` (81 files, ~7,700 lines: `ingestion/`, `extraction/`, `generation/`, `execution/`, `baselines/`, `figures/`, `reconciliation/`); user guide `DLWAY/docs/research.md` |
| Runtime closure | 1,088 files, ~168,300 lines |
| Desktop approach | **Vendored as is.** AI calls go to the IDE's provider (03 N-7, N-8); native execution runs on the local kernel, in the project folder |
| Estimate | **4 d** |

## 1. What the web module does

One research session at a time, through five stages ([DLWAY/docs/research.md](../../../../DLWAY/docs/research.md)): **Sources** (PDFs, arXiv ids, pasted text; scanned pages read with OCR or, opt-in, with the AI provider's vision model), **Review** (extracted facts with evidence links into the page, decisions between conflicting values, inferred shapes), **Configuration** (every setting with its origin and audit; edits regenerate), **Generate & run** (concrete PyTorch, TF.js or scikit-learn projects published into the project; smoke and full runs; native runs on an attached Python runtime in two-epoch segments with resume and reconcile), **Results** (runs, metrics, histories, automatic editable Dashboard figures with frozen provenance, paper-vs-ours comparison, simple baselines). Export/import as a Research ZIP.

## 2. MVS scope

**Must work**

1. New session; add a PDF from disk and an arXiv id (03 N-8); pdf.js text extraction; mark the primary source.
2. **Analyze sources** with the IDE's AI provider (N-7); Review with evidence links and the docked reader; settle decisions.
3. Configuration edits and regeneration.
4. **Generate** a PyTorch project into the folder (the web's folder publication with its journal and Keep/Replace for edited files); open the generated files in Monaco.
5. **Smoke run** and **full tabular run** natively on the local kernel (N-10), in the project folder; resume next segment; results with history and confusion counts.
6. Simple baselines (logistic regression etc.) and the paper-vs-ours table.
7. Automatic figures into a Dashboard.

**Comes along**: TF.js browser runs of generated projects, Research ZIP export/import, variants, figure editing, reconciliation of an interrupted run.

**Off on the desktop**: in-device OCR of scanned pages (Tesseract and the GLM OCR worker are off, 02 H-10); scanned pages can still be read with the provider's vision model (opt-in) or typed in by hand, as the web allows.

## 3. How it comes over

- Seams: files (sources stored in the project; folder publication through the polyfill), the AI relay (analysis, OCR, tasks), the kernel.
- **Desktop advantage to use**: the web limits a native snapshot to a 1 MiB payload because it is sent to a possibly remote kernel. On the desktop the generated project is already in the project folder and the kernel's working directory is that folder, so full runs can read complete datasets in place. Check whether `lib/research/execution/native.ts` already supports an "available native data path"; if it does, make the desktop declare the project folder as that path (override of the small function that decides it); if not, keep the web limit for the MVS and note it.
- Research's own provider profiles: on the web, Research settings hold a provider profile and key. On the desktop, the profile list shows the IDE's configured provider as the only profile (consistent with modules/20).

## 4. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-RS-1 | Bring-up; Sources with PDF and arXiv; text extraction | 0.5 d |
| M-RS-2 | Analysis and Review on the AI relay with Ollama (a 7B+ model) and a cloud provider; evidence reader | 1 d |
| M-RS-3 | Generate into the folder; edited-file conflict path; recovery of an interrupted publication | 0.5 d |
| M-RS-4 | Native smoke and full runs on the local kernel; resume; the native-data-path question above | 1.5 d |
| M-RS-5 | Baselines, comparison, automatic figures | 0.5 d |

## 5. Acceptance

| Check | Result |
|---|---|
| A tabular MLP paper from the web's maintained acceptance fixtures goes from PDF to a smoke run on the desktop | Broken: no AI provider can be set |
| A full run on the paper's dataset (bound from the Data Hub) completes on the GPU; Results and the Dashboard figure appear | Broken: no AI provider can be set |
| With the provider off, the Sources and Review stages say what is needed and nothing crashes | Partly: opens (3 Dec); the setup button leads to settings without that option |

## 6. Risks

- **Quality of extraction with small local models**: the web's evaluation notes (`DLWAY/docs/canvas-copilot-eval-*.md`) show small local models struggle; the demo should name a model that works (e.g. a 7B+ instruct model in Ollama, or a cloud model).
