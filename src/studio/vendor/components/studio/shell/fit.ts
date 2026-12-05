// Which items of a one-row bar fit, and in what form. Pure, so the rule can be tested without a browser.
//
// A bar never wraps. When its items do not fit, they give way in order of priority, lowest first:
//   1. an item with a compact form (usually its icon alone) takes it;
//   2. an item that has an entry in the "More" menu moves there, and one that may be left out goes;
//   3. what still does not fit is left to the items that can shrink (a name that truncates).
// The "More" button only takes room once something is in it.

export type FitMode = "full" | "compact" | "menu" | "hidden";

export interface FitInput {
  id: string;
  /** Higher stays in its full form longer. */
  priority: number;
  /** Width of the full form, in pixels. */
  full: number;
  /** Width of the compact form, when the item has one. */
  compact?: number;
  /** Has an entry in the "More" menu. */
  menu?: boolean;
  /** May be left out altogether when there is no room (a status that is also shown elsewhere). */
  drop?: boolean;
}

export function fitItems(items: readonly FitInput[], available: number, gap: number, moreWidth: number): Record<string, FitMode> {
  const modes: Record<string, FitMode> = {};
  for (const item of items) modes[item.id] = "full";

  const widthOf = (item: FitInput): number => {
    const mode = modes[item.id];
    if (mode === "menu" || mode === "hidden") return 0;
    return mode === "compact" ? (item.compact ?? item.full) : item.full;
  };
  const total = (): number => {
    const shown = items.filter((item) => modes[item.id] === "full" || modes[item.id] === "compact");
    const widths = shown.reduce((sum, item) => sum + widthOf(item), 0);
    const anyInMenu = items.some((item) => modes[item.id] === "menu");
    const count = shown.length + (anyInMenu ? 1 : 0);
    return widths + Math.max(0, count - 1) * gap + (anyInMenu ? moreWidth : 0);
  };

  // Lowest priority first; among equals, the later item gives way first (it is further from the start of the bar).
  const order = items.map((item, index) => ({ item, index })).sort((a, b) => a.item.priority - b.item.priority || b.index - a.index);

  for (const { item } of order) {
    if (total() <= available) return modes;
    if (item.compact !== undefined && item.compact < item.full) modes[item.id] = "compact";
  }
  for (const { item } of order) {
    if (total() <= available) return modes;
    if (item.menu) modes[item.id] = "menu";
    else if (item.drop) modes[item.id] = "hidden";
  }
  return modes;
}
