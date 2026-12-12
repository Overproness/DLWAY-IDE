// DAX worked out in the data engine, with the JavaScript evaluator as the fallback (docs/native-port/19 Part B step 2, connected to the app).
//
// `DaxOnEngine` holds a semantic model and a SQL engine. Each formula and each SUMMARIZECOLUMNS query it is asked is lowered to SQL (lib/model/dax/sql.ts) and run there; when the
// lowering refuses (a function it does not translate, a role or a user set, a query with ORDER BY) the evaluator (interp.ts) gives the answer instead, and the answer says which one did.
// The model's tables are written into the engine once, on the first question, and stay there until `dispose()`.
//
// The rows come back in the order the evaluator lists them: the combinations of the columns of each table, the tables in the order they are first named, each sorted by DAX's own
// comparison (BLANK first, then numbers, then text without regard to capitals, then booleans).

import type { Cell } from "../types";
import type { Session, SemanticModel, QueryResult } from "../semantic";
import { compareCells } from "./value";
import { DaxSqlRefusal, loadModelIntoEngine, lowerScalar, lowerSummarizeColumns, runLowered, type LoadOptions, type LoweredQuery, type ModelInEngine, type SqlRunner } from "./sql";

export interface Worked<T> {
  value: T;
  /** Which one worked it out: the engine (SQL) or the JavaScript evaluator. */
  via: "sql" | "interpreter";
  /** Why the engine did not, when the evaluator did. */
  refused?: string;
}

/** The rows of a lowered query in the order the evaluator lists them. */
export function inEvaluatorOrder(lowered: LoweredQuery, rows: Cell[][]): Cell[][] {
  const groups = lowered.columns.map((c, i) => ({ c, i })).filter((x) => x.c.kind === "group");
  // The tables in the order they are first named; the columns of each one together, in the order named.
  const tables: string[] = [];
  for (const g of groups) if (!tables.includes(g.c.table ?? "")) tables.push(g.c.table ?? "");
  const order = tables.flatMap((t) => groups.filter((g) => (g.c.table ?? "") === t).map((g) => g.i));
  return rows
    .map((row, at) => ({ row, at }))
    .sort((a, b) => {
      for (const i of order) {
        const d = compareCells(a.row[i], b.row[i]);
        if (d) return d;
      }
      return a.at - b.at;
    })
    .map((x) => x.row);
}

export class DaxOnEngine {
  private loaded: Promise<ModelInEngine> | null = null;
  private readonly prefix: string;

  constructor(
    readonly model: SemanticModel,
    private readonly engine: SqlRunner,
    prefix?: string,
    private readonly loadOptions: LoadOptions = {},
  ) {
    this.prefix = prefix ?? `dax_${Math.random().toString(36).slice(2, 8)}`;
  }

  private load(): Promise<ModelInEngine> {
    this.loaded ??= loadModelIntoEngine(this.model.model, this.engine, this.prefix, this.loadOptions).catch((err) => {
      this.loaded = null;
      throw err;
    });
    return this.loaded;
  }

  /** A role or a user changes what rows a question sees (row filters, USERPRINCIPALNAME): the lowering does not know them. */
  private static restricted(session: Session): string | null {
    return (session.roles?.length ?? 0) > 0 || session.user !== undefined ? "a role or a user is set (row filters are worked out by the evaluator)" : null;
  }

  /** A formula's value (`SemanticModel.scalar`): from the engine when it lowers. */
  async scalar(formula: string, session: Session = {}): Promise<Worked<Cell>> {
    const why = DaxOnEngine.restricted(session);
    if (why) return { value: this.model.scalar(formula, session), via: "interpreter", refused: why };
    try {
      const lowered = lowerScalar(this.model.model, await this.load(), formula);
      const rows = await runLowered(this.engine, lowered);
      return { value: rows[0]?.[0] ?? null, via: "sql" };
    } catch (err) {
      if (!(err instanceof DaxSqlRefusal)) throw err;
      return { value: this.model.scalar(formula, session), via: "interpreter", refused: err.message };
    }
  }

  /** The rows of `EVALUATE SUMMARIZECOLUMNS(…)` (`SemanticModel.query(...)[0]`), from the engine when it lowers. */
  async summarize(query: string, session: Session = {}): Promise<Worked<Pick<QueryResult, "rows">>> {
    const why = DaxOnEngine.restricted(session);
    if (why) return { value: { rows: this.model.query(query, session)[0].rows }, via: "interpreter", refused: why };
    try {
      const lowered = lowerSummarizeColumns(this.model.model, await this.load(), query);
      const rows = inEvaluatorOrder(lowered, await runLowered(this.engine, lowered));
      return { value: { rows }, via: "sql" };
    } catch (err) {
      if (!(err instanceof DaxSqlRefusal)) throw err;
      return { value: { rows: this.model.query(query, session)[0].rows }, via: "interpreter", refused: err.message };
    }
  }

  /** Drops the model's tables from the engine. */
  async dispose(): Promise<void> {
    if (!this.loaded) return;
    const loaded = await this.loaded.catch(() => null);
    this.loaded = null;
    if (!loaded) return;
    for (const name of loaded.names.values()) await this.engine.query(`DROP TABLE IF EXISTS ${name}`).catch(() => undefined);
  }
}
