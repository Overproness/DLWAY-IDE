// dashboard/matrixRows.ts
// A matrix with 2+ fields on Columns is a hierarchy (Category > Sub-category): the rows of the level it shows, and under any row that is opened, the rows of the level below it. Each row carries where it
// sits: __depth (0 for the level shown), __key (the names from the top row down, joined), __expandable (there is a level under it) and __open. These are plain functions so the data layer and the
// matrix's own code agree on them.

/** The unit separator, which joins the names of a row's ancestors and the row in its key. */
export const ROW_KEY_SEPARATOR = "\u001f";

export interface HierarchyRow {
  name: string;
  __depth?: number;
  __key?: string;
  __expandable?: number;
  __open?: number;
  [key: string]: number | string | undefined;
}

export const rowKey = (ancestors: readonly string[], name: string): string => [...ancestors, name].join(ROW_KEY_SEPARATOR);
export const keyNames = (key: string): string[] => key.split(ROW_KEY_SEPARATOR);

/** Is the row with this key open, given the setting of the visual ("all" opens every row that has a level under it). */
export const isRowOpen = (open: readonly string[] | "all" | undefined, key: string): boolean => open === "all" || (Array.isArray(open) && open.includes(key));

/** The rows in the order a sort gives them, level by level: the top rows sorted among themselves, each followed by its own rows sorted among themselves. */
export function sortHierarchy<T extends object>(rows: readonly T[], sort: (siblings: T[]) => T[], depth = 0): T[] {
  const depthOf = (r: T): number => Number((r as { __depth?: unknown }).__depth ?? 0);
  if (!rows.some((r) => depthOf(r) > 0)) return sort([...rows]);
  const blocks: { head: T; below: T[] }[] = [];
  for (const row of rows) {
    if (depthOf(row) <= depth || blocks.length === 0) blocks.push({ head: row, below: [] });
    else blocks[blocks.length - 1].below.push(row);
  }
  const heads = sort(blocks.map((b) => b.head));
  const byHead = new Map(blocks.map((b) => [b.head, b.below]));
  return heads.flatMap((head) => [head, ...sortHierarchy(byHead.get(head) ?? [], sort, depth + 1)]);
}

/** The setting a person's click on an arrow leads to: the keys of the rows open now, with this one flipped. */
export function toggleOpenRows(open: readonly string[], key: string): string[] | undefined {
  const next = open.includes(key) ? open.filter((k) => k !== key) : [...open, key];
  return next.length > 0 ? next : undefined;
}

/** Does a click on a mark of this visual open the level under it? There has to be one (2+ dimensions on Columns, not yet drilled to the last), and the visual not set to pick marks instead. */
export function drillsOnClick(widget: { shelves: { columns: readonly { type: string }[] }; drillPath?: readonly string[]; drillMode?: "drill" | "pick" }): boolean {
  const dims = widget.shelves.columns.filter((f) => f.type === "dimension").length;
  return dims > 1 && (widget.drillPath ?? []).length < dims - 1 && widget.drillMode !== "pick";
}
