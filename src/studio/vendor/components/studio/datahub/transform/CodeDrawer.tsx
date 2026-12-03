"use client";

import { useRef, useState } from "react";
import { Pencil } from "lucide-react";
import type { CompileStepsResult } from "@/lib/dataHub/transform/compileSql";
import type { CompilePandasResult } from "@/lib/dataHub/transform/codegen/pandas";
import type { EngineHandle, EngineQueryResult } from "@/lib/dataHub/engine/types";
import { explainQuery, planLines } from "@/lib/dataHub/engine/plan";
import { parseSqlToSteps, type ParsedStepSpec, type JoinDatasetResolver } from "@/lib/dataHub/transform/parseSqlToSteps";
import { cn } from "@/lib/utils";
import { Callout, HubButton } from "../ui/hub";
import { Splitter } from "./Splitter";

// Artboard 11a's code drawer — "two-way: edit code ⇄ steps update". The SQL tab is editable:
//  - Run executes it against the same DuckDB engine Apply uses (a scratchpad; never changes steps).
//  - "→ steps" / "replace pipeline" parse a clean, simple SELECT (parseSqlToSteps.ts — projection,
//    WHERE, ORDER BY, CAST, SUM-of-arithmetic aggregates, a single-condition JOIN) back into visual
//    steps. Anything outside that grammar is rejected and the steps are left untouched. It parses
//    what a user types, not the verbose SQL compileSql.ts generates, so replacing a pipeline whose
//    generated SQL uses constructs outside the grammar fails at the parse instead of losing steps.
//  - Python (pandas) is display-only — arbitrary pandas has no tractable parse-back.

type Tab = "python" | "sql";

const PREVIEW_ROW_CAP = 20;

export function CodeDrawer({
  folding,
  sql,
  pandas,
  engine,
  stepCount,
  onAddSteps,
  onReplaceSteps,
  resolveDatasetIdByName,
  bodyHeight,
  onBodyHeightChange,
  maxBodyHeight,
}: {
  /** The height the person dragged the code to; automatic (as tall as the code, up to a limit) without one. */
  bodyHeight?: number;
  onBodyHeightChange?: (height: number | undefined) => void;
  /** The tallest the code may be dragged to, in pixels. */
  maxBodyHeight?: () => number;
  folding: CompileStepsResult;
  sql: string | null;
  pandas: CompilePandasResult;
  engine: EngineHandle;
  stepCount: number;
  onAddSteps: (specs: ParsedStepSpec[]) => void;
  onReplaceSteps: (specs: ParsedStepSpec[]) => void;
  resolveDatasetIdByName?: JoinDatasetResolver;
}) {
  const [tab, setTab] = useState<Tab>("python");
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  /** null → follow the generated SQL; a string → the user's hand edit. */
  const [draft, setDraft] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<EngineQueryResult | { error: string } | null>(null);
  const [resultSql, setResultSql] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [replacePending, setReplacePending] = useState<ParsedStepSpec[] | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const sized = bodyHeight !== undefined;

  const active = tab === "sql" ? folding.foldedCount : pandas.foldedCount;
  const blockedAt = tab === "sql" ? folding.blockedAtStepId : pandas.blockedAtStepId;
  const shownSql = draft ?? sql ?? "";
  const dirty = draft !== null && draft !== sql;
  const shownResult = result !== null && resultSql === shownSql ? result : null;

  const closeEditor = () => {
    setDraft(null);
    setConvertError(null);
    setReplacePending(null);
    setEditing(false);
  };

  const runSql = async () => {
    if (!shownSql.trim()) return;
    setRunning(true);
    setConvertError(null);
    const ranSql = shownSql;
    try {
      setResult(await engine.query(ranSql));
    } catch (err) {
      setResult({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      setResultSql(ranSql);
      setRunning(false);
    }
  };

  const showPlan = async () => {
    if (!shownSql.trim()) return;
    setRunning(true);
    setConvertError(null);
    const ranSql = shownSql;
    try {
      // the query is run once to measure each operator
      const plan = await explainQuery(engine, ranSql, { analyze: true });
      setResult({ columns: [{ name: "plan", type: "Utf8" }], rowCount: planLines(plan).length, rows: planLines(plan).map((line) => [line]) });
    } catch (err) {
      setResult({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      setResultSql(ranSql);
      setRunning(false);
    }
  };

  const parse = () => {
    const parsed = parseSqlToSteps(shownSql, resolveDatasetIdByName);
    if ("error" in parsed) {
      setConvertError(parsed.error);
      return null;
    }
    return parsed.steps;
  };

  const status = blockedAt
    ? `${tab === "sql" ? "folded" : "generated"} through step ${active} · the rest runs locally`
    : active > 0
      ? `${active} step${active === 1 ? "" : "s"} ${tab === "sql" ? "fold to SQL" : "generated"}`
      : "no steps yet";

  return (
    <div className="shrink-0 border-t border-border">
      {open && onBodyHeightChange && (
        <Splitter orientation="horizontal" label="Resize the code panel" invert getSize={() => bodyRef.current?.offsetHeight ?? 150} onSize={onBodyHeightChange} min={48} max={maxBodyHeight ?? (() => 600)} onReset={() => onBodyHeightChange(undefined)} />
      )}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 border-b border-border/55 px-3.5 py-1.5">
        <button type="button" onClick={() => setOpen((v) => !v)} className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80 hover:text-foreground">
          {open ? "▾" : "▸"} code
        </button>
        {(["python", "sql"] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTab(t)} className={cn("text-xs", tab === t ? "font-semibold text-primary" : "text-muted-foreground hover:text-foreground")}>
            {t === "python" ? "Python" : "SQL"}
          </button>
        ))}
        {tab === "sql" && sql !== null && open && (
          <button type="button" onClick={() => (editing ? closeEditor() : setEditing(true))} className={cn("flex items-center gap-1 text-[11px]", editing ? "font-semibold text-primary" : "text-muted-foreground hover:text-foreground")}>
            <Pencil className="h-3 w-3" /> {editing ? "close editor" : "edit & run"}
          </button>
        )}
        <span className="flex-1" />
        <span className="hidden text-[11px] text-muted-foreground/80 md:inline">two-way: edit SQL ⇄ steps update</span>
        <span className="min-w-0 break-words font-mono text-[10.5px] text-muted-foreground/70">{status}</span>
      </div>

      {open && (
        <div ref={bodyRef} style={sized ? { height: bodyHeight } : undefined} className={sized ? "overflow-auto" : undefined}>
        {tab === "sql" && editing && sql !== null ? (
          <div className="flex min-h-full flex-col gap-2 bg-background px-3.5 py-2.5">
            <textarea
              value={shownSql}
              onChange={(e) => {
                setDraft(e.target.value);
                setConvertError(null);
                setReplacePending(null);
              }}
              spellCheck={false}
              className="h-28 w-full resize-y rounded-lg border border-border bg-card/55 px-3 py-2 font-mono text-[11.5px] text-foreground/90 outline-none focus:border-primary/50"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <HubButton variant="solid" size="sm" busy={running} disabled={running} onClick={() => void runSql()}>
                ▶ Run
              </HubButton>
              <HubButton variant="outline" size="sm" disabled={running} title="Run the query once and show the plan the engine used: each operator with its rows and the time it took" onClick={() => void showPlan()}>
                Plan
              </HubButton>
              <HubButton
                variant="outline"
                size="sm"
                title="Parse a plain SELECT into steps and append them"
                onClick={() => {
                  const steps = parse();
                  if (steps) {
                    onAddSteps(steps);
                    closeEditor();
                  }
                }}
              >
                → steps
              </HubButton>
              {stepCount > 0 && (
                <HubButton
                  variant={replacePending ? "danger" : "outline"}
                  size="sm"
                  onClick={() => {
                    if (replacePending) {
                      onReplaceSteps(replacePending);
                      closeEditor();
                      return;
                    }
                    const steps = parse();
                    if (steps) setReplacePending(steps);
                  }}
                >
                  {replacePending ? `confirm, replace ${stepCount} step${stepCount === 1 ? "" : "s"} with ${replacePending.length}` : "replace pipeline"}
                </HubButton>
              )}
              {dirty && (
                <HubButton variant="text" size="sm" className="text-muted-foreground" onClick={() => setDraft(null)}>
                  reset to generated
                </HubButton>
              )}
              <span className="flex-1" />
              <span className="text-[10.5px] text-muted-foreground">Run previews · → steps appends · replace swaps the pipeline</span>
            </div>
            {convertError && <Callout tone="warn">{convertError}</Callout>}
            {shownResult && "error" in shownResult ? (
              <Callout tone="danger">
                <span className="font-mono text-[11px]">{shownResult.error}</span>
              </Callout>
            ) : shownResult ? (
              <SqlResultTable result={shownResult} />
            ) : null}
          </div>
        ) : (
          <pre className={cn("overflow-auto whitespace-pre-wrap break-all bg-background px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed text-foreground/85", sized ? "min-h-full" : "max-h-36")}>
            {tab === "sql" ? (sql ?? "-- not representable as SQL yet; these steps run in JS") : (pandas.code ?? "# no steps yet, pandas code appears as you add them")}
          </pre>
        )}
        </div>
      )}
    </div>
  );
}

function SqlResultTable({ result }: { result: EngineQueryResult }) {
  const rows = result.rows.slice(0, PREVIEW_ROW_CAP);
  return (
    <div className="flex flex-col gap-1">
      <div className="max-h-40 overflow-auto rounded-lg border border-border">
        <table className="w-full border-collapse font-mono text-[10.5px]">
          <thead className="sticky top-0 bg-card">
            <tr>
              {result.columns.map((c) => (
                <th key={c.name} className="border-b border-border px-2 py-1 text-left font-semibold">
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} className="border-b border-border/50 last:border-b-0">
                {row.map((cell, ci) => (
                  <td key={ci} className="px-2 py-1">
                    {cell === null || cell === undefined ? <span className="text-muted-foreground/50">null</span> : String(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="font-mono text-[10px] text-muted-foreground">
        {result.rowCount.toLocaleString()} row{result.rowCount === 1 ? "" : "s"} · {result.columns.length} column{result.columns.length === 1 ? "" : "s"}
        {result.rowCount > PREVIEW_ROW_CAP ? ` · first ${PREVIEW_ROW_CAP} shown` : ""}
      </span>
    </div>
  );
}
