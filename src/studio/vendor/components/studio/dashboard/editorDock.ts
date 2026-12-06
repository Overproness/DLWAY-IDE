// Where the dashboard editor's side panels go, from the width of the editor (redesign/PRINCIPLES.md §2). Pure, so the rule is tested
// without a browser. Widths are in rem, as the panels' own classes are, so the rule holds whatever the root font size (the desktop app's
// is not the browser's 16 px).
//
// The canvas keeps at least CANVAS_MIN (30rem, 480 px at 16 px). With a visual selected there are three side panels: the chart palette
// and the field list on the left, Format/Filters on the right. They give way in this order as the editor narrows:
//   1. the palette and the field list share one rail, with a tab for each;
//   2. Format/Filters opens over the canvas from the right edge, from a button, instead of sitting beside it;
//   3. the rail opens over the canvas from the left edge too.
// Without a selection only the palette is there; it sits beside the canvas while there is room and otherwise opens over it.

export const CANVAS_MIN = 30;
/** The chart palette (w-48). */
export const PALETTE_WIDTH = 12;
/** The field list, and the shared rail (w-52). */
export const FIELDS_WIDTH = 13;
/** Format/Filters (w-64). */
export const INSPECTOR_WIDTH = 16;

export interface EditorDock {
  /** "split": the palette and the field list side by side; "tabs": one rail with a tab for each. */
  left: "split" | "tabs";
  /** The left side sits beside the canvas (true) or opens over it from a button (false). */
  leftDocked: boolean;
  /** Format/Filters sits beside the canvas (true) or opens over it from a button (false). */
  inspectorDocked: boolean;
}

/** `width`: the editor's width in rem; 0 while it has not been measured. */
export function editorDock(width: number, selected: boolean): EditorDock {
  // Not measured yet (the first paint, tests without layout): as on a wide screen.
  if (width <= 0) return { left: "split", leftDocked: true, inspectorDocked: true };
  const fields = selected ? FIELDS_WIDTH : 0;
  const inspector = selected ? INSPECTOR_WIDTH : 0;
  if (width >= PALETTE_WIDTH + fields + inspector + CANVAS_MIN) return { left: "split", leftDocked: true, inspectorDocked: true };
  const rail = selected ? FIELDS_WIDTH : PALETTE_WIDTH;
  if (width >= rail + inspector + CANVAS_MIN) return { left: "tabs", leftDocked: true, inspectorDocked: true };
  if (width >= rail + CANVAS_MIN) return { left: "tabs", leftDocked: true, inspectorDocked: false };
  return { left: "tabs", leftDocked: false, inspectorDocked: false };
}
