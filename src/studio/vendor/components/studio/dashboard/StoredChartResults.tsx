"use client";

import { useEffect, useState } from "react";
import { compareResults, loadChartResults, type DashboardChartResults, type WidgetComparison } from "@/lib/pipelines/report/chartResults";
import type { StoredResultsSummary } from "@/lib/pipelines/adapters/refreshDashboardAdapter";

const PREVIEW_ROWS = 6;
const PREVIEW_COLUMNS = 6;

const cellText = (value: number | string | null | undefined) => (value === null || value === undefined ? "-" : typeof value === "number" ? Number(value.toPrecision(8)).toLocaleString() : value);

/**
 * The table behind each chart as a pipeline's dashboard refresh computed it, read back from where the
 * refresh kept it. With `live`, the stored tables can also be set against what the dashboard computes now
 * from the data it has loaded — which shows whether the dashboard has moved on since the refresh (a newer
 * dataset version, an edited filter or chart).
 */
export function StoredChartResults({ projectId, summary, live }: { projectId: string; summary: StoredResultsSummary; live?: () => DashboardChartResults | null | { results: DashboardChartResults | null; notes?: string[] } | Promise<DashboardChartResults | null | { results: DashboardChartResults | null; notes?: string[] }> }) {
  const hash = "hash" in summary ? summary.hash : undefined;
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{ hash: string; results: DashboardChartResults | null } | null>(null);
  const [comparison, setComparison] = useState<WidgetComparison[] | "not-loaded" | "working" | null>(null);
  const [notes, setNotes] = useState<string[]>([]);

  useEffect(() => {
    if (!open || !hash || loaded?.hash === hash) return;
    let cancelled = false;
    void loadChartResults(projectId, hash).then((results) => {
      if (!cancelled) setLoaded({ hash, results });
    });
    return () => {
      cancelled = true;
    };
  }, [open, hash, loaded?.hash, projectId]);

  if ("error" in summary) return <p className="text-[10px] leading-snug text-hub-warn">The charts&rsquo; results weren&rsquo;t kept: {summary.error}</p>;

  const storedHash = summary.hash;
  const results = loaded && loaded.hash === storedHash ? loaded.results : undefined;
  const compare = async () => {
    setComparison("working");
    setNotes([]);
    const stored = results ?? (await loadChartResults(projectId, storedHash));
    if (!stored) return setComparison("not-loaded");
    let answer: Awaited<ReturnType<NonNullable<typeof live>>> | undefined;
    try {
      answer = await live?.();
    } catch (err) {
      setNotes([err instanceof Error ? err.message : String(err)]);
      return setComparison("not-loaded");
    }
    const now = answer && "widgets" in answer ? answer : (answer?.results ?? null);
    if (answer && !("widgets" in answer) && answer.notes?.length) setNotes(answer.notes);
    setComparison(now ? compareResults(stored, now) : "not-loaded");
  };
  const differing = Array.isArray(comparison) ? comparison.filter((c) => c.status === "differs") : [];

  return (
    <div className="space-y-1 text-[10px]" data-testid="stored-chart-results">
      <p className="text-muted-foreground">
        Stored results · {summary.widgets} chart{summary.widgets === 1 ? "" : "s"} · {summary.rows.toLocaleString()} rows kept
        {summary.fromDatabase ? ` · ${summary.fromDatabase} asked of the database` : ""}
        {summary.skipped > 0 ? ` · ${summary.skipped} with nothing to keep` : ""}
        {summary.truncated > 0 ? ` · ${summary.truncated} cut to the first rows` : ""}{" "}
        <button type="button" className="text-primary underline-offset-2 hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Hide tables" : "Show tables"}
        </button>
        {live && (
          <>
            {" · "}
            <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => void compare()}>
              Compare with the dashboard now
            </button>
          </>
        )}
      </p>

      {comparison === "working" && <p className="leading-snug text-muted-foreground">Working out what the dashboard draws now…</p>}
      {comparison === "not-loaded" && <p className="leading-snug text-hub-warn">Nothing could be compared{notes.length > 0 ? `: ${notes.join(" ")}` : ", the data the dashboard reads could not be read here."}</p>}
      {comparison !== "not-loaded" && notes.length > 0 && <p className="leading-snug text-hub-warn">{notes.join(" ")}</p>}
      {Array.isArray(comparison) && (
        <div className="space-y-0.5" data-testid="stored-results-comparison">
          <p className={differing.length > 0 ? "font-medium text-hub-warn" : "font-medium text-hub-success"}>
            {differing.length > 0 ? `${differing.length} of ${comparison.length} chart${comparison.length === 1 ? "" : "s"} differ from the stored tables.` : `All ${comparison.filter((c) => c.status === "same").length} compared chart${comparison.length === 1 ? "" : "s"} match the stored tables.`}
          </p>
          <ul className="space-y-0.5">
            {comparison.map((c) => (
              <li key={c.widgetId} className="leading-snug text-muted-foreground">
                <span aria-hidden className={c.status === "same" ? "text-hub-success" : c.status === "differs" ? "text-hub-warn" : ""}>
                  {c.status === "same" ? "✓" : c.status === "differs" ? "≠" : "-"}
                </span>{" "}
                <span className="text-foreground/90">{c.label}</span> ({c.pageName}): {c.detail}
              </li>
            ))}
          </ul>
        </div>
      )}

      {open && results === null && <p className="text-hub-warn">These results are no longer in this browser&rsquo;s storage.</p>}
      {open && results && (
        <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
          {results.widgets.map((w) => {
            const columns = ["name", ...w.measureKeys].slice(0, PREVIEW_COLUMNS);
            return (
              <div key={w.widgetId}>
                <p className="text-muted-foreground">
                  <span className="text-foreground/90">{w.label}</span> · {w.pageName}{w.origin === "database" ? " · from the database" : ""} · {w.rowCount.toLocaleString()} row{w.rowCount === 1 ? "" : "s"}
                  {w.truncated ? ` (first ${w.rows.length.toLocaleString()} kept)` : ""}
                </p>
                <table className="text-left">
                  <thead className="text-muted-foreground">
                    <tr>
                      {columns.map((c) => (
                        <th key={c} className="pr-6 font-normal">
                          {c === "name" ? "" : c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {w.rows.slice(0, PREVIEW_ROWS).map((row, i) => (
                      <tr key={i}>
                        {columns.map((c) => (
                          <td key={c} className="pr-6 font-mono">
                            {cellText(row[c])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {w.rows.length > PREVIEW_ROWS && <p className="text-muted-foreground">… and {(w.rows.length - PREVIEW_ROWS).toLocaleString()} more rows kept</p>}
              </div>
            );
          })}
          {results.skipped.map((s) => (
            <p key={s.widgetId} className="leading-snug text-muted-foreground">
              <span className="text-foreground/90">{s.label}</span> · {s.pageName}: {s.reason}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
