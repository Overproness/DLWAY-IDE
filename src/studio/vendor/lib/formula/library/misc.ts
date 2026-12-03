// A few functions that do not belong with the others: URLs and XML in text (ENCODEURL, FILTERXML), a value as text (VALUETOTEXT), and who is signed in (USERNAME, FULLNAME, ISMEMBEROF).
import { parseXml, xpath } from "../../dataHub/import/semiStructured";
import { isBlank } from "../values";
import { Fn, text } from "./shared";

// ---- who is working ------------------------------------------------------------------------------------------------------------------------------------

export interface FormulaUser {
  /** What USERNAME() gives: the sign-in name, an e-mail address. */
  name: string;
  /** What FULLNAME() gives; the sign-in name when there is none. */
  fullName: string;
  /** The groups the person is in, for ISMEMBEROF. */
  groups: string[];
}

let current: FormulaUser = { name: "", fullName: "", groups: [] };
/** Tells the formulas who is signed in. The studio calls this when the person signs in or out. */
export function setFormulaUser(user: Partial<FormulaUser> | null): void {
  current = { name: user?.name ?? "", fullName: user?.fullName ?? user?.name ?? "", groups: user?.groups ?? [] };
}
export const formulaUser = (): FormulaUser => current;

// ---- text and XML --------------------------------------------------------------------------------------------------------------------------------------

/** The text a node of an XML document gives: a plain value as it is, an element by its own text. */
function textOfNode(node: unknown): string | null {
  if (node === null || node === undefined) return null;
  if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") return String(node);
  if (typeof node === "object") {
    const record = node as Record<string, unknown>;
    for (const key of ["#text", "_text", "text"]) if (key in record) return textOfNode(record[key]);
    const only = Object.values(record).filter((v) => typeof v === "string" || typeof v === "number");
    return only.length === 1 ? String(only[0]) : null;
  }
  return null;
}

export const MISC_FUNCTIONS: Record<string, Fn> = {
  // ENCODEURL: every character that is not a letter, digit or one of - _ . ~ is written as %XX, as Excel does (a slash and a colon too).
  ENCODEURL: (a) => (a[0] === undefined || isBlank(a[0]) ? null : encodeURIComponent(text(a[0])).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)),
  // FILTERXML(xml, xpath): the text of the first thing the path selects, or empty when it selects nothing or the XML cannot be read.
  FILTERXML: (a) => {
    if (isBlank(a[0]) || isBlank(a[1])) return null;
    try {
      const found = xpath(parseXml(text(a[0])), text(a[1]));
      return found.length === 0 ? null : textOfNode(found[0]);
    } catch {
      return null;
    }
  },
  // VALUETOTEXT(value, [format]): the value as text; with format 1 a piece of text is in quotes ("strict").
  VALUETOTEXT: (a) => {
    const v = a[0];
    if (v === undefined || v === null) return "";
    const strict = Number(a[1]) === 1;
    if (typeof v === "string") return strict ? `"${v.replace(/"/g, '""')}"` : v;
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return String(v);
  },
  // INSET(value, set) or INSET(value, member, member, …): true when the value is one of the members. A set parameter of a dashboard reaches a formula as its members joined by the
  // unit separator, so INSET([region], [My regions]) asks whether the region is in it; INSET([region], "East", "West") lists them.
  INSET: (a) => {
    if (a.length < 2 || a[0] === undefined) return null;
    const members = a.length === 2 && typeof a[1] === "string" && a[1].includes("\u001f") ? a[1].split("\u001f") : a.slice(1).flatMap((m) => (typeof m === "string" && m.includes("\u001f") ? m.split("\u001f") : [m]));
    const wanted = isBlank(a[0]) ? "" : text(a[0]).trim().toLowerCase();
    return members.some((m) => (isBlank(m) ? "" : text(m).trim().toLowerCase()) === wanted && (wanted !== "" || isBlank(a[0])));
  },
  USERNAME: () => (current.name === "" ? null : current.name),
  FULLNAME: () => (current.fullName === "" ? null : current.fullName),
  ISMEMBEROF: (a) => (isBlank(a[0]) ? null : current.groups.some((g) => g.toLowerCase() === text(a[0]).trim().toLowerCase())),
};
