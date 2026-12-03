// Custom connectors: a source that DLWAY does not ship with, described in a small JSON file instead of written as code. The file says where the API is, how to sign in, what the person is asked for (a city, a date, a key), which tables
// it offers (a path, a query, how it pages, where the records are in the answer, which fields become columns) and nothing more, so a connector can be shared, read, and trusted without running anyone's program: the only thing that happens
// is the request the file describes, from this browser, with the values the person gives. A connector is the plug-in format for third-party sources.
import type { Pagination } from "../net/restPaging";

export const CONNECTOR_SCHEMA = "dlway-connector/1";

export type ParamType = "text" | "number" | "date" | "boolean" | "choice" | "secret";

export interface ConnectorParam {
  name: string;
  label?: string;
  type?: ParamType;
  default?: string | number | boolean;
  required?: boolean;
  choices?: string[];
  description?: string;
}

export type ConnectorAuth =
  | { type: "none" }
  /** `token` is a template: "{api_token}". */
  | { type: "bearer"; token: string }
  | { type: "header"; name: string; value: string }
  | { type: "basic"; username: string; password: string }
  | { type: "query"; name: string; value: string }
  | { type: "oauth2-client"; tokenUrl: string; clientId: string; clientSecret: string; scope?: string };

export interface ConnectorField {
  /** The column's name. */
  name: string;
  /** Where the value is in a record (a dot path); the name itself when left out. */
  path?: string;
  type?: "text" | "number" | "integer" | "boolean" | "date";
}

export interface ConnectorTable {
  name: string;
  label?: string;
  description?: string;
  method?: "GET" | "POST";
  /** Added to the connector's base address; "{param}" is replaced by the value given, encoded. */
  path: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  /** Where the records are in each answer (a dot path); empty when the answer is the list. */
  records?: string;
  pagination?: Pagination;
  maxPages?: number;
  maxRecords?: number;
  /** The columns, with where each is in a record. Left out: every field of the records, nested objects flattened ("owner.login"). */
  fields?: ConnectorField[];
}

export interface ConnectorDefinition {
  schema: typeof CONNECTOR_SCHEMA;
  /** A short name without spaces, to tell connectors apart: "github-issues". */
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  baseUrl: string;
  params?: ConnectorParam[];
  auth?: ConnectorAuth;
  tables: ConnectorTable[];
}

export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly problems: string[] = [message],
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const TEMPLATE = /\{([A-Za-z_][\w]*)\}/g;

/** The names in {braces} in a text. */
export function templateNames(text: string): string[] {
  return [...text.matchAll(TEMPLATE)].map((m) => m[1]);
}

/** Every text in a value (a string, or an object or array of them), for finding the {names} it uses. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  if (isRecord(value)) return Object.values(value).flatMap(textsIn);
  return [];
}

const PAGINATION_KINDS = ["none", "offset", "page", "cursor", "link-header", "next-url"];

export function connectorProblems(raw: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(raw)) return ["The file is not a connector: it should be a JSON object."];
  if (raw.schema !== CONNECTOR_SCHEMA) problems.push(`The file is not a connector of this version: "schema" should be "${CONNECTOR_SCHEMA}".`);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(str(raw.id))) problems.push('"id" is a short name of lower-case letters, digits and dashes, such as "github-issues".');
  if (str(raw.name).trim() === "") problems.push('"name" is missing.');
  if (str(raw.version).trim() === "") problems.push('"version" is missing (such as "1.0.0").');
  const base = str(raw.baseUrl);
  try {
    const url = new URL(base.replace(TEMPLATE, "x"));
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) problems.push('"baseUrl" has to be an https address (http only for localhost).');
  } catch {
    problems.push('"baseUrl" is not a web address.');
  }
  const params = Array.isArray(raw.params) ? raw.params : raw.params === undefined ? [] : null;
  const known = new Set<string>();
  if (params === null) problems.push('"params" has to be a list.');
  else {
    for (const p of params) {
      if (!isRecord(p) || !/^[A-Za-z_]\w*$/.test(str(p.name))) {
        problems.push('Each parameter needs a "name" of letters, digits and underscores.');
        continue;
      }
      if (known.has(str(p.name))) problems.push(`There are two parameters called "${str(p.name)}".`);
      known.add(str(p.name));
      if (p.type !== undefined && !["text", "number", "date", "boolean", "choice", "secret"].includes(str(p.type))) problems.push(`Parameter "${str(p.name)}" has an unknown type "${str(p.type)}".`);
      if (p.type === "choice" && !(Array.isArray(p.choices) && p.choices.length > 0)) problems.push(`Parameter "${str(p.name)}" is a choice but lists no "choices".`);
    }
  }
  const auth = raw.auth;
  const used: string[] = templateNames(base);
  if (auth !== undefined) {
    if (!isRecord(auth) || !["none", "bearer", "header", "basic", "query", "oauth2-client"].includes(str(auth.type))) problems.push('"auth" needs a "type": none, bearer, header, basic, query or oauth2-client.');
    else {
      const need: Record<string, string[]> = { bearer: ["token"], header: ["name", "value"], basic: ["username", "password"], query: ["name", "value"], "oauth2-client": ["tokenUrl", "clientId", "clientSecret"] };
      for (const key of need[str(auth.type)] ?? []) if (str(auth[key]) === "") problems.push(`The "${str(auth.type)}" sign-in needs "${key}".`);
      used.push(...textsIn(auth).flatMap(templateNames));
    }
  }
  if (!Array.isArray(raw.tables) || raw.tables.length === 0) problems.push('"tables" should list at least one table.');
  else {
    const names = new Set<string>();
    for (const t of raw.tables) {
      if (!isRecord(t) || str(t.name).trim() === "") {
        problems.push("Each table needs a name.");
        continue;
      }
      const name = str(t.name);
      if (names.has(name)) problems.push(`There are two tables called "${name}".`);
      names.add(name);
      if (typeof t.path !== "string") problems.push(`Table "${name}" needs a "path".`);
      if (t.method !== undefined && t.method !== "GET" && t.method !== "POST") problems.push(`Table "${name}": "method" is GET or POST.`);
      if (isRecord(t.pagination) && !PAGINATION_KINDS.includes(str(t.pagination.kind))) problems.push(`Table "${name}": the paging "${str(t.pagination.kind)}" is not one of ${PAGINATION_KINDS.join(", ")}.`);
      if (t.fields !== undefined && !(Array.isArray(t.fields) && t.fields.every((f) => isRecord(f) && str(f.name) !== ""))) problems.push(`Table "${name}": each field needs a "name".`);
      used.push(...textsIn([t.path, t.query, t.headers, t.body]).flatMap(templateNames));
    }
  }
  for (const name of new Set(used)) if (!known.has(name)) problems.push(`"{${name}}" is used but no parameter is called "${name}".`);
  return problems;
}

/** Reads a connector file; throws a ConnectorError listing everything wrong with it. */
export function parseConnector(text: string): ConnectorDefinition {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConnectorError(`The file is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const problems = connectorProblems(raw);
  if (problems.length > 0) throw new ConnectorError(problems[0], problems);
  return raw as ConnectorDefinition;
}

export function connectorToJson(def: ConnectorDefinition): string {
  return `${JSON.stringify(def, null, 2)}\n`;
}
