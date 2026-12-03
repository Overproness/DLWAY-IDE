// Ribbon commands that are a tool with some of its settings already chosen: "Keep top rows" is Keep rows set to the first rows, "Round up" is Round set to up. The tool's form opens with
// those choices made and the rest left to fill in, so what a person looks for by name is one click away, and the step it makes is an ordinary step of that tool.

export type PresetIcon = "keep-top" | "keep-bottom" | "range" | "remove-top" | "remove-bottom" | "alternate" | "round" | "round-up" | "round-down" | "abs" | "add" | "multiply" | "divide" | "percent";

export interface RibbonPreset {
  id: string;
  /** The tab and group it sits in. */
  tabId: "home" | "transform";
  caption: string;
  label: string;
  hint: string;
  icon: PresetIcon;
  transformId: string;
  params: Record<string, unknown>;
}

export const RIBBON_PRESETS: readonly RibbonPreset[] = [
  { id: "keep-top", tabId: "home", caption: "Keep or remove rows", label: "Keep top rows", hint: "Keep the first rows of the table and drop the rest", icon: "keep-top", transformId: "keep-rows", params: { action: "keep", part: "top", count: 10 } },
  { id: "keep-bottom", tabId: "home", caption: "Keep or remove rows", label: "Keep bottom rows", hint: "Keep the last rows of the table and drop the rest", icon: "keep-bottom", transformId: "keep-rows", params: { action: "keep", part: "bottom", count: 10 } },
  { id: "keep-range", tabId: "home", caption: "Keep or remove rows", label: "Keep a range", hint: "Keep some rows from a row onward, such as 20 rows starting at row 100", icon: "range", transformId: "keep-rows", params: { action: "keep", part: "range", count: 10, start: 0 } },
  { id: "remove-top", tabId: "home", caption: "Keep or remove rows", label: "Remove top rows", hint: "Drop the first rows, such as a title or notes above the data", icon: "remove-top", transformId: "keep-rows", params: { action: "remove", part: "top", count: 1 } },
  { id: "remove-bottom", tabId: "home", caption: "Keep or remove rows", label: "Remove bottom rows", hint: "Drop the last rows, such as a total at the foot of the table", icon: "remove-bottom", transformId: "keep-rows", params: { action: "remove", part: "bottom", count: 1 } },
  { id: "remove-alternate", tabId: "home", caption: "Keep or remove rows", label: "Remove alternate rows", hint: "Drop a group of rows, keep a group, and repeat", icon: "alternate", transformId: "keep-rows", params: { action: "remove", part: "alternate", count: 1, start: 0, skip: 1 } },

  { id: "round", tabId: "transform", caption: "Numbers", label: "Round", hint: "Round numbers to the nearest, 2.5 becomes 3", icon: "round", transformId: "round-numbers", params: { mode: "nearest", decimals: 0 } },
  { id: "round-up", tabId: "transform", caption: "Numbers", label: "Round up", hint: "Round numbers up, toward the larger number: 2.1 becomes 3", icon: "round-up", transformId: "round-numbers", params: { mode: "up", decimals: 0 } },
  { id: "round-down", tabId: "transform", caption: "Numbers", label: "Round down", hint: "Round numbers down, toward the smaller number: 2.9 becomes 2", icon: "round-down", transformId: "round-numbers", params: { mode: "down", decimals: 0 } },
  { id: "abs", tabId: "transform", caption: "Numbers", label: "Absolute value", hint: "Take away the minus sign: -5 becomes 5", icon: "abs", transformId: "column-math", params: { operation: "abs" } },
  { id: "add", tabId: "transform", caption: "Numbers", label: "Add", hint: "Add a value to every number of a column", icon: "add", transformId: "column-math", params: { operation: "add", value: 1 } },
  { id: "multiply", tabId: "transform", caption: "Numbers", label: "Multiply", hint: "Multiply every number of a column by a value", icon: "multiply", transformId: "column-math", params: { operation: "multiply", value: 2 } },
  { id: "divide", tabId: "transform", caption: "Numbers", label: "Divide", hint: "Divide every number of a column by a value; empty where the value is 0", icon: "divide", transformId: "column-math", params: { operation: "divide", value: 2 } },
  { id: "percent-of", tabId: "transform", caption: "Numbers", label: "Percentage of", hint: "Each number of a column as a percentage of a value", icon: "percent", transformId: "column-math", params: { operation: "percent-of", value: 100 } },
];
