// A file whose fields are separated by something a single character cannot say (runs of spaces in a report, " - ", ", " with a varying number of spaces), read by cutting every line at a regular expression and handed on as
// ordinary comma-separated text, so the rest of the import (types, dates, names) is the one every file gets.
import { dataFrameToCsv } from "../transform/dataFrameToCsv";
import { importDelimited, splitterOf } from "./delimited";

export interface PatternSplitOptions {
  pattern: string;
  hasHeaderRow: boolean;
  /** A TextDecoder label; "utf-8" when left out. */
  encoding?: string;
  /** Cut off the top of the file before reading, by lines. */
  skipTop?: number;
}

/** The text of the file as CSV, with every line cut at the pattern. Throws a sentence when the pattern is not a regular expression or would match nothing. */
export function patternSplitToCsv(text: string, options: PatternSplitOptions): { csv: string; columns: number; rows: number } {
  splitterOf(options.pattern); // named before anything is read
  const read = importDelimited(text, {
    delimiterPattern: options.pattern,
    header: options.hasHeaderRow ? "first" : "none",
    infer: "none",
    short: "pad",
    long: "extra",
    ...(options.skipTop ? { skipTop: options.skipTop } : {}),
  });
  return { csv: dataFrameToCsv(read.df), columns: read.df.columns.length, rows: read.df.rowCount };
}

/** The same for a file: it is read whole (a report to be cut up is small), decoded, split, and given back as a CSV file of the same name. */
export async function patternSplitFile(file: File, options: PatternSplitOptions): Promise<File> {
  const text = new TextDecoder(options.encoding || "utf-8").decode(await file.arrayBuffer());
  const { csv } = patternSplitToCsv(text, options);
  const base = file.name.replace(/\.[^.]+$/, "");
  return new File([csv], `${base}.csv`, { type: "text/csv" });
}
