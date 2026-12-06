// How text is put in order when data is sorted (docs/native-port/19 D1): the same in the browser, in SQL and in pandas, on every computer.
//
// Ignoring case first, then exactly, by Unicode code point. `Karachi`, `KARACHI` and `karachi` sort together, and among themselves uppercase before lowercase (`KARACHI`,
// `Karachi`, `karachi`); `é` sorts after `z`, as it does in a database or a pandas sort. The browser's `localeCompare` would put `é` beside `e`, and give a different answer on
// a computer set to another language, which SQL and pandas could not follow.
//
// "Ignoring case" is each code point lower-cased on its own, so no rule that looks at the letters around it applies (a final sigma stays σ), and `İ` is `i`: that is what
// DuckDB's `lower()` does, and the SQL fold (`ORDER BY lower(col), col`) and the pandas code (`_dh_text_key`) agree with it. Letters added to Unicode after DuckDB's tables
// (Garay, Todhri, a few Latin and Georgian capitals) are not lower-cased by DuckDB: they are compared as written there, and lower-cased here.

const NON_ASCII = /[^\x00-\x7f]/;
const EVERY_CODE_POINT = /[\s\S]/gu;

/** The text with every code point lower-cased on its own (`İ` as `i`): what the first comparison looks at. */
export function sortKey(text: string): string {
  if (!NON_ASCII.test(text)) return text.toLowerCase();
  return text.replace(EVERY_CODE_POINT, (ch) => (ch === "İ" ? "i" : ch.toLowerCase()));
}

/** Negative, zero or positive as `a` comes before, with, or after `b` by Unicode code point (JavaScript compares UTF-16 units, which puts a letter outside the BMP before U+E000–U+FFFF). */
export function compareCodePoints(a: string, b: string): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    // A surrogate stands for a code point above U+FFFF: move it past the BMP's top, and the BMP's top range (U+E000–U+FFFF) below it.
    if (x >= 0xd800 && y >= 0xd800) {
      x = x >= 0xe000 ? x - 0x800 : x + 0x2000;
      y = y >= 0xe000 ? y - 0x800 : y + 0x2000;
    }
    return x - y;
  }
  return a.length - b.length;
}

/** Ignoring case, then exactly, by code point (see above). */
export function compareText(a: string, b: string): number {
  return compareCodePoints(sortKey(a), sortKey(b)) || compareCodePoints(a, b);
}

/** `compareText` for texts whose `sortKey` was worked out already (sorting a column works each out once, not at every comparison). */
export function compareKeyed(aKey: string, a: string, bKey: string, b: string): number {
  return compareCodePoints(aKey, bKey) || compareCodePoints(a, b);
}
