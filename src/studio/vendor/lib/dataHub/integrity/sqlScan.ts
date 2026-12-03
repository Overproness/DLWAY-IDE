// The scan of a table too large to hold in the page (M8, §4.5 and §4.6). The checks where one row missed matters (copies between parts, a group on both sides, held-out rows older than the
// training rows, classes and part sizes) run in SQL over the whole table; the others run on a seeded sample of it, with the JavaScript checks the small tables use. Both say the same thing in
// the same words (checks/splitFindings.ts), and the report says which rows each check saw.

import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import type { EngineQueryResult } from "@/lib/dataHub/engine/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { frameToRecords } from "@/lib/pipelines/assets/loadVersionFrame";
import { isGroupLikeName, resolveContext, type ScanContext } from "./context";
import { s1Finding, s3Finding, s4Finding, s5Findings, s6Findings, type Found } from "./checks/splitFindings";
import { IN_PAGE_ROW_LIMIT } from "./builder";
import { pointsFor, scoreOf } from "./score";
import { DEFAULT_LIMITS, type CheckId, type IntegrityFinding, type IntegrityInput, type IntegrityReport, type Part } from "./types";
import { integrityInputForVersion } from "./versionScan";

export interface SqlEngine {
  query(sql: string): Promise<EngineQueryResult>;
}

export interface LargeScan {
  report: IntegrityReport;
  /** The rows the findings' evidence points into: the sample, then the rows only the SQL checks named. */
  records: Record<string, unknown>[];
  headers: string[];
}

/** The split checks that run over the whole table. */
const WHOLE: CheckId[] = ["S1", "S3", "S4", "S5", "S6"];

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;
const text = (column: string) => `NULLIF(CAST(${ident(column)} AS VARCHAR), '')`;

/** The same words for the parts as partOf (context.ts). */
const partCase = (column: string) =>
  `CASE lower(trim(CAST(${ident(column)} AS VARCHAR))) WHEN 'train' THEN 'train' WHEN 'training' THEN 'train' WHEN 'trn' THEN 'train' WHEN 'val' THEN 'validation' WHEN 'valid' THEN 'validation' WHEN 'validation' THEN 'validation' WHEN 'dev' THEN 'validation' WHEN 'eval' THEN 'validation' WHEN 'evaluation' THEN 'validation' WHEN 'test' THEN 'test' WHEN 'testing' THEN 'test' WHEN 'holdout' THEN 'test' WHEN 'hold-out' THEN 'test' WHEN 'held-out' THEN 'test' END`;

const HELD = "('validation', 'test')";

const rows = (result: EngineQueryResult) => result.rows.map((row) => Object.fromEntries(result.columns.map((c, i) => [c.name, row[i]])));
const count = (value: unknown) => Number(value ?? 0);

interface Evidence {
  /** Positions in the table, rewritten to positions in the returned records once they are read. */
  finding: Found;
}

export async function scanLargeTable(
  engine: SqlEngine,
  source: string,
  options: { mlSchema?: DatasetMLSchema; deep: boolean; run: (input: IntegrityInput, deep: boolean) => Promise<IntegrityReport>; sampleRows?: number; target?: string },
): Promise<LargeScan> {
  const probe = await engine.query(`SELECT * FROM ${source} LIMIT 0`);
  const headers = probe.columns.map((c) => c.name);
  const total = count((await engine.query(`SELECT count(*) FROM ${source}`)).rows[0]?.[0]);
  const sampleRows = options.sampleRows ?? IN_PAGE_ROW_LIMIT;
  const sampled = await engine.query(`SELECT * FROM (SELECT * FROM ${source}) AS __all USING SAMPLE reservoir(${Math.floor(sampleRows)} ROWS) REPEATABLE (42)`);
  const records: Record<string, unknown>[] = frameToRecords(engineResultToDataFrame(sampled));
  const input = integrityInputForVersion(headers, records, options.mlSchema);
  if (options.target) input.target = options.target;
  const context = resolveContext(input);
  const sample = await options.run(input, options.deep);

  const sampleNote = `${total.toLocaleString("en-US")} rows is more than the page holds: the other checks ran on a sample of ${records.length.toLocaleString("en-US")} of them.`;
  if (context.splitSource !== "column" || !context.splitColumn) {
    return { records, headers, report: { ...sample, context: { ...sample.context, rows: total }, notes: [{ check: "S1", note: `${total.toLocaleString("en-US")} rows is more than the page holds, and there is no split column to check in the whole table: every check ran on a sample of ${records.length.toLocaleString("en-US")} rows.` }, ...sample.notes] } };
  }

  const { findings, parts, needed } = await wholeTable(engine, source, context, headers);
  // The rows only the SQL checks named are read and set after the sample.
  const position = new Map<number, number>();
  if (needed.size > 0) {
    const wanted = [...needed].sort((a, b) => a - b);
    const read = await engine.query(`SELECT * FROM (SELECT row_number() OVER () - 1 AS __rowid, * FROM ${source}) AS __all WHERE __rowid IN (${wanted.join(", ")}) ORDER BY __rowid`);
    for (const record of rows(read)) {
      const { __rowid, ...row } = record;
      position.set(Number(__rowid), records.length);
      records.push(row);
    }
  }
  const place = (id: number) => position.get(id) ?? -1;
  for (const { finding } of findings) {
    const evidence = finding.evidence;
    if (evidence.rows) evidence.rows = evidence.rows.map(place).filter((i) => i >= 0);
    if (evidence.pairs) evidence.pairs = evidence.pairs.map(([a, b]) => [place(a), place(b)] as [number, number]).filter(([a, b]) => a >= 0 && b >= 0);
    for (const fix of finding.fixes) if (fix.kind === "remove-rows") fix.rows = evidence.rows ?? [];
  }

  const merged: IntegrityFinding[] = [...sample.findings.filter((f) => !WHOLE.includes(f.check)), ...findings.map(({ finding }) => ({ ...finding, points: pointsFor(finding) }))];
  const order = { blocking: 0, warning: 1, info: 2 } as const;
  merged.sort((a, b) => order[a.severity] - order[b.severity] || b.points - a.points || a.id.localeCompare(b.id));
  const unassigned = total - parts.train - parts.validation - parts.test;
  return {
    records,
    headers,
    report: {
      ...sample,
      ...scoreOf(merged),
      findings: merged,
      checked: [...new Set([...sample.checked, ...WHOLE.filter((c) => c !== "S4" || context.timeColumn)])],
      notes: [{ check: "S1", note: `${sampleNote} The checks between the parts (${WHOLE.join(", ")}) ran on every row.` }, ...sample.notes],
      context: { ...sample.context, rows: total, parts: { ...parts, unassigned } },
    },
  };
}

async function wholeTable(engine: SqlEngine, source: string, context: ScanContext, headers: string[]): Promise<{ findings: Evidence[]; parts: Record<Part, number>; needed: Set<number> }> {
  const limit = DEFAULT_LIMITS.evidence;
  const base = `WITH __t AS (SELECT row_number() OVER () - 1 AS __rowid, ${partCase(context.splitColumn!)} AS __part, * FROM ${source})`;
  const query = async (sql: string) => rows(await engine.query(`${base} ${sql}`));
  const findings: Evidence[] = [];
  const needed = new Set<number>();
  const keep = (finding: Found) => {
    findings.push({ finding });
    for (const id of finding.evidence.rows ?? []) needed.add(id);
    for (const [a, b] of finding.evidence.pairs ?? []) needed.add(a).add(b);
  };

  const parts: Record<Part, number> = { train: 0, validation: 0, test: 0 };
  for (const row of await query("SELECT __part, count(*) AS n FROM __t GROUP BY __part")) if (row.__part) parts[row.__part as Part] = count(row.n);
  const evalCount = parts.validation + parts.test;
  const where = parts.validation && parts.test ? "validation and test" : parts.validation ? "validation" : "test";
  const total = count((await query("SELECT count(*) AS n FROM __t"))[0]?.n);

  // S1: held-out rows whose features are a training row's.
  if (context.keyFeatures.length > 0 && evalCount > 0 && parts.train > 0) {
    const key = `md5(concat_ws(chr(1), ${context.keyFeatures.map((name) => `COALESCE(${text(name)}, '∅')`).join(", ")}))`;
    const label = context.target ? `COALESCE(${text(context.target)}, '∅')` : "''";
    const copies = `, __k AS (SELECT __rowid, __part, ${key} AS h, ${label} AS y FROM __t), __train AS (SELECT h, min(__rowid) AS first_row, list(DISTINCT y) AS labels FROM __k WHERE __part = 'train' GROUP BY h), __copies AS (SELECT e.__rowid AS held, e.__part AS part, __train.first_row AS first_row, list_contains(__train.labels, e.y) AS same FROM __k e JOIN __train ON __train.h = e.h WHERE e.__part IN ${HELD})`;
    const summary = (await engine.query(`${base}${copies} SELECT count(*) AS n, count(*) FILTER (WHERE same) AS same FROM __copies`).then(rows))[0];
    if (count(summary?.n) > 0) {
      const some = await engine.query(`${base}${copies} SELECT held, first_row, part FROM __copies ORDER BY held LIMIT ${limit}`).then(rows);
      keep(s1Finding({ where, evalCount, affected: count(summary.n), sameLabel: count(summary.same), hasTarget: !!context.target, part: (some[0]?.part as Part) ?? "test", rows: some.map((r) => count(r.held)), pairs: some.map((r) => [count(r.first_row), count(r.held)] as [number, number]), limit }));
    }
  }

  // S3: a group with rows on both sides. Which columns look like groups is read from the whole table, since a sample sees few rows of each.
  const groups = context.groups.filter((g) => g.declared);
  for (const name of headers) {
    if (name === context.target || name === context.splitColumn || groups.some((g) => g.column === name) || !isGroupLikeName(name)) continue;
    const seen = (await query(`SELECT count(${text(name)}) AS n, count(DISTINCT ${text(name)}) AS d FROM __t`))[0];
    if (count(seen?.d) > 1 && count(seen.d) < count(seen.n) * 0.9) groups.push({ column: name, declared: false });
  }
  if (evalCount > 0 && parts.train > 0) {
    for (const { column, declared } of groups) {
      const shared = `, __g AS (SELECT __rowid, __part, ${text(column)} AS v FROM __t WHERE ${text(column)} IS NOT NULL), __seen AS (SELECT DISTINCT v FROM __g WHERE __part = 'train'), __a AS (SELECT __g.__rowid AS held, __g.v AS v FROM __g JOIN __seen ON __seen.v = __g.v WHERE __g.__part IN ${HELD})`;
      const summary = (await engine.query(`${base}${shared} SELECT count(*) AS n, count(DISTINCT v) AS d FROM __a`).then(rows))[0];
      if (!count(summary?.n)) continue;
      const some = await engine.query(`${base}${shared} SELECT held, v FROM __a ORDER BY held LIMIT ${limit}`).then(rows);
      const values = await engine.query(`${base}${shared} SELECT DISTINCT v FROM __a ORDER BY v LIMIT 10`).then(rows);
      keep(s3Finding({ column, declared, where, shared: count(summary.d), values: values.map((r) => String(r.v)), affected: count(summary.n), evalCount, rows: some.map((r) => count(r.held)), limit }));
    }
  }

  // S4: held-out rows older than the newest training row.
  if (context.timeColumn && evalCount > 0 && parts.train > 0) {
    const time = `COALESCE(TRY_CAST(${ident(context.timeColumn)} AS DOUBLE), CAST(epoch_ms(TRY_CAST(${ident(context.timeColumn)} AS TIMESTAMP)) AS DOUBLE))`;
    const times = `, __s AS (SELECT __rowid, __part, ${time} AS __when FROM __t), __edge AS (SELECT max(__when) AS newest, quantile_disc(__when, 0.25) AS q25 FROM __s WHERE __part = 'train')`;
    const summary = (await engine.query(`${base}${times} SELECT count(*) FILTER (WHERE __when < newest) AS early, count(*) AS held, median(__when) AS middle, any_value(q25) AS q25 FROM __s, __edge WHERE __part IN ${HELD} AND __when IS NOT NULL`).then(rows))[0];
    const early = count(summary?.early);
    const systematic = Number(summary?.middle) < Number(summary?.q25);
    if (early > 0 && (context.timeOrdered || systematic)) {
      const some = await engine.query(`${base}${times} SELECT __rowid AS held FROM __s, __edge WHERE __part IN ${HELD} AND __when < newest ORDER BY __rowid LIMIT ${limit}`).then(rows);
      keep(s4Finding({ column: context.timeColumn, where, early, evalCount: count(summary.held), ordered: context.timeOrdered, rows: some.map((r) => count(r.held)), limit }));
    }
  }

  // S5 and S6: the classes in each part.
  const missing: Partial<Record<"validation" | "test", string[]>> = {};
  let classes: number | null = null;
  if (context.task === "classification" && context.target) {
    const byPart = await query(`SELECT __part AS part, ${text(context.target)} AS label, count(*) AS n FROM __t WHERE ${text(context.target)} IS NOT NULL GROUP BY __part, label`);
    const in_ = (part: Part) => new Map(byPart.filter((r) => r.part === part).map((r) => [String(r.label), count(r.n)]));
    const all = [...new Set(byPart.map((r) => String(r.label)))];
    classes = all.length;
    for (const part of ["validation", "test"] as const) if (parts[part] > 0) missing[part] = all.filter((label) => !in_(part).has(label));
    const train = in_("train");
    const held = new Set([...in_("validation").keys(), ...in_("test").keys()]);
    if (train.size > 0 && held.size > 0) {
      const absent = [...held].filter((label) => !train.has(label));
      let absentRows = 0;
      let some: number[] = [];
      if (absent.length) {
        const filter = `__part IN ${HELD} AND ${text(context.target)} IN (${absent.slice(0, 1000).map(literal).join(", ")})`;
        absentRows = count((await query(`SELECT count(*) AS n FROM __t WHERE ${filter}`))[0]?.n);
        some = (await query(`SELECT __rowid AS held FROM __t WHERE ${filter} ORDER BY __rowid LIMIT ${limit}`)).map((r) => count(r.held));
      }
      const thin = [...train].filter(([, n]) => n < 2).map(([label]) => label).filter((label) => !absent.includes(label));
      for (const finding of s5Findings({ where, absent, absentRows, evalCount, rows: some, thin, trainClasses: train.size })) keep(finding);
    }
  }
  for (const finding of s6Findings(parts, total, missing, classes)) keep(finding);
  return { findings, parts, needed };
}
