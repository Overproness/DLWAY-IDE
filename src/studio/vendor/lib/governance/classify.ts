// lib/governance/classify.ts
// Finding personal data in a table and acting on it by a policy. A column is classified by what it is called and by what its values look like — names of people, dates of birth, addresses and postal
// codes, national ids (US social security, UK national insurance, Pakistani CNIC), card numbers (checked with the Luhn sum), IBANs, IP addresses, emails and phone numbers — with the share of
// its values that fit, so a column named "name" that holds product names is not taken for people. A policy says, for each class, what to do: mask it for those without a role, keep it out of model
// features, and raise the label the table must have; the plan lists what has to change, and applying it sets the masks and the label.
import type { CellValue, DataFrame } from "@/lib/ml/preprocessing/types";
import { levelRank, parseLabel, type SensitivityLevel } from "./labels";
import type { MaskKind, MaskRule } from "./masking";

export type PiiClass = "email" | "phone" | "person-name" | "birth-date" | "address" | "postal-code" | "national-id" | "card-number" | "iban" | "ip-address";

export const PII_CLASSES: { id: PiiClass; label: string }[] = [
  { id: "email", label: "Email address" },
  { id: "phone", label: "Phone number" },
  { id: "person-name", label: "Name of a person" },
  { id: "birth-date", label: "Date of birth" },
  { id: "address", label: "Street address" },
  { id: "postal-code", label: "Postal code" },
  { id: "national-id", label: "National id number" },
  { id: "card-number", label: "Payment card number" },
  { id: "iban", label: "Bank account (IBAN)" },
  { id: "ip-address", label: "IP address" },
];

export interface PiiFinding {
  column: string;
  class: PiiClass;
  confidence: "high" | "medium";
  /** Why: the name, the values, or both. */
  reason: string;
  /** The share of the filled values that look like it (1 when only the name says so). */
  share: number;
}

const NAME_HINTS: Record<PiiClass, RegExp> = {
  email: /e-?mail/i,
  phone: /(^|_)(phone|mobile|cell|tel|telephone|fax)(_|$)/i,
  "person-name": /(^|_)(first|last|full|middle|sur|given|family|maiden)_?name(_|$)|^name$|(customer|client|contact|employee|patient|person|user|applicant)_?name|^(forename|surname)$/i,
  "birth-date": /(^|_)(dob|birth|born|birthday|date_of_birth)(_|$)/i,
  address: /(^|_)(street|address|addr|address_?line\d?)(_|$)/i,
  "postal-code": /(^|_)(zip|zipcode|postal|postcode|post_code)(_|$)/i,
  "national-id": /(^|_)(ssn|nin|nric|cnic|aadhaar|aadhar|passport|national_?id|tax_?id|tin|sin)(_|$)/i,
  "card-number": /(card|cc)_?(number|num|no)|credit_?card|pan$/i,
  iban: /iban/i,
  "ip-address": /(^|_)(ip|ip_?address|ipv4)(_|$)/i,
};

const luhn = (digits: string): boolean => {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
};

const VALUE_TESTS: Partial<Record<PiiClass, (v: string) => boolean>> = {
  email: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v),
  phone: (v) => /^\+?[\d\s().-]{7,20}$/.test(v) && (v.match(/\d/g) ?? []).length >= 7 && (v.match(/\d/g) ?? []).length <= 15,
  "person-name": (v) => /^[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+(?:\s+[A-ZÀ-Ý][A-Za-zÀ-ÿ'’.-]+){0,3}$/.test(v) && !/\d/.test(v),
  "birth-date": (v) => /^\d{4}-\d{2}-\d{2}/.test(v) || /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(v),
  address: (v) => /\d/.test(v) && /[A-Za-z]{3,}/.test(v) && v.length >= 8 && /\b(st|street|ave|avenue|rd|road|lane|ln|blvd|boulevard|drive|dr|way|court|ct|apt|suite|house|flat)\b/i.test(v),
  "postal-code": (v) => /^\d{5}(-\d{4})?$/.test(v) || /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i.test(v) || /^\d{4,6}$/.test(v),
  "national-id": (v) => /^\d{3}-\d{2}-\d{4}$/.test(v) || /^[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]$/i.test(v) || /^\d{5}-\d{7}-\d$/.test(v) || /^\d{4}\s\d{4}\s\d{4}$/.test(v),
  "card-number": (v) => {
    const digits = v.replace(/[\s-]/g, "");
    return /^\d{13,19}$/.test(digits) && luhn(digits);
  },
  iban: (v) => /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v.replace(/\s/g, "").toUpperCase()),
  "ip-address": (v) => /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(v),
};

/** Classes whose values are told apart well enough to be found without a name to go on. */
const VALUES_ALONE: ReadonlySet<PiiClass> = new Set(["email", "card-number", "iban", "ip-address", "national-id"]);

/** The personal data a table holds: for each column the class its name and values point to. A column is a finding when its name says so and most of its values fit, or (for the classes whose values are distinctive) when most of its values fit alone. */
export function classifyColumns(df: DataFrame, options: { sample?: number } = {}): PiiFinding[] {
  const limit = options.sample ?? 2000;
  const findings: PiiFinding[] = [];
  for (const column of df.columns) {
    const values: string[] = [];
    for (let i = 0; i < df.rowCount && values.length < limit; i++) {
      const v: CellValue = column.values[i];
      if (v === null || v === undefined || v === "") continue;
      // a date stored as milliseconds is read as the date it is, not as a long number
      if (column.type === "datetime" && typeof v === "number") values.push(new Date(v).toISOString().slice(0, 10));
      else values.push(typeof v === "string" ? v.trim() : String(v));
    }
    // numbers are told apart by what they are called only: a long number could be anything
    const numeric = column.type === "float64" || column.type === "int64";
    if (values.length === 0) continue;
    let best: PiiFinding | null = null;
    for (const { id } of PII_CLASSES) {
      const named = NAME_HINTS[id].test(column.name);
      const test = numeric && !named ? undefined : VALUE_TESTS[id];
      const share = test ? values.filter(test).length / values.length : 0;
      let finding: PiiFinding | null = null;
      if (named && test && share >= 0.6) finding = { column: column.name, class: id, confidence: "high", reason: `named “${column.name}” and ${Math.round(share * 100)}% of its values look like it`, share };
      else if (named && test && share >= 0.3) finding = { column: column.name, class: id, confidence: "medium", reason: `named “${column.name}”; ${Math.round(share * 100)}% of its values look like it`, share };
      else if (named && !test) finding = { column: column.name, class: id, confidence: "medium", reason: `named “${column.name}”`, share: 1 };
      else if (!named && VALUES_ALONE.has(id) && share >= 0.8) finding = { column: column.name, class: id, confidence: "medium", reason: `${Math.round(share * 100)}% of its values look like it`, share };
      // a name hint with values that do not fit is not a finding: a column "name" of product names is not people
      if (finding && (!best || (finding.confidence === "high" && best.confidence !== "high") || (finding.confidence === best.confidence && finding.share > best.share))) best = finding;
    }
    if (best) findings.push(best);
  }
  return findings;
}

export interface ClassPolicy {
  /** How the column is shown to a role without access. */
  mask?: MaskKind;
  /** Keep the column out of model features. */
  excludeFromModels?: boolean;
  /** The lowest label a table with this class may carry. */
  minLabel?: SensitivityLevel;
}

export type PiiPolicy = Partial<Record<PiiClass, ClassPolicy>>;

/** A policy to start from: names, birth dates and addresses are masked and keep a table Confidential; ids and cards are hidden and keep it Highly confidential; contacts are masked and kept out of models. */
export const DEFAULT_PII_POLICY: PiiPolicy = {
  email: { mask: "email", excludeFromModels: true, minLabel: "Internal" },
  phone: { mask: "last4", excludeFromModels: true, minLabel: "Internal" },
  "person-name": { mask: "first-letter", excludeFromModels: true, minLabel: "Confidential" },
  "birth-date": { mask: "year", excludeFromModels: true, minLabel: "Confidential" },
  address: { mask: "full", excludeFromModels: true, minLabel: "Confidential" },
  "postal-code": { mask: "first-letter", minLabel: "Internal" },
  "national-id": { mask: "full", excludeFromModels: true, minLabel: "Highly confidential" },
  "card-number": { mask: "last4", excludeFromModels: true, minLabel: "Highly confidential" },
  iban: { mask: "last4", excludeFromModels: true, minLabel: "Highly confidential" },
  "ip-address": { mask: "hash", excludeFromModels: false, minLabel: "Internal" },
};

export interface PolicyPlan {
  /** The masks to put on columns that have none, or a weaker one. */
  masks: MaskRule[];
  /** The columns to keep out of model features. */
  excludeFromModels: string[];
  /** The label the table must carry at least, and whether it carries it now. */
  requiredLabel?: SensitivityLevel;
  labelOk: boolean;
  /** What is out of line, in words. */
  problems: string[];
}

/** What a policy asks of a table, given what was found, the label it carries and the masks it already has. */
export function planPolicy(findings: readonly PiiFinding[], policy: PiiPolicy, state: { label?: string; masks?: readonly MaskRule[] } = {}): PolicyPlan {
  const masks: MaskRule[] = [];
  const exclude: string[] = [];
  const problems: string[] = [];
  let required = -1;
  for (const f of findings) {
    const rule = policy[f.class];
    if (!rule) continue;
    const label = PII_CLASSES.find((c) => c.id === f.class)!.label.toLowerCase();
    if (rule.mask && !state.masks?.some((m) => m.column === f.column)) {
      masks.push({ column: f.column, mask: rule.mask, seeFull: [] });
      problems.push(`${f.column} holds ${label} and is not masked.`);
    }
    if (rule.excludeFromModels) exclude.push(f.column);
    if (rule.minLabel) required = Math.max(required, levelRank(rule.minLabel));
  }
  const requiredLabel = required >= 0 ? (parseLabel(["Public", "Internal", "Confidential", "Highly confidential"][required]) as SensitivityLevel) : undefined;
  const labelOk = requiredLabel === undefined || levelRank(state.label) >= required;
  if (!labelOk) problems.push(`The table is labelled ${state.label ?? "nothing"}; with ${[...new Set(findings.map((f) => f.class))].join(", ")} in it the policy asks for ${requiredLabel} at least.`);
  return { masks, excludeFromModels: [...new Set(exclude)], requiredLabel, labelOk, problems };
}
