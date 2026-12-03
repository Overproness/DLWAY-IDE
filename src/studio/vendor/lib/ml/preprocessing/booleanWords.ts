// What counts as true and as false when a column holds Yes/No, Y/N, T/F, 1/0 or on/off instead of real booleans. One list, used by the
// Data type tool (JavaScript and its SQL twin in lib/dataHub/transform/castSql.ts), by the True / False display format, and by anything else
// that has to read such a column — so they can never disagree about whether "Yes" is true. Dependency-free.

export const TRUE_WORDS: readonly string[] = ["true", "yes", "y", "t", "1", "on"];
export const FALSE_WORDS: readonly string[] = ["false", "no", "n", "f", "0", "off"];

const DECIMAL_TEXT = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const TRUE_SET = new Set(TRUE_WORDS);
const FALSE_SET = new Set(FALSE_WORDS);

/** true / false for the usual spellings (true, "Yes", "y", 1, "1.0", "off", …), ignoring case and surrounding spaces; null for anything else,
 *  including an empty cell. */
export function parseBooleanLike(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1 ? true : value === 0 ? false : null;
  if (typeof value !== "string") return null;
  const word = value.trim().toLowerCase();
  if (word === "") return null;
  if (TRUE_SET.has(word)) return true;
  if (FALSE_SET.has(word)) return false;
  // "1.0" and "0.0": what a number column written to text looks like. Plain decimal notation only, so "0x1" is not a 1 (and DuckDB agrees).
  if (!DECIMAL_TEXT.test(word)) return null;
  const n = Number(word);
  if (n === 1) return true;
  if (n === 0) return false;
  return null;
}

/** The two words a true/false column is written with, as the data has them (Yes and No, true and false, Y and N), for labels such as "Count of Yes". Real booleans read True and
 *  False; a spelling is kept as written in the first cell that uses it, with a capital first letter. Null when the column is not true/false. */
export function booleanWordsOf(values: readonly unknown[]): [string, string] | null {
  if (!isBooleanLikeColumn(values)) return null;
  let yes: string | null = null;
  let no: string | null = null;
  for (const value of values) {
    if (yes !== null && no !== null) break;
    if (value === null || value === undefined) continue;
    const parsed = parseBooleanLike(value);
    if (parsed === null) continue;
    const word = typeof value === "boolean" ? (value ? "True" : "False") : String(value).trim();
    const written = word.length > 1 ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word.toUpperCase();
    if (parsed && yes === null) yes = written;
    if (!parsed && no === null) no = written;
  }
  // A column with only one of the two seen still has the other word of its pair: Yes has No, Y has N, T has F, On has Off, True has False.
  const partner = (word: string, toward: "yes" | "no"): string => {
    const pairs: [string, string][] = [["Yes", "No"], ["Y", "N"], ["T", "F"], ["On", "Off"], ["True", "False"]];
    const pair = pairs.find(([a, b]) => (toward === "no" ? a : b) === word);
    return pair ? (toward === "no" ? pair[1] : pair[0]) : toward === "no" ? "No" : "Yes";
  };
  return [yes ?? partner(no!, "yes"), no ?? partner(yes!, "no")];
}

/** The false and the true category of a true/false column as they are written in the cells (No then Yes), for the fixed order of its two entries on an axis, a legend or a slicer.
 *  Only the spellings that occur are listed. */
export function booleanCategoryOrder(values: readonly unknown[]): string[] {
  let no: string | null = null;
  let yes: string | null = null;
  for (const value of values) {
    if (no !== null && yes !== null) break;
    const parsed = parseBooleanLike(value);
    if (parsed === null) continue;
    const text = String(value).trim();
    if (parsed && yes === null) yes = text;
    if (!parsed && no === null) no = text;
  }
  return [no, yes].filter((v): v is string => v !== null);
}

/** Whether a whole column is true / false in some spelling: real booleans, or text such as Yes/No, Y/N, T/F, on/off. Plain 0 and 1 (or any
 *  number) do NOT count: a 0/1 column is a number that can be summed, which is what people expect of it. At least one value must be present. */
export function isBooleanLikeColumn(values: readonly unknown[]): boolean {
  let seen = 0;
  for (const value of values) {
    if (value === null || value === undefined) continue;
    if (typeof value === "boolean") {
      seen++;
      continue;
    }
    if (typeof value !== "string") return false;
    const word = value.trim().toLowerCase();
    if (word === "") continue;
    if (Number.isFinite(Number(word))) return false;
    if (parseBooleanLike(word) === null) return false;
    seen++;
  }
  return seen > 0;
}
