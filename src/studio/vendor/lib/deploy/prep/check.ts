// The check that a prep program is the preprocessing it was written from: rows a visitor might enter (the starting values, the two ends of every range, each category, a blank where a blank is
// allowed, some random ones) are made into the numbers the model reads twice, by the real fitted pipeline and by the program, and the numbers must be the same. It runs in the Studio, where the
// pipeline is, and not in the bundle, which carries only the program; the bundle's own sample inputs then prove that every copy of the program answers as this one does.

import type { CellValue, ColumnType, DataFrame } from "@/lib/ml/preprocessing/types";
import { runProgram, type PrepProgram, type Row } from "../runtime/program";
import type { SignatureField } from "../signature/types";
import type { PrepSource } from "./lower";

export interface PrepCheck {
  status: "passed" | "failed" | "skipped";
  message: string;
}

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rows of raw values for the fields, which a visitor might enter: made from what the signature knows, never from the data's rows. */
export function sampleRawRows(fields: SignatureField[], seed: number, randomRows = 6): Row[] {
  const rand = random(seed);
  const pick = <T,>(items: T[]) => items[Math.floor(rand() * items.length)];
  const middle = (f: SignatureField) => (typeof f.default === "number" ? f.default : f.min !== undefined && f.max !== undefined ? (f.min + f.max) / 2 : 0);
  const value = (f: SignatureField, how: "middle" | "low" | "high" | "random"): Row[string] => {
    switch (f.type) {
      case "boolean":
        return how === "random" ? rand() < 0.5 : how === "high";
      case "category":
        return f.options && f.options.length > 0 ? (how === "low" ? f.options[0] : how === "high" ? f.options[f.options.length - 1] : pick(f.options)) : "";
      case "date":
        return how === "low" ? "2000-01-01" : how === "high" ? "2030-12-31" : `20${10 + Math.floor(rand() * 15)}-${String(1 + Math.floor(rand() * 12)).padStart(2, "0")}-${String(1 + Math.floor(rand() * 28)).padStart(2, "0")}`;
      case "text":
        return how === "low" ? "short" : how === "high" ? "a longer text with several words in it" : pick(["hello world", "great product", "slow and late", "fine"]);
      default: {
        const low = f.min ?? middle(f) - 1;
        const high = f.max ?? middle(f) + 1;
        const n = how === "low" ? low : how === "high" ? high : how === "middle" ? middle(f) : low + rand() * (high - low);
        return f.type === "integer" ? Math.round(n) : Math.round(n * 10000) / 10000;
      }
    }
  };
  const row = (how: "middle" | "low" | "high" | "random"): Row => Object.fromEntries(fields.map((f) => [f.name, value(f, how)]));
  const rows: Row[] = [row("middle"), row("low"), row("high")];
  for (let i = 0; i < randomRows; i++) rows.push(row("random"));
  // Every category of every field, once, so that each one is run.
  for (const f of fields) for (const option of f.type === "category" ? (f.options ?? []) : []) rows.push({ ...row("middle"), [f.name]: option });
  // A blank where a blank is allowed.
  for (const f of fields) if (!f.required) rows.push({ ...row("middle"), [f.name]: null });
  return rows;
}

function cellFor(type: ColumnType, raw: Row[string] | undefined): CellValue {
  if (raw === undefined || raw === null) return null;
  if (type === "float64" || type === "int64") return typeof raw === "number" ? raw : Number(raw);
  if (type === "boolean") return typeof raw === "boolean" ? raw : String(raw).toLowerCase() === "true";
  return String(raw);
}

/** Makes the raw rows into the numbers the model reads with the real pipeline, and with the program, and compares them. */
export async function checkPrep(source: PrepSource, program: PrepProgram, fields: SignatureField[]): Promise<PrepCheck> {
  try {
    // The registry of transforms fills itself when its module is loaded.
    await import("@/lib/ml/preprocessing/transforms");
    const { PipelineRunner } = await import("@/lib/ml/preprocessing/pipeline");
    const rows = sampleRawRows(fields, 20260916);
    let compared = 0;
    for (const [index, row] of rows.entries()) {
      // One row at a time, as a visitor's is: a row the pipeline would filter out is left out of the comparison.
      const frame: DataFrame = { rowCount: 1, columns: source.inputColumns.map(({ name, type }) => ({ name, type, values: [cellFor(type, row[name])] })) };
      const real = await PipelineRunner.transform(source.pipeline, frame, { strict: true });
      if (real.failedStepId) return { status: "failed", message: `The preprocessing itself failed on a sample row (${real.failedError}), so the program could not be compared with it.` };
      if (real.df.rowCount !== 1) continue;
      const want = program.output.map((name) => {
        const v = real.df.columns.find((c) => c.name === name)?.values[0];
        return typeof v === "boolean" ? (v ? 1 : 0) : typeof v === "number" ? v : null;
      });
      let got: number[] | null = null;
      try {
        got = runProgram(program, row);
      } catch {
        got = null;
      }
      if (want.some((v) => v === null)) {
        // The real pipeline left a value missing: the model cannot read the row, and the program must not make a number up for it.
        if (got !== null) return { status: "failed", message: `For sample row ${index + 1} the preprocessing leaves "${program.output[want.findIndex((v) => v === null)]}" empty, and the program gave a number.` };
        continue;
      }
      if (got === null) return { status: "failed", message: `For sample row ${index + 1} the program could not make the numbers that the preprocessing makes.` };
      for (const [j, name] of program.output.entries()) {
        if (!(Math.abs(got[j] - (want[j] as number)) <= 1e-9 + 1e-9 * Math.abs(want[j] as number))) {
          return { status: "failed", message: `For sample row ${index + 1}, "${name}" is ${got[j]} from the program and ${want[j]} from the preprocessing.` };
        }
      }
      compared++;
    }
    return compared === 0
      ? { status: "skipped", message: "No sample row survived the preprocessing's filters, so the program could not be compared with it." }
      : { status: "passed", message: `${compared} sample rows (the starting values, both ends of each range, every category, a blank where one is allowed) give the same numbers from the program as from the preprocessing.` };
  } catch (error) {
    return { status: "failed", message: `The comparison could not run: ${error instanceof Error ? error.message : String(error)}` };
  }
}
