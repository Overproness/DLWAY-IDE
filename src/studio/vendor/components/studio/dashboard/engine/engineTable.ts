// The dashboard's tables in the data engine (DuckDB): a dataset too big to hold in the page is read into the engine once, as a table of its own
// with each column in a form the dashboard's SQL reads as the JavaScript reads the cells (sqlParts.ts viewCastOf: a date as its ISO text, a
// fixed-point decimal as a double), numbered in the file's order (rowid). Every widget's numbers are then asked of it (engineChart.ts), and only
// what a chart draws comes back to the page.
//
// The answers are kept by their SQL, so a chart drawn again asks nothing new; `changed` is called (once per tick) when a table or an answer arrives,
// and the dashboard draws again. Where the engine runs queries side by side (the desktop's, engineLanes), they are spread over that many connections,
// and the table is then one of the database's that each connection reads, dropped by name when the dashboard closes.
import { createEngine, engineLanes, inlineEngineMinRows } from "@/lib/dataHub/engine";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { quoteIdent } from "@/lib/dataHub/engine/sql";
import { registerDatasetVersionTable } from "@/lib/pipelines/assets/registerDatasetVersionTable";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { DataHubCell, DataSource, SharedDataset } from "@/lib/dataHub/types";
import { EngineQueryFailed, type DashboardEngineView, type EngineTable } from "./engineChart";
import { viewCastOf, type CellKind } from "./sqlParts";

/** The rows of the table read into the page as a sample (the field list, a slicer's first values, the page's own previews). */
export const ENGINE_SAMPLE_ROWS = 5000;

/** How many cells of answers are kept (the oldest go first). */
const ANSWER_CELLS = 2_000_000;

/** A table whose rows the page holds too cannot be worked out by the engine: a column of it is read by the page in a form other than the engine's view of it. */
export class NotInPageForm extends Error {}

/** Reads a table the engine can query (`readerSql`, a FROM-clause reference) into a table of the engine's own named `name`, with the dashboard's forms of its columns.
 *  `shared`: a table of the database, which other connections read too, rather than of this connection only.
 *  `pageForms`: the page holds the same rows, so the engine's view must read every cell as the page does: a date or a timestamp (the page has it as a number of milliseconds since 1970,
 *  so the view does too, flagged in `dates` for the filters on days), a list or any other column the view reads as text from a type that is not text is not read so, and the table is not made
 *  (NotInPageForm). A date the page would not read as a day (before 2 January 1970 or past the year 5138, which dayNumber() takes for something else) is not either. */
export async function buildEngineTable(engine: EngineHandle, readerSql: string, name: string, shared = false, pageForms = false): Promise<{ table: EngineTable; headers: string[] }> {
  const described = await engine.query(`DESCRIBE SELECT * FROM ${readerSql}`);
  const names = described.columns.map((c) => c.name);
  const nameAt = names.indexOf("column_name");
  const typeAt = names.indexOf("column_type");
  const columns = described.rows.map((r) => ({ name: String(r[nameAt]), type: String(r[typeAt]) }));
  const isDate = (type: string): boolean => viewCastOf(type).kind === "dateText";
  if (pageForms) {
    const apart = columns.find((c) => viewCastOf(c.type).cast === "text" && c.type.trim().toUpperCase() !== "VARCHAR" && !isDate(c.type));
    if (apart) throw new NotInPageForm(`the column "${apart.name}" (${apart.type}) is read by the page in another form than the engine's`);
  }
  const kinds: Record<string, CellKind> = {};
  const types: Record<string, string> = {};
  const dates: Record<string, true> = {};
  const selects = columns.map((c) => {
    const q = quoteIdent(c.name);
    if (pageForms && isDate(c.type)) {
      // as the engine's own rows reach the page (Arrow's reader): a DATE as days times 86,400,000, a TIMESTAMP as its microseconds divided by 1,000 (a fraction of a millisecond stays, so
      // it is a DOUBLE); a date that is not finite is empty. A timestamp in nanoseconds is left to the page: how the reader rounds it is not something this view has been held to.
      const whole = c.type.trim().toUpperCase() === "DATE";
      if (c.type.trim().toUpperCase() === "TIMESTAMP_NS") throw new NotInPageForm(`the column "${c.name}" (${c.type}) is read by the page in another form than the engine's`);
      kinds[c.name] = whole ? "integer" : "number";
      types[c.name] = whole ? "BIGINT" : "DOUBLE";
      dates[c.name] = true;
      return whole ? `(CASE WHEN isfinite(${q}) THEN CAST(epoch_ms(${q}) AS BIGINT) END) AS ${q}` : `(CASE WHEN isfinite(${q}) THEN CAST(epoch_us(${q}) AS DOUBLE) / 1000.0 END) AS ${q}`;
    }
    const { cast, kind } = viewCastOf(c.type);
    kinds[c.name] = kind;
    types[c.name] = cast === "keep" ? c.type : cast === "double" ? "DOUBLE" : "VARCHAR";
    return cast === "keep" ? q : cast === "double" ? `CAST(${q} AS DOUBLE) AS ${q}` : `CAST(${q} AS VARCHAR) AS ${q}`;
  });
  // A table keeps the rows in the order they were read (DuckDB preserves insertion order), and rowid numbers them in it.
  await engine.query(`CREATE OR REPLACE ${shared ? "" : "TEMP "}TABLE ${quoteIdent(name)} AS SELECT ${selects.length > 0 ? selects.join(", ") : "*"} FROM ${readerSql}`);
  const held = Object.keys(dates);
  if (held.length > 0) {
    // dayNumber() reads a number of 9 to 14 digits as a moment and any other number as something else (text it parses its own way): the table is not the engine's if one is out of that range.
    const outside = await engine.query(`SELECT ${held.map((d) => `count(*) FILTER (WHERE ${quoteIdent(d)} IS NOT NULL AND NOT (abs(${quoteIdent(d)}) >= 100000000 AND abs(${quoteIdent(d)}) < 100000000000000))`).join(" + ")} FROM ${quoteIdent(name)}`);
    if (Number(outside.rows[0]?.[0] ?? 0) > 0) {
      await engine.query(`DROP TABLE IF EXISTS ${quoteIdent(name)}`).catch(() => {});
      throw new NotInPageForm(`a date column holds a moment before 2 January 1970 or past the year 5138, which the page reads as another kind of number`);
    }
  }
  return { table: { from: quoteIdent(name), order: "rowid", kinds, types, ...(held.length > 0 ? { dates } : {}) }, headers: columns.map((c) => c.name) };
}

type TableState =
  | { status: "loading"; ready: Promise<void> }
  | { status: "ready"; table: EngineTable; sample: SharedDataset; name: string }
  | { status: "error"; error: string }
  /** Not a dataset of the library (an older kind of source): the dashboard reads it as it did before. */
  | { status: "absent" };

type Answer = { rows: unknown[][] } | { error: string };

export class DashboardEngine implements DashboardEngineView {
  /** A connection per lane: the first reads the tables in, and each query goes to the lane with the fewest running. */
  private engines: (Promise<EngineHandle> | undefined)[] = [];
  private readonly inFlight: number[] = [];
  /** The tables made, with the generation they were made in, so closing drops each (a shared one outlives its connection). */
  private readonly made = new Map<string, number>();
  private readonly tables = new Map<string, TableState>();
  /** The table key each dataset id has now (a dataset with a new version gets a new table). */
  private readonly current = new Map<string, string>();
  private readonly answers = new Map<string, Answer>();
  private answerCells = 0;
  private readonly running = new Set<string>();
  private notifyQueued = false;
  /** Counts the times the engine was closed, so what was asked of an engine that has gone is not kept. */
  private generation = 0;

  constructor(
    private readonly projectId: () => string | null | undefined,
    private readonly changed: () => void,
    private readonly open: () => Promise<EngineHandle> = createEngine,
    private readonly lanes: number = Math.max(1, engineLanes()),
    /** From how many rows a dataset the page holds in full (an inline one) is the engine's to work out; null: never (the website). */
    private readonly inlineMinRows: number | null = inlineEngineMinRows(),
  ) {}

  /** Whether the engine is to read this dataset although the page holds its rows: an inline one of a Data Hub version that is large enough for the engine to be quicker.
   *  (One that only previews a larger table, or is a live database query, is not the engine's: the version it would read is not the rows the page has.) */
  takesInline(source: DataSource): boolean {
    return (
      this.inlineMinRows !== null &&
      source.access === "inline" &&
      !!source.versionId &&
      !source.queryBacked &&
      !source.databaseToken &&
      source.sourceKind !== "databaseQuery" &&
      !source.inlineSpillKey &&
      source.rows.length >= this.inlineMinRows
    );
  }

  private handle(lane = 0): Promise<EngineHandle> {
    return (this.engines[lane] ??= this.open());
  }

  private quietestLane(): number {
    let best = 0;
    for (let lane = 1; lane < this.lanes; lane++) if ((this.inFlight[lane] ?? 0) < (this.inFlight[best] ?? 0)) best = lane;
    return best;
  }

  private notify(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      this.changed();
    });
  }

  private static keyOf(source: DataSource): string {
    return `${source.id}@${source.versionId ?? ""}@${source.blobKey ?? ""}`;
  }

  /** Whether the engine has been asked to read this version of a dataset (and is reading it, holds it, or found it cannot). */
  knows(source: DataSource): boolean {
    return this.tables.has(DashboardEngine.keyOf(source));
  }

  /** Whether the dataset's charts are the engine's to work out: it holds the table, is reading it, or failed to (which the charts then say). */
  holds(datasetId: string): boolean {
    const state = this.stateOf(datasetId);
    return !!state && state.status !== "absent";
  }

  /** Reads a dataset into the engine (once per version); resolves when its table is there, or when it is known that it cannot be. */
  load(source: DataSource): Promise<void> {
    const key = DashboardEngine.keyOf(source);
    const state = this.tables.get(key);
    if (state) return state.status === "loading" ? state.ready : Promise.resolve();
    const previous = this.current.get(source.id);
    this.current.set(source.id, key);
    const generation = this.generation;
    const version = source.versionId ? useDatasetStore.getState().versions[source.versionId] : undefined;
    const projectId = this.projectId();
    if (!version || !projectId) {
      this.tables.set(key, { status: "absent" });
      return Promise.resolve();
    }
    const ready = (async () => {
      let next: TableState;
      const name = `dashboard_${Math.random().toString(36).slice(2, 10)}`;
      try {
        const engine = await this.handle();
        const reader = await registerDatasetVersionTable(projectId, version, engine, `${name}_file`);
        this.made.set(name, generation);
        const { table, headers } = await buildEngineTable(engine, reader, name, this.lanes > 1, source.access === "inline");
        const sampled = await engine.query(`SELECT * FROM ${table.from} ORDER BY ${table.order} LIMIT ${ENGINE_SAMPLE_ROWS}`);
        const rows = sampled.rows as DataHubCell[][];
        const records = rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])) as Record<string, DataHubCell>);
        next = { status: "ready", table, sample: { name: source.name, headers, rows, records }, name };
      } catch (error) {
        // a dataset the page holds, whose cells the engine would read differently, stays the page's own
        next = error instanceof NotInPageForm ? { status: "absent" } : { status: "error", error: error instanceof Error ? error.message : String(error) };
        if (error instanceof NotInPageForm) this.made.delete(name);
        if (error instanceof NotInPageForm) await this.handle().then((engine) => engine.dropFile(`${name}_file`)).catch(() => {});
      }
      if (generation !== this.generation) return;
      this.tables.set(key, next);
      if (previous && previous !== key) await this.drop(previous);
      this.notify();
    })();
    this.tables.set(key, { status: "loading", ready });
    return ready;
  }

  private async drop(key: string): Promise<void> {
    const state = this.tables.get(key);
    this.tables.delete(key);
    if (state?.status !== "ready") return;
    this.made.delete(state.name);
    try {
      const engine = await this.handle();
      await engine.query(`DROP TABLE IF EXISTS ${state.table.from}`);
      await engine.dropFile(`${state.name}_file`).catch(() => {});
    } catch {
      // the table goes with the engine when the dashboard closes
    }
  }

  private stateOf(datasetId: string): TableState | undefined {
    const key = this.current.get(datasetId);
    return key ? this.tables.get(key) : undefined;
  }

  tableFor(datasetId: string): EngineTable | null | undefined | { refused: string } {
    const state = this.stateOf(datasetId);
    if (!state || state.status === "absent") return null;
    if (state.status === "loading") return undefined;
    if (state.status === "error") return { refused: `the data engine could not read the dataset (${state.error})` };
    return state.table;
  }

  /** The first rows of a dataset read into the engine, in the form the engine's SQL reads them. */
  sampleFor(datasetId: string): SharedDataset | undefined {
    const state = this.stateOf(datasetId);
    return state?.status === "ready" ? state.sample : undefined;
  }

  rows = (sql: string): unknown[][] | undefined => {
    const answer = this.answers.get(sql);
    if (answer) {
      // most recently used last, so the oldest goes first
      this.answers.delete(sql);
      this.answers.set(sql, answer);
      if ("error" in answer) throw new EngineQueryFailed(answer.error);
      return answer.rows;
    }
    if (!this.running.has(sql)) {
      this.running.add(sql);
      void this.ask(sql);
    }
    return undefined;
  };

  /** Resolves when every table being read and every query asked has its answer (tests, and the measurements). */
  async settle(): Promise<void> {
    for (let i = 0; i < 10_000 && (this.running.size > 0 || [...this.tables.values()].some((s) => s.status === "loading")); i++) {
      await Promise.all([...this.tables.values()].map((s) => (s.status === "loading" ? s.ready : null)));
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  private async ask(sql: string): Promise<void> {
    const generation = this.generation;
    const lane = this.quietestLane();
    this.inFlight[lane] = (this.inFlight[lane] ?? 0) + 1;
    let answer: Answer;
    try {
      const engine = await this.handle(lane);
      const result = await engine.query(sql);
      answer = { rows: result.rows };
    } catch (error) {
      answer = { error: error instanceof Error ? error.message : String(error) };
    }
    if (generation !== this.generation) return;
    this.inFlight[lane]--;
    this.running.delete(sql);
    this.keep(sql, answer);
    this.notify();
  }

  private static cells(answer: Answer): number {
    return "rows" in answer ? Math.max(1, answer.rows.length * (answer.rows[0]?.length ?? 1)) : 1;
  }

  private keep(sql: string, answer: Answer): void {
    this.answers.set(sql, answer);
    this.answerCells += DashboardEngine.cells(answer);
    for (const [oldest, old] of this.answers) {
      if (this.answerCells <= ANSWER_CELLS || oldest === sql) break;
      this.answers.delete(oldest);
      this.answerCells -= DashboardEngine.cells(old);
    }
  }

  /** Lets the engine and every table in it go (the dashboard closed). Asked again, it starts over. */
  async close(): Promise<void> {
    const closing = this.generation++;
    const loading = [...this.tables.values()].flatMap((state) => (state.status === "loading" ? [state.ready] : []));
    this.tables.clear();
    this.current.clear();
    this.answers.clear();
    this.answerCells = 0;
    this.running.clear();
    const engines = this.engines;
    this.engines = [];
    this.inFlight.length = 0;
    // The tables being read in are dropped too, once they are there.
    await Promise.allSettled(loading);
    const first = await engines[0]?.catch(() => null);
    for (const [name, generation] of [...this.made]) {
      if (generation > closing) continue;
      this.made.delete(name);
      await first?.query(`DROP TABLE IF EXISTS ${quoteIdent(name)}`).catch(() => {});
      await first?.dropFile(`${name}_file`).catch(() => {});
    }
    for (const engine of engines) await (await engine?.catch(() => null))?.close();
  }
}
