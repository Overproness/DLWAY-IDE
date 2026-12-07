// How text is put in order when data is sorted (docs/native-port/19 D1, widened 7 December 2026): the same in the browser, in SQL and in pandas, on every computer.
//
// Ignoring case and accents first, then exactly, by Unicode code point. `Karachi`, `KARACHI` and `karachi` sort together, and among themselves uppercase before lowercase
// (`KARACHI`, `Karachi`, `karachi`); `é` sorts beside `e` (`eclair`, `Éclair`, `zebra`), a plain letter before its accented forms. The browser's `localeCompare` does that
// too, but gives a different answer on a computer set to another language, which SQL and pandas could not follow.
//
// "Ignoring case" is each code point lower-cased on its own, so no rule that looks at the letters around it applies (a final sigma stays σ), and `İ` is `i`: that is what
// DuckDB's `lower()` does. "Ignoring accents" is what DuckDB's `strip_accents()` does: the text taken apart (NFD), its combining marks dropped, and put together again (NFC);
// checked against DuckDB on every code point up to U+2FFFF (`__tests__/live/sortKeyFold.live.test.ts`). The SQL fold (`ORDER BY strip_accents(lower(col)), col`) and the
// pandas code (`_dh_text_key`, `_text_key`) are the same function. Letters added to Unicode after DuckDB's tables (Garay, Todhri, Kirat Rai and others) are not changed
// by DuckDB: they are compared as written there, and lower-cased and folded here.

const NON_ASCII = /[^\x00-\x7f]/;
const EVERY_CODE_POINT = /[\s\S]/gu;
const COMBINING_MARK = /\p{M}/gu;

/** The text with every code point lower-cased on its own (`İ` as `i`) and its accents taken off: what the first comparison looks at. */
export function sortKey(text: string): string {
  if (!NON_ASCII.test(text)) return text.toLowerCase();
  const lowered = text.replace(EVERY_CODE_POINT, (ch) => (ch === "İ" ? "i" : ch.toLowerCase()));
  return lowered.normalize("NFD").replace(COMBINING_MARK, "").normalize("NFC");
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

/** Ignoring case and accents, then exactly, by code point (see above). */
export function compareText(a: string, b: string): number {
  return compareCodePoints(sortKey(a), sortKey(b)) || compareCodePoints(a, b);
}

/** `compareText` for texts whose `sortKey` was worked out already (sorting a column works each out once, not at every comparison). */
export function compareKeyed(aKey: string, a: string, bKey: string, b: string): number {
  return compareCodePoints(aKey, bKey) || compareCodePoints(a, b);
}
