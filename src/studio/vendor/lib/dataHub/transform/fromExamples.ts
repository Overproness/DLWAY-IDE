// Column from examples (Excel's Flash Fill): type the result you want for two or three rows and the tool works out the rule.
//
// The rule it finds is an ordinary DLWAY formula, built only from text functions every part of the app already runs (CONCAT, SPLIT, TEXTAFTER, LEFT, RIGHT, UPPER, LOWER, PROPER), so the
// new column is a plain Custom column step: the formula is shown, can be edited, and gives the same cells in memory, in DuckDB and in the pandas code view.
//
// How: every way of taking a piece of a column is a "piece" (the whole value, the nth part when cut at a space or comma or @ ..., the last part, the first or last few letters, in capitals or
// small letters or as a name). Each piece is worked out for the example rows with the formula engine itself. A rule is a few pieces and fixed texts joined; the search finds the cheapest
// join that gives every example exactly, preferring fewer pieces, whole values over slices, and no fixed text where a piece will do. Then every other row is run through the rule, and where
// the next-best rules would give a different answer the tool says which row to type an example for.

import { evaluateFormulaColumn } from "@/lib/ml/preprocessing/expressionEngine";
import type { CellValue, DataFrame } from "@/lib/ml/preprocessing/types";

export type Row = Record<string, unknown>;

export interface ExampleInput {
  /** The columns the rule may read. */
  columns: readonly string[];
  /** The rows to look at (a sample of the table is plenty); `examples` point into this list. */
  rows: readonly Row[];
  /** What the person typed for some of the rows. */
  examples: readonly { row: number; output: string }[];
}

export type Synthesis =
  | {
      ok: true;
      /** The rule, as a formula. */
      formula: string;
      /** In words: "the first word of full_name, a space, the last word of full_name". */
      description: string;
      /** What the rule gives for every row given. */
      outputs: (string | null)[];
      /** Rows (positions in `rows`) where another rule that fits the examples would give a different answer: the person is asked for an example there. */
      disagreements: number[];
      /** How many different rules fit the examples (capped). */
      rules: number;
    }
  | { ok: false; reason: string };

interface Piece {
  /** The formula text. */
  expr: string;
  /** In words. */
  words: string;
  cost: number;
}

interface Template extends Piece {
  /** Its value for each example row. */
  values: string[];
  /** Its value for every row given: two pieces that agree on the examples but not elsewhere are different rules, and the tool asks which one is meant. */
  all: string[];
}

const DELIMITERS: { text: string; name: string }[] = [
  { text: " ", name: "space" },
  { text: ",", name: "comma" },
  { text: ";", name: "semicolon" },
  { text: "-", name: "hyphen" },
  { text: "_", name: "underscore" },
  { text: ".", name: "dot" },
  { text: "@", name: "@" },
  { text: "/", name: "slash" },
  { text: ":", name: "colon" },
  { text: "|", name: "bar" },
];
const MAX_PARTS = 4;
const MAX_ATOMS = 5;
const MAX_CONSTANT = 12;
const KEEP_RULES = 40;
/** The search gives up after this many rules have been extended (it never gets near this on a rule a person would type examples for). */
const MAX_EXPANSIONS = 60_000;

const ordinal = (n: number): string => ["first", "second", "third", "fourth", "fifth"][n - 1] ?? `${n}th`;
const quote = (text: string): string => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const cellText = (value: unknown): string => (value === null || value === undefined ? "" : typeof value === "string" ? value : String(value));

function dataFrameOf(rows: readonly Row[], columns: readonly string[]): DataFrame {
  return {
    rowCount: rows.length,
    columns: columns.map((name) => ({ name, type: "string" as const, values: rows.map((r) => (r[name] === undefined ? null : (r[name] as CellValue))) })),
  };
}

/** Evaluates a formula for every row with the formula engine (the same one the Custom column uses). */
function evaluate(formula: string, rows: readonly Row[], columns: readonly string[]): (string | null)[] | null {
  const result = evaluateFormulaColumn(dataFrameOf(rows, columns), formula);
  if (result.error) return null;
  return result.values.map((v) => (v === null || v === undefined ? null : typeof v === "string" ? v : String(v)));
}

/** Every piece that can be taken from the columns, with the words for it. Only delimiters that actually occur in the examples are tried. */
function bases(columns: readonly string[], exampleRows: readonly Row[]): Piece[] {
  const out: Piece[] = [];
  for (const column of columns) {
    const ref = `[${column}]`;
    out.push({ expr: ref, words: column, cost: 1 });
    for (const d of DELIMITERS) {
      if (!exampleRows.some((r) => cellText(r[column]).includes(d.text))) continue;
      for (let k = 1; k <= MAX_PARTS; k++) {
        out.push({ expr: `SPLIT(${ref}, ${quote(d.text)}, ${k})`, words: `the ${ordinal(k)} part of ${column} (cut at each ${d.name})`, cost: 2 + (k > 1 ? 0.1 * k : 0) });
      }
      out.push({ expr: `TEXTAFTER(${ref}, ${quote(d.text)}, -1)`, words: `the last part of ${column} (cut at each ${d.name})`, cost: 2.2 });
    }
  }
  return out;
}

const SLICES: { wrap: (e: string) => string; words: (w: string) => string; cost: number }[] = [
  { wrap: (e) => e, words: (w) => w, cost: 0 },
  { wrap: (e) => `LEFT(${e}, 1)`, words: (w) => `the first letter of ${w}`, cost: 1 },
  { wrap: (e) => `LEFT(${e}, 2)`, words: (w) => `the first 2 letters of ${w}`, cost: 1.4 },
  { wrap: (e) => `LEFT(${e}, 3)`, words: (w) => `the first 3 letters of ${w}`, cost: 1.4 },
  { wrap: (e) => `RIGHT(${e}, 1)`, words: (w) => `the last letter of ${w}`, cost: 1.2 },
  { wrap: (e) => `RIGHT(${e}, 2)`, words: (w) => `the last 2 letters of ${w}`, cost: 1.6 },
  { wrap: (e) => `RIGHT(${e}, 3)`, words: (w) => `the last 3 letters of ${w}`, cost: 1.6 },
];
const CASES: { wrap: (e: string) => string; words: (w: string) => string; cost: number }[] = [
  { wrap: (e) => e, words: (w) => w, cost: 0 },
  { wrap: (e) => `UPPER(${e})`, words: (w) => `${w} in capitals`, cost: 0.5 },
  { wrap: (e) => `LOWER(${e})`, words: (w) => `${w} in small letters`, cost: 0.5 },
  { wrap: (e) => `PROPER(${e})`, words: (w) => `${w} as a name`, cost: 0.5 },
];

function templatesFor(columns: readonly string[], rows: readonly Row[], exampleAt: readonly number[]): Template[] {
  const exampleRows = exampleAt.map((i) => rows[i]);
  const found = new Map<string, Template>();
  for (const base of bases(columns, exampleRows)) {
    for (const slice of SLICES) {
      for (const casing of CASES) {
        const expr = casing.wrap(slice.wrap(base.expr));
        const cost = base.cost + slice.cost + casing.cost;
        const everyRow = evaluate(expr, rows, columns);
        if (!everyRow) continue;
        const all = everyRow.map((v) => v ?? "");
        const text = exampleAt.map((i) => all[i]);
        if (text.every((v) => v === "")) continue;
        // Two pieces that agree on the examples but not on the other rows are different rules: both are kept, and the tool asks which is meant.
        const key = all.join("\u0001");
        const words = casing.words(slice.words(base.words));
        const seen = found.get(key);
        if (!seen || cost < seen.cost) found.set(key, { expr, words, cost, values: text, all });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.cost - b.cost || a.expr.length - b.expr.length);
}

interface Rule {
  atoms: ({ kind: "piece"; piece: Template } | { kind: "text"; text: string })[];
  cost: number;
}

const constCost = (text: string): number => 1 + 0.25 * text.length;

/** Rules that give every output, cheapest first (uniform-cost search: always extend the cheapest rule so far, so the first rules to be completed are the best ones). */
function search(outputs: readonly string[], templates: readonly Template[]): Rule[] {
  const n = outputs.length;
  interface State {
    at: number[];
    atoms: Rule["atoms"];
    cost: number;
  }
  // A small binary heap on cost.
  const heap: State[] = [];
  const push = (state: State): void => {
    heap.push(state);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].cost <= heap[i].cost) break;
      [heap[parent], heap[i]] = [heap[i], heap[parent]];
      i = parent;
    }
  };
  const pop = (): State => {
    const top = heap[0];
    const last = heap.pop() as State;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l].cost < heap[m].cost) m = l;
        if (r < heap.length && heap[r].cost < heap[m].cost) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  const rules: Rule[] = [];
  push({ at: new Array<number>(n).fill(0), atoms: [], cost: 0 });
  let expanded = 0;
  while (heap.length > 0 && rules.length < KEEP_RULES && expanded < MAX_EXPANSIONS) {
    const state = pop();
    expanded++;
    if (state.at.every((p, i) => p === outputs[i].length)) {
      // From ONE example, a rule must be mostly made of the columns' own text: a few fixed letters around one coincidental letter is a guess, not a rule. A second example rules coincidences out.
      const fixed = state.atoms.reduce((sum, a) => sum + (a.kind === "text" ? a.text.length : 0), 0);
      if (state.atoms.some((a) => a.kind === "piece") && (n > 1 || fixed <= outputs[0].length - fixed)) rules.push({ atoms: state.atoms, cost: state.cost });
      continue;
    }
    if (state.atoms.length >= MAX_ATOMS) continue;
    const last = state.atoms[state.atoms.length - 1];
    // A fixed text common to every example's remainder (never two in a row: they would be one).
    if (!last || last.kind !== "text") {
      const first = outputs[0].slice(state.at[0]);
      for (let len = 1; len <= Math.min(first.length, MAX_CONSTANT); len++) {
        const text = first.slice(0, len);
        if (outputs.every((o, i) => o.startsWith(text, state.at[i]))) push({ at: state.at.map((p) => p + len), atoms: [...state.atoms, { kind: "text", text }], cost: state.cost + constCost(text) });
      }
    }
    for (const t of templates) {
      let fits = true;
      for (let i = 0; i < n; i++) {
        const v = t.values[i];
        if (v === "" || !outputs[i].startsWith(v, state.at[i])) {
          fits = false;
          break;
        }
      }
      if (fits) push({ at: state.at.map((p, i) => p + t.values[i].length), atoms: [...state.atoms, { kind: "piece", piece: t }], cost: state.cost + t.cost });
    }
  }
  return rules;
}

function formulaOf(rule: Rule): string {
  const parts = rule.atoms.map((a) => (a.kind === "piece" ? a.piece.expr : quote(a.text)));
  return parts.length === 1 ? parts[0] : `CONCAT(${parts.join(", ")})`;
}

function describe(rule: Rule): string {
  const parts = rule.atoms.map((a) => (a.kind === "piece" ? a.piece.words : a.text === " " ? "a space" : `"${a.text}"`));
  return parts.length === 1 ? (parts[0] ? `${parts[0]}` : "") : parts.join(", then ");
}

/** The cheapest rule that gives every example, with what it does to the other rows. */
export function synthesizeFromExamples(input: ExampleInput): Synthesis {
  const columns = input.columns.filter((c) => c !== "" && !c.includes("]"));
  if (columns.length === 0) return { ok: false, reason: "Choose at least one column the new column is made from." };
  const examples = [...new Map(input.examples.filter((e) => e.row >= 0 && e.row < input.rows.length).map((e) => [e.row, e])).values()];
  if (examples.length === 0) return { ok: false, reason: "Type the result you want for at least one row." };
  const outputs = examples.map((e) => e.output);
  if (outputs.every((o) => o === "")) return { ok: false, reason: "Type what the new column should hold for those rows: the examples are all empty." };
  if (examples.length > 1 && outputs.every((o) => o === outputs[0])) {
    return { ok: false, reason: "Every example is the same, so there is nothing to tell the rule what changes from row to row. Type a different result for another row." };
  }
  const exampleRows = examples.map((e) => input.rows[e.row]);
  const templates = templatesFor(columns, input.rows, examples.map((e) => e.row));
  const rules = search(outputs, templates);
  if (rules.length === 0) {
    return {
      ok: false,
      reason:
        examples.length === 1
          ? "No rule built from these columns gives that result. Check the example, add a second one, or choose more columns."
          : "No single rule gives all of those results. Check that each example follows the same pattern, or choose more columns.",
    };
  }
  // The rule as a formula must give the examples exactly when the formula engine runs it: a rule that does not is dropped.
  const verified = rules.filter((rule) => {
    const got = evaluate(formulaOf(rule), exampleRows, columns);
    return got !== null && got.every((v, i) => (v ?? "") === outputs[i]);
  });
  if (verified.length === 0) return { ok: false, reason: "The rule found did not reproduce the examples when run. Try different examples." };
  const best = verified[0];
  const formula = formulaOf(best);
  const outputsAll = evaluate(formula, input.rows, columns) ?? input.rows.map(() => null);
  // Where the next best rules disagree with the best one, the person is asked for another example.
  const disagreements = new Set<number>();
  const rivals = verified.slice(1, 12).filter((r) => r.cost <= best.cost + 2.5);
  for (const rival of rivals) {
    const other = evaluate(formulaOf(rival), input.rows, columns);
    if (!other) continue;
    other.forEach((v, i) => {
      if ((v ?? "") !== (outputsAll[i] ?? "") && !examples.some((e) => e.row === i)) disagreements.add(i);
    });
  }
  return { ok: true, formula, description: describe(best), outputs: outputsAll, disagreements: [...disagreements].sort((a, b) => a - b).slice(0, 5), rules: verified.length };
}
