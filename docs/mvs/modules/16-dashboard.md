# 16 — Dashboard (BI and charts)

> **Audit, 4 December 2026.** One chart was made in the app; the table was not run. All items: [STATUS.md](../STATUS.md).

| | |
|---|---|
| Web entry | `components/studio/Dashboard.tsx` (3,490 lines) + `dashboard/` (265 files, ~28,900 lines, including ~40 chart generators in `chartGenerators/`, the Ask panel in `qa/`); `components/studio/chart-registry/`, `d3-templates/`; `lib/dashboard-store.ts`, `lib/model/` (semantic model, DAX-like measures), `lib/formula/` |
| Runtime closure | 1,210 files, ~182,400 lines |
| Desktop approach | **Vendored as is.** Charts are sandboxed D3 in `srcdoc` frames; D3 must load from local assets (spike S-5) |
| Estimate | **4 d** |

## 1. What the web module does

A Tableau/Power BI-style builder: fields list, Rows/Columns/Marks shelves, filters and slicers, ~40 chart types generated as sandboxed D3 (bar, column, line, area, scatter, combo, donut, histogram, box plot, violin, heatmap, treemap, funnel, waterfall, gauge, KPI cards, tables and matrices, maps, network, word cloud…), calculated fields and items, parameters, groups and bins, reference marks, formatting and cell rules, interactions and cross-filtering, a free canvas with widgets, story points, templates, bookmarks, versions, the Ask panel (questions in plain language, through the AI relay), performance panel, writeback tables, an app packager. Dashboards save to `.dlway/visualizations/` in folder projects.

## 2. MVS scope

**Must work**

1. Create a dashboard on a Data Hub dataset; fields list with types.
2. Shelves: drag fields to Rows, Columns, Colour, Size, Label; aggregations; sort.
3. Chart types: bar, column, line, area, scatter, donut, histogram, table, KPI card; switching types keeps the fields.
4. Filters and a slicer; cross-filtering between two charts on one page.
5. Calculated field with the formula editor.
6. Several charts on a page; several dashboards per project; save and reopen (files in `.dlway/visualizations/`).
7. Export a chart as PNG/SVG and the page as an image.
8. Training metrics as a source: a dashboard of a run's history (the web's "live model sources", `liveModelSources.ts`).

**Comes along**: the other chart types (maps need online tiles; off when offline), parameters, story, canvas widgets, templates, bookmarks, versions, groups/bins, reference marks, cell rules, the Ask panel (through N-7), the app packager.

**Off on the desktop**: writeback to databases (no database writes in the MVS), map tiles from online services when offline.

## 3. How it comes over

- Seams: DuckDB-WASM (queries), the files seam (save), local runtime assets (D3 and other libraries the chart frames load, `lib/net/ownCopies.ts` with `NEXT_PUBLIC_OWN_COPY_BASES` set to the local `runtime-assets/`), CSP `frame-src blob: about:` (02 H-12), AI relay for Ask.
- `ChartArea.tsx` has a CDN map (`d3: https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js`); the own-copy mechanism must rewrite it to the local copy so charts work offline (S-5).
- Theme: chart frames read the theme from the parent (`color-scheme` must match, see the comment in `app/globals.css`); the theme bridge must also set `color-scheme` on `.dlway-studio` roots (02 H-7).

## 4. Desktop integration

- Each dashboard appears in the project tree; opening one opens the Dashboard tab on it.
- A pipeline's Refresh Dashboard step updates an open dashboard (comes along).
- "Open Dashboard" on `.dlway/visualizations/*.json` from the Explorer.

## 5. Tasks

| ID | Task | Estimate |
|---|---|---|
| M-DB-1 | Bring-up; S-5 result applied (local D3); chart frames render offline under the CSP | 1 d |
| M-DB-2 | Must-work chart types and shelves on Iris and `gapminder_full.csv`; filters, slicer, cross-filter | 1 d |
| M-DB-3 | Save/reopen, several dashboards, exports (PNG/SVG through `html-to-image`) | 0.5 d |
| M-DB-4 | Theme: light/dark frames, IDE theme switch with a dashboard open | 0.5 d |
| M-DB-5 | Run-history source; Ask panel through the AI relay | 1 d |

## 6. Acceptance

| Check | Result |
|---|---|
| With the network off, a page of bar, line, scatter, donut and KPI charts renders and cross-filters | Not checked (one chart rendered, 3 Dec) |
| A calculated field (ratio of two measures) works in a chart | Not checked |
| Saved dashboards reopen after restarting the IDE; the files are in `.dlway/visualizations/` | Not checked |
| A chart exports to PNG and SVG | Not checked |
| A dashboard of a GPU run's loss curve updates while the run goes | Not checked |
| Switching Dark+ ⇄ Light+ re-themes the charts | Not checked |

## 7. Risks

- **Frame CSP**: `srcdoc` frames inherit the app CSP in Chromium; if a generator needs a library not in `runtime-assets/`, it fails offline. The sync should list every CDN URL in `ChartArea.tsx`'s map and check each has a local copy.
