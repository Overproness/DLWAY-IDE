// Reading a whole REST API into rows: GET or POST with headers, a query and a body; every common way of paging (offset and limit, page number, a cursor in the response, a next link in the response or in the Link header, OData's @odata.nextLink); a stop
// condition; retries with a wait that grows, honouring Retry-After when the server sends one; GraphQL queries; OData's $filter, $select, $expand; and the OAuth2 client-credentials token. The functions take the `fetch` and the clock as arguments so they are tested
// against a mock server and no real time passes.

export type Pagination =
  | { kind: "none" }
  | { kind: "offset"; limitParam?: string; offsetParam?: string; pageSize: number }
  | { kind: "page"; pageParam?: string; sizeParam?: string; pageSize: number; startPage?: number }
  /** The response says where the next page starts: its cursor is sent back as a query parameter (or in the body). */
  | { kind: "cursor"; cursorParam?: string; nextCursorPath: string; sizeParam?: string; pageSize?: number; cursorIn?: "query" | "body" }
  | { kind: "link-header" }
  /** The response holds the full address of the next page ("@odata.nextLink", "links.next"). */
  | { kind: "next-url"; path: string };

export interface RetryPolicy {
  /** Retries after the first attempt. Default 5. */
  max?: number;
  baseMs?: number;
  maxMs?: number;
  /** Wait as long as Retry-After says (default true). */
  respectRetryAfter?: boolean;
  /** Statuses worth another try. Default 429, 500, 502, 503, 504. */
  statuses?: number[];
}

export interface RestRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  query?: Record<string, string | number | boolean>;
  body?: unknown;
}

export interface FetchAllOptions {
  /** Where the records are in each response (a dot path); empty means the response is the array. */
  recordsPath?: string;
  pagination?: Pagination;
  maxPages?: number;
  /** Stop once this many records are in. */
  maxRecords?: number;
  /** Stop after a page when this says so (a date reached, an empty page). */
  stop?: (page: unknown[], pageNumber: number) => boolean;
  retry?: RetryPolicy;
  /** Drop a record whose value at this field was already seen (a page that overlaps). */
  dedupeBy?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Called after each page. */
  onPage?: (info: { page: number; records: number; url: string }) => void;
}

export interface FetchAllResult {
  records: Record<string, unknown>[];
  pages: number;
  retries: number;
  waitedMs: number;
  /** Why it stopped: "done" (no more pages), "max-pages", "max-records" or "stop". */
  stoppedBy: "done" | "max-pages" | "max-records" | "stop";
}

export function valueAt(json: unknown, path: string | undefined): unknown {
  const segs = (path ?? "").split(".").filter(Boolean);
  const walk = (node: unknown, from: number): unknown => {
    if (from >= segs.length) return node;
    if (node === null || typeof node !== "object") return undefined;
    const obj = node as Record<string, unknown>;
    // A key may itself hold dots ("@odata.nextLink"): the longest run of segments that is a key is tried first.
    for (let to = segs.length; to > from; to--) {
      const key = segs.slice(from, to).join(".");
      if (key in obj) {
        const found = walk(obj[key], to);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  return walk(json, 0);
}

/** The address a Link header names as next: `<https://api.test/items?page=3>; rel="next"`. */
export function nextLink(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(/,(?=\s*<)/)) {
    const m = /<([^>]+)>\s*;\s*(?:[^;]*;\s*)*rel="?([^";]+)"?/i.exec(part.trim());
    if (m && m[2].split(/\s+/).includes("next")) return m[1];
  }
  return null;
}

const DEFAULT_STATUSES = [429, 500, 502, 503, 504];

/** Retry-After as milliseconds: a number of seconds or an HTTP date. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  if (/^\d+(\.\d+)?$/.test(header.trim())) return Math.round(Number(header) * 1000);
  const when = Date.parse(header);
  return Number.isNaN(when) ? null : Math.max(0, when - now);
}

async function request(req: RestRequest, o: FetchAllOptions, counters: { retries: number; waited: number }): Promise<Response> {
  const doFetch = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const policy = { max: 5, baseMs: 500, maxMs: 30_000, respectRetryAfter: true, statuses: DEFAULT_STATUSES, ...o.retry };
  const url = new URL(req.url);
  for (const [k, v] of Object.entries(req.query ?? {})) url.searchParams.set(k, String(v));
  const init: RequestInit = { method: req.method ?? "GET", headers: { Accept: "application/json", ...(req.body !== undefined ? { "Content-Type": "application/json" } : {}), ...req.headers }, body: req.body === undefined ? undefined : JSON.stringify(req.body) };
  for (let attempt = 0; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await doFetch(url.toString(), init);
    } catch (e) {
      if (attempt >= policy.max) throw e;
    }
    if (res && res.ok) return res;
    if (res && !policy.statuses.includes(res.status)) throw new Error(`Request to ${req.url} failed: ${res.status} ${res.statusText}`);
    if (attempt >= policy.max) throw new Error(res ? `Request to ${req.url} failed after ${attempt + 1} tries: ${res.status} ${res.statusText}` : `Request to ${req.url} failed after ${attempt + 1} tries.`);
    const backoff = Math.min(policy.maxMs, policy.baseMs * 2 ** attempt);
    const asked = policy.respectRetryAfter && res ? retryAfterMs(res.headers.get("Retry-After")) : null;
    const wait = Math.min(policy.maxMs, Math.max(asked ?? 0, asked === null ? backoff : 0));
    counters.retries++;
    counters.waited += wait;
    await sleep(wait);
  }
}

/** Every record of a paged API. */
export async function fetchAll(req: RestRequest, options: FetchAllOptions = {}): Promise<FetchAllResult> {
  const pagination = options.pagination ?? { kind: "none" };
  const counters = { retries: 0, waited: 0 };
  const records: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  const maxPages = options.maxPages ?? 10_000;
  let pages = 0;
  let stoppedBy: FetchAllResult["stoppedBy"] = "done";
  let url = req.url;
  let query: Record<string, string | number | boolean> = { ...(req.query ?? {}) };
  let body = req.body;
  let offset = 0;
  let pageNumber = pagination.kind === "page" ? (pagination.startPage ?? 1) : 1;
  let cursor: string | null = null;

  for (;;) {
    const q = { ...query };
    if (pagination.kind === "offset") {
      q[pagination.limitParam ?? "limit"] = pagination.pageSize;
      q[pagination.offsetParam ?? "offset"] = offset;
    } else if (pagination.kind === "page") {
      q[pagination.pageParam ?? "page"] = pageNumber;
      q[pagination.sizeParam ?? "per_page"] = pagination.pageSize;
    } else if (pagination.kind === "cursor") {
      if (pagination.sizeParam && pagination.pageSize) q[pagination.sizeParam] = pagination.pageSize;
      if (cursor !== null) {
        if ((pagination.cursorIn ?? "query") === "body") body = { ...(typeof body === "object" && body ? (body as object) : {}), [pagination.cursorParam ?? "cursor"]: cursor };
        else q[pagination.cursorParam ?? "cursor"] = cursor;
      }
    }
    const res = await request({ ...req, url, query: q, body }, options, counters);
    const json: unknown = res.status === 204 ? [] : await res.json();
    pages++;
    const raw = options.recordsPath === undefined || options.recordsPath === "" ? json : valueAt(json, options.recordsPath);
    if (!Array.isArray(raw)) throw new Error(options.recordsPath ? `The records path "${options.recordsPath}" did not give an array.` : "The response is not an array: set a records path.");
    let page = raw as Record<string, unknown>[];
    if (options.dedupeBy) {
      page = page.filter((r) => {
        const k = r?.[options.dedupeBy as string];
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    records.push(...page);
    options.onPage?.({ page: pages, records: raw.length, url });

    if (options.maxRecords !== undefined && records.length >= options.maxRecords) {
      records.length = options.maxRecords;
      stoppedBy = "max-records";
      break;
    }
    if (options.stop?.(raw, pages)) {
      stoppedBy = "stop";
      break;
    }
    // Is there another page?
    let more = false;
    switch (pagination.kind) {
      case "none":
        more = false;
        break;
      case "offset":
        offset += raw.length;
        more = raw.length >= pagination.pageSize;
        break;
      case "page":
        pageNumber++;
        more = raw.length >= pagination.pageSize;
        break;
      case "cursor": {
        const next = valueAt(json, pagination.nextCursorPath);
        cursor = next === undefined || next === null || next === "" ? null : String(next);
        more = cursor !== null && raw.length > 0;
        break;
      }
      case "link-header": {
        const link = nextLink(res.headers.get("Link"));
        more = link !== null;
        if (link) {
          url = new URL(link, url).toString();
          query = {};
        }
        break;
      }
      case "next-url": {
        const next = valueAt(json, pagination.path);
        more = typeof next === "string" && next !== "";
        if (more) {
          url = new URL(next as string, url).toString();
          query = {};
        }
        break;
      }
    }
    if (!more) break;
    if (pages >= maxPages) {
      stoppedBy = "max-pages";
      break;
    }
  }
  return { records, pages, retries: counters.retries, waitedMs: counters.waited, stoppedBy };
}

// ---- OData, GraphQL and OAuth2 ------------------------------------------------------------------------------------------------------------------------

export interface ODataQuery {
  select?: string[];
  filter?: string;
  expand?: string[];
  orderby?: string;
  top?: number;
  skip?: number;
  count?: boolean;
}

/** An OData feed address with the system query options pushed to the service: only what is wanted comes over the wire. */
export function buildODataUrl(feed: string, q: ODataQuery): string {
  const parts: string[] = [];
  const add = (k: string, v: string): void => {
    parts.push(`${k}=${encodeURIComponent(v).replace(/%2C/g, ",").replace(/%24/g, "$")}`);
  };
  if (q.select?.length) add("$select", q.select.join(","));
  if (q.filter) add("$filter", q.filter);
  if (q.expand?.length) add("$expand", q.expand.join(","));
  if (q.orderby) add("$orderby", q.orderby);
  if (q.top !== undefined) add("$top", String(q.top));
  if (q.skip !== undefined) add("$skip", String(q.skip));
  if (q.count) add("$count", "true");
  return parts.length ? `${feed}${feed.includes("?") ? "&" : "?"}${parts.join("&")}` : feed;
}

/** The request a GraphQL query makes: a POST of the query and its variables; the data is under `data`. */
export function graphqlRequest(url: string, query: string, variables: Record<string, unknown> = {}, headers: Record<string, string> = {}): RestRequest {
  return { url, method: "POST", headers, body: { query, variables } };
}

export interface TokenCache {
  token: string;
  expiresAt: number;
}

/** The OAuth2 client-credentials token, asked for once and kept until a minute before it expires. */
export async function clientCredentialsToken(
  tokenUrl: string,
  credentials: { clientId: string; clientSecret: string; scope?: string },
  options: { fetchImpl?: typeof fetch; now?: () => number; cache?: { current: TokenCache | null } } = {},
): Promise<string> {
  const now = options.now ?? Date.now;
  const cached = options.cache?.current;
  if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
  const res = await (options.fetchImpl ?? fetch)(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: credentials.clientId, client_secret: credentials.clientSecret, ...(credentials.scope ? { scope: credentials.scope } : {}) }).toString(),
  });
  if (!res.ok) throw new Error(`The token request failed: ${res.status} ${res.statusText}`);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error("The token response has no access_token.");
  const entry = { token: json.access_token, expiresAt: now() + (json.expires_in ?? 3600) * 1000 };
  if (options.cache) options.cache.current = entry;
  return entry.token;
}
