// A recipe worked out inside the database: the steps of a Transform recipe whose meaning is the same in the database as in the browser are written as one SQL query in the database's own dialect (quoting, text types, the
// way to look for a piece of text), step by step, so the person sees the SQL each step runs, and the rest of the recipe runs in the browser on what comes back. The steps are folded only as far as the answer is certain to be the
// same: where a database would read a step differently from the browser (text compared without regard to case, a number compared with text, an order of equal values) the step is left to the browser and the reason is said.
// Steps folded: choosing and renaming columns, filtering rows, sorting, grouping and totalling, removing duplicate rows.
import type { FilterCondition, PipelineStep } from "../ml/preprocessing/types";
import type { NativeEngine } from "./nativeSql";

export interface DbColumn {
  name: string;
  /** The type as the database writes it ("integer", "character varying", "DECIMAL(10,2)"). */
  type: string;
}

export interface FoldedStep {
  stepId: string;
  /** The SQL of the query as it stands after this step. */
  sql: string;
}

export interface DatabaseFold {
  /** The query for the steps that could be folded, or null when none could. */
  sql: string | null;
  foldedCount: number;
  steps: FoldedStep[];
  /** The first step left to the browser, and why. */
  blockedAtStepId: string | null;
  blockedReason: string | null;
  /** The columns the query returns. */
  columns: string[];
  /** Things to know about the result (the order of text, the order of rows). */
  notes: string[];
}

const quote = (name: string, engine: NativeEngine): string => (engine === "mysql" || engine === "bigquery" ? `\`${name.replace(/`/g, "``")}\`` : engine === "mssql" ? `[${name.replace(/]/g, "]]")}]` : `"${name.replace(/"/g, '""')}"`);
const literal = (text: string, engine: NativeEngine): string => `'${(engine === "mysql" || engine === "bigquery" || engine === "snowflake" ? text.replace(/\\/g, "\\\\") : text).replace(/'/g, "''")}'`;
const TEXT_TYPE: Record<NativeEngine, string> = { postgres: "VARCHAR", redshift: "VARCHAR", snowflake: "VARCHAR", mysql: "CHAR", mssql: "NVARCHAR(MAX)", bigquery: "STRING" };

type Kind = "number" | "text" | "other";
function kindOf(type: string): Kind {
  const t = type.trim().toLowerCase();
  if (/^(tiny|small|medium|big)?int(eger)?\b|^(decimal|numeric|number|float|double|real|money|serial|bigserial|int64|float64|bignumeric)/.test(t) || /^(smallint|bigint)/.test(t)) return "number";
  if (/^(char|varchar|character|text|string|nvarchar|nchar|citext|tinytext|mediumtext|longtext|bpchar|name)/.test(t)) return "text";
  return "other";
}

const isNumberText = (v: string): boolean => v.trim() !== "" && Number.isFinite(Number(v));
const isAscii = (v: string): boolean => /^[\x00-\x7f]*$/.test(v);

class Blocked extends Error {}
const block = (reason: string): never => {
  throw new Blocked(reason);
};

/** The condition as SQL, or a refusal saying why the database cannot be trusted to read it as the browser does. */
function condition(c: FilterCondition, kind: Kind, engine: NativeEngine): string {
  const col = quote(c.column, engine);
  const value = c.value ?? "";
  const caseInsensitiveText = engine === "mysql" || engine === "mssql";
  if (kind === "other") return block(`the column “${c.column}” is not text or a number, and the browser reads other kinds by its own rules`);
  const text = `COALESCE(${col}, '')`;
  const lower = (s: string): string => `LOWER(${s})`;
  switch (c.operator) {
    case "eq":
    case "neq": {
      const op = c.operator === "eq" ? "=" : "<>";
      if (kind === "number") {
        if (!isNumberText(value)) return block(`“${value}” is not a number, so it is compared with the number column “${c.column}” as text by the browser`);
        // an empty cell is not equal to a number, so "is not" keeps it
        return c.operator === "eq" ? `${col} = ${Number(value)}` : `(${col} <> ${Number(value)} OR ${col} IS NULL)`;
      }
      if (isNumberText(value)) return block(`the browser compares “${value}” with the text column “${c.column}” as a number when it can; a database compares the text`);
      if (caseInsensitiveText) return block(`this database compares text without regard to case, and the browser's equality is case sensitive`);
      return `${text} ${op} ${literal(value, engine)}`;
    }
    case "gt":
    case "lt":
    case "gte":
    case "lte": {
      if (kind !== "number") return block(`the browser compares “${c.column}” as numbers where it can, which a database does not do for text`);
      if (!isNumberText(value)) return block(`“${value}” is not a number`);
      const op = { gt: ">", lt: "<", gte: ">=", lte: "<=" }[c.operator];
      return `${col} ${op} ${Number(value)}`;
    }
    case "between": {
      if (kind !== "number" || !isNumberText(value) || !isNumberText(c.valueTo ?? "")) return block("a between needs a number column and two numbers");
      return `${col} BETWEEN ${Number(value)} AND ${Number(c.valueTo)}`;
    }
    case "contains":
    case "not_contains":
    case "starts_with":
    case "ends_with": {
      if (kind !== "text") return block(`“${c.column}” is a number column and the browser looks in its digits as text`);
      if (!isAscii(value)) return block("text with accents and symbols is lower-cased by the browser and the database by different rules");
      const needle = lower(literal(value, engine));
      const haystack = lower(text);
      let test: string;
      if (c.operator === "starts_with") test = `LEFT(${haystack}, ${value.length}) = ${needle}`;
      else if (c.operator === "ends_with") test = `RIGHT(${haystack}, ${value.length}) = ${needle}`;
      else {
        test =
          engine === "mysql"
            ? `LOCATE(${needle}, ${haystack}) > 0`
            : engine === "mssql"
              ? `CHARINDEX(${needle}, ${haystack}) > 0`
              : engine === "snowflake"
                ? `CONTAINS(${haystack}, ${needle})`
                : engine === "bigquery"
                  ? `STRPOS(${haystack}, ${needle}) > 0`
                  : `POSITION(${needle} IN ${haystack}) > 0`;
        if (c.operator === "not_contains") return `NOT (${test})`;
      }
      return test;
    }
    case "is_null":
      return kind === "text" ? `(${col} IS NULL OR ${col} = '')` : `${col} IS NULL`;
    case "is_not_null":
      return kind === "text" ? `(${col} IS NOT NULL AND ${col} <> '')` : `${col} IS NOT NULL`;
    case "in_list": {
      if (!c.values || c.values.length === 0 || c.includeBlank) return block("the list has to be written out as values, without blanks");
      if (kind === "number") {
        if (!c.values.every(isNumberText)) return block("the list holds something that is not a number");
        return `${col} IN (${c.values.map((v) => Number(v)).join(", ")})`;
      }
      if (c.values.some(isNumberText)) return block("a number in a list for a text column is matched by the browser as a number as well as text");
      if (caseInsensitiveText) return block("this database compares text without regard to case, and the browser's list is case sensitive");
      return `${text} IN (${c.values.map((v) => literal(v, engine)).join(", ")})`;
    }
    default:
      return block(`the condition “${c.operator}” is worked out by the browser`);
  }
}

/** Folds as many leading steps as can be folded; `from` is the table as the database writes it (already quoted). */
export function foldToDatabase(steps: readonly PipelineStep[], from: string, columns: readonly DbColumn[], engine: NativeEngine): DatabaseFold {
  let current: DbColumn[] = columns.map((c) => ({ ...c }));
  let sql = `SELECT ${current.map((c) => quote(c.name, engine)).join(", ")} FROM ${from}`;
  const folded: FoldedStep[] = [];
  const notes: string[] = [];
  let n = 0;
  const alias = (): string => `s${++n}`;
  let blockedAtStepId: string | null = null;
  let blockedReason: string | null = null;
  const kinds = (): Map<string, Kind> => new Map(current.map((c) => [c.name, kindOf(c.type)]));
  for (const step of steps) {
    if (!step.enabled) continue;
    const p = (step.params ?? {}) as Record<string, unknown>;
    try {
      switch (step.transformId) {
        case "column-select": {
          const names = Array.isArray(p.columns) ? (p.columns as string[]) : [];
          if ((p.by && p.by !== "names") || names.length === 0) block("it chooses columns by kind or pattern, which depends on the table");
          const keep = p.action === "remove" ? current.filter((c) => !names.includes(c.name)) : names.map((nm) => current.find((c) => c.name === nm)).filter((c): c is DbColumn => !!c);
          if (p.action === "keep" && keep.length !== names.length) block("it names a column the table does not have");
          if (keep.length === 0) block("it would leave no columns");
          sql = `SELECT ${keep.map((c) => quote(c.name, engine)).join(", ")} FROM (${sql}) AS ${alias()}`;
          current = keep;
          break;
        }
        case "rename-column": {
          const renames = ((p.renames as { oldName: string; newName: string }[] | undefined) ?? []).filter((r) => r.oldName && r.newName);
          if (renames.length === 0) block("there is nothing to rename");
          const map = new Map(renames.map((r) => [r.oldName, r.newName]));
          sql = `SELECT ${current.map((c) => (map.has(c.name) ? `${quote(c.name, engine)} AS ${quote(map.get(c.name)!, engine)}` : quote(c.name, engine))).join(", ")} FROM (${sql}) AS ${alias()}`;
          current = current.map((c) => ({ ...c, name: map.get(c.name) ?? c.name }));
          break;
        }
        case "filter-rows": {
          const conditions = (p.conditions as FilterCondition[] | undefined) ?? [];
          if (conditions.length === 0) block("it has no conditions");
          if (String(p.logicExpression ?? "").trim() !== "") block("it combines its conditions with a written expression");
          const byName = kinds();
          const clauses = conditions.map((c) => {
            if (!byName.has(c.column)) block(`the table has no column “${c.column}”`);
            return condition(c, byName.get(c.column)!, engine);
          });
          const joined = clauses.map((c) => `(${c})`).join(p.logic === "OR" ? " OR " : " AND ");
          // a row where a condition cannot be decided (an empty cell compared with a number) does not match; "remove" keeps such rows, as the browser does
          const where = p.action === "remove" ? `NOT (CASE WHEN ${joined} THEN 1 ELSE 0 END = 1)` : joined;
          sql = `SELECT ${current.map((c) => quote(c.name, engine)).join(", ")} FROM (${sql}) AS ${alias()} WHERE ${where}`;
          break;
        }
        case "sort-rows": {
          const keys = (p.columns as { column: string; direction?: string; order?: unknown[] }[] | undefined) ?? [];
          if (keys.length === 0) block("it has no sort keys");
          if (keys.some((k) => (k.order ?? []).length > 0)) block("it sorts by a custom order of values");
          if (keys.some((k) => !current.some((c) => c.name === k.column))) block("it sorts by a column the table does not have");
          const parts = keys.map((k) => {
            const col = quote(k.column, engine);
            // an empty cell sorts first when ascending and last when descending, as in the browser
            return k.direction === "desc" ? `CASE WHEN ${col} IS NULL THEN 1 ELSE 0 END ASC, ${col} DESC` : `CASE WHEN ${col} IS NULL THEN 0 ELSE 1 END ASC, ${col} ASC`;
          });
          sql = `SELECT ${current.map((c) => quote(c.name, engine)).join(", ")} FROM (${sql}) AS ${alias()} ORDER BY ${parts.join(", ")}`;
          if (keys.some((k) => kindOf(current.find((c) => c.name === k.column)!.type) === "text")) notes.push("Text is ordered by the database's collation, which can differ from the browser's order for capitals and accents.");
          break;
        }
        case "aggregate-group-by": {
          const groupBy = (p.groupByColumns as string[] | undefined) ?? [];
          const aggs = (p.aggregations as { column: string; function: string; outputName: string }[] | undefined) ?? [];
          if (aggs.length === 0) block("it has no calculations");
          if (String(p.everyColumn ?? "").trim() !== "" || (p.totals && p.totals !== "none") || p.keepAllRows) block("it keeps all rows, adds totals or calculates on every column");
          const byName = kinds();
          for (const g of groupBy) if (!byName.has(g)) block(`the table has no column “${g}”`);
          const exprs = aggs.map((a) => {
            const col = quote(a.column, engine);
            if (!byName.has(a.column)) block(`the table has no column “${a.column}”`);
            const kind = byName.get(a.column)!;
            switch (a.function) {
              case "count":
                return `COUNT(${col})`;
              case "count_all":
                return "COUNT(*)";
              case "count_distinct":
                return `COUNT(DISTINCT ${col})`;
              case "sum":
              case "avg":
                if (kind !== "number") block(`${a.function} of “${a.column}” needs a number column`);
                return `${a.function.toUpperCase()}(${col})`;
              case "min":
              case "max":
                if (kind === "other") block(`${a.function} of “${a.column}” is read by the browser's own rules for this kind of column`);
                return `${a.function.toUpperCase()}(${col})`;
              default:
                return block(`the calculation “${a.function}” is worked out by the browser`);
            }
          });
          const select = [...groupBy.map((g) => quote(g, engine)), ...aggs.map((a, i) => `${exprs[i]} AS ${quote(a.outputName, engine)}`)];
          sql = `SELECT ${select.join(", ")} FROM (${sql}) AS ${alias()}${groupBy.length > 0 ? ` GROUP BY ${groupBy.map((g) => quote(g, engine)).join(", ")}` : ""}`;
          current = [...groupBy.map((g) => current.find((c) => c.name === g)!), ...aggs.map((a) => ({ name: a.outputName, type: a.function.startsWith("count") ? "bigint" : a.function === "avg" ? "double precision" : (current.find((c) => c.name === a.column)?.type ?? "double precision") }))];
          if (groupBy.length > 0) notes.push("The groups come back in no particular order; add a sort step after the grouping if the order matters.");
          break;
        }
        case "deduplicate-rows": {
          const subset = (p.columns as string[] | undefined) ?? [];
          if (subset.length > 0) block("it keeps one row per value of some columns, which needs the order of the rows");
          sql = `SELECT DISTINCT ${current.map((c) => quote(c.name, engine)).join(", ")} FROM (${sql}) AS ${alias()}`;
          break;
        }
        default:
          block(`the step “${step.transformId}” is worked out by the browser`);
      }
      folded.push({ stepId: step.id, sql });
    } catch (err) {
      if (!(err instanceof Blocked)) throw err;
      blockedAtStepId = step.id;
      blockedReason = err.message;
      break;
    }
  }
  return { sql: folded.length > 0 ? sql : null, foldedCount: folded.length, steps: folded, blockedAtStepId, blockedReason, columns: current.map((c) => c.name), notes: [...new Set(notes)] };
}

/** A table as the database writes its name: schema and name quoted in the dialect (BigQuery: project, dataset and table in one backquoted name). */
export function tableReference(ref: { database?: string; schema?: string; name: string }, engine: NativeEngine): string {
  if (engine === "bigquery") return `\`${[ref.database, ref.schema, ref.name].filter(Boolean).join(".").replace(/`/g, "")}\``;
  const parts = engine === "mysql" ? [ref.schema || ref.database, ref.name] : [ref.schema, ref.name];
  return parts.filter(Boolean).map((p) => quote(p as string, engine)).join(".");
}
