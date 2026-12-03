// dashboard/PerformancePanel.tsx
// The performance recording of the page: a button that opens the per-visual times (query and render), starts and stops the recording, and saves it as a CSV file.
import { useState } from "react";
import { Download, Gauge, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import { analyzeVisual, perfCsv, perfTotals, timelineCsv, timelineTotals, type PerfEntry, type PerfEvent } from "./perfRecorder";

interface PerformancePanelProps {
  recording: boolean;
  entries: (PerfEntry & { sql?: string })[];
  /** The queries, the layout and the drawing on the recording's clock. */
  timeline?: PerfEvent[];
  onStart: () => void;
  onStop: () => void;
}

export function PerformancePanel({ recording, entries, timeline = [], onStart, onStop }: PerformancePanelProps) {
  const [open, setOpen] = useState(false);
  const totals = perfTotals(entries);
  const save = () => {
    const url = URL.createObjectURL(new Blob([perfCsv(entries)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "dashboard-performance.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ToolButton icon={Gauge} label="Performance" hint="Time what each visual takes to draw" pressed={recording} />
      </PopoverTrigger>
      <PopoverContent className="w-96 space-y-2 p-3" align="end">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Performance of this page</div>
        <p className="text-[10px] text-muted-foreground/80">
          Query: the time to work a visual’s rows out in this browser. Render: the time for its own frame to draw them. Start a recording to measure every visual that is on the page now.
        </p>
        <div className="flex items-center gap-1.5">
          {recording ? (
            <Button size="sm" variant="outline" className="gap-1.5" onClick={onStop}>
              <Square className="h-3.5 w-3.5" /> Stop
            </Button>
          ) : (
            <Button size="sm" className="gap-1.5" onClick={onStart}>
              <Play className="h-3.5 w-3.5" /> Start recording
            </Button>
          )}
          <Button size="sm" variant="outline" className="gap-1.5" disabled={entries.length === 0} onClick={save}>
            <Download className="h-3.5 w-3.5" /> Save as CSV
          </Button>
        </div>
        {entries.length === 0 ? (
          <div className="text-[11px] text-muted-foreground/60">Nothing recorded yet.</div>
        ) : (
          <table className="w-full text-[11px]" aria-label="Time per visual">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-0.5 font-medium">Visual</th>
                <th className="py-0.5 text-right font-medium">Rows</th>
                <th className="py-0.5 text-right font-medium">Query ms</th>
                <th className="py-0.5 text-right font-medium">Render ms</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.widgetId} className={totals.slowest?.widgetId === e.widgetId ? "font-semibold text-primary" : ""}>
                  <td className="py-0.5 truncate max-w-[10rem]">{e.label}</td>
                  <td className="py-0.5 text-right tabular-nums">{e.rows}</td>
                  <td className="py-0.5 text-right tabular-nums">{e.queryMs ?? "–"}</td>
                  <td className="py-0.5 text-right tabular-nums">{e.renderMs ?? "…"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-studio-border text-muted-foreground">
                <td className="py-0.5">All visuals</td>
                <td className="py-0.5 text-right tabular-nums">{totals.rows}</td>
                <td className="py-0.5 text-right tabular-nums">{totals.queryMs}</td>
                <td className="py-0.5 text-right tabular-nums">{totals.renderMs}</td>
              </tr>
            </tfoot>
          </table>
        )}
        {totals.slowest && <div className="text-[10px] text-muted-foreground">Slowest: {totals.slowest.label}{totals.waiting > 0 ? ` · ${totals.waiting} still drawing` : ""}</div>}
        {entries.some((e) => e.sql) && (
          <details className="text-[11px]">
            <summary className="cursor-pointer text-muted-foreground">The query of each visual</summary>
            <ul className="mt-1 space-y-1.5">
              {entries.filter((e) => e.sql).map((e) => {
                const own = analyzeVisual(e.widgetId, timeline);
                return (
                  <li key={e.widgetId} className="rounded border border-studio-border p-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{e.label}</span>
                      <button type="button" className="shrink-0 text-[10px] text-primary hover:underline" onClick={() => void navigator.clipboard?.writeText(e.sql!)}>
                        Copy query
                      </button>
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      query {own?.queryMs ?? e.queryMs ?? "–"} ms · drawing {own?.renderMs ?? e.renderMs ?? "…"} ms · the rest {own?.otherMs ?? "…"} ms
                    </div>
                    <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap rounded bg-muted/30 p-1 font-mono text-[10px]">{e.sql}</pre>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
        {timeline.length > 0 && (
          <details className="text-[11px]">
            <summary className="cursor-pointer text-muted-foreground">Timeline ({timelineTotals(timeline).spanMs} ms)</summary>
            <ol className="mt-1 space-y-0.5" aria-label="Timeline">
              {timeline.map((e, i) => (
                <li key={i} className="flex items-center gap-1.5">
                  <span className="w-12 shrink-0 text-[10px] uppercase text-muted-foreground">{e.kind}</span>
                  <span className="truncate flex-1">{e.label}</span>
                  <span className="tabular-nums text-muted-foreground">{e.startMs}–{e.endMs}</span>
                </li>
              ))}
            </ol>
            <button
              type="button"
              className="mt-1 text-[10px] text-primary hover:underline"
              onClick={() => {
                const url = URL.createObjectURL(new Blob([timelineCsv(timeline)], { type: "text/csv" }));
                const a = document.createElement("a");
                a.href = url;
                a.download = "dashboard-timeline.csv";
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              Save the timeline as CSV
            </button>
          </details>
        )}
      </PopoverContent>
    </Popover>
  );
}
