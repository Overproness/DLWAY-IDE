// Two kinds of value a text column can be changed to that a plain column cannot hold as such: bytes, and a date and time that keeps its offset from UTC.
//
// Bytes are held as the text of their hex digits ("89504e47"), whatever the text they were read from looked like: hex with or without 0x or \x, base64 (also as a data: address), or a Base64URL string. The column is marked
// binary, so it is shown as 0x…, kept as bytes when it is written to a Parquet file, and is not mistaken for a word.
//
// A date and time with its offset is held as ISO 8601 text with the offset it was given ("2024-03-05T14:30:00+02:00"): the same instant as 12:30 UTC, but one that still says it was two o'clock somewhere two hours ahead. A date and time with no
// offset has none to keep and cannot be changed to this type (it would be a guess); an instant given as a number is given the offset +00:00.

/** The hex text of bytes written as hex or base64; null when the text is neither. */
export function toBinaryHex(value: unknown): string | null {
  if (typeof value === "number" || typeof value === "boolean") return null;
  let text = String(value).trim();
  if (text === "") return null;
  const dataUri = /^data:[^,]*;base64,([\s\S]*)$/i.exec(text);
  if (dataUri) text = dataUri[1].trim();
  const escaped = /^(?:\\x[0-9a-f]{2})+$/i.test(text) ? text.replace(/\\x/gi, "") : null;
  const hexBody = escaped ?? text.replace(/^0x/i, "");
  if (/^[0-9a-f]+$/i.test(hexBody) && hexBody.length % 2 === 0 && (escaped !== null || /^0x/i.test(text) || !isBase64Only(text))) return hexBody.toLowerCase();
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  const padded = normalized.length % 4 === 0 ? normalized : normalized + "=".repeat(4 - (normalized.length % 4));
  if (padded.length % 4 !== 0 || /=[^=]/.test(padded)) return null;
  try {
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/** Text of only base64 letters that is not also hex: so "ABCD" (hex) and "QUJD" (base64 for ABC) are told apart. */
function isBase64Only(text: string): boolean {
  return /[g-zG-Z+/=_-]/.test(text);
}

/** The bytes of a hex text. */
export function bytesOfHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
}

const ZONED = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)$/i;

/** A date and time with its offset, as ISO text that keeps the offset; null when the text has no offset or is not a date and time. */
export function toDateTimeZone(value: unknown): string | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : `${d.toISOString().slice(0, 19)}${d.getUTCMilliseconds() ? d.toISOString().slice(19, 23) : ""}+00:00`;
  }
  if (typeof value !== "string") return null;
  const m = ZONED.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s = "00", frac = "", z] = m;
  const offset = z.toUpperCase() === "Z" ? "+00:00" : `${z[0]}${z.slice(1, 3)}:${z.length > 3 ? z.slice(-2) : "00"}`;
  const [oh, om] = [Number(offset.slice(1, 3)), Number(offset.slice(4, 6))];
  if (oh > 23 || om > 59 || Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  const check = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (check.getUTCMonth() !== Number(mo) - 1 || check.getUTCDate() !== Number(d)) return null;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${frac}${offset}`;
}

/** The instant a date and time with an offset stands for, in milliseconds since 1970 (UTC); null when the text is not one. */
export function instantOfZoned(value: unknown): number | null {
  const iso = toDateTimeZone(value);
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}

/** The offset of a date and time with an offset, in minutes east of UTC. */
export function offsetMinutesOf(value: unknown): number | null {
  const iso = toDateTimeZone(value);
  if (!iso) return null;
  const m = /([+-])(\d{2}):(\d{2})$/.exec(iso)!;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** The same moment as it reads in another offset ("+02:00" to "-05:00"): 14:30+02:00 is 07:30-05:00. */
export function inOffset(value: unknown, offsetMinutes: number): string | null {
  const t = instantOfZoned(value);
  if (t === null) return null;
  const local = new Date(t + offsetMinutes * 60_000).toISOString().slice(0, 19);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const a = Math.abs(offsetMinutes);
  return `${local}${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}
