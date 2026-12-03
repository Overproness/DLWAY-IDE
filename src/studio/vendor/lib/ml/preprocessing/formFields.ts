// What control a tool setting is drawn with, decided in one place so the form (components/studio/PrepFlowPanel/ParamsForm.tsx) and the audit that checks every tool's form
// (__tests__/preprocessing/formsAudit.test.ts) cannot disagree about it. Pure: it only looks at the setting's schema.

import type { ParamsFieldSchema } from "./types";

export type FieldControl =
  | "switch"
  | "select"
  | "number"
  | "column"
  | "choice-chips"
  | "new-names"
  | "column-picker"
  | "key-pairs"
  | "sort-keys"
  | "conditions"
  | "mappings"
  | "renames"
  | "formula"
  | "code"
  | "aggregations"
  | "number-list"
  | "column-pairs"
  | "ordered-columns"
  | "suggested-text"
  | "recipe"
  | "text";

export function fieldControl(schema: ParamsFieldSchema): FieldControl {
  switch (schema.type) {
    case "boolean":
      return "switch";
    case "select":
      return schema.options || schema.enum ? "select" : "text";
    case "number":
      return "number";
    case "columns":
      return "column";
    case "multiselect":
      return schema.enum ? "choice-chips" : schema.typedNames ? "new-names" : "column-picker";
    case "keyPairs":
      return "key-pairs";
    case "sortKeys":
      return "sort-keys";
    case "conditions":
      return "conditions";
    case "mappings":
      return "mappings";
    case "renames":
      return "renames";
    case "formula":
      return "formula";
    case "code":
      return "code";
    case "aggregations":
      return "aggregations";
    case "numberList":
      return "number-list";
    case "columnPairs":
      return "column-pairs";
    case "orderedColumns":
      return "ordered-columns";
    case "recipe":
      return "recipe";
    case "string":
      return schema.suggestions ? "suggested-text" : "text";
  }
}

/** The words a choice is shown as: its label, or the raw value when the setting gives no labels. */
export function shownChoices(schema: ParamsFieldSchema): { value: string | number; label: string }[] {
  if (schema.options) return schema.options.map((o) => ({ value: o.value, label: o.label }));
  return (schema.enum ?? []).map((value) => ({ value, label: String(value) }));
}

/** Whether a choice reads as plain words ("Both ends") rather than an internal id (`keep_original`, `fixedPositions`, `float64`, `l2`). A label of several words is plain
 *  even when it quotes an example (`Total Charges becomes total_charges`): only a single bare token can be an id. */
export function readsAsPlainWords(label: string): boolean {
  if (/\s/.test(label.trim())) return label.trim() !== "";
  if (/[_]/.test(label)) return false;
  if (/[a-z][A-Z]/.test(label)) return false; // camelCase
  if (/^[a-z]+\d+$/i.test(label)) return false; // float64, int64, utf8, l2
  return label.trim() !== "";
}
