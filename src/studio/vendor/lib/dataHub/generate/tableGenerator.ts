// Tables made from nothing: a blank table whose columns and types are chosen, and a table of random data drawn from the distributions a person names, the same table every time for the same seed.
//
// A blank table is written one column to a line, "name: type" (text, whole number, number, true/false, date). Random data is written one column to a line too, "name: distribution(arguments)", with an optional
// "round 2" (decimal places) and "missing 5%" (a share of blank cells):
//
//   id: sequence(1)                       region: choice(North, South=2, East)       price: normal(100, 15) round 2
//   qty: integer(1, 10)                   signed_up: date(2024-01-01, 2024-12-31)    churned: bernoulli(0.2) missing 5%
//
// The generator is a small seeded one (mulberry32), written out here and in the Python view, so the table is identical from the seed in both and does not depend on a library's version. Each column draws from its own stream, so
// adding a column to the spec does not change the numbers in the others.
import type { CellValue, Column, ColumnType, DataFrame } from "../../ml/preprocessing/types";

export const MAX_GENERATED_ROWS = 1_000_000;

/** The seeded uniform generator: numbers in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The stream of a column: its own seed from the table's seed and the column's place. */
export const columnSeed = (seed: number, index: number): number => (Math.imul(index + 1, 0x9e3779b1) + seed) | 0;

// ---- blank tables -------------------------------------------------------------------------------------------------------------------------------------

const TYPE_WORDS: Record<string, ColumnType> = {
  text: "string", string: "string", varchar: "string", char: "string",
  integer: "int64", int: "int64", "whole number": "int64", whole: "int64", int64: "int64", bigint: "int64",
  number: "float64", float: "float64", double: "float64", decimal: "float64", float64: "float64", real: "float64",
  boolean: "boolean", bool: "boolean", "true/false": "boolean", yesno: "boolean",
  date: "datetime", datetime: "datetime", timestamp: "datetime", time: "datetime",
};

export const BLANK_TABLE_EXAMPLE = "order_id: text\norder_date: date\nquantity: whole number\nunit_price: number\npaid: true/false";

export interface BlankColumn {
  name: string;
  type: ColumnType;
}

/** The columns written one to a line, "name: type" (a line with no type is text). Throws with the line that is wrong. */
export function parseBlankSchema(text: string): BlankColumn[] {
  const columns: BlankColumn[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "") return;
    const colon = line.lastIndexOf(":");
    const name = (colon === -1 ? line : line.slice(0, colon)).trim();
    const word = colon === -1 ? "text" : line.slice(colon + 1).trim().toLowerCase();
    if (name === "") throw new Error(`Line ${i + 1}: the column has no name.`);
    const type = TYPE_WORDS[word];
    if (!type) throw new Error(`Line ${i + 1}: “${word}” is not a type. Use text, whole number, number, true/false or date.`);
    if (seen.has(name.toLowerCase())) throw new Error(`Line ${i + 1}: there are two columns called “${name}”.`);
    seen.add(name.toLowerCase());
    columns.push({ name, type });
  });
  if (columns.length === 0) throw new Error("Write at least one column, one to a line: name: type.");
  return columns;
}

/** A table with these columns and types and no rows (or the given number of rows, every cell blank). */
export function blankTable(columns: readonly BlankColumn[], rows = 0): DataFrame {
  const n = Math.max(0, Math.min(MAX_GENERATED_ROWS, Math.trunc(rows)));
  return { rowCount: n, columns: columns.map((c) => ({ name: c.name, type: c.type, values: new Array<CellValue>(n).fill(null) })) };
}

// ---- random data --------------------------------------------------------------------------------------------------------------------------------------

export const RANDOM_TABLE_EXAMPLE = [
  "id: sequence(1)",
  "region: choice(North, South=2, East, West)",
  "signed_up: date(2024-01-01, 2024-12-31)",
  "age: normal(40, 12) round 0",
  "spend: lognormal(4, 0.6) round 2",
  "visits: poisson(3)",
  "churned: bernoulli(0.2) missing 5%",
  "code: text(CUS-#####)",
].join("\n");

export const DISTRIBUTIONS = ["sequence", "integer", "uniform", "normal", "lognormal", "exponential", "poisson", "bernoulli", "boolean", "choice", "date", "text", "constant"] as const;
export type Distribution = (typeof DISTRIBUTIONS)[number];

export interface RandomColumnSpec {
  name: string;
  distribution: Distribution;
  args: string[];
  /** Decimal places the numbers are rounded to. */
  round?: number;
  /** The share of cells left blank, 0 to 1. */
  missing?: number;
}

function numberArg(args: string[], at: number, fallback: number, line: number, label: string): number {
  const raw = args[at];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Line ${line}: ${label} must be a number, not “${raw}”.`);
  return n;
}

const DAY = 86_400_000;
const dateMs = (text: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? ms : null;
};
const dateText = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The columns written one to a line, "name: distribution(arguments) [round N] [missing P%]". Throws with the line that is wrong. */
export function parseRandomSpec(text: string): RandomColumnSpec[] {
  const specs: RandomColumnSpec[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const lineNo = i + 1;
    let line = raw.trim();
    if (line === "") return;
    const colon = line.indexOf(":");
    if (colon <= 0) throw new Error(`Line ${lineNo}: write the column as name: distribution(arguments).`);
    const name = line.slice(0, colon).trim();
    line = line.slice(colon + 1).trim();
    let round: number | undefined;
    let missing: number | undefined;
    // the modifiers are read from the end, so a text pattern or a choice may contain these words
    for (;;) {
      const r = /\s+round\s+(\d+)\s*$/i.exec(line);
      const m = /\s+missing\s+(\d+(?:\.\d+)?)\s*%\s*$/i.exec(line);
      if (r) {
        round = Math.min(12, Number(r[1]));
        line = line.slice(0, r.index);
      } else if (m) {
        missing = Math.min(1, Number(m[1]) / 100);
        line = line.slice(0, m.index);
      } else break;
    }
    const call = /^([A-Za-z]+)\s*(?:\((.*)\))?$/.exec(line.trim());
    if (!call) throw new Error(`Line ${lineNo}: “${line.trim()}” is not a distribution. Try normal(100, 15) or choice(a, b, c).`);
    const distribution = call[1].toLowerCase() as Distribution;
    if (!(DISTRIBUTIONS as readonly string[]).includes(distribution)) throw new Error(`Line ${lineNo}: “${call[1]}” is not a distribution. The choices are ${DISTRIBUTIONS.join(", ")}.`);
    const args = call[2] === undefined || call[2].trim() === "" ? [] : call[2].split(",").map((a) => a.trim());
    if (name === "") throw new Error(`Line ${lineNo}: the column has no name.`);
    if (seen.has(name.toLowerCase())) throw new Error(`Line ${lineNo}: there are two columns called “${name}”.`);
    seen.add(name.toLowerCase());
    // each distribution checks its own arguments now, so a mistake is reported on its line
    switch (distribution) {
      case "integer": {
        const lo = numberArg(args, 0, 0, lineNo, "the lowest");
        const hi = numberArg(args, 1, 100, lineNo, "the highest");
        if (hi < lo) throw new Error(`Line ${lineNo}: the highest is below the lowest.`);
        break;
      }
      case "uniform": {
        const lo = numberArg(args, 0, 0, lineNo, "the lowest");
        const hi = numberArg(args, 1, 1, lineNo, "the highest");
        if (hi < lo) throw new Error(`Line ${lineNo}: the highest is below the lowest.`);
        break;
      }
      case "normal":
        if (numberArg(args, 1, 1, lineNo, "the spread") < 0) throw new Error(`Line ${lineNo}: the spread cannot be negative.`);
        numberArg(args, 0, 0, lineNo, "the mean");
        break;
      case "lognormal":
        numberArg(args, 0, 0, lineNo, "mu");
        if (numberArg(args, 1, 1, lineNo, "sigma") < 0) throw new Error(`Line ${lineNo}: sigma cannot be negative.`);
        break;
      case "exponential":
        if (numberArg(args, 0, 1, lineNo, "the mean") <= 0) throw new Error(`Line ${lineNo}: the mean must be above 0.`);
        break;
      case "poisson":
        if (numberArg(args, 0, 1, lineNo, "the mean") < 0) throw new Error(`Line ${lineNo}: the mean cannot be negative.`);
        break;
      case "bernoulli":
      case "boolean": {
        const p = numberArg(args, 0, 0.5, lineNo, "the chance");
        if (p < 0 || p > 1) throw new Error(`Line ${lineNo}: the chance is between 0 and 1.`);
        break;
      }
      case "sequence":
        numberArg(args, 0, 1, lineNo, "the start");
        if (numberArg(args, 1, 1, lineNo, "the step") === 0) throw new Error(`Line ${lineNo}: the step cannot be 0.`);
        break;
      case "choice":
        if (args.length === 0) throw new Error(`Line ${lineNo}: list the values to choose from: choice(a, b, c).`);
        for (const a of args) {
          const eq = a.lastIndexOf("=");
          if (eq > 0 && Number.isFinite(Number(a.slice(eq + 1))) && Number(a.slice(eq + 1)) < 0) throw new Error(`Line ${lineNo}: a weight cannot be negative.`);
        }
        break;
      case "date": {
        const from = dateMs(args[0] ?? "2024-01-01");
        const to = dateMs(args[1] ?? "2024-12-31");
        if (from === null || to === null) throw new Error(`Line ${lineNo}: write both dates as yyyy-mm-dd.`);
        if (to < from) throw new Error(`Line ${lineNo}: the last date is before the first.`);
        break;
      }
      case "text":
      case "constant":
        break;
    }
    specs.push({ name, distribution, args, ...(round !== undefined ? { round } : {}), ...(missing !== undefined ? { missing } : {}) });
  });
  if (specs.length === 0) throw new Error("Write at least one column, one to a line: name: distribution(arguments).");
  return specs;
}

const roundTo = (x: number, places: number): number => {
  const f = 10 ** places;
  return Math.round((x + Number.EPSILON * Math.sign(x)) * f) / f;
};

interface Choice {
  value: string;
  weight: number;
}
function choicesOf(args: string[]): Choice[] {
  return args.map((a) => {
    const eq = a.lastIndexOf("=");
    if (eq > 0 && Number.isFinite(Number(a.slice(eq + 1))) && a.slice(eq + 1).trim() !== "") return { value: a.slice(0, eq).trim(), weight: Number(a.slice(eq + 1)) };
    return { value: a, weight: 1 };
  });
}

/** One column of the table: its values drawn from its own stream. */
function drawColumn(spec: RandomColumnSpec, rows: number, seed: number, index: number): Column {
  const next = mulberry32(columnSeed(seed, index));
  const n = (at: number, fallback: number): number => (spec.args[at] === undefined || spec.args[at] === "" ? fallback : Number(spec.args[at]));
  const normal = (): number => {
    // Box-Muller, the cosine branch only, so every normal draw uses two uniforms
    const u1 = 1 - next();
    const u2 = next();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
  const values: CellValue[] = new Array<CellValue>(rows);
  let type: ColumnType = "float64";
  const finish = (x: number): number => (spec.round !== undefined ? roundTo(x, spec.round) : roundTo(x, 9));
  const choices = spec.distribution === "choice" ? choicesOf(spec.args) : [];
  const totalWeight = choices.reduce((s, c) => s + c.weight, 0);
  const startMs = spec.distribution === "date" ? dateMs(spec.args[0] ?? "2024-01-01")! : 0;
  const days = spec.distribution === "date" ? Math.round((dateMs(spec.args[1] ?? "2024-12-31")! - startMs) / DAY) : 0;
  const pattern = spec.args.join(", ");
  switch (spec.distribution) {
    case "sequence": {
      const start = n(0, 1);
      const step = n(1, 1);
      type = Number.isInteger(start) && Number.isInteger(step) ? "int64" : "float64";
      for (let r = 0; r < rows; r++) values[r] = roundTo(start + r * step, 9);
      break;
    }
    case "integer": {
      const lo = Math.ceil(n(0, 0));
      const hi = Math.floor(n(1, 100));
      type = "int64";
      for (let r = 0; r < rows; r++) values[r] = lo + Math.floor(next() * (hi - lo + 1));
      break;
    }
    case "uniform": {
      const lo = n(0, 0);
      const hi = n(1, 1);
      for (let r = 0; r < rows; r++) values[r] = finish(lo + next() * (hi - lo));
      break;
    }
    case "normal": {
      const mean = n(0, 0);
      const sd = n(1, 1);
      for (let r = 0; r < rows; r++) values[r] = finish(mean + sd * normal());
      break;
    }
    case "lognormal": {
      const mu = n(0, 0);
      const sigma = n(1, 1);
      for (let r = 0; r < rows; r++) values[r] = finish(Math.exp(mu + sigma * normal()));
      break;
    }
    case "exponential": {
      const mean = n(0, 1);
      for (let r = 0; r < rows; r++) values[r] = finish(-mean * Math.log(1 - next()));
      break;
    }
    case "poisson": {
      const lambda = n(0, 1);
      type = "int64";
      for (let r = 0; r < rows; r++) {
        if (lambda < 30) {
          // Knuth: multiply uniforms until the product falls below e^-lambda
          const limit = Math.exp(-lambda);
          let k = 0;
          let p = 1;
          do {
            k++;
            p *= next();
          } while (p > limit);
          values[r] = k - 1;
        } else {
          values[r] = Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal()));
        }
      }
      break;
    }
    case "bernoulli": {
      const p = n(0, 0.5);
      type = "int64";
      for (let r = 0; r < rows; r++) values[r] = next() < p ? 1 : 0;
      break;
    }
    case "boolean": {
      const p = n(0, 0.5);
      type = "boolean";
      for (let r = 0; r < rows; r++) values[r] = next() < p;
      break;
    }
    case "choice": {
      type = "string";
      for (let r = 0; r < rows; r++) {
        let target = next() * totalWeight;
        let picked = choices[choices.length - 1].value;
        for (const c of choices) {
          if (target < c.weight) {
            picked = c.value;
            break;
          }
          target -= c.weight;
        }
        values[r] = picked;
      }
      break;
    }
    case "date": {
      type = "datetime";
      for (let r = 0; r < rows; r++) values[r] = dateText(startMs + Math.floor(next() * (days + 1)) * DAY);
      break;
    }
    case "text": {
      type = "string";
      const template = pattern === "" ? "????" : pattern;
      for (let r = 0; r < rows; r++) {
        let out = "";
        for (const ch of template) out += ch === "#" ? String(Math.floor(next() * 10)) : ch === "?" ? String.fromCharCode(65 + Math.floor(next() * 26)) : ch;
        values[r] = out;
      }
      break;
    }
    case "constant": {
      const v = spec.args.join(", ");
      const asNumber = Number(v);
      type = v !== "" && Number.isFinite(asNumber) ? "float64" : "string";
      for (let r = 0; r < rows; r++) values[r] = type === "float64" ? asNumber : v;
      break;
    }
  }
  if (spec.round !== undefined && (type === "float64" || type === "int64")) {
    if (spec.round === 0 && spec.distribution !== "constant" && spec.distribution !== "sequence") type = "int64";
  }
  if (spec.missing && spec.missing > 0) {
    // the blanks come from a stream of their own, so the values are the same with or without them
    const blank = mulberry32(columnSeed(seed, index) ^ 0x5bd1e995);
    for (let r = 0; r < rows; r++) if (blank() < (spec.missing as number)) values[r] = null;
  }
  return { name: spec.name, type, values };
}

/** The table the spec describes: the number of rows asked for, the same for the same seed. */
export function generateTable(specs: readonly RandomColumnSpec[], rows: number, seed = 1): DataFrame {
  const n = Math.max(0, Math.min(MAX_GENERATED_ROWS, Math.trunc(rows)));
  if (!Number.isFinite(rows) || rows > MAX_GENERATED_ROWS) throw new Error(`A table can have at most ${MAX_GENERATED_ROWS.toLocaleString()} generated rows.`);
  return { rowCount: n, columns: specs.map((spec, i) => drawColumn(spec, n, Math.trunc(seed), i)) };
}

/** The same, from the text a person writes. */
export function generateFromText(text: string, rows: number, seed = 1): DataFrame {
  return generateTable(parseRandomSpec(text), rows, seed);
}
