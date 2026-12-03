// Scoring rows with a model that lives somewhere else: a hosted endpoint (Azure ML online endpoints, Amazon SageMaker, Google Vertex AI, MLflow's serving, TF Serving, or any HTTP service that takes rows and
// returns predictions). The rows go out in batches in the shape the service expects, the answers are read from the response by a path, and each becomes a column of the table. Runs in the browser, so the
// service has to allow cross-origin calls and be reachable over https from an https page; an access key given here is kept with the pipeline (it is not a secret store).

export type RequestFormat = "records" | "instances" | "columns-data" | "csv";

export const REQUEST_FORMATS: { value: RequestFormat; label: string; hint: string }[] = [
  { value: "records", label: "A list of rows as objects", hint: '{"inputs": [{"age": 31, "plan": "pro"}, …]}: MLflow, Hugging Face, many custom services' },
  { value: "instances", label: "A list of rows as lists of values", hint: '{"instances": [[31, "pro"], …]}: Vertex AI, TensorFlow Serving' },
  { value: "columns-data", label: "Column names and a table of values", hint: '{"input_data": {"columns": […], "data": [[…]]}}: Azure ML, Databricks' },
  { value: "csv", label: "CSV text", hint: "text/csv with a header row: SageMaker's built-in algorithms" },
];

export interface EndpointSettings {
  url: string;
  headers?: { name: string; value: string }[];
  format: RequestFormat;
  /** The key the rows sit under in the JSON body ("inputs", "instances", "input_data", "dataframe_split"); empty for a bare list (records). */
  bodyKey?: string;
  /** The columns sent, in order (all of them when empty). */
  columns?: string[];
  batchSize?: number;
  timeoutMs?: number;
  /** Where the predictions are in the JSON the service returns: "predictions", "result.scores", "0.outputs" … Empty: the response itself. */
  responsePath?: string;
  /** The name of the column made from the predictions. */
  outputColumn?: string;
  /** Retries of a batch the service refused with a busy / server error (default 2). */
  retries?: number;
}

export interface ScoredColumn {
  name: string;
  type: "float64" | "string" | "boolean";
  values: (number | string | boolean | null)[];
}

export const DEFAULT_BATCH = 100;

const DEFAULT_KEY: Record<RequestFormat, string> = { records: "inputs", instances: "instances", "columns-data": "input_data", csv: "" };

/** Why an address cannot be used, or null. */
export function endpointProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "That doesn't look like a valid URL.";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Only http:// and https:// addresses are supported.";
  if (url.username || url.password) return "Put no user name or password in the address. It is saved in the pipeline.";
  return null;
}

type Cell = string | number | boolean | null;

const csvCell = (v: Cell): string => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The body of one request: the rows in the shape the service expects. */
export function buildBody(settings: Pick<EndpointSettings, "format" | "bodyKey">, columns: readonly string[], rows: readonly (readonly Cell[])[]): { body: string; contentType: string } {
  const key = settings.bodyKey ?? DEFAULT_KEY[settings.format];
  const wrap = (value: unknown): string => JSON.stringify(key ? { [key]: value } : value);
  if (settings.format === "csv") return { body: [columns.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\n"), contentType: "text/csv" };
  if (settings.format === "instances") return { body: wrap(rows.map((r) => [...r])), contentType: "application/json" };
  if (settings.format === "columns-data") return { body: wrap({ columns: [...columns], data: rows.map((r) => [...r]) }), contentType: "application/json" };
  return { body: wrap(rows.map((r) => Object.fromEntries(columns.map((c, j) => [c, r[j]])))), contentType: "application/json" };
}

/** The value at a path ("a.b.0") of a parsed response. */
export function atPath(value: unknown, path: string): unknown {
  let at = value;
  for (const part of path.split(".").filter(Boolean)) {
    if (at === null || at === undefined) return undefined;
    at = Array.isArray(at) ? at[Number(part)] : (at as Record<string, unknown>)[part];
  }
  return at;
}

/** The predictions of a response, one per row sent: from the JSON at the path, or, for a text response, one value per line. */
export function readPredictions(text: string, contentType: string, path: string | undefined, expected: number): unknown[] {
  let parsed: unknown;
  const looksJson = /json/i.test(contentType) || /^\s*[[{]/.test(text);
  if (looksJson) {
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("The service's answer is not valid JSON.");
    }
  } else {
    parsed = text.split(/\r?\n/).filter((l) => l.trim() !== "").map((l) => (l.includes(",") ? l.split(",").map((v) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v.trim())) : Number.isFinite(Number(l)) ? Number(l) : l.trim()));
  }
  const found = path ? atPath(parsed, path) : parsed;
  if (found === undefined) throw new Error(`The service's answer has nothing at "${path}".`);
  if (!Array.isArray(found)) throw new Error(path ? `What is at "${path}" is not a list of predictions.` : "The service's answer is not a list of predictions: say where they are in it (for example predictions).");
  if (found.length !== expected) throw new Error(`The service returned ${found.length} prediction${found.length === 1 ? "" : "s"} for ${expected} row${expected === 1 ? "" : "s"}.`);
  return found;
}

/** The columns a list of predictions makes: a plain value gives one column; a list of numbers (class probabilities) gives the index of the largest in the column and each number in `name_1…`; an object gives a column per key. */
export function columnsOfPredictions(name: string, predictions: readonly unknown[]): ScoredColumn[] {
  const columns: ScoredColumn[] = [];
  const kind = (v: unknown): "float64" | "string" | "boolean" => (typeof v === "number" ? "float64" : typeof v === "boolean" ? "boolean" : "string");
  const plain = (v: unknown): Cell => (v === null || v === undefined ? null : typeof v === "number" || typeof v === "boolean" || typeof v === "string" ? v : JSON.stringify(v));
  const firstValue = predictions.find((p) => p !== null && p !== undefined);
  if (Array.isArray(firstValue) && firstValue.every((v) => typeof v === "number")) {
    const width = Math.max(...predictions.map((p) => (Array.isArray(p) ? p.length : 0)));
    if (width === 1) return [{ name, type: "float64", values: predictions.map((p) => (Array.isArray(p) ? (p[0] as number) : null)) }];
    columns.push({ name, type: "float64", values: predictions.map((p) => (Array.isArray(p) && p.length ? (p as number[]).indexOf(Math.max(...(p as number[]))) : null)) });
    for (let k = 0; k < width; k++) columns.push({ name: `${name}_${k + 1}`, type: "float64", values: predictions.map((p) => (Array.isArray(p) ? ((p[k] as number | undefined) ?? null) : null)) });
    return columns;
  }
  if (firstValue && typeof firstValue === "object" && !Array.isArray(firstValue)) {
    const keys = [...new Set(predictions.flatMap((p) => (p && typeof p === "object" ? Object.keys(p as object) : [])))];
    for (const k of keys) {
      const values = predictions.map((p) => plain(p && typeof p === "object" ? (p as Record<string, unknown>)[k] : null));
      columns.push({ name: `${name}_${k}`, type: kind(values.find((v) => v !== null)), values });
    }
    return columns;
  }
  const values = predictions.map(plain);
  return [{ name, type: kind(values.find((v) => v !== null)), values }];
}

export interface ScoreOptions {
  /** `fetch`, or a stand-in. */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Called with a note when a batch is retried. */
  onRetry?: (message: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

export interface ScoreResult {
  columns: ScoredColumn[];
  requests: number;
  retries: number;
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Sends the rows to the service in batches and returns the predictions as columns. A batch the service answers with a busy or server error is tried again after a pause (the service's Retry-After when it gives one). */
export async function scoreWithEndpoint(settings: EndpointSettings, columns: readonly string[], rows: readonly (readonly Cell[])[], options: ScoreOptions = {}): Promise<ScoreResult> {
  const problem = endpointProblem(settings.url);
  if (problem) throw new Error(problem);
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? wait;
  const batch = Math.max(1, Math.trunc(settings.batchSize ?? DEFAULT_BATCH));
  const retries = Math.max(0, Math.trunc(settings.retries ?? 2));
  const timeoutMs = settings.timeoutMs ?? 60_000;
  const answers: unknown[] = [];
  let requests = 0;
  let retried = 0;
  for (let start = 0; start < rows.length; start += batch) {
    const slice = rows.slice(start, start + batch);
    const { body, contentType } = buildBody(settings, columns, slice);
    for (let attempt = 0; ; attempt++) {
      if (options.signal?.aborted) throw new Error("Cancelled.");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = (): void => controller.abort();
      options.signal?.addEventListener("abort", onAbort);
      let response: Response;
      try {
        requests++;
        response = await doFetch(settings.url.trim(), {
          method: "POST",
          headers: { "Content-Type": contentType, Accept: "application/json, text/csv, text/plain", ...Object.fromEntries((settings.headers ?? []).filter((h) => h.name.trim()).map((h) => [h.name.trim(), h.value])) },
          body,
          credentials: "omit",
          cache: "no-store",
          signal: controller.signal,
        });
      } catch (err) {
        if (options.signal?.aborted) throw new Error("Cancelled.");
        const host = new URL(settings.url.trim()).host;
        throw new Error(controller.signal.aborted ? `${host} did not answer within ${timeoutMs / 1000} s.` : `Couldn't reach ${host}: ${err instanceof Error ? err.message : String(err)}. This is usually the service not allowing calls from a web page (CORS), or an http address from an https page.`);
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      }
      if (response.status === 429 || response.status >= 500) {
        if (attempt < retries) {
          const after = Number(response.headers.get("retry-after"));
          retried++;
          options.onRetry?.(`The service answered ${response.status}; trying the batch again.`);
          await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : 500 * 2 ** attempt);
          continue;
        }
      }
      const text = await response.text();
      if (!response.ok) throw new Error(`The service answered ${response.status}${response.statusText ? ` ${response.statusText}` : ""}${text ? `: ${text.slice(0, 200)}` : ""}.`);
      answers.push(...readPredictions(text, response.headers.get("content-type") ?? "", settings.responsePath, slice.length));
      break;
    }
    options.onProgress?.(Math.min(rows.length, start + batch), rows.length);
  }
  return { columns: columnsOfPredictions(settings.outputColumn?.trim() || "prediction", answers), requests, retries: retried };
}
