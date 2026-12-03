"use client";
import { useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Callout, Dot, HubButton, hubInputClass, hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { loadRunSummaries, type RunSummary } from "@/lib/pipelines/runs/compare";
import { getRun } from "@/lib/pipelines/runs/store";
import { MAX_BACKFILL_WINDOWS, planNumberWindows, planWindows, type WindowUnit } from "@/lib/pipelines/runtime/backfill";
import { MAX_SWEEP_RUNS, checkAxes, countCombinations, parseSweepValues, planRuns, type SweepAxis, type SweepOutcome, type SweepRunResult } from "@/lib/pipelines/runtime/sweep";
import type { PipelineParameter } from "@/lib/pipelines/types";
import { ComparisonTable } from "./ComparisonTable";

interface SweepDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  parameters: PipelineParameter[];
  /** True when a step reads only what is new since the last successful run: a sweep's later runs would find nothing new. */
  hasIncrementalStep?: boolean;
  /** Publishes the pipeline as it is and runs it once per combination of values (or, paired, once per position); resolves when the sweep ends. */
  start: (axes: SweepAxis[], hooks: { onProgress: (results: SweepRunResult[], active: number | null) => void; signal: AbortSignal }, paired?: boolean) => Promise<SweepOutcome>;
}

interface AxisRow {
  name: string;
  text: string;
}

const STATUS_TONE: Record<string, "success" | "warn" | "danger" | "neutral"> = { succeeded: "success", succeeded_with_warnings: "warn", gated: "warn", failed: "danger", cancelled: "neutral" };

function placeholderFor(p: PipelineParameter): string {
  if (p.type === "number") return "0.1, 0.01, 0.001";
  if (p.type === "boolean") return "true, false";
  if (p.type === "enum") return (p.options ?? []).join(", ");
  return "first, second";
}

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Whole months back from the first of this month: what a backfill covers until you change it. */
function defaultPeriod(): { start: string; end: string } {
  const now = new Date();
  return { start: isoDate(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1)), end: isoDate(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) };
}

const describeValues = (values: Record<string, unknown>) =>
  Object.entries(values)
    .map(([name, value]) => `${name} = ${String(value)}`)
    .join(", ");

function SweepForm({ projectId, parameters, start, onClose }: Pick<SweepDialogProps, "projectId" | "parameters" | "start"> & { onClose: () => void }) {
  const [rows, setRows] = useState<AxisRow[]>([{ name: parameters[0]?.name ?? "", text: "" }]);
  // Either try values of parameters, or backfill: one run per window — of dates or of a number — the window's two ends going into two parameters.
  const [mode, setMode] = useState<"values" | "windows">("values");
  const textParameters = parameters.filter((p) => p.type === "string");
  const numberParameters = parameters.filter((p) => p.type === "number");
  const guessFrom = (list: PipelineParameter[]) => (list.find((p) => /from|start|since|begin|low/i.test(p.name)) ?? list[0])?.name ?? "";
  const guessTo = (list: PipelineParameter[]) => (list.find((p) => /to|end|until|before|high|stop/i.test(p.name) && p.name !== guessFrom(list)) ?? list.find((p) => p.name !== guessFrom(list)))?.name ?? "";
  const [period, setPeriod] = useState(() => ({
    ...defaultPeriod(),
    kind: "dates" as "dates" | "numbers",
    every: "1",
    unit: "month" as WindowUnit,
    startN: "0",
    endN: "1000",
    everyN: "250",
    fromName: guessFrom(textParameters),
    toName: guessTo(textParameters),
  }));
  const candidates = period.kind === "dates" ? textParameters : numberParameters;
  const [phase, setPhase] = useState<"setup" | "running" | "done">("setup");
  const [results, setResults] = useState<SweepRunResult[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<RunSummary[]>([]);
  const controller = useRef<AbortController | null>(null);

  // What each row parses to: the parameter, and either its values or what is wrong with them.
  const parsed = useMemo(
    () =>
      rows.map((row) => {
        const parameter = parameters.find((p) => p.name === row.name);
        if (!parameter) return { parameter: undefined, result: null };
        return { parameter, result: row.text.trim() === "" ? null : parseSweepValues(parameter, row.text) };
      }),
    [rows, parameters],
  );
  // The windows of what is asked for, as pairs of ends — dates as YYYY-MM-DD text, or numbers.
  const windowPlan = useMemo(() => {
    if (period.kind === "numbers") return planNumberWindows({ start: period.startN.trim() === "" ? NaN : Number(period.startN), end: period.endN.trim() === "" ? NaN : Number(period.endN), every: period.everyN.trim() === "" ? NaN : Number(period.everyN) });
    return planWindows({ start: period.start, end: period.end, every: Number(period.every), unit: period.unit });
  }, [period.kind, period.start, period.end, period.every, period.unit, period.startN, period.endN, period.everyN]);
  const fromParameter = candidates.find((p) => p.name === period.fromName);
  const toParameter = candidates.find((p) => p.name === period.toName);
  const windowAxes: SweepAxis[] | null =
    windowPlan.ok && fromParameter && toParameter
      ? [
          { parameter: fromParameter, values: (windowPlan.windows as { from: string | number }[]).map((w) => w.from) },
          { parameter: toParameter, values: (windowPlan.windows as { to: string | number }[]).map((w) => w.to) },
        ]
      : null;
  const paired = mode === "windows";
  const valueAxes: SweepAxis[] | null = parsed.every((p) => p.parameter && p.result?.ok)
    ? parsed.map((p) => ({ parameter: p.parameter!, values: (p.result as { ok: true; values: SweepAxis["values"] }).values }))
    : null;
  const axes = paired ? windowAxes : valueAxes;
  const total = axes ? (paired ? axes[0].values.length : countCombinations(axes)) : 0;
  const problem = axes ? checkAxes(axes, paired) : null;
  const planned = axes && !problem ? planRuns(axes, paired) : [];
  const unused = parameters.filter((p) => !rows.some((r) => r.name === p.name));

  const setRow = (i: number, patch: Partial<AxisRow>) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const run = async () => {
    if (!axes || problem) return;
    const abort = new AbortController();
    controller.current = abort;
    setPhase("running");
    setResults([]);
    setStopped(false);
    setError(null);
    try {
      const outcome = await start(
        axes,
        {
          onProgress: (so_far, index) => {
            setResults([...so_far]);
            setActive(index);
          },
          signal: abort.signal,
        },
        paired,
      );
      setResults(outcome.results);
      setStopped(outcome.stopped);
      const finished = (await Promise.all(outcome.results.filter((r) => r.runId).map((r) => getRun(r.runId!)))).filter((r): r is NonNullable<typeof r> => !!r);
      setSummaries(await loadRunSummaries(projectId, finished));
      setPhase("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("setup");
    } finally {
      setActive(null);
      controller.current = null;
    }
  };

  if (phase === "setup") {
    const modeButton = (value: "values" | "windows", label: string) => (
      <button
        type="button"
        aria-pressed={mode === value}
        onClick={() => setMode(value)}
        className={`rounded-md border px-2.5 py-1 text-xs ${mode === value ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-muted"}`}
      >
        {label}
      </button>
    );
    const setPeriodField = (patch: Partial<typeof period>) => setPeriod((prev) => ({ ...prev, ...patch }));
    const chooseKind = (kind: "dates" | "numbers") => {
      const list = kind === "dates" ? textParameters : numberParameters;
      setPeriodField({ kind, fromName: guessFrom(list), toName: guessTo(list) });
    };
    const kindButton = (kind: "dates" | "numbers", label: string) => (
      <button
        type="button"
        aria-pressed={period.kind === kind}
        onClick={() => chooseKind(kind)}
        className={`rounded-md border px-2 py-0.5 text-[11px] ${period.kind === kind ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-muted"}`}
      >
        {label}
      </button>
    );
    return (
      <>
        <div className="flex gap-1.5" role="group" aria-label="What to run">
          {modeButton("values", "Try values")}
          {modeButton("windows", "Backfill windows")}
        </div>
        {mode === "windows" ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground" role="group" aria-label="What the windows are of">
              Windows of {kindButton("dates", "Dates")} {kindButton("numbers", "Numbers")}
            </div>
            {candidates.length < 2 ? (
              <Callout tone="warn">
                {period.kind === "dates" ? (
                  <>
                    A backfill over dates needs two text parameters, one that receives where each window starts and one where it ends (for example <code>from_date</code> and <code>to_date</code>), and a step whose settings use them. Add them
                    under Parameters first.
                  </>
                ) : (
                  <>
                    A backfill over numbers needs two number parameters, one that receives where each window starts and one where it ends (for example <code>from_id</code> and <code>to_id</code>), and a step whose settings use them. Add them
                    under Parameters first.
                  </>
                )}
              </Callout>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-[11px] text-muted-foreground">
                    Window start goes into
                    <select aria-label="Parameter for the window start" className={`${hubSelectClass} mt-0.5 w-full`} value={period.fromName} onChange={(e) => setPeriodField({ fromName: e.target.value })}>
                      {candidates.filter((p) => p.name !== period.toName).map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[11px] text-muted-foreground">
                    Window end goes into
                    <select aria-label="Parameter for the window end" className={`${hubSelectClass} mt-0.5 w-full`} value={period.toName} onChange={(e) => setPeriodField({ toName: e.target.value })}>
                      {candidates.filter((p) => p.name !== period.fromName).map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {period.kind === "numbers" ? (
                  <div className="grid grid-cols-3 items-end gap-2">
                    <label className="block text-[11px] text-muted-foreground">
                      First value
                      <input aria-label="First value to cover" type="number" className={`${hubInputClass} mt-0.5`} value={period.startN} onChange={(e) => setPeriodField({ startN: e.target.value })} />
                    </label>
                    <label className="block text-[11px] text-muted-foreground">
                      Stop before
                      <input aria-label="Value to stop before" type="number" className={`${hubInputClass} mt-0.5`} value={period.endN} onChange={(e) => setPeriodField({ endN: e.target.value })} />
                    </label>
                    <label className="block text-[11px] text-muted-foreground">
                      Each window
                      <input aria-label="Window size" type="number" min={0} className={`${hubInputClass} mt-0.5`} value={period.everyN} onChange={(e) => setPeriodField({ everyN: e.target.value })} />
                    </label>
                  </div>
                ) : (
                <div className="grid grid-cols-[1fr_1fr_5rem_7rem] items-end gap-2">
                  <label className="block text-[11px] text-muted-foreground">
                    First date
                    <input aria-label="First date to cover" type="date" className={`${hubInputClass} mt-0.5`} value={period.start} onChange={(e) => setPeriodField({ start: e.target.value })} />
                  </label>
                  <label className="block text-[11px] text-muted-foreground">
                    Stop before
                    <input aria-label="Date to stop before" type="date" className={`${hubInputClass} mt-0.5`} value={period.end} onChange={(e) => setPeriodField({ end: e.target.value })} />
                  </label>
                  <label className="block text-[11px] text-muted-foreground">
                    Each window
                    <input aria-label="Window length" type="number" min={1} max={366} className={`${hubInputClass} mt-0.5`} value={period.every} onChange={(e) => setPeriodField({ every: e.target.value })} />
                  </label>
                  <label className="block text-[11px] text-muted-foreground">
                    Unit
                    <select aria-label="Window unit" className={`${hubSelectClass} mt-0.5 w-full`} value={period.unit} onChange={(e) => setPeriodField({ unit: e.target.value as WindowUnit })}>
                      <option value="day">days</option>
                      <option value="week">weeks</option>
                      <option value="month">months</option>
                    </select>
                  </label>
                </div>
                )}
                {windowPlan.ok ? (
                  <p className="text-[11px] text-muted-foreground" data-testid="backfill-windows">
                    {windowPlan.windows.length} window{windowPlan.windows.length === 1 ? "" : "s"}, oldest first:{" "}
                    {(windowPlan.windows as { from: string | number; to: string | number }[]).slice(0, 4).map((w) => `${w.from} → ${w.to}`).join(", ")}
                    {windowPlan.windows.length > 4 ? `, … and ${windowPlan.windows.length - 4} more` : ""}
                  </p>
                ) : (
                  <p className="text-[11px] text-destructive">{windowPlan.message}</p>
                )}
              </>
            )}
          </div>
        ) : (
        <div className="space-y-2">
          {rows.map((row, i) => {
            const parameter = parameters.find((p) => p.name === row.name);
            const result = parsed[i].result;
            return (
              <div key={i}>
                <div className="grid grid-cols-[minmax(0,12rem)_1fr_auto] items-end gap-2">
                  <label className="block text-[11px] text-muted-foreground">
                    {i === 0 ? "Parameter to sweep" : "And another"}
                    <select
                      aria-label={`Parameter to sweep ${i + 1}`}
                      className={`${hubSelectClass} mt-0.5 w-full`}
                      value={row.name}
                      onChange={(e) => setRow(i, { name: e.target.value, text: "" })}
                    >
                      {parameters
                        .filter((p) => p.name === row.name || !rows.some((r) => r.name === p.name))
                        .map((p) => (
                          <option key={p.name} value={p.name}>
                            {p.name} ({p.type === "enum" ? "one of" : p.type})
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="block text-[11px] text-muted-foreground">
                    {i === 0 ? `Values to try` : "Values"}
                    <input aria-label={`Values to try ${i + 1}`} className={`${hubInputClass} mt-0.5`} value={row.text} onChange={(e) => setRow(i, { text: e.target.value })} placeholder={parameter ? placeholderFor(parameter) : ""} />
                  </label>
                  {rows.length > 1 ? (
                    <button type="button" aria-label={`Remove parameter ${i + 1} from the sweep`} className="mb-1 rounded p-1 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground" onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
                {result && !result.ok && <p className="mt-0.5 text-[11px] text-destructive">{result.message}</p>}
                {parameter && (parameter.type === "enum" || parameter.type === "boolean") && (
                  <button type="button" className="mt-0.5 text-[10px] text-primary hover:underline" onClick={() => setRow(i, { text: parameter.type === "boolean" ? "true, false" : (parameter.options ?? []).join(", ") })}>
                    Try every option
                  </button>
                )}
              </div>
            );
          })}
        </div>
        )}
        {mode === "values" && unused.length > 0 && (
          <div>
            <HubButton variant="outline" size="sm" onClick={() => setRows((prev) => [...prev, { name: unused[0].name, text: "" }])}>
              <Plus className="h-3 w-3" /> Sweep another parameter too
            </HubButton>
          </div>
        )}
        {problem && <p className="text-[11px] text-destructive">{problem}</p>}
        {error && <Callout tone="danger">{error}</Callout>}
        {mode === "windows" ? (
          <p className="text-[10px] leading-snug text-muted-foreground">
            The pipeline runs once for each window (at most {MAX_BACKFILL_WINDOWS}), oldest first, one after another, using the other parameters as they are in the Run panel. Each window includes its first {period.kind === "dates" ? "date" : "value"} and stops
            before its last, with the two ends placed in the parameters above. A step has to use those parameters, for example a filter on a {period.kind === "dates" ? "date" : "number"} column, for a window to mean anything. Each run stays in the history.
          </p>
        ) : (
          <p className="text-[10px] leading-snug text-muted-foreground">
            The pipeline runs once for every combination of the values (at most {MAX_SWEEP_RUNS} runs), one after another, using the other parameters as they are in the Run panel. Each is a normal run that stays
            in the history. Steps that don&rsquo;t depend on these parameters are reused between runs when their inputs haven&rsquo;t changed.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <HubButton variant="outline" size="md" onClick={onClose}>
            Cancel
          </HubButton>
          <HubButton variant="gradient" size="md" disabled={!axes || !!problem} onClick={() => void run()}>
            {axes && !problem ? (paired ? `Backfill ${total} window${total === 1 ? "" : "s"}` : `Run ${total} run${total === 1 ? "" : "s"}`) : paired ? "Backfill" : "Run sweep"}
          </HubButton>
        </div>
      </>
    );
  }

  return (
    <>
      <ul className="max-h-48 space-y-1 overflow-y-auto text-xs" aria-label="Sweep progress">
        {planned.map((values, i) => {
          const result = results[i];
          const label = result?.status ? result.status.replace(/_/g, " ") : result?.issues ? "could not start" : active === i ? "running…" : "waiting";
          return (
            <li key={i} className="flex items-center gap-2">
              <Dot tone={result?.status ? (STATUS_TONE[result.status] ?? "neutral") : result?.issues ? "danger" : active === i ? "accent" : "neutral"} glow={active === i} />
              <span className="font-mono">{describeValues(values)}</span>
              <span className="text-muted-foreground capitalize">- {label}</span>
              {result?.issues && <span className="truncate text-destructive">{result.issues[0]}</span>}
            </li>
          );
        })}
      </ul>
      {phase === "running" && (
        <div className="flex justify-end">
          <HubButton variant="outline" size="md" onClick={() => controller.current?.abort()}>
            Stop sweep
          </HubButton>
        </div>
      )}
      {phase === "done" && (
        <>
          {stopped && <Callout tone="warn">The sweep was stopped, so the remaining runs did not happen.</Callout>}
          <ComparisonTable summaries={summaries} />
          <div className="flex justify-end gap-2">
            <HubButton variant="outline" size="md" onClick={() => setPhase("setup")}>
              Another sweep
            </HubButton>
            <HubButton variant="gradient" size="md" onClick={onClose}>
              Done
            </HubButton>
          </div>
        </>
      )}
    </>
  );
}

/** Runs the pipeline over several values of one or more parameters and lines the results up. */
export function SweepDialog({ open, onOpenChange, projectId, parameters, start, hasIncrementalStep }: SweepDialogProps) {
  // While a sweep runs the dialog stays open: closing it would leave runs going with nothing to stop them.
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !(busy && !next) && onOpenChange(next)}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>Sweep parameters</DialogTitle>
          <DialogDescription>Run this pipeline with several values of one or more parameters, then compare what each run produced.</DialogDescription>
        </DialogHeader>
        {hasIncrementalStep && (
          <p role="note" className="rounded-md border border-hub-warn/40 bg-hub-warn/10 px-3 py-2 text-xs text-foreground">
            This pipeline has a step (New Rows, Fetch from URL, or a Refresh from Kaggle, Hugging Face or Database) that passes on only what is new since the last successful run. The first run of a sweep or backfill uses it up, so the later runs find nothing new and
            the steps after it are skipped. Use a pipeline without that step, or expect only the first run to have data.
          </p>
        )}
        <SweepForm
          projectId={projectId}
          parameters={parameters}
          start={async (axes, hooks, paired) => {
            setBusy(true);
            try {
              return await start(axes, hooks, paired);
            } finally {
              setBusy(false);
            }
          }}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
