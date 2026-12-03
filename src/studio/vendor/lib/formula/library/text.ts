// Text functions beyond the base set: characters and codes, number-to-text formats, locale-aware number reading, and the cleaning functions a table needs (accents, HTML,
// emoji, text that was read in the wrong encoding).
import { isBlank, toNumber } from "../values";
import { Fn, text, whole } from "./shared";

/** Text with its thousands separators and decimal point as a locale writes them: group "." and decimal "," for the European way. */
function numberFromLocale(raw: string, decimal: string, group: string): number | null {
  let s = raw.trim().replace(/\s+/g, "");
  if (s === "") return null;
  const percents = (s.match(/%+$/) ?? [""])[0].length;
  s = s.replace(/%+$/, "");
  // accounting negatives: (123) is -123
  const negative = /^\(.*\)$/.test(s);
  if (negative) s = s.slice(1, -1);
  s = s.replace(/[$€£¥₹]/g, "");
  if (group) s = s.split(group).join("");
  if (decimal && decimal !== ".") s = s.split(decimal).join(".");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
  let n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (negative) n = -Math.abs(n);
  return percents > 0 ? n / 100 ** percents : n;
}

/** A number written with thousands commas and `decimals` decimals ("1,234.6"). */
function fixed(n: number, decimals: number, noCommas: boolean): string {
  const d = Math.max(0, decimals);
  const rounded = Number(Math.abs(n).toFixed(d));
  const [int, frac] = rounded.toFixed(d).split(".");
  const grouped = noCommas ? int : int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${n < 0 && rounded !== 0 ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
}

// Text that was written as UTF-8 and read as Windows-1252 or Latin-1 ("Ã©" for "é"): read the characters back as bytes and decode them again.
const CP1252: Record<number, number> = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
function fixEncoding(s: string): string {
  // only text that looks like it (a lead byte character followed by continuation characters) is touched
  if (!/[Â-ô][\u0080-¿ŒœŠšŸŽžƒˆ˜–—‘-„†-•…‰‹›€™]/.test(s)) return s;
  const bytes: number[] = [];
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code < 256) bytes.push(code);
    else if (CP1252[code] !== undefined) bytes.push(CP1252[code]);
    else return s;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return s;
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", euro: "€", pound: "£", yen: "¥", deg: "°", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", eacute: "é", egrave: "è", agrave: "à", uuml: "ü", ouml: "ö", auml: "ä", szlig: "ß", ntilde: "ñ", ccedil: "ç" };
const decodeEntities = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? m;
  });

const STROKED: Record<string, string> = { Ł: "L", ł: "l", Ø: "O", ø: "o", Đ: "D", đ: "d", Ħ: "H", ħ: "h", ß: "ss", Æ: "AE", æ: "ae", Œ: "OE", œ: "oe" };
const EMOJI = /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[‍️⃣]|[\u{1f3fb}-\u{1f3ff}])+/gu;

export const TEXT_EXTRA_FUNCTIONS: Record<string, Fn> = {
  CHAR: (a) => {
    const n = whole(a[0]);
    return n === null || n < 1 || n > 255 ? null : String.fromCharCode(n);
  },
  CODE: (a) => {
    const s = text(a[0]);
    return s === "" ? null : s.codePointAt(0)!;
  },
  UNICHAR: (a) => {
    const n = whole(a[0]);
    return n === null || n < 1 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? null : String.fromCodePoint(n);
  },
  UNICODE: (a) => (text(a[0]) === "" ? null : text(a[0]).codePointAt(0)!),
  // SUBSTITUTE(text, old, new, [instance]): every occurrence, or only the nth one (counted from 1).
  SUBSTITUTE: (a) => {
    const source = text(a[0]);
    const find = text(a[1]);
    const replacement = text(a[2]);
    if (find === "") return source;
    const instance = a[3] === undefined || isBlank(a[3]) ? null : whole(a[3]);
    if (instance === null) return source.split(find).join(replacement);
    if (instance < 1) return null;
    let at = -1;
    for (let i = 0; i < instance; i++) {
      at = source.indexOf(find, at + 1);
      if (at < 0) return source;
    }
    return source.slice(0, at) + replacement + source.slice(at + find.length);
  },
  // NUMBERVALUE(text, [decimal separator = "."], [group separator = ","]): "1.234,56" with "," and "." is 1234.56. A trailing % divides by 100, (123) is -123.
  NUMBERVALUE: (a) => {
    const decimal = a[1] === undefined || isBlank(a[1]) ? "." : text(a[1]).charAt(0);
    const group = a[2] === undefined || isBlank(a[2]) ? "," : text(a[2]).charAt(0);
    return numberFromLocale(text(a[0]), decimal, group);
  },
  // FIXED(number, [decimals = 2], [no commas]): the number as text with thousands separators.
  FIXED: (a) => {
    const n = toNumber(a[0]);
    if (n === null) return null;
    return fixed(n, a[1] === undefined || isBlank(a[1]) ? 2 : (whole(a[1]) ?? 2), /^(true|1|yes)$/i.test(text(a[2])));
  },
  DOLLAR: (a) => {
    const n = toNumber(a[0]);
    if (n === null) return null;
    const body = fixed(Math.abs(n), a[1] === undefined || isBlank(a[1]) ? 2 : (whole(a[1]) ?? 2), false);
    return n < 0 ? `-$${body}` : `$${body}`;
  },
  REGEXTEST: (a) => {
    try {
      return new RegExp(text(a[1])).test(text(a[0]));
    } catch {
      return null;
    }
  },
  // FINDNTH(text, find, n): where the nth occurrence starts, counting from 1.
  FINDNTH: (a) => {
    const source = text(a[0]);
    const find = text(a[1]);
    const n = whole(a[2]);
    if (find === "" || n === null || n < 1) return null;
    let at = -1;
    for (let i = 0; i < n; i++) {
      at = source.indexOf(find, at + 1);
      if (at < 0) return null;
    }
    return Array.from(source.slice(0, at)).length + 1;
  },
  // Cleaning functions.
  // The letters with a stroke or a ligature (Ł, Ø, ß, Æ) do not decompose into a letter and a mark, so they are written out.
  REMOVEACCENTS: (a) => text(a[0]).normalize("NFD").replace(/\p{M}+/gu, "").replace(/[ŁłØøĐđĦħßÆæŒœ]/g, (c) => STROKED[c]).normalize("NFC"),
  NORMALIZE: (a) => {
    const form = (text(a[1]) || "NFC").toUpperCase();
    return ["NFC", "NFD", "NFKC", "NFKD"].includes(form) ? text(a[0]).normalize(form as "NFC") : null;
  },
  HTMLDECODE: (a) => decodeEntities(text(a[0])),
  STRIPHTML: (a) =>
    decodeEntities(
      text(a[0])
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]*>/g, ""),
    ),
  FIXENCODING: (a) => fixEncoding(text(a[0])),
  // REMOVEEMOJI(text, [replacement = ""]).
  REMOVEEMOJI: (a) => text(a[0]).replace(EMOJI, text(a[1] ?? "")),
  // TEXTCOUNT(text, find): how many times a piece of text occurs.
  TEXTCOUNT: (a) => (text(a[1]) === "" ? 0 : text(a[0]).split(text(a[1])).length - 1),
  // PHONE(text, [country calling code = 1]): E.164 (+15551234567) from a phone number written in any of the usual ways; empty when it cannot be one.
  PHONE: (a) => {
    const raw = text(a[0]).trim();
    if (raw === "") return null;
    const code = text(a[1] ?? "1").replace(/\D/g, "") || "1";
    // an extension ("x123", "ext. 4") is not part of the number
    const body = raw.replace(/\s*(?:ext\.?|x|#)\s*\d+\s*$/i, "");
    const international = body.startsWith("+") || body.startsWith("00");
    let digits = body.replace(/\D/g, "");
    if (body.startsWith("00")) digits = digits.slice(2);
    if (!international) {
      if (code === "1" && digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
      digits = code + digits.replace(/^0+/, "");
    }
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  },
};
