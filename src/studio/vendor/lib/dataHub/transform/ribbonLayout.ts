// How the Transform window's ribbon arranges the DataHub transform allowlist
// (lib/ml/preprocessing/surfaces.ts) — tabs, each holding captioned groups of commands, the way
// Power Query's editor lays out Home / Transform / Add Column.
//
// The allowlist's own groups (column, row, reduce, combine, quality) are an engineering split; people
// look for "remove duplicates" under Home and "trim" under Transform. A transform may appear on more
// than one tab (Power Query repeats its common commands too). One that is on the allowlist but not
// placed here still shows, in a "More" group on the last tab, so a newly allowlisted transform is
// never silently unreachable.
//
// Like the Office ribbons, a group has large buttons for the tools people reach for most and small
// ones (an icon and a short name, three to a column) for the ones used now and then, so a tab stays
// the width of a screen instead of scrolling. A tab that would still be long is split in two.

export interface RibbonGroupLayout {
  caption: string;
  /** Large buttons: the tools used most. */
  transformIds: readonly string[];
  /** Small buttons beside them, three to a column: the tools used less often. */
  compactIds?: readonly string[];
}

export interface RibbonTabLayout {
  id: string;
  label: string;
  groups: readonly RibbonGroupLayout[];
}

export const RIBBON_LAYOUT: readonly RibbonTabLayout[] = [
  {
    id: "home",
    label: "Home",
    groups: [
      { caption: "Manage columns", transformIds: ["column-select", "reorder-columns", "rename-column", "cast-type"] },
      { caption: "Reduce rows", transformIds: ["filter-rows", "deduplicate-rows", "drop-missing-rows"], compactIds: ["keep-duplicates", "drop-empty-records", "remove-errors"] },
      // The presets of Keep rows ("Keep top rows", "Remove bottom rows", …) join this group as small buttons.
      { caption: "Keep or remove rows", transformIds: ["keep-rows"] },
      { caption: "Sort & group", transformIds: ["sort-rows", "aggregate-group-by"], compactIds: ["reverse-rows", "count-rows"] },
      { caption: "Combine", transformIds: ["join", "union"] },
    ],
  },
  {
    id: "transform",
    label: "Transform",
    groups: [
      { caption: "Text", transformIds: ["trim-whitespace", "normalize-case", "split-column", "merge-columns"], compactIds: ["format-column", "parse-structured", "build-structured"] },
      // Detect data types (a window command) joins this group.
      { caption: "Any column", transformIds: ["cast-type", "standardize-values", "find-replace", "fill-forward-backward"], compactIds: ["parse-values", "replace-errors", "sanitize-column-names", "advanced-filter"] },
      // The presets of Round and Column maths ("Round up", "Absolute value", "Multiply", …) join this group as small buttons.
      { caption: "Numbers", transformIds: ["round-numbers", "column-math"] },

    ],
  },
  {
    id: "reshape",
    label: "Reshape",
    groups: [
      { caption: "Rows and columns", transformIds: ["pivot", "melt", "transpose"], compactIds: ["flatten-hierarchy"] },
      { caption: "Header row", transformIds: ["promote-header", "demote-header"] },
      { caption: "Make rows", transformIds: ["generate-date-table", "generate-sequence", "expand-rows", "sample-rows"], compactIds: ["fill-series", "generate-random-data", "create-table"] },
      { caption: "Match and update", transformIds: ["record-linkage", "scd-merge", "compare-tables"], compactIds: ["consolidate", "blend-data"] },
    ],
  },
  {
    id: "add-column",
    label: "Add column",
    groups: [
      { caption: "From scratch", transformIds: ["derive-column", "conditional-column"], compactIds: ["derive-columns", "index-column"] },
      { caption: "From existing columns", transformIds: ["duplicate-column"], compactIds: ["merge-columns", "split-column", "regex-extract", "hash-column"] },
      { caption: "Dates", transformIds: ["extract-date-parts", "date-difference"] },
      { caption: "Calculate", transformIds: ["rank-column", "running-total", "percent-of-total"], compactIds: ["bin"] },
    ],
  },
  {
    id: "parse",
    label: "Parse",
    groups: [
      { caption: "Lists", transformIds: ["normalize-delimited-tokens", "explode-to-rows"] },
      { caption: "Structure", transformIds: ["schema-discovery"] },
      { caption: "Addresses", transformIds: ["ip-convert", "url-parse"] },
    ],
  },
  {
    id: "analyze",
    label: "Statistics",
    groups: [
      { caption: "Describe", transformIds: ["describe-statistics"], compactIds: ["count-rows"] },
    ],
  },
  {
    id: "quality",
    label: "Data quality",
    groups: [
      { caption: "Row source", transformIds: [], compactIds: ["add-row-origin"] },
      { caption: "Cleanup", transformIds: ["deduplicate-rows", "merge-duplicates", "drop-empty-records", "drop-constant-columns"] },
      { caption: "Fix from knowledge", transformIds: ["dictionary-replace"] },
    ],
  },
];

export interface ResolvedRibbonGroup<T> {
  caption: string;
  /** Large buttons. */
  items: T[];
  /** Small buttons. */
  compactItems: T[];
}

export interface ResolvedRibbonTab<T> {
  id: string;
  label: string;
  groups: ResolvedRibbonGroup<T>[];
}

/**
 * Resolves the layout against the transforms actually available. Ids that aren't available are
 * dropped (and a group left empty disappears); transforms never placed anywhere land in a "More"
 * group on the last tab, as large buttons so a newly allowlisted tool is easy to find.
 */
export function resolveRibbon<T extends { id: string }>(available: readonly T[], layout: readonly RibbonTabLayout[] = RIBBON_LAYOUT): ResolvedRibbonTab<T>[] {
  const byId = new Map(available.map((t) => [t.id, t]));
  const placed = new Set<string>();
  const pick = (ids: readonly string[] = []): T[] =>
    ids.map((id) => byId.get(id)).filter((t): t is T => {
      if (t) placed.add(t.id);
      return !!t;
    });

  const tabs: ResolvedRibbonTab<T>[] = layout.map((tab) => ({
    id: tab.id,
    label: tab.label,
    groups: tab.groups
      .map((group) => ({ caption: group.caption, items: pick(group.transformIds), compactItems: pick(group.compactIds) }))
      .filter((group) => group.items.length + group.compactItems.length > 0),
  }));

  const unplaced = available.filter((t) => !placed.has(t.id));
  if (unplaced.length > 0 && tabs.length > 0) tabs[tabs.length - 1].groups.push({ caption: "More", items: unplaced, compactItems: [] });
  return tabs.filter((tab) => tab.groups.length > 0);
}

export interface MergedRibbonGroup<T, C extends { small?: boolean }> {
  caption: string;
  items: T[];
  compactItems: T[];
  /** Window commands drawn as large buttons. */
  commands: C[];
  /** Window commands (and tool presets) drawn as small buttons. */
  compactCommands: C[];
}

/**
 * Sets the commands the window adds (refresh, detect types, the presets of a tool) into the groups of
 * a tab: a command whose caption matches a group joins it, so "Round up" sits beside "Round" rather
 * than in a group of its own; one that matches none gets a group after the tool groups.
 */
export function mergeRibbonCommands<T, C extends { small?: boolean }>(groups: readonly ResolvedRibbonGroup<T>[], commandGroups: readonly { caption: string; commands: readonly C[] }[]): MergedRibbonGroup<T, C>[] {
  const merged: MergedRibbonGroup<T, C>[] = groups.map((group) => ({ caption: group.caption, items: group.items, compactItems: group.compactItems, commands: [], compactCommands: [] }));
  for (const commandGroup of commandGroups) {
    let target = merged.find((group) => group.caption === commandGroup.caption);
    if (!target) {
      target = { caption: commandGroup.caption, items: [], compactItems: [], commands: [], compactCommands: [] };
      merged.push(target);
    }
    for (const command of commandGroup.commands) (command.small ? target.compactCommands : target.commands).push(command);
  }
  return merged;
}
