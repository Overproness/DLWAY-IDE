# 16 — Fitting the Studio into the IDE: what was never built

Written 4 December 2026, from the audit in [../mvs/STATUS.md](../mvs/STATUS.md). Size of the whole: **XL**. Steps are
independent unless said. Ask before changing the web repository.

## Step 1: one project, web and desktop (L) — design first

The two apps cannot read each other's records today. The desktop keeps them in `.dlway/project.db` and neither reads
nor writes `.dlway/project.json` or `dlway.json`'s project entry; only the web's code editor (not included) mirrors
that manifest, and the web keeps datasets in browser storage. Only the portable export (`dlway/`) crosses. The FYP
proposal promises reopening without conversion ([../mvs/07-proposal-alignment.md](../mvs/07-proposal-alignment.md)).

1. Write down what the web actually puts in a folder, and what each side needs from the other.
2. Decide with the user: the web learns to read `project.db`, or both write a shared set of files.
3. Build it, then run the three round-trip checks in [../mvs/40-quality-and-release.md](../mvs/40-quality-and-release.md) §3.

Do this after plan 13 step 1: anything read from a folder must be treated as someone else's.

## Step 2: the IDE sees the Studio (M)

- Studio jobs in the Jobs panel, with cancel (03 N-12).
- Explorer: "Open in Data Hub", "Prepare with PrepFlow", "Open in Model Builder", "Open in Dashboard".
- Commands: Import Data, Train on GPU, Show Jobs.
- Generated code goes to `models/<design>/` (or the module's folder) and asks before replacing a file
  (`src/application/studio/ideBridge.ts` `writeFiles` overwrites without asking today).
- A project tree (datasets, designs, runs, dashboards) if the user wants it: decision D-12 removed the side bar view.

## Step 3: git and the editor (S to M)

[../mvs/modules/22-code-search-git.md](../mvs/modules/22-code-search-git.md): run records take the commit and "dirty"
flag from the real repository (M-CD-1); "open code" actions open IDE tabs (M-CD-2, M-CD-3).

## Step 4: module extras (M to L)

- Deployment "Run locally" (static server for web builds; Python apps as a job with a URL) and `deploy/<name>/`.
- Model Builder: "Debug in IDE" on a GPU run; fixture tests on `iris-mlp` and `digits-cnn`.
- Experiments: reveal the run's folder.
- The Projects module (recent projects, details, rename, clean-up of unused files): plan 10.
- SQLite connections (the web's engine list has no SQLite) and MySQL (a dependency with an open advisory, D-10):
  ask the user whether they are still wanted.

## Step 5: remove the duplicates (S to M)

[../mvs/30-consolidation.md](../mvs/30-consolidation.md) X-1 to X-5. The old PyTorch ML Studio waits for plan 02.

## Step 6: keep the vendored web code honest (M)

- Sync with the web (9 commits and 25 files behind on 4 December), from a clean web tree.
- `studio-sync`: record the hash of each web file an override or build patch replaces, and fail when it changes.
- Override contract tests (02 H-6); run the web's own tests for the vendored libraries (02 H-16); tests for the API
  router; include `studio:typecheck` and an architecture rule for `src/studio/` in the checks.
