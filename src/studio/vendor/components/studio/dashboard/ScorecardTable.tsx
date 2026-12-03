// dashboard/ScorecardTable.tsx
// The scorecard object: the goals of the project with their value against the target, the progress, the status and the last check-in; a check-in is made in the row, a goal is added at the foot.
import { Fragment, useState } from "react";
import { ArrowDownRight, ArrowUpRight, CheckCircle2, ClipboardCheck, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { STATUS_LABEL, type Goal, type GoalStatus, type ScorecardRow } from "./goals";

export interface ScorecardHost {
  rows: ScorecardRow[];
  /** The columns of the table the scorecard is on, which a goal can take its value from. */
  fields: string[];
  datasetId?: string;
  checkIn: (goalId: string, input: { value?: string; note?: string; status?: GoalStatus }) => Promise<{ ok: boolean; message: string }>;
  addGoal: (draft: Omit<Goal, "id" | "checkIns">) => Promise<{ ok: boolean; message: string }>;
}

const TONE: Record<GoalStatus, string> = {
  notStarted: "bg-muted text-muted-foreground",
  onTrack: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  atRisk: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  behind: "bg-red-500/15 text-red-700 dark:text-red-400",
  achieved: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
  overdue: "bg-red-600/20 text-red-800 dark:text-red-300",
};

const shown = (n: number | null, unit?: string): string => (n === null ? "—" : `${Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 })}${unit ? ` ${unit}` : ""}`);
const day = (t: number): string => new Date(t).toISOString().slice(0, 10);

export function ScorecardTable({ host }: { host: ScorecardHost }) {
  const [open, setOpen] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<GoalStatus | "">("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", target: "", start: "", due: "", owner: "", lower: false, field: "", agg: "sum" });

  const submitCheckIn = async (goalId: string) => {
    const result = await host.checkIn(goalId, { value: value || undefined, note: note || undefined, status: status || undefined });
    setMessage({ ok: result.ok, text: result.message });
    if (result.ok) { setOpen(null); setValue(""); setNote(""); setStatus(""); }
  };
  const submitGoal = async () => {
    const target = Number(draft.target);
    const result = await host.addGoal({
      name: draft.name, target, owner: draft.owner || undefined,
      start: draft.start === "" ? undefined : Number(draft.start),
      dueAt: draft.due ? Date.parse(draft.due) : undefined,
      direction: draft.lower ? "lower" : "higher",
      measure: draft.field && host.datasetId ? { datasetId: host.datasetId, field: draft.field, agg: draft.agg as "sum" } : undefined,
    });
    setMessage({ ok: result.ok, text: result.message });
    if (result.ok) { setAdding(false); setDraft({ name: "", target: "", start: "", due: "", owner: "", lower: false, field: "", agg: "sum" }); }
  };

  return (
    <div className="flex h-full w-full flex-col" data-object="scorecard">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-[11px]">
          <thead>
            <tr>
              {["Goal", "Owner", "Now / target", "Progress", "Status", "Last check-in", ""].map((h) => <th key={h} className="sticky top-0 border-b border-studio-border bg-studio-bg px-1.5 py-1 text-left font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {host.rows.map((row) => {
              const g = row.goal;
              const pct = row.progress === null ? null : Math.max(0, Math.min(1, row.progress));
              return (
                <Fragment key={g.id}>
                  <tr data-goal={g.name}>
                    <td className="border-b border-studio-border/40 px-1.5 py-1" style={{ paddingLeft: 6 + row.depth * 14 }}>{g.name}</td>
                    <td className="border-b border-studio-border/40 px-1.5 py-1 text-muted-foreground">{g.owner ?? ""}</td>
                    <td className="border-b border-studio-border/40 px-1.5 py-1 whitespace-nowrap">
                      {shown(row.value, g.unit)} / {shown(g.target, g.unit)}
                      {row.trend !== null && row.trend !== 0 && (
                        <span className="ml-1 inline-flex align-middle" aria-label={row.trend > 0 ? "Went up" : "Went down"}>{row.trend > 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}</span>
                      )}
                    </td>
                    <td className="border-b border-studio-border/40 px-1.5 py-1">
                      <div className="h-1.5 w-20 overflow-hidden rounded bg-muted" role="progressbar" aria-label={`Progress of ${g.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null ? undefined : Math.round(pct * 100)}>
                        <div className="h-full bg-primary" style={{ width: `${(pct ?? 0) * 100}%` }} />
                      </div>
                    </td>
                    <td className="border-b border-studio-border/40 px-1.5 py-1">
                      <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${TONE[row.status]}`} data-status={row.status}>
                        {row.status === "achieved" && <CheckCircle2 className="h-3 w-3" />}
                        {STATUS_LABEL[row.status]}
                      </span>
                      {row.stale && <span className="ml-1 text-[10px] text-amber-600" title="No check-in for a while">stale</span>}
                    </td>
                    <td className="border-b border-studio-border/40 px-1.5 py-1 text-muted-foreground">{row.lastCheckIn ? `${row.lastCheckIn.by} · ${day(row.lastCheckIn.at)}${row.lastCheckIn.note ? ` · ${row.lastCheckIn.note}` : ""}` : "—"}</td>
                    <td className="border-b border-studio-border/40 px-1 py-1">
                      <Button size="sm" variant="ghost" className="h-6 gap-1 px-1.5" aria-label={`Check in on ${g.name}`} onClick={(e) => { e.stopPropagation(); setOpen(open === g.id ? null : g.id); setMessage(null); }}>
                        <ClipboardCheck className="h-3 w-3" /> Check in
                      </Button>
                    </td>
                  </tr>
                  {open === g.id && (
                    <tr>
                      <td colSpan={7} className="border-b border-studio-border/40 bg-muted/20 px-2 py-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!g.measure && <input className="h-6 w-24 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" placeholder="Value" aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} />}
                          <input className="h-6 min-w-32 flex-1 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" placeholder="Note" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
                          <select className="h-6 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as GoalStatus | "")}>
                            <option value="">Status from the rules</option>
                            {(Object.keys(STATUS_LABEL) as GoalStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                          </select>
                          <Button size="sm" className="h-6" onClick={(e) => { e.stopPropagation(); void submitCheckIn(g.id); }}>Save check-in</Button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {host.rows.length === 0 && <tr><td colSpan={7} className="p-2 text-muted-foreground/60">No goals yet. Add the first below.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="shrink-0 border-t border-studio-border p-1.5">
        {adding ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <input className="h-6 w-32 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" placeholder="Goal" aria-label="Goal name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <input className="h-6 w-20 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" placeholder="Target" aria-label="Target" value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value })} />
            <input className="h-6 w-20 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" placeholder="Start" aria-label="Start value" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
            <input className="h-6 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" type="date" aria-label="Due day" value={draft.due} onChange={(e) => setDraft({ ...draft, due: e.target.value })} />
            <input className="h-6 w-24 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" placeholder="Owner" aria-label="Owner" value={draft.owner} onChange={(e) => setDraft({ ...draft, owner: e.target.value })} />
            <label className="flex items-center gap-1 text-[11px]"><input type="checkbox" checked={draft.lower} onChange={(e) => setDraft({ ...draft, lower: e.target.checked })} /> Lower is better</label>
            {host.fields.length > 0 && (
              <>
                <select className="h-6 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" aria-label="Value from" value={draft.field} onChange={(e) => setDraft({ ...draft, field: e.target.value })}>
                  <option value="">Value from check-ins</option>
                  {host.fields.map((f) => <option key={f} value={f}>From the data: {f}</option>)}
                </select>
                {draft.field && (
                  <select className="h-6 rounded border border-studio-border bg-studio-bg px-1 text-[11px]" aria-label="How to add up" value={draft.agg} onChange={(e) => setDraft({ ...draft, agg: e.target.value })}>
                    {["sum", "avg", "count", "min", "max"].map((a) => <option key={a}>{a}</option>)}
                  </select>
                )}
              </>
            )}
            <Button size="sm" className="h-6" onClick={(e) => { e.stopPropagation(); void submitGoal(); }}>Add goal</Button>
            <Button size="sm" variant="outline" className="h-6" onClick={(e) => { e.stopPropagation(); setAdding(false); }}>Cancel</Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" className="h-6 gap-1" onClick={(e) => { e.stopPropagation(); setAdding(true); setMessage(null); }}><Plus className="h-3 w-3" /> Add goal</Button>
        )}
        <span role="status" className={`ml-2 text-[10px] ${message && !message.ok ? "text-destructive" : "text-muted-foreground"}`}>{message?.text ?? ""}</span>
      </div>
    </div>
  );
}
