// dashboard/qa/suggest.ts
// Questions worth asking of a dataset, made from its fields: totals, a measure by each category, over time, the leaders, a comparison of two values.
import { defaultMeasure, suggestSynonyms } from "./schema";
import type { QaField, QaSchema } from "./types";

export function suggestQuestions(schema: QaSchema, limit = 8): string[] {
  const measures = schema.fields.filter((f) => f.kind === "measure");
  const main = defaultMeasure(schema);
  if (!main) return [];
  const dims = schema.fields.filter((f) => f.kind === "dimension" && (f.values?.length ?? 0) >= 2 && (f.values?.length ?? 0) <= 12 && !f.grain && !isIdLike(f) && !["name", "title", "label"].includes(f.name.toLowerCase()));
  const time = schema.fields.find((f) => f.grain === "month") ?? schema.fields.find((f) => f.kind === "date");
  const nameOf = (f: QaField) => f.name.toLowerCase();
  const out: string[] = [`total ${nameOf(main)}`];
  const push = (q: string) => { if (!out.includes(q)) out.push(q); };
  for (const d of dims.slice(0, 3)) push(`${nameOf(main)} by ${nameOf(d)}`);
  if (time) push(`${nameOf(main)} by ${time.grain ?? "month"}`);
  if (dims[0]) push(`top 3 ${nameOf(dims[0])} by ${nameOf(main)}`);
  const second = measures.find((m) => m !== main);
  if (second && dims[0]) push(`average ${nameOf(second)} by ${nameOf(dims[0])}`);
  if (dims[0] && (dims[0].values?.length ?? 0) >= 2) push(`${dims[0].values![0]} vs ${dims[0].values![1]} ${nameOf(main)}`);
  if (dims[0]) push(`which ${nameOf(dims[0])} has the highest ${nameOf(main)}`);
  if (time?.kind === "date") push(`${nameOf(main)} last quarter`);
  return out.slice(0, limit);
}

const isIdLike = (f: QaField): boolean => /(^|[_\s-])(id|key|code|no|number)$/i.test(f.id) || /(^|[_\s-])(id|key|code)$/i.test(f.name);

/** For every field, names a question could use for it that no field has already: those worked out from its name (qty → quantity, units), taken once, the field that holds a name or title first. */
export function suggestFieldSynonyms(schema: QaSchema): Record<string, string[]> {
  const taken = new Set(schema.fields.flatMap((f) => [f.name.toLowerCase(), f.id.toLowerCase(), ...f.synonyms.map((s) => s.toLowerCase())]));
  const nameLike = (f: QaField) => (/(^|[_\s-])(name|title|label)$/i.test(f.id) ? 0 : 1);
  const out: Record<string, string[]> = {};
  for (const f of [...schema.fields].filter((x) => x.kind !== "date").sort((a, b) => nameLike(a) - nameLike(b))) {
    const names = suggestSynonyms(f.name).filter((n) => !taken.has(n.toLowerCase()));
    if (names.length === 0) continue;
    names.forEach((n) => taken.add(n.toLowerCase()));
    out[f.id] = names;
  }
  return out;
}
