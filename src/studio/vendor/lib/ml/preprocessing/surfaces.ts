// Tool ownership for the two data-preparation surfaces. Data Hub's Transform
// owns Power Query-style table shaping; PrepFlow owns ML preprocessing, feature
// learning, imaging, audio and model diagnostics. Palettes must not repeat tools.
// Visibility never unregisters a transform: saved recipes and graphs retain
// their existing execution and settings support.

import { getAllTransforms, getTransform } from "./registry";
import type { Transform, TransformSurface } from "./types";

export type DataHubGroup = "column" | "row" | "reduce" | "combine" | "quality";

export interface DataHubSurfaceEntry {
  transformId: string;
  group: DataHubGroup;
  /** Ribbon label — short enough for a ribbon button; falls back to Transform.name when absent. */
  label?: string;
  order: number;
}

export const DATA_HUB_TRANSFORMS: readonly DataHubSurfaceEntry[] = [
  // Columns and formulas
  { transformId: "rename-column", group: "column", label: "Rename", order: 0 },
  { transformId: "cast-type", group: "column", label: "Data type", order: 1 },
  { transformId: "column-select", group: "column", label: "Choose columns", order: 2 },
  { transformId: "reorder-columns", group: "column", label: "Reorder columns", order: 3 },
  { transformId: "split-column", group: "column", label: "Split column", order: 4 },
  { transformId: "merge-columns", group: "column", label: "Merge columns", order: 5 },
  { transformId: "format-column", group: "column", label: "Format", order: 6 },
  { transformId: "trim-whitespace", group: "column", label: "Trim", order: 7 },
  { transformId: "normalize-case", group: "column", label: "Change case", order: 8 },
  { transformId: "sanitize-column-names", group: "column", label: "Clean names", order: 9 },
  { transformId: "derive-column", group: "column", label: "Custom column", order: 10 },
  { transformId: "hash-column", group: "column", label: "Hash", order: 11 },
  { transformId: "bin", group: "column", label: "Bin", order: 12 },
  { transformId: "conditional-column", group: "column", label: "Conditional column", order: 13 },
  { transformId: "index-column", group: "column", label: "Index", order: 14 },
  { transformId: "duplicate-column", group: "column", label: "Duplicate column", order: 15 },
  { transformId: "extract-date-parts", group: "column", label: "Date parts", order: 16 },
  { transformId: "date-difference", group: "column", label: "Time between", order: 17 },
  { transformId: "rank-column", group: "column", label: "Rank", order: 18 },
  { transformId: "running-total", group: "column", label: "Running total", order: 19 },
  { transformId: "percent-of-total", group: "column", label: "Percent of total", order: 20 },
  { transformId: "parse-values", group: "column", label: "Parse numbers and dates", order: 23 },
  { transformId: "parse-structured", group: "column", label: "Parse JSON / XML", order: 24 },
  { transformId: "derive-columns", group: "column", label: "Custom columns", order: 40 },
  { transformId: "build-structured", group: "column", label: "Build JSON / XML", order: 41 },
  { transformId: "fill-series", group: "column", label: "Fill series", order: 42 },
  { transformId: "normalize-delimited-tokens", group: "column", label: "Clean list values", order: 43 },
  { transformId: "schema-discovery", group: "column", label: "Discover structure", order: 44 },
  { transformId: "ip-convert", group: "column", label: "Convert IP addresses", order: 45 },
  { transformId: "url-parse", group: "column", label: "URL parts", order: 46 },

  // Filter, sort and create rows
  { transformId: "filter-rows", group: "row", label: "Filter rows", order: 0 },
  { transformId: "sort-rows", group: "row", label: "Sort rows", order: 1 },
  { transformId: "deduplicate-rows", group: "row", label: "Remove duplicates", order: 2 },
  { transformId: "drop-missing-rows", group: "row", label: "Remove missing", order: 3 },
  { transformId: "drop-empty-records", group: "row", label: "Remove empty", order: 4 },
  { transformId: "keep-rows", group: "row", label: "Keep rows", order: 5 },
  { transformId: "keep-duplicates", group: "row", label: "Keep duplicates", order: 6 },
  { transformId: "reverse-rows", group: "row", label: "Reverse rows", order: 7 },
  { transformId: "remove-errors", group: "row", label: "Remove errors", order: 8 },
  { transformId: "generate-sequence", group: "row", label: "Generate sequence", order: 9 },
  { transformId: "expand-rows", group: "row", label: "Expand rows", order: 10 },
  { transformId: "generate-date-table", group: "row", label: "Date table", order: 11 },
  { transformId: "merge-duplicates", group: "row", label: "Merge duplicates", order: 12 },
  { transformId: "sample-rows", group: "row", label: "Sample rows", order: 13 },
  { transformId: "add-row-origin", group: "row", label: "Row source", order: 14 },
  { transformId: "advanced-filter", group: "row", label: "Advanced filter", order: 15 },
  { transformId: "generate-random-data", group: "row", label: "Random data", order: 16 },
  { transformId: "create-table", group: "row", label: "Blank table", order: 17 },
  { transformId: "explode-to-rows", group: "row", label: "Split values into rows", order: 19 },

  // Clean values and summarize
  { transformId: "aggregate-group-by", group: "reduce", label: "Group by", order: 0 },
  { transformId: "drop-constant-columns", group: "reduce", label: "Drop constant", order: 1 },
  { transformId: "standardize-values", group: "reduce", label: "Replace values", order: 2 },
  { transformId: "regex-extract", group: "reduce", label: "Extract (regex)", order: 3 },
  { transformId: "count-rows", group: "reduce", label: "Count rows", order: 4 },
  { transformId: "find-replace", group: "reduce", label: "Find and replace", order: 5 },
  { transformId: "round-numbers", group: "reduce", label: "Round", order: 6 },
  { transformId: "column-math", group: "reduce", label: "Arithmetic", order: 7 },
  { transformId: "fill-forward-backward", group: "reduce", label: "Fill down / up", order: 8 },
  { transformId: "replace-errors", group: "reduce", label: "Replace errors", order: 9 },
  { transformId: "describe-statistics", group: "reduce", label: "Describe", order: 10 },
  { transformId: "dictionary-replace", group: "reduce", label: "Spell-check", order: 30 },

  // Combine and reshape tables
  { transformId: "join", group: "combine", label: "Join", order: 0 },
  { transformId: "union", group: "combine", label: "Append", order: 1 },
  { transformId: "promote-header", group: "combine", label: "First row as header", order: 2 },
  { transformId: "melt", group: "combine", label: "Unpivot", order: 3 },
  { transformId: "pivot", group: "combine", label: "Pivot", order: 4 },
  { transformId: "transpose", group: "combine", label: "Transpose", order: 5 },
  { transformId: "demote-header", group: "combine", label: "Headers as first row", order: 6 },
  { transformId: "flatten-hierarchy", group: "combine", label: "Flatten hierarchy", order: 8 },
  { transformId: "scd-merge", group: "combine", label: "Update a dimension", order: 9 },
  { transformId: "record-linkage", group: "combine", label: "Link records", order: 10 },
  { transformId: "compare-tables", group: "combine", label: "Compare tables", order: 11 },
  { transformId: "blend-data", group: "combine", label: "Blend", order: 12 },
  { transformId: "consolidate", group: "combine", label: "Consolidate tables", order: 13 },
];

export const DATA_HUB_TRANSFORM_IDS: ReadonlySet<string> = new Set(
  DATA_HUB_TRANSFORMS.map((e) => e.transformId),
);

const DATA_HUB_GROUP_ORDER: readonly DataHubGroup[] = ["column", "row", "reduce", "combine", "quality"];

/** These table edits are reached through the Transform grid, not a node palette. */
export const DATA_HUB_GRID_TRANSFORM_IDS: ReadonlySet<string> = new Set(["edit-cells", "add-rows"]);

/** Explicit surfaces may hide a tool or assign it a single home. Data Hub wins
 *  a legacy declaration containing both surfaces, so palettes never overlap. */
function ownsSurface(transform: Transform, surface: TransformSurface): boolean {
  if (transform.surfaces?.length === 0) return false;
  const dataHub = transform.surfaces
    ? transform.surfaces.includes("dataHub")
    : DATA_HUB_TRANSFORM_IDS.has(transform.id) || DATA_HUB_GRID_TRANSFORM_IDS.has(transform.id);
  return surface === "dataHub" ? dataHub : !dataHub;
}

export function getTransformsForSurface(surface: TransformSurface): Transform[] {
  return getAllTransforms().filter(transform => ownsSurface(transform, surface)
    && !DATA_HUB_GRID_TRANSFORM_IDS.has(transform.id));
}

export function isTransformOnSurface(id: string, surface: TransformSurface): boolean {
  const transform = getTransform(id);
  return !!transform && ownsSurface(transform, surface);
}

/** The name a DataHub surface shows for a transform: the allowlist's label when it sets one ("Append" for union), else the transform's own. */
export function dataHubLabel(transform: Transform): string {
  return DATA_HUB_TRANSFORMS.find((e) => e.transformId === transform.id)?.label ?? transform.name;
}

/** Groups the DataHub-surfaced transforms into ribbon sections, ordered per DATA_HUB_TRANSFORMS. */
export function getDataHubRibbon(): Record<DataHubGroup, Transform[]> {
  const byId = new Map(getAllTransforms().map((t) => [t.id, t]));
  const entriesByGroup = new Map<DataHubGroup, DataHubSurfaceEntry[]>();
  for (const entry of DATA_HUB_TRANSFORMS) {
    const list = entriesByGroup.get(entry.group) ?? [];
    list.push(entry);
    entriesByGroup.set(entry.group, list);
  }

  const result = {} as Record<DataHubGroup, Transform[]>;
  for (const group of DATA_HUB_GROUP_ORDER) {
    const entries = [...(entriesByGroup.get(group) ?? [])].sort((a, b) => a.order - b.order);
    result[group] = entries
      .map((e) => byId.get(e.transformId))
      .filter((t): t is Transform => t != null && ownsSurface(t, "dataHub"));
  }
  return result;
}
