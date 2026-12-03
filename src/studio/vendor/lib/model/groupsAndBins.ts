// Groups and bins as objects of the model: a column of a table that puts the values of another column into named groups (East and West are "Americas"), or cuts a number column into bins of one size. They are part of the model
// definition, so every report on the model slices by them the same way, and they are kept, merged and documented with it. Each one is made into the calculated column it stands for when the model is built.
import type { BinColumnDef, CalculatedColumnDef, GroupColumnDef, ModelDefinition } from "./types";

const quoted = (name: string): string => `'${name.replace(/'/g, "''")}'`;
const ref = (table: string, column: string): string => `${quoted(table)}[${column}]`;
const literal = (v: string | number): string => (typeof v === "number" ? String(v) : `"${v.replace(/"/g, '""')}"`);

/** The calculated column a group stands for: SWITCH over the members, the group named for each, and "Other" (or the value itself) for the rest. */
export function groupExpression(group: GroupColumnDef): string {
  const pairs = group.groups.flatMap((g) => g.members.map((m) => `${literal(m)}, ${literal(g.name)}`));
  const rest = group.other === null ? ref(group.table, group.column) : literal(group.other ?? "Other");
  return `SWITCH(${ref(group.table, group.column)}, ${pairs.join(", ")}, ${rest})`;
}

/** The calculated column a bin stands for: the lower edge of the bin the value falls in (or "0–100" when the bin is named by its range). A blank stays blank. */
export function binExpression(bin: BinColumnDef): string {
  const x = ref(bin.table, bin.column);
  const start = bin.start ?? 0;
  const lower = `ROUND(INT((${x} - ${start}) / ${bin.size}) * ${bin.size} + ${start}, 10)`;
  const named = bin.label === "range" ? `${lower} & "–" & ROUND(INT((${x} - ${start}) / ${bin.size}) * ${bin.size} + ${start} + ${bin.size}, 10)` : lower;
  return `IF(ISBLANK(${x}), BLANK(), ${named})`;
}

/** What is wrong with the groups and bins of a model, as sentences: a column that is not there, a group with no members, a bin with no size. */
export function groupAndBinProblems(def: Pick<ModelDefinition, "tables" | "groups" | "bins" | "calculatedColumns">): string[] {
  const out: string[] = [];
  const columnsOf = (table: string): Set<string> | null => {
    const t = def.tables.find((x) => x.name.toLowerCase() === table.toLowerCase());
    return t ? new Set([...t.columns.map((c) => c.name.toLowerCase()), ...(def.calculatedColumns ?? []).filter((c) => c.table.toLowerCase() === table.toLowerCase()).map((c) => c.name.toLowerCase())]) : null;
  };
  const check = (kind: string, d: { table: string; name: string; column: string }) => {
    const columns = columnsOf(d.table);
    if (!columns) out.push(`The ${kind} ${d.name} is on ${d.table}, which is not a table of the model.`);
    else if (!columns.has(d.column.toLowerCase())) out.push(`The ${kind} ${d.name} reads ${d.table}[${d.column}], which does not exist.`);
    if (!d.name.trim()) out.push(`A ${kind} on ${d.table} has no name.`);
  };
  const seen = new Set<string>();
  for (const g of def.groups ?? []) {
    check("group", g);
    if (g.groups.length === 0 || g.groups.some((x) => !x.name.trim())) out.push(`The group ${g.name} needs at least one named group.`);
    const members = new Map<string, string>();
    for (const x of g.groups) for (const m of x.members) {
      const key = String(m).toLowerCase();
      if (members.has(key) && members.get(key) !== x.name) out.push(`${m} is in both ${members.get(key)} and ${x.name} of the group ${g.name}.`);
      members.set(key, x.name);
    }
    seen.add(`${g.table}[${g.name}]`.toLowerCase());
  }
  for (const b of def.bins ?? []) {
    check("bin", b);
    if (!(b.size > 0)) out.push(`The bin ${b.name} needs a size above 0.`);
    if (seen.has(`${b.table}[${b.name}]`.toLowerCase())) out.push(`${b.table}[${b.name}] is both a group and a bin.`);
    seen.add(`${b.table}[${b.name}]`.toLowerCase());
  }
  return out;
}

/** The calculated columns the groups and bins of a model stand for (those with a problem are left out; groupAndBinProblems says why). */
export function groupAndBinColumns(def: Pick<ModelDefinition, "tables" | "groups" | "bins" | "calculatedColumns">): CalculatedColumnDef[] {
  const columnsOf = (table: string): Set<string> => new Set((def.tables.find((x) => x.name.toLowerCase() === table.toLowerCase())?.columns ?? []).map((c) => c.name.toLowerCase()));
  const readable = (d: { table: string; column: string; name: string }) => columnsOf(d.table).has(d.column.toLowerCase()) || (def.calculatedColumns ?? []).some((c) => c.table === d.table && c.name === d.column);
  return [
    ...(def.groups ?? []).filter((g) => g.name.trim() && g.groups.length > 0 && readable(g)).map((g): CalculatedColumnDef => ({ table: g.table, name: g.name, expression: groupExpression(g), type: "text", ...(g.hidden ? { hidden: true } : {}), ...(g.synonyms ? { synonyms: g.synonyms } : {}) })),
    ...(def.bins ?? []).filter((b) => b.name.trim() && b.size > 0 && readable(b)).map((b): CalculatedColumnDef => ({ table: b.table, name: b.name, expression: binExpression(b), ...(b.label === "range" ? { type: "text" as const } : { type: "number" as const }), ...(b.hidden ? { hidden: true } : {}), ...(b.synonyms ? { synonyms: b.synonyms } : {}) })),
  ];
}
