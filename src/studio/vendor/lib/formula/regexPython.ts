// A regular expression written for JavaScript (the dialect the formula engine runs) as one for Python's re module, for the code the Transform window shows and
// PrepFlow's export. The two read most patterns alike; this translates the ones where they differ in a way it can state exactly (. and $ and \s, a named group, a brace that
// is not a quantifier) and returns null for anything it cannot be sure of (a lookbehind, a letter escape, a backreference to a group that is not there, a class with a
// negated set in it), so the code view says so rather than showing a pattern that matches something else.
//
// The Python side is compiled with re.ASCII, so \d \w \b and \B mean what they mean in JavaScript (ASCII only) and need no change, and it reads the text as JavaScript does,
// a character beyond the first 65,536 being two units (see pythonText.ts), so . and a negated class take the same amount of text in both.

/** Everything JavaScript's \s covers, as the inside of a character class. */
const SPACE_CLASS = String.raw`\t\n\x0b\x0c\r \xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;
/** What JavaScript's . does not match. */
const LINE_BREAKS = String.raw`\n\r\u2028\u2029`;

/** A pattern Python cannot compile, which the runtime reads as "not a pattern": what JavaScript does with one it cannot read (an empty cell). */
export const INVALID_PYTHON_PATTERN = "(";

/** The Python pattern for a JavaScript one, or null when it uses something the two dialects read differently. */
export function jsRegexToPython(source: string): string | null {
  // A pattern JavaScript cannot read gives an empty cell for every row; Python is handed one it cannot read either.
  try {
    new RegExp(source);
  } catch {
    return INVALID_PYTHON_PATTERN;
  }
  if (countGroups(source) === null) return null;
  // A backreference to a group that did not take part in the match matches nothing in Python and the empty text in JavaScript: with an alternative or an optional group in
  // the pattern, the two can disagree.
  const risky = source.includes("|") || /\)[?*]|\)\{0/.test(source);
  const open: number[] = [];
  const closed = new Set<number>();
  let captured = 0;
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === "\\") {
      const escaped = escapeOutside(source, i, risky ? new Set<number>() : closed);
      if (escaped === null) return null;
      out += escaped.text;
      i = escaped.next;
    } else if (c === "[") {
      const set = characterClass(source, i);
      if (set === null) return null;
      out += set.text;
      i = set.next;
    } else if (c === ".") {
      out += `[^${LINE_BREAKS}]`;
      i++;
    } else if (c === "$") {
      out += "\\Z";
      i++;
    } else if (c === "(") {
      if (source[i + 1] !== "?") {
        open.push(++captured);
        out += "(";
        i++;
      } else if (source.startsWith("(?:", i) || source.startsWith("(?=", i) || source.startsWith("(?!", i)) {
        open.push(0);
        out += source.slice(i, i + 3);
        i += 3;
      } else if (source.startsWith("(?<", i) && source[i + 3] !== "=" && source[i + 3] !== "!") {
        const end = source.indexOf(">", i);
        const name = end < 0 ? "" : source.slice(i + 3, end);
        // Python names a group like a variable; JavaScript also allows a dollar sign.
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null;
        open.push(++captured);
        out += `(?P<${name}>`;
        i = end + 1;
      } else return null; // a lookbehind: Python's must be of fixed width, JavaScript's need not be
    } else if (c === "{") {
      const quantifier = /^\{\d+(,\d*)?\}/.exec(source.slice(i));
      if (quantifier) {
        out += quantifier[0];
        i += quantifier[0].length;
      } else {
        out += "\\{";
        i++;
      }
    } else if (c === "}") {
      out += "\\}";
      i++;
    } else if (c === ")") {
      const group = open.pop();
      if (group) closed.add(group);
      out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** How many capturing groups a pattern has (named ones too); null when the brackets do not close the way a scan can follow. */
function countGroups(source: string): number | null {
  let count = 0;
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") i++;
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "(" && (source[i + 1] !== "?" || (source[i + 2] === "<" && source[i + 3] !== "=" && source[i + 3] !== "!"))) count++;
  }
  return inClass ? null : count;
}

const SIMPLE_ESCAPES: Record<string, string> = { n: "\\n", r: "\\r", t: "\\t", f: "\\f", v: "\\x0b", d: "\\d", D: "\\D", w: "\\w", W: "\\W", b: "\\b", B: "\\B" };

/** A backslash sequence outside a character class. */
function escapeOutside(source: string, at: number, closed: ReadonlySet<number>): { text: string; next: number } | null {
  const c = source[at + 1];
  if (c === undefined) return null;
  if (c === "s") return { text: `[${SPACE_CLASS}]`, next: at + 2 };
  if (c === "S") return { text: `[^${SPACE_CLASS}]`, next: at + 2 };
  if (SIMPLE_ESCAPES[c]) return { text: SIMPLE_ESCAPES[c], next: at + 2 };
  if (c === "x") return /^[0-9a-fA-F]{2}/.test(source.slice(at + 2, at + 4)) ? { text: source.slice(at, at + 4), next: at + 4 } : null;
  if (c === "u") return /^[0-9a-fA-F]{4}/.test(source.slice(at + 2, at + 6)) ? { text: source.slice(at, at + 6), next: at + 6 } : null;
  if (c === "k") {
    const named = /^k<([A-Za-z_][A-Za-z0-9_]*)>/.exec(source.slice(at + 1));
    return named ? { text: `(?P=${named[1]})`, next: at + 1 + named[0].length } : null;
  }
  if (/[1-9]/.test(c)) {
    const digits = /^\d+/.exec(source.slice(at + 1))![0];
    // JavaScript reads a two-digit number as a reference only when there are that many groups, and a reference to a missing or still open group as an octal character or the
    // empty text; Python rejects both. Only a single digit naming a group that is already closed (and not one an alternative may skip) is translated.
    return digits.length === 1 && closed.has(Number(digits)) ? { text: `\\${digits}`, next: at + 2 } : null;
  }
  if (/[A-Za-z0-9]/.test(c)) return null; // any other letter or a zero: the two dialects disagree about what it means
  return /[\x21-\x7e]/.test(c) ? { text: `\\${c}`, next: at + 2 } : { text: c, next: at + 2 };
}

/** A [...] class starting at `at`. */
function characterClass(source: string, at: number): { text: string; next: number } | null {
  let i = at + 1;
  let out = "[";
  if (source[i] === "^") {
    out += "^";
    i++;
  }
  // [] matches nothing and [^] matches anything in JavaScript; Python reads the closing bracket as a member.
  if (source[i] === "]") return null;
  let previousWasClass = false;
  while (i < source.length && source[i] !== "]") {
    const c = source[i];
    let member: string;
    let isClass = false;
    if (c === "\\") {
      const d = source[i + 1];
      if (d === undefined) return null;
      if (d === "s") {
        member = SPACE_CLASS;
        isClass = true;
      } else if (d === "d" || d === "w" || d === "D" || d === "W") {
        member = `\\${d}`;
        isClass = true;
      } else if (d === "S" || d === "b" || d === "B" || d === "k" || d === "c" || d === "p" || d === "P") return null;
      else if (SIMPLE_ESCAPES[d]) member = SIMPLE_ESCAPES[d];
      else if (d === "x" || d === "u") {
        const width = d === "x" ? 2 : 4;
        if (!new RegExp(`^[0-9a-fA-F]{${width}}`).test(source.slice(i + 2, i + 2 + width))) return null;
        member = source.slice(i, i + 2 + width);
        i += width;
      } else if (/[A-Za-z0-9]/.test(d)) return null;
      else member = /[\x21-\x7e]/.test(d) ? `\\${d}` : d;
      i += 2;
    } else {
      // Python warns about these four inside a set, where they may start a set operation.
      member = c === "[" || c === "&" || c === "~" || c === "|" ? `\\${c}` : c;
      i++;
    }
    // A range cannot start or end at a class such as \d in either dialect's meaning; JavaScript reads the hyphen as a letter there, Python refuses.
    if (member === "-" && (previousWasClass || (source[i] === "\\" && /[sdwDW]/.test(source[i + 1] ?? "")))) return null;
    previousWasClass = isClass;
    out += member;
  }
  if (source[i] !== "]") return null;
  return { text: out + "]", next: i + 1 };
}
