// lib/ml/preprocessing/wildcard.ts
// Wildcards the spreadsheet way: * stands for any run of characters, ? for any one character, and ~ takes the next character as it is (~* is a star, ~? a question mark, ~~ a tilde).

/** The pattern as the source of a regular expression (anchored when `whole`). */
export function wildcardSource(pattern: string, whole = false): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "~" && i + 1 < pattern.length) out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "*") out += "[\\s\\S]*";
    else if (c === "?") out += "[\\s\\S]";
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return whole ? `^${out}$` : out;
}

export const hasWildcard = (pattern: string): boolean => /(^|[^~])[*?]|~/.test(pattern);

export function wildcardRegex(pattern: string, options: { whole?: boolean; matchCase?: boolean; global?: boolean } = {}): RegExp {
  return new RegExp(wildcardSource(pattern, options.whole), `${options.global ? "g" : ""}${options.matchCase ? "" : "i"}`);
}
