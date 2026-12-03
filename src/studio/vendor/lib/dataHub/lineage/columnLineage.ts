// Column-level lineage across a dataset's versions (phase 1: recipes only; PrepFlow graphs and
// model inputs are a later phase).
//
// How a recipe is traced, step by step:
//  1. Which columns come out — the step is run on an empty frame that has the incoming column names
//     (cheap, no data). If that throws, a static fallback applies what the settings say (renames,
//     column selection, named outputs) and the step is marked approximate.
//  2. How each outgoing column relates to the incoming ones — from the step's settings: rename
//     pairs, aggregation outputs, and the column roles the params schema declares
//     (columnBindingEngine.computeStepBinding). A new column with no declared inputs is treated as
//     derived from every incoming column and flagged opaque, rather than guessed.
//
// Versions without a recipe (a re-upload) are linked to their parent by matching column names, and
// those links are marked unverified.
//
// Pure except for the injectable step runner; lineageLoader.ts reads the stores.

import { computeStepBinding } from "../../ml/preprocessing/columnBindingEngine";
import { getTransform } from "../../ml/preprocessing/registry";
import type { ColumnType, DataFrame, PipelineStep } from "../../ml/preprocessing/types";

export type ColumnLinkKind = "passthrough" | "modified" | "renamed" | "derived" | "name-match";

export interface StepTouch {
  stepId: string;
  label: string;
  effect: "modified" | "renamed" | "derived";
  approximate?: boolean;
  opaque?: boolean;
}

export interface RecipeColumnTrace {
  outputColumns: string[];
  /** output column → the input columns it depends on. */
  sources: Record<string, string[]>;
  /** output column → the steps that touched it, in order. */
  touches: Record<string, StepTouch[]>;
  dropped: { column: string; stepId: string; label: string; sources: string[]; touches: StepTouch[] }[];
  approximateStepIds: string[];
  opaqueStepIds: string[];
}

/** Runs one step and returns its output column names, or null when it can't run without data. */
export type StepRunner = (step: PipelineStep, columns: { name: string; type: ColumnType }[]) => { name: string; type: ColumnType }[] | null;

export const emptyFrameRunner: StepRunner = (step, columns) => {
  const transform = getTransform(step.transformId);
  if (!transform || transform.mainThreadOnly || transform.multiInput) return null;
  const df: DataFrame = { rowCount: 0, columns: columns.map((c) => ({ name: c.name, type: c.type, values: [] })) };
  try {
    const { result } = transform.fitTransform(df, step.params as never);
    return result.df.columns.map((c) => ({ name: c.name, type: c.type }));
  } catch {
    return null;
  }
};

function stepLabel(step: PipelineStep, index: number): string {
  return step.label ?? `step ${index + 1} · ${getTransform(step.transformId)?.name ?? step.transformId}`;
}

function renamePairs(step: PipelineStep): { oldName: string; newName: string }[] {
  const transform = getTransform(step.transformId);
  if (!transform) return [];
  const pairs: { oldName: string; newName: string }[] = [];
  for (const [key, field] of Object.entries(transform.paramsSchema.properties)) {
    if (field.type !== "renames" || !Array.isArray(step.params[key])) continue;
    for (const p of step.params[key] as { oldName?: unknown; newName?: unknown }[]) {
      if (typeof p?.oldName === "string" && typeof p?.newName === "string" && p.oldName && p.newName) pairs.push({ oldName: p.oldName, newName: p.newName });
    }
  }
  return pairs;
}

function aggregationOutputs(step: PipelineStep): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const transform = getTransform(step.transformId);
  if (!transform) return out;
  for (const [key, field] of Object.entries(transform.paramsSchema.properties)) {
    if (field.type !== "aggregations" || !Array.isArray(step.params[key])) continue;
    for (const a of step.params[key] as { column?: unknown; outputName?: unknown; function?: unknown }[]) {
      if (typeof a?.column !== "string") continue;
      const name = typeof a.outputName === "string" && a.outputName ? a.outputName : `${a.column}_${String(a.function ?? "agg")}`;
      out.set(name, [a.column]);
    }
  }
  return out;
}

/** Column names a formula setting mentions — as bare identifiers, [bracketed] or "quoted". */
function formulaColumns(step: PipelineStep, available: string[]): string[] {
  const transform = getTransform(step.transformId);
  if (!transform) return [];
  const found = new Set<string>();
  for (const [key, field] of Object.entries(transform.paramsSchema.properties)) {
    const text = step.params[key];
    if (field.type !== "formula" || typeof text !== "string") continue;
    for (const name of available) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(^|[^\\w])(${escaped}|\\[${escaped}\\]|"${escaped}"|\`${escaped}\`)(?![\\w])`).test(text)) found.add(name);
    }
  }
  return [...found];
}

/** What the settings alone say the output columns are — used when the step can't run. */
function staticOutput(step: PipelineStep, before: string[]): string[] {
  const transform = getTransform(step.transformId);
  let after = [...before];
  if (step.transformId === "column-select") {
    const cols = Array.isArray(step.params.columns) ? (step.params.columns as string[]) : [];
    after = step.params.action === "remove" ? after.filter((c) => !cols.includes(c)) : after.filter((c) => cols.includes(c));
  }
  for (const { oldName, newName } of renamePairs(step)) after = after.map((c) => (c === oldName ? newName : c));
  if (transform) {
    const binding = computeStepBinding(step, transform);
    for (const c of binding.outputColumns) if (!after.includes(c)) after.push(c);
    for (const [key, field] of Object.entries(transform.paramsSchema.properties)) {
      const v = step.params[key];
      if (field.allowNewColumn && typeof v === "string" && v && !after.includes(v)) after.push(v);
    }
  }
  for (const name of aggregationOutputs(step).keys()) if (!after.includes(name)) after.push(name);
  return after;
}

interface Tracked {
  sources: Set<string>;
  touches: StepTouch[];
}

export function traceRecipe(steps: PipelineStep[], inputColumns: { name: string; type: ColumnType }[], runner: StepRunner = emptyFrameRunner): RecipeColumnTrace {
  let current = inputColumns.map((c) => ({ ...c }));
  let tracked = new Map<string, Tracked>(current.map((c) => [c.name, { sources: new Set([c.name]), touches: [] }]));
  const dropped: RecipeColumnTrace["dropped"] = [];
  const approximateStepIds: string[] = [];
  const opaqueStepIds: string[] = [];

  steps.forEach((step, index) => {
    if (!step.enabled) return;
    const label = stepLabel(step, index);
    const transform = getTransform(step.transformId);
    const before = current.map((c) => c.name);
    const ran = runner(step, current);
    const approximate = ran === null;
    if (approximate) approximateStepIds.push(step.id);
    const after = ran ?? staticOutput(step, before).map((name) => ({ name, type: current.find((c) => c.name === name)?.type ?? ("unknown" as ColumnType) }));
    const afterNames = after.map((c) => c.name);

    const binding = transform ? computeStepBinding(step, transform) : { inputColumns: [], targetColumns: [], outputColumns: [] };
    const readColumns = [...new Set([...binding.inputColumns, ...binding.targetColumns, ...formulaColumns(step, before)])].filter((c) => before.includes(c));
    const renames = renamePairs(step).filter((p) => before.includes(p.oldName) && afterNames.includes(p.newName));
    const renamedFrom = new Map(renames.map((p) => [p.newName, p.oldName]));
    const renamedAway = new Set(renames.map((p) => p.oldName));
    const aggregations = aggregationOutputs(step);
    const created = afterNames.filter((c) => !before.includes(c) && !renamedFrom.has(c));

    const next = new Map<string, Tracked>();
    let stepOpaque = false;
    for (const name of afterNames) {
      const old = renamedFrom.get(name);
      if (old) {
        const t = tracked.get(old)!;
        next.set(name, { sources: new Set(t.sources), touches: [...t.touches, { stepId: step.id, label, effect: "renamed", approximate }] });
        continue;
      }
      if (before.includes(name) && !renamedAway.has(name)) {
        const t = tracked.get(name)!;
        const modified = readColumns.includes(name) && created.length === 0;
        next.set(name, modified ? { sources: new Set(t.sources), touches: [...t.touches, { stepId: step.id, label, effect: "modified", approximate }] } : t);
        continue;
      }
      // A new column: from its aggregation, else from the columns the step reads, else everything.
      let from = aggregations.get(name)?.filter((c) => before.includes(c)) ?? readColumns;
      const opaque = from.length === 0;
      if (opaque) {
        from = before;
        stepOpaque = true;
      }
      const sources = new Set<string>();
      const touches: StepTouch[] = [];
      for (const f of from) {
        const t = tracked.get(f);
        if (!t) continue;
        t.sources.forEach((s) => sources.add(s));
        for (const touch of t.touches) if (!touches.some((x) => x.stepId === touch.stepId && x.effect === touch.effect)) touches.push(touch);
      }
      touches.push({ stepId: step.id, label, effect: "derived", approximate, opaque });
      next.set(name, { sources, touches });
    }
    if (stepOpaque) opaqueStepIds.push(step.id);
    for (const name of before) {
      if (afterNames.includes(name) || renamedAway.has(name)) continue;
      const t = tracked.get(name)!;
      dropped.push({ column: name, stepId: step.id, label, sources: [...t.sources], touches: t.touches });
    }

    tracked = next;
    current = after;
  });

  return {
    outputColumns: current.map((c) => c.name),
    sources: Object.fromEntries([...tracked].map(([k, v]) => [k, [...v.sources]])),
    touches: Object.fromEntries([...tracked].map(([k, v]) => [k, v.touches])),
    dropped,
    approximateStepIds,
    opaqueStepIds,
  };
}

// ── Across versions ─────────────────────────────────────────────────────────────────────────────

export interface LineageVersionInput {
  id: string;
  versionNumber: number;
  label: string;
  parentVersionId: string | null;
  /** Null when the version has no single tabular asset to read columns from. */
  columns: { name: string; type: ColumnType }[] | null;
  /** The recipe that produced it (already parameter-resolved) and the version it was built on. */
  recipe?: { steps: PipelineStep[]; baseVersionId: string; name: string };
}

export interface ColumnLink {
  fromVersionId: string;
  fromColumn: string;
  toVersionId: string;
  toColumn: string;
  kind: ColumnLinkKind;
  steps: StepTouch[];
}

export interface ColumnLineage {
  versions: { id: string; versionNumber: number; label: string; columns: string[]; recipeName?: string }[];
  links: ColumnLink[];
  dropped: { versionId: string; column: string; stepLabel: string; intoVersionId: string }[];
  /** Human-readable caveats (approximate or opaque steps, versions without columns). */
  notes: string[];
}

function kindFor(touches: StepTouch[], renamed: boolean): ColumnLinkKind {
  if (touches.some((t) => t.effect === "derived")) return "derived";
  if (touches.some((t) => t.effect === "modified")) return "modified";
  if (renamed || touches.some((t) => t.effect === "renamed")) return "renamed";
  return "passthrough";
}

export function buildColumnLineage(inputs: LineageVersionInput[], runner: StepRunner = emptyFrameRunner): ColumnLineage {
  const versions = [...inputs].sort((a, b) => a.versionNumber - b.versionNumber);
  const byId = new Map(versions.map((v) => [v.id, v]));
  const links: ColumnLink[] = [];
  const dropped: ColumnLineage["dropped"] = [];
  const notes: string[] = [];

  for (const v of versions) {
    if (!v.columns) continue;
    const actual = new Set(v.columns.map((c) => c.name));

    if (v.recipe) {
      const base = byId.get(v.recipe.baseVersionId);
      if (!base?.columns) {
        notes.push(`v${v.versionNumber}: the version its recipe was built on has no readable columns, so its inputs can't be traced.`);
        continue;
      }
      const trace = traceRecipe(v.recipe.steps, base.columns, runner);
      if (trace.approximateStepIds.length > 0) notes.push(`v${v.versionNumber}: ${trace.approximateStepIds.length} step(s) couldn't run without data, so their columns come from settings alone.`);
      if (trace.opaqueStepIds.length > 0) notes.push(`v${v.versionNumber}: ${trace.opaqueStepIds.length} step(s) create columns without declaring inputs; those columns are shown as depending on everything before.`);
      for (const column of trace.outputColumns) {
        if (!actual.has(column)) continue;
        const touches = trace.touches[column] ?? [];
        for (const source of trace.sources[column] ?? []) {
          links.push({ fromVersionId: base.id, fromColumn: source, toVersionId: v.id, toColumn: column, kind: kindFor(touches, source !== column), steps: touches });
        }
      }
      // Columns the saved version has that the empty-frame trace couldn't produce — typically
      // data-dependent outputs like one-hot dummies. "color_red" is attributed to a dropped "color"
      // by the prefix convention those encoders use; anything else depends on everything.
      const survivingDrops = trace.dropped.filter((d) => !actual.has(d.column));
      for (const column of actual) {
        if (trace.outputColumns.includes(column)) continue;
        const parent = survivingDrops.filter((d) => column.startsWith(`${d.column}_`)).sort((a, b) => b.column.length - a.column.length)[0];
        if (parent) {
          const steps = [...parent.touches, { stepId: parent.stepId, label: parent.label, effect: "derived" as const, approximate: true }];
          for (const source of parent.sources) links.push({ fromVersionId: base.id, fromColumn: source, toVersionId: v.id, toColumn: column, kind: "derived", steps });
          continue;
        }
        for (const source of base.columns.map((c) => c.name)) {
          links.push({ fromVersionId: base.id, fromColumn: source, toVersionId: v.id, toColumn: column, kind: "derived", steps: [{ stepId: "", label: v.recipe.name, effect: "derived", opaque: true }] });
        }
      }
      const expanded = new Set(survivingDrops.filter((d) => [...actual].some((c) => c.startsWith(`${d.column}_`) && !trace.outputColumns.includes(c))).map((d) => d.column));
      for (const d of trace.dropped) {
        if (actual.has(d.column) || expanded.has(d.column)) continue;
        dropped.push({ versionId: base.id, column: d.column, stepLabel: d.label, intoVersionId: v.id });
      }
      continue;
    }

    const parent = v.parentVersionId ? byId.get(v.parentVersionId) : undefined;
    if (!parent?.columns) continue;
    const parentNames = new Set(parent.columns.map((c) => c.name));
    for (const column of actual) if (parentNames.has(column)) links.push({ fromVersionId: parent.id, fromColumn: column, toVersionId: v.id, toColumn: column, kind: "name-match", steps: [] });
  }

  if (versions.some((v) => !v.columns)) notes.push("Versions without a single table (folders, media) have no columns to trace.");

  return {
    versions: versions.map((v) => ({ id: v.id, versionNumber: v.versionNumber, label: v.label, columns: v.columns?.map((c) => c.name) ?? [], recipeName: v.recipe?.name })),
    links,
    dropped,
    notes,
  };
}

export function columnKey(versionId: string, column: string): string {
  return `${versionId}::${column}`;
}

/** Every column and link reachable from one column, upstream, downstream or both. */
export function traceColumn(lineage: ColumnLineage, versionId: string, column: string, direction: "up" | "down" | "both" = "both"): { columns: Set<string>; links: Set<ColumnLink> } {
  const columns = new Set([columnKey(versionId, column)]);
  const links = new Set<ColumnLink>();
  const walk = (dir: "up" | "down") => {
    const queue = [columnKey(versionId, column)];
    const seen = new Set(queue);
    while (queue.length > 0) {
      const key = queue.shift()!;
      for (const link of lineage.links) {
        const from = columnKey(link.fromVersionId, link.fromColumn);
        const to = columnKey(link.toVersionId, link.toColumn);
        const [here, there] = dir === "down" ? [from, to] : [to, from];
        if (here !== key) continue;
        links.add(link);
        columns.add(there);
        if (!seen.has(there)) {
          seen.add(there);
          queue.push(there);
        }
      }
    }
  };
  if (direction !== "down") walk("up");
  if (direction !== "up") walk("down");
  return { columns, links };
}
