// The PrepFlow steps whose result for a row depends on that row alone (and on the step's settings): nothing is learned from the other rows, no row is moved, and a row is
// only ever added next to the row it came from (or taken out). Such a step can be run on a table of any size one slice at a time and the slices put together, which is how PrepFlow
// runs one that does not fold to SQL over a table the data engine holds (graph/chunkedStep.ts). The list is short on purpose: a step is in it only when its code was read for any look
// across rows (a column-wide inference of the date order, a vocabulary or a document frequency, a rank, a running value, a count that numbers the rows) and found none, and the test
// `__tests__/preprocessing/rowWiseSteps.test.ts` runs each on one table whole and in slices of 1, 3 and 7 rows and holds the two to the same result.
//
// Some steps are row-wise for some settings only, and are listed with the condition: Phonetic fingerprint when it adds a column (its cluster mode picks the most frequent spelling of a
// group), Spell-check against a list when the list is typed (a list taken from a column is counted over the table), Extract keywords for RAKE with a column added (the other methods
// count over the table), Tag text with a column of tags (the one-row-per-tag layout numbers the rows of the table it is given, which a slice would restart: the test found it), Tokenize
// for the hashing and character schemes (the whitespace scheme builds a vocabulary), Parse values when a value that cannot be read becomes empty (kept as it was, the type of the column
// depends on whether any value failed; stopping the run needs the verdict of the whole table) and the date order is not worked out from the column, Build JSON / XML for a record on each
// row, and Advanced filter without "unique records only".
//
// Not in it, though they work on one cell at a time: Parse JSON / XML (its columns and their types are the union of what every row gave), Sentence embedding (it runs in a worker), and every
// step that carries a number from one row to the next.

type Settings = Record<string, unknown>;

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));

/** `true`: for every setting. A function: for the settings it accepts. */
const RULES: Record<string, true | ((settings: Settings) => boolean)> = {
  stem: true,
  "regex-extract": true,
  "url-parse": true,
  "ip-convert": true,
  "detect-language": true,
  "score-sentiment": true,
  "text-tokens": true,
  "date-difference": true,
  "normalize-case": true,
  "trim-whitespace": true,
  "normalize-delimited-tokens": true,
  "remove-stopwords": true,
  "relational-features": true,
  "phonetic-fingerprint": (p) => p.mode !== "cluster",
  "dictionary-replace": (p) => text(p.source, "list") !== "column",
  "extract-keywords": (p) => text(p.method, "rake") === "rake" && text(p.output, "rows") === "rows",
  "tag-text": (p) => text(p.layout, "columns") !== "rows",
  tokenize: (p) => p.scheme !== "whitespace",
  "parse-values": (p) => {
    const formats = text(p.formats).split(/[;\n]+/).some((f) => f.trim() !== "");
    return text(p.onFailure, "null") === "null" && (text(p.kind, "number") !== "date" || formats || p.inferDayOrder === false);
  },
  "build-structured": (p) => text(p.scope, "row") === "row",
  "advanced-filter": (p) => !p.uniqueOnly,
};

export const ROW_WISE_STEP_IDS: readonly string[] = Object.keys(RULES);

/** Whether a step may run on slices of a table with these settings (see the top of this file). */
export function isRowWise(transformId: string, settings: Settings = {}): boolean {
  const rule = RULES[transformId];
  return rule === undefined ? false : rule === true ? true : rule(settings);
}
