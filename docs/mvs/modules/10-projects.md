# 10 — Projects

> **Audit, 4 December 2026.** Not built: there is no Projects module. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/Projects.tsx` (479 lines) + `projects/` (`StorageView`, `useStorage`, `ProjectDetailsPopover`); state in `lib/project-store.ts` (1,271 lines) |
| Desktop approach | **New small desktop surface** over the vendored project store. The web view is mostly about browser storage (quota, browser-only projects, tab lock), which does not apply when a project is a folder |
| Estimate | **3 d** (the wizard itself is [04 C-6](../04-ide-core.md#c-6-welcome-screen-and-new-project-wizard-3-d)) |

## 1. What the web module does

Lists the person's projects (browser-only and folder-backed), creates one from a template, opens, renames, deletes, shows project details (assets, sizes, last activity), manages browser storage (usage per project, clean-up of orphaned blobs), and offers "Open in Desktop" for portable projects. Every other view is gated on a project being open (`UNGATED_VIEWS` in `StudioShell.tsx`).

## 2. MVS scope

**Must work**

- The open folder *is* the project ([02 H-14](../02-studio-host.md#h-14-project-binding-2-d)); "Make this folder a DLWAY project".
- New project (wizard, C-6), open folder, open a portable zip from the web, recent projects.
- A **Projects tab** (`DLWAY: Open Projects`): recent DLWAY projects (portable registry + IDE recent workspaces), each with name, path, last opened, number of datasets/designs/runs, and Open / Reveal / Remove from list.
- **Project details** of the open project: name (rename writes `dlway.json` and `.dlway/project.json`), id, format version, asset counts by type, disk use by folder (`dlway/`, `.dlway/blobs/`, `.dlway/downloads/`), Python environment, last activity (the web's `noteActivity` log).
- **Clean up**: the web's orphaned-blob sweep (`sweepOrphanedBlobs`), now over `.dlway/blobs/`.

**Comes along**: the asset registry, lineage (`recordLineage`, `markDependentsStale`), archive/restore of assets.

**Off on the desktop**: browser-only projects, browser storage quota view, the tab-lock takeover UI (a folder is opened by one window), "Open in Desktop" (we are the desktop; 03 N-11).

## 3. How it comes over

- Vendored: `lib/project-store.ts` and its closure (already in via every module), `components/studio/projects/ProjectDetailsPopover.tsx` (reused inside the desktop tab if it renders without browser-storage props).
- New: `src/studio/desktop/projects/ProjectsTab.tsx` (Studio-styled, so it can use the vendored `components/ui/*`).
- Overrides: `lib/storage/browserBreakdown.ts` and `lib/dataHub/quota.ts` report disk use (02 H-8). `lib/tabLock.ts` stays (it already handles two windows on one project).

## 4. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-PR-1 | Projects tab: recent DLWAY projects list from the portable registry (`portable_registry_list`) and IDE recents | 1 d |
| M-PR-2 | Project details panel (counts, disk use via `fsx_disk_free` + folder sizes, environment, activity) and rename | 1 d |
| M-PR-3 | Clean-up action over `.dlway/blobs/`; "Remove from list" and "Delete project folder…" (confirm, moves to the recycle bin) | 0.5 d |
| M-PR-4 | Tests: binding scenarios (new folder, existing web-written folder, portable zip, read-only folder, newer format) | 0.5 d |

## 5. Acceptance

| Check | Result |
|---|---|
| A folder written by the Web Studio (disk-backed project) opens with all its assets in the side bar | Not built: the desktop does not read `.dlway/project.json` |
| "Make this folder a DLWAY project" on a plain folder creates `dlway.json` and `.dlway/project.json`; the Web Studio opens that folder | Changed, partly: every folder becomes a project by itself; neither file is written, so the Web Studio cannot open it |
| Rename shows in the title bar, side bar and the files | Not built |
| Clean-up removes only unreferenced blobs | Not built |

## 6. Risks

- Folder-backed projects on the web were built for the browser's folder permission model; edge cases (a project opened in both the web and the desktop at once) are left to the existing revision check in `dlway.json` (`revision` bump and Keep/Replace/Keep both on conflict, see the format spec).
