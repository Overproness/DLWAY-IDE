// lib/ml/preprocessing/customFormat.ts
// A number format written the spreadsheet way: sections separated by semicolons (positive; negative; zero; text), each with digit places (0 # ?), thousands commas, a point, a percent sign,
// quoted text, and in front of them a colour ([Red]) or a condition ([>1000]). "[Red][<0]-0.00;0.0,\"K\"" is the sort of thing it reads. It gives the text and the colour to draw it in.

export interface StyledText {
  text: string;
  /** A CSS colour, when the section names one. */
  color?: string;
}

const COLOURS: Record<string, string> = { black: "#000000", blue: "#2563eb", cyan: "#06b6d4", green: "#16a34a", magenta: "#c026d3", red: "#dc2626", white: "#ffffff", yellow: "#ca8a04" };

interface Section {
  condition?: { op: "<" | "<=" | ">" | ">=" | "=" | "<>"; value: number };
  color?: string;
  body: string;
}

/** Splits at the semicolons outside quotes. */
function splitSections(pattern: string): string[] {
  const out: string[] = [];
  let quote = false, start = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") i++;
    else if (c === '"') quote = !quote;
    else if (c === ";" && !quote) { out.push(pattern.slice(start, i)); start = i + 1; }
  }
  out.push(pattern.slice(start));
  return out;
}

function parseSection(text: string): Section {
  const section: Section = { body: text };
  for (;;) {
    const m = /^\[([^\]]+)\]/.exec(section.body);
    if (!m) break;
    const tag = m[1].trim();
    const cond = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(tag);
    if (cond) section.condition = { op: cond[1] as NonNullable<Section["condition"]>["op"], value: Number(cond[2]) };
    else if (COLOURS[tag.toLowerCase()]) section.color = COLOURS[tag.toLowerCase()];
    else if (/^color\s*\d+$/i.test(tag)) section.color = "#7c3aed";
    section.body = section.body.slice(m[0].length);
  }
  return section;
}

const holds = (c: NonNullable<Section["condition"]>, v: number): boolean => (c.op === "<" ? v < c.value : c.op === "<=" ? v <= c.value : c.op === ">" ? v > c.value : c.op === ">=" ? v >= c.value : c.op === "=" ? v === c.value : v !== c.value);

/** Which section a number is written with: by its condition, else by position (positive, negative, zero). */
function pickSection(sections: Section[], n: number): { section: Section; negativeSlot: boolean } {
  if (sections.length === 1) return { section: sections[0], negativeSlot: false };
  const conditional = sections.slice(0, 2).some((s) => s.condition);
  if (conditional) {
    const first = sections[0], second = sections[1];
    if (first.condition ? holds(first.condition, n) : n >= 0) return { section: first, negativeSlot: false };
    if (sections.length >= 3 && !second.condition) return { section: second, negativeSlot: false };
    if (second.condition ? holds(second.condition, n) : true) return { section: second, negativeSlot: false };
    return { section: sections[2] ?? second, negativeSlot: false };
  }
  if (n < 0 && sections.length >= 2) return { section: sections[1], negativeSlot: true };
  if (n === 0 && sections.length >= 3) return { section: sections[2], negativeSlot: false };
  return { section: sections[0], negativeSlot: false };
}

/** Text inside quotes, after a backslash or as _x (a space), written out; the rest is returned as it is. */
function literal(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') {
      const end = raw.indexOf('"', i + 1);
      out += raw.slice(i + 1, end < 0 ? raw.length : end);
      i = end < 0 ? raw.length : end;
    } else if (c === "\\" && i + 1 < raw.length) out += raw[++i];
    else if (c === "_" && i + 1 < raw.length) { i++; out += " "; }
    else if (c === "*" && i + 1 < raw.length) i++;
    else out += c;
  }
  return out;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatNumberBody(body: string, value: number, signed: boolean): string {
  // the numeric picture is the run of digit places, commas and the point; what is before and after is text
  const unquoted = body.replace(/"[^"]*"/g, (q) => "\u0001".repeat(q.length));
  const first = unquoted.search(/[0#?]/);
  if (first < 0) return literal(body);
  let end = first;
  while (end < unquoted.length && /[0#?.,]/.test(unquoted[end])) end++;
  const run = unquoted.slice(first, end);
  const before = body.slice(0, first), after = body.slice(end);
  const percents = (before + after).replace(/"[^"]*"/g, "").split("%").length - 1;
  // commas after the last digit place scale by a thousand each
  const scale = /,+$/.exec(run)?.[0].length ?? 0;
  const picture = scale > 0 ? run.slice(0, -scale) : run;
  const [intPic, decPic = ""] = picture.split(".");
  const n = (Math.abs(value) * 100 ** percents) / 1000 ** scale;
  const groups = /[0#?],[0#?]/.test(intPic);
  const decimals = (decPic.match(/[0#?]/g) ?? []).length;
  const fixed = n.toFixed(decimals).split(".");
  let intDigits = fixed[0];
  const fracDigits = fixed[1] ?? "";
  const minInt = (intPic.match(/0/g) ?? []).length;
  const spaceInt = (intPic.match(/\?/g) ?? []).length;
  if (intDigits === "0" && minInt === 0 && spaceInt === 0) intDigits = "";
  intDigits = intDigits.padStart(minInt, "0");
  if (groups) intDigits = groupThousands(intDigits);
  // optional digits (#) after the point that are zeros are dropped from the right; a ? becomes a space
  const places = decPic.replace(/,/g, "").split("");
  const frac = fracDigits.split("");
  for (let i = places.length - 1; i >= 0; i--) {
    if (places[i] === "#" && frac[i] === "0") { frac[i] = ""; places[i] = ""; }
    else if (places[i] === "?" && frac[i] === "0") frac[i] = " ";
    else break;
  }
  const fraction = frac.join("");
  const core = `${intDigits}${fraction.trim() === "" ? "" : "."}${fraction}`;
  const sign = signed && value < 0 && Math.round(n * 10 ** decimals) !== 0 ? "-" : "";
  return `${literal(before)}${sign}${core}${literal(after)}`;
}

/** A value written with a spreadsheet-style format, and the colour the format gives it. Text takes the fourth section (or the one section, when it holds @). */
export function formatWithPattern(value: number | string | null | undefined, pattern: string): StyledText {
  if (value === null || value === undefined || value === "") return { text: "" };
  const sections = splitSections(pattern).map(parseSection);
  if (typeof value === "string" && !Number.isFinite(Number(value))) {
    const textSection = sections.length >= 4 ? sections[3] : sections.find((s) => s.body.includes("@"));
    return textSection ? { text: literal(textSection.body.replace(/@/g, () => value)), color: textSection.color } : { text: value };
  }
  const n = Number(value);
  const { section, negativeSlot } = pickSection(sections, n);
  // a section in the negative place shows the number without its sign (the section writes the minus itself, if it wants one); every other section keeps it
  return { text: formatNumberBody(section.body, n, !negativeSlot), color: section.color };
}
