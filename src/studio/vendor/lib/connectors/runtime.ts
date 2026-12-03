// Runs a custom connector's table: the values the person gave fill the {names} of the path, query, headers and body; the sign-in is added; the records are read page by page (lib/net/restPaging.ts) and cut into the columns the
// connector names, or flattened. Secrets are used for the request and are not kept anywhere.
import type { CellValue, Column, ColumnType, DataFrame } from "../ml/preprocessing/types";
import { expandRecords } from "../dataHub/import/semiStructured";
import { clientCredentialsToken, fetchAll, valueAt, type FetchAllOptions, type FetchAllResult, type RestRequest, type TokenCache } from "../net/restPaging";
import { ConnectorError, type ConnectorDefinition, type ConnectorField, type ConnectorParam, type ConnectorTable } from "./definition";

export type ParamValues = Record<string, string | number | boolean | undefined>;

/** The values to use: those given, or the defaults, checked against what each parameter is. Throws a ConnectorError naming what is wrong. */
export function resolveParams(def: ConnectorDefinition, given: ParamValues): Record<string, string> {
  const out: Record<string, string> = {};
  const problems: string[] = [];
  for (const p of def.params ?? []) {
    const raw = given[p.name] ?? p.default;
    const label = p.label ?? p.name;
    if (raw === undefined || raw === "") {
      if (p.required) problems.push(`${label} is needed.`);
      continue;
    }
    const value = String(raw);
    if (p.type === "number" && !Number.isFinite(Number(value))) problems.push(`${label} should be a number.`);
    else if (p.type === "date" && Number.isNaN(Date.parse(value))) problems.push(`${label} should be a date such as 2024-03-01.`);
    else if (p.type === "boolean" && !["true", "false"].includes(value.toLowerCase())) problems.push(`${label} should be true or false.`);
    else if (p.type === "choice" && !(p.choices ?? []).includes(value)) problems.push(`${label} should be one of ${(p.choices ?? []).join(", ")}.`);
    else out[p.name] = value;
  }
  if (problems.length > 0) throw new ConnectorError(problems[0], problems);
  return out;
}

const fill = (text: string, values: Record<string, string>, encode: boolean): string => text.replace(/\{([A-Za-z_]\w*)\}/g, (_m, name: string) => (encode ? encodeURIComponent(values[name] ?? "") : (values[name] ?? "")));
function fillDeep(value: unknown, values: Record<string, string>): unknown {
  if (typeof value === "string") return fill(value, values, false);
  if (Array.isArray(value)) return value.map((v) => fillDeep(v, values));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillDeep(v, values)]));
  return value;
}

export interface BuiltRequest {
  request: RestRequest;
  options: FetchAllOptions;
}

/** The request a table makes with these values, and how to page it. The sign-in of an oauth2 connector is a second request, made by `runConnectorTable`. */
export function buildRequest(def: ConnectorDefinition, table: ConnectorTable, values: Record<string, string>, token?: string): BuiltRequest {
  const base = fill(def.baseUrl, values, false).replace(/\/+$/, "");
  const path = fill(table.path, values, true);
  const headers: Record<string, string> = Object.fromEntries(Object.entries(table.headers ?? {}).map(([k, v]) => [k, fill(v, values, false)]));
  const query: Record<string, string | number | boolean> = Object.fromEntries(Object.entries(table.query ?? {}).map(([k, v]) => [k, fill(v, values, false)]));
  const auth = def.auth;
  if (auth?.type === "bearer") headers.Authorization = `Bearer ${fill(auth.token, values, false)}`;
  else if (auth?.type === "header") headers[fill(auth.name, values, false)] = fill(auth.value, values, false);
  else if (auth?.type === "basic") headers.Authorization = `Basic ${btoa(unescape(encodeURIComponent(`${fill(auth.username, values, false)}:${fill(auth.password, values, false)}`)))}`;
  else if (auth?.type === "query") query[fill(auth.name, values, false)] = fill(auth.value, values, false);
  else if (auth?.type === "oauth2-client" && token) headers.Authorization = `Bearer ${token}`;
  const request: RestRequest = {
    url: `${base}${path.startsWith("/") || path === "" ? path : `/${path}`}`,
    method: table.method ?? "GET",
    headers,
    query,
    ...(table.body !== undefined ? { body: fillDeep(table.body, values) } : {}),
  };
  return { request, options: { recordsPath: table.records ?? "", pagination: table.pagination, maxPages: table.maxPages, maxRecords: table.maxRecords } };
}

function typed(value: unknown, type: ConnectorField["type"]): CellValue {
  if (value === undefined || value === null || value === "") return null;
  if (type === "number" || type === "integer") {
    const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
    return Number.isFinite(n) ? (type === "integer" ? Math.trunc(n) : n) : null;
  }
  if (type === "boolean") return typeof value === "boolean" ? value : ["true", "yes", "1"].includes(String(value).toLowerCase());
  if (typeof value === "object") return JSON.stringify(value);
  return typeof value === "number" || typeof value === "boolean" ? value : String(value);
}

/** The records as a table: the fields the connector names, each cut out of the record by its path, or every field flattened. */
export function recordsToFrame(records: Record<string, unknown>[], fields?: ConnectorField[]): DataFrame {
  if (!fields || fields.length === 0) return expandRecords(records);
  const columns: Column[] = fields.map((f) => {
    const values = records.map((r) => typed(valueAt(r, f.path ?? f.name), f.type));
    const t: ColumnType = f.type === "integer" ? "int64" : f.type === "number" ? "float64" : f.type === "boolean" ? "boolean" : f.type === "date" ? "datetime" : "string";
    return { name: f.name, type: t, values };
  });
  return { rowCount: records.length, columns };
}

export interface RunConnectorOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onPage?: FetchAllOptions["onPage"];
  /** Stop after this many records (a preview). */
  maxRecords?: number;
}

export interface ConnectorResult {
  df: DataFrame;
  pages: number;
  records: number;
  stoppedBy: FetchAllResult["stoppedBy"];
}

/** Reads one table of a connector with the values given. */
export async function runConnectorTable(def: ConnectorDefinition, tableName: string, given: ParamValues, options: RunConnectorOptions = {}): Promise<ConnectorResult> {
  const table = def.tables.find((t) => t.name === tableName);
  if (!table) throw new ConnectorError(`The connector has no table called "${tableName}".`);
  const values = resolveParams(def, given);
  let token: string | undefined;
  if (def.auth?.type === "oauth2-client") {
    const cache: { current: TokenCache | null } = { current: null };
    token = await clientCredentialsToken(fill(def.auth.tokenUrl, values, false), { clientId: fill(def.auth.clientId, values, false), clientSecret: fill(def.auth.clientSecret, values, false), scope: def.auth.scope ? fill(def.auth.scope, values, false) : undefined }, { fetchImpl: options.fetchImpl, now: options.now, cache });
  }
  const built = buildRequest(def, table, values, token);
  const maxRecords = options.maxRecords !== undefined ? Math.min(options.maxRecords, built.options.maxRecords ?? Infinity) : built.options.maxRecords;
  const fetched = await fetchAll(built.request, { ...built.options, maxRecords, fetchImpl: options.fetchImpl, sleep: options.sleep, onPage: options.onPage });
  return { df: recordsToFrame(fetched.records, table.fields), pages: fetched.pages, records: fetched.records.length, stoppedBy: fetched.stoppedBy };
}

export type { ConnectorParam };
