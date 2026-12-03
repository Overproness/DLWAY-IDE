"use client";

// Experiments (M5, §4.4): every run the project has kept, whichever module made it, in one table that can be filtered, grouped, sorted and exported; seed groups as one line with their mean and
// interval; selected runs' curves on one chart; two runs side by side; and "is A really better than B?". Nothing is stored here: the rows are read from the records each module keeps.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Columns3, Download, FlaskConical, LayoutDashboard, Scale, Star, Tags } from "lucide-react";
import { toast } from "sonner";
import { annotateRun, tagRuns } from "@/lib/experiments/annotations";
import { ensureExperimentsPage } from "@/lib/experiments/dashboardPage";
import { meanCurve, groupsOf } from "@/lib/experiments/groups";
import { rowsOfProject, type RunRow } from "@/lib/experiments/index";
import { applyQuery } from "@/lib/experiments/query";
import { annotateResearchRun, researchRows } from "@/lib/experiments/research";
import { availableColumns, cellText, defaultColumns, itemsOf, sectionsOf, sortItems, toCsv, toLatex, type Column, type GroupBy, type TableItem } from "@/lib/experiments/table";
import { downloadBlob } from "@/lib/download";
import { comparableEvaluations, evaluationOfModel } from "@/lib/ml/errors/sources";
import { getActiveProjectId, getProjectAssets, subscribeProject } from "@/lib/project-store";
import { listRuns, RESEARCH_CHANGED } from "@/lib/research/repository";
import type { ResearchRun } from "@/lib/research/types";
import { consumeOpenViewRequest, OPEN_VIEW_EVENT, requestOpenView } from "@/lib/studioNavigation";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { CompareRunsDialog } from "../builder/ExperimentsPanel";
import { HubButton, Segmented, Tag } from "../datahub/ui/hub";
import { EvaluationErrorsDialog, ResearchErrorsDialog } from "../ml/errors/ErrorsDialogs";
import { Card, EmptyState, SelectField, TextInput } from "../research/kit";
import { DiffPanel } from "./DiffPanel";
import { OVERLAY_SLOTS, OverlayChart, seriesColor, type OverlaySeries } from "./OverlayChart";

/** What error analysis can be opened on for a run: a Research run's own predictions, or the evaluation that kept them for the model the run made. */
type ErrorsTarget = { kind: "research"; runId: string; compareWith?: string } | { kind: "evaluation"; evaluationId: string; compareWith?: string };

function errorsTargetOf(projectId: string | null, row: RunRow): ErrorsTarget | null {
  if (!projectId) return null;
  if (row.kind === "research") return row.status === "completed" ? { kind: "research", runId: row.id } : null;
  const evaluation = evaluationOfModel(getProjectAssets(projectId), row.modelAssetId ?? null);
  return evaluation ? { kind: "evaluation", evaluationId: evaluation.id } : null;
}

/** The two selected runs set side by side row by row, when both were scored on the same rows. */
function disagreementTargetOf(projectId: string | null, pair: RunRow[] | null): ErrorsTarget | null {
  if (!projectId || !pair) return null;
  const [a, b] = pair;
  const first = errorsTargetOf(projectId, a);
  const second = errorsTargetOf(projectId, b);
  if (!first || !second) return null;
  if (first.kind === "research") return second.kind === "research" ? { ...first, compareWith: second.runId } : null;
  if (second.kind !== "evaluation") return null;
  const other = comparableEvaluations(getProjectAssets(projectId), first.evaluationId).find((choice) => choice.modelAssetId === b.modelAssetId);
  return other ? { ...first, compareWith: other.id } : null;
}

const KIND_LABEL: Record<RunRow["kind"], string> = { builder: "Builder", "pipeline-step": "Pipeline", research: "Research", "tuning-trial": "Tuning", "finetune-kernel": "Fine-Tune", "finetune-head": "Fine-Tune" };
const COLUMN_LABEL: Record<string, string> = { name: "Run", kind: "From", status: "Status", design: "Design", data: "Data", seed: "Seed", tags: "Tags", duration: "Took", runtime: "Ran on", verified: "Verified", finished: "Finished" };

/** The project's runs, read again when a record changes. */
function useRuns(projectId: string | null): RunRow[] | null {
  const [tick, setTick] = useState(0);
  const [rows, setRows] = useState<{ projectId: string; rows: RunRow[] } | null>(null);
  useEffect(() => {
    const bump = () => setTick((value) => value + 1);
    const stop = subscribeProject(bump);
    window.addEventListener(RESEARCH_CHANGED, bump);
    return () => {
      stop();
      window.removeEventListener(RESEARCH_CHANGED, bump);
    };
  }, []);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    const trained = rowsOfProject(projectId);
    void researchRows(projectId)
      .catch(() => [] as RunRow[])
      .then((research) => live && setRows({ projectId, rows: [...trained, ...research].sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)) }));
    return () => {
      live = false;
    };
  }, [projectId, tick]);
  return rows && rows.projectId === projectId ? rows.rows : null;
}

export function ExperimentsView() {
  const projectId = getActiveProjectId();
  const rows = useRuns(projectId);
  const [query, setQuery] = useState("");
  const [groupBy, setGroupBy] = useState<GroupBy>("none");
  const [chosen, setChosen] = useState<Column[] | null>(null);
  const [sort, setSort] = useState<{ column: string; direction: "asc" | "desc" }>({ column: "finished", direction: "desc" });
  const [slots, setSlots] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState<"curves" | "diff">("curves");
  const [metricChoice, setMetric] = useState("");
  const [compare, setCompare] = useState(false);
  const [tag, setTag] = useState("");
  const [errorsOpen, setErrorsOpen] = useState<(ErrorsTarget & { run?: ResearchRun }) | null>(null);
  // "Compare" asked for from elsewhere (the command palette).
  useEffect(() => {
    const take = () => {
      if (consumeOpenViewRequest("experiments")?.tab === "compare") setCompare(true);
    };
    queueMicrotask(take);
    window.addEventListener(OPEN_VIEW_EVENT, take);
    return () => window.removeEventListener(OPEN_VIEW_EVENT, take);
  }, []);
  const openErrors = useCallback(
    async (target: ErrorsTarget) => {
      if (target.kind === "evaluation") return setErrorsOpen(target);
      const run = (await listRuns(projectId!)).find((item) => item.id === target.runId);
      if (!run) return void toast.error("That Research run is gone.");
      setErrorsOpen({ ...target, run });
    },
    [projectId],
  );

  const filtered = useMemo(() => applyQuery(rows ?? [], query), [rows, query]);
  const columns = useMemo(() => chosen ?? defaultColumns(rows ?? []), [chosen, rows]);
  const sortColumn = useMemo<Column>(() => columns.find((c) => c.id === sort.column) ?? { id: "finished", label: "Finished" }, [columns, sort.column]);
  const items = useMemo(() => itemsOf(filtered), [filtered]);
  const sections = useMemo(() => sectionsOf(sortItems(items, sortColumn, sort.direction), groupBy), [items, sortColumn, sort.direction, groupBy]);
  const available = useMemo(() => availableColumns(rows ?? []), [rows]);

  // Selection holds item ids (a run, or a group); each keeps its colour slot while it stays selected.
  const byId = useMemo(() => {
    const map = new Map<string, TableItem>();
    for (const item of itemsOf(rows ?? [])) {
      map.set(item.id, item);
      if (item.isGroup) for (const row of item.rows) map.set(row.id, { id: row.id, rows: [row], isGroup: false, name: row.name });
    }
    return map;
  }, [rows]);
  const selected = Object.keys(slots).filter((id) => byId.has(id));
  const toggle = useCallback((id: string) => {
    setSlots((current) => {
      if (id in current) {
        const next = { ...current };
        delete next[id];
        return next;
      }
      const taken = new Set(Object.values(current));
      const free = Array.from({ length: OVERLAY_SLOTS }, (_, i) => i).find((i) => !taken.has(i));
      if (free === undefined) {
        toast.message(`Up to ${OVERLAY_SLOTS} runs can be drawn at once. Unselect one first.`);
        return current;
      }
      return { ...current, [id]: free };
    });
  }, []);

  const metric = metricChoice || (available.metrics.includes("valLoss") ? "valLoss" : available.metrics.includes("valAccuracy") ? "valAccuracy" : "loss");
  const historyMetrics = useMemo(() => [...new Set((rows ?? []).flatMap((row) => row.history.flatMap((point) => Object.keys(point).filter((key) => key !== "epoch"))))], [rows]);
  const series: OverlaySeries[] = useMemo(
    () =>
      selected.map((id) => {
        const item = byId.get(id)!;
        const group = item.isGroup ? groupsOf(item.rows)[0] : null;
        // A search's line draws its best trial; a seed group draws its mean and band.
        const points = group && !item.isStudy ? meanCurve(group, metric).map((p) => ({ epoch: p.epoch, value: p.mean, low: p.low, high: p.high })) : item.rows[0].history.filter((p) => typeof p[metric] === "number").map((p) => ({ epoch: p.epoch, value: p[metric] }));
        const label = item.isStudy ? `${item.name}, best trial` : item.isGroup ? `${item.name}, mean of ${item.rows.length}` : `${item.name}${item.rows[0].seed !== null ? ` (seed ${item.rows[0].seed})` : ""}`;
        return { id, label, slot: slots[id], points };
      }),
    [selected, byId, metric, slots],
  );
  const diffPair = selected.length === 2 && selected.every((id) => !byId.get(id)!.isGroup) ? [byId.get(selected[0])!.rows[0], byId.get(selected[1])!.rows[0]] : null;
  const disagreement = disagreementTargetOf(projectId, diffPair);

  const star = async (row: RunRow) => {
    if (!projectId) return;
    if (row.kind === "research") await annotateResearchRun(projectId, row.id, { starred: !row.starred });
    else annotateRun(projectId, row.id, { starred: !row.starred });
  };
  const addTag = async () => {
    const value = tag.trim();
    if (!projectId || !value || selected.length === 0) return;
    const members = selected.flatMap((id) => byId.get(id)!.rows);
    tagRuns(projectId, members.filter((r) => r.kind !== "research").map((r) => r.id), value);
    for (const row of members.filter((r) => r.kind === "research")) await annotateResearchRun(projectId, row.id, { tags: [...row.tags, value] });
    setTag("");
    toast.success(`Tagged ${members.length} run${members.length === 1 ? "" : "s"} ${value}.`);
  };

  const exportCsv = () => downloadBlob(new Blob([toCsv(sections.flatMap((s) => s.items), columns)], { type: "text/csv" }), "experiments.csv");
  const exportLatex = () => {
    const chosenItems = selected.length ? selected.map((id) => byId.get(id)!) : sections.flatMap((s) => s.items);
    const metrics = columns.filter((c) => c.id.startsWith("metric:")).map((c) => c.id.slice(7));
    downloadBlob(new Blob([toLatex(chosenItems, metrics.length ? metrics : available.metrics.slice(0, 2))], { type: "text/x-tex" }), "experiments.tex");
  };

  const openDashboard = (reset = false) => {
    if (!projectId || !rows?.length) return;
    const result = ensureExperimentsPage(projectId, rows, { reset });
    if (result === "exists") toast.message("The Experiments page is already on the dashboard, as you left it.", { action: { label: "Build it again", onClick: () => openDashboard(true) } });
    else if (result !== "nothing") toast.success(result === "added" ? "Added the Experiments page to the dashboard." : "The Experiments page was built again.");
    requestOpenView({ view: "dashboard" });
  };

  const toggleColumn = (column: Column) => {
    const has = columns.some((c) => c.id === column.id);
    setChosen(has ? columns.filter((c) => c.id !== column.id) : [...columns, column]);
  };

  if (!projectId) return <EmptyState icon={<FlaskConical className="h-5 w-5" />} title="Open a project to see its runs" className="m-6">Runs from the Model Builder, pipelines and Research appear here.</EmptyState>;

  return (
    <div className="hub-surface flex h-full min-h-0 flex-1 flex-col overflow-hidden text-foreground @container">
      <header className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border/70 px-4">
        <span aria-hidden className="hub-gradient grid h-6 w-6 shrink-0 place-items-center rounded-[7px] text-primary-foreground">
          <FlaskConical className="h-3.5 w-3.5" />
        </span>
        <h1 className="font-display text-[14px] font-semibold tracking-tight">Experiments</h1>
        <span className="text-[12px] text-muted-foreground">{rows ? `${filtered.length} of ${rows.length} runs` : "reading runs…"}</span>
        <span className="flex-1" />
        <HubButton size="sm" variant="outline" disabled={!rows?.length} onClick={() => setCompare(true)} title="Is one really better than another?">
          <Scale aria-hidden className="h-3 w-3" /> Compare
        </HubButton>
        <HubButton size="sm" variant="outline" disabled={!rows?.length} onClick={() => openDashboard()} title="A dashboard page of these runs: a figure by experiment with its interval, against a setting, and the curves">
          <LayoutDashboard aria-hidden className="h-3 w-3" /> Dashboard
        </HubButton>
        <HubButton size="sm" variant="outline" disabled={!rows?.length} onClick={exportCsv} title="The table as shown">
          <Download aria-hidden className="h-3 w-3" /> CSV
        </HubButton>
        <HubButton size="sm" variant="outline" disabled={!rows?.length} onClick={exportLatex} title="The selected runs, or every line shown: mean and 95% interval">
          <Download aria-hidden className="h-3 w-3" /> LaTeX
        </HubButton>
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2">
        <TextInput aria-label="Filter runs" placeholder='filter: tag:baseline design:"CNN" data:v3 valAccuracy>0.9 starred' value={query} onChange={(event) => setQuery(event.target.value)} className="max-w-[420px] font-mono" />
        <SelectField size="sm" aria-label="Group by" value={groupBy} onChange={(event) => setGroupBy(event.target.value as GroupBy)}>
          <option value="none">no grouping</option>
          <option value="design">by design</option>
          <option value="data">by data version</option>
          <option value="tag">by tag</option>
          {available.params.slice(0, 20).map((key) => (
            <option key={key} value={`param:${key}`}>by {key}</option>
          ))}
        </SelectField>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <HubButton size="sm" variant="outline"><Columns3 aria-hidden className="h-3 w-3" /> Columns</HubButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-60 overflow-y-auto text-xs">
            {Object.entries(COLUMN_LABEL).map(([id, label]) => (
              <DropdownMenuCheckboxItem key={id} checked={columns.some((c) => c.id === id)} onCheckedChange={() => toggleColumn({ id: id as never, label })} onSelect={(event) => event.preventDefault()}>{label}</DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Results</DropdownMenuLabel>
            {available.metrics.map((key) => (
              <DropdownMenuCheckboxItem key={key} checked={columns.some((c) => c.id === `metric:${key}`)} onCheckedChange={() => toggleColumn({ id: `metric:${key}`, label: key })} onSelect={(event) => event.preventDefault()}>{key}</DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Settings (most varying first)</DropdownMenuLabel>
            {available.params.slice(0, 60).map((key) => (
              <DropdownMenuCheckboxItem key={key} checked={columns.some((c) => c.id === `param:${key}`)} onCheckedChange={() => toggleColumn({ id: `param:${key}`, label: key })} onSelect={(event) => event.preventDefault()}>{key}</DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {selected.length > 0 && (
          <span className="ml-auto flex items-center gap-1.5">
            <span className="text-[11.5px] text-muted-foreground">{selected.length} selected</span>
            <TextInput aria-label="Tag the selected runs" placeholder="tag them" value={tag} onChange={(event) => setTag(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void addTag()} className="h-7 w-28" />
            <HubButton size="sm" variant="outline" disabled={!tag.trim()} onClick={() => void addTag()}><Tags aria-hidden className="h-3 w-3" /> Tag</HubButton>
            <HubButton size="sm" variant="text" onClick={() => setSlots({})}>Clear</HubButton>
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {rows && rows.length === 0 ? (
          <EmptyState icon={<FlaskConical className="h-5 w-5" />} title="No runs yet" className="m-6">
            Train a model in the Model Builder, tune or fine-tune one, run a pipeline training step or a Research experiment.
          </EmptyState>
        ) : (
          <table className="w-full border-separate border-spacing-0 text-[12px]">
            <thead className="sticky top-0 z-10 bg-background">
              <tr>
                <th className="w-16 border-b border-border/70 px-2 py-1.5" />
                {columns.map((column) => (
                  <th key={column.id} scope="col" aria-sort={sort.column === column.id ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className="whitespace-nowrap border-b border-border/70 px-2 py-1.5 text-left font-medium text-muted-foreground">
                    <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setSort((s) => ({ column: column.id, direction: s.column === column.id && s.direction === "desc" ? "asc" : "desc" }))}>
                      {column.label}
                      {sort.column === column.id && (sort.direction === "asc" ? <ArrowUp aria-hidden className="h-3 w-3" /> : <ArrowDown aria-hidden className="h-3 w-3" />)}
                    </button>
                  </th>
                ))}
                <th className="border-b border-border/70" />
              </tr>
            </thead>
            <tbody>
              {sections.map((section) => (
                <SectionRows key={section.key} label={section.label} span={columns.length + 2}>
                  {section.items.flatMap((item) => {
                    const members = item.isGroup && open.has(item.id) ? item.rows.map((row) => ({ item: { id: row.id, rows: [row], isGroup: false, name: row.name } as TableItem, child: true })) : [];
                    return [{ item, child: false }, ...members].map(({ item: line, child }) => (
                      <Line
                        key={`${section.key}:${line.id}`}
                        item={line}
                        child={child}
                        columns={columns}
                        slot={slots[line.id]}
                        expanded={open.has(line.id)}
                        onExpand={line.isGroup ? () => setOpen((current) => new Set(current.has(line.id) ? [...current].filter((id) => id !== line.id) : [...current, line.id])) : undefined}
                        onToggle={() => toggle(line.id)}
                        onStar={() => void star(line.rows[0])}
                        errors={line.isGroup ? null : errorsTargetOf(projectId, line.rows[0])}
                        onErrors={(target) => void openErrors(target)}
                      />
                    ));
                  })}
                </SectionRows>
              ))}
            </tbody>
          </table>
        )}
        {rows && rows.length > 0 && filtered.length === 0 && <p className="px-4 py-6 text-[12.5px] text-muted-foreground">No run matches the filter.</p>}
      </div>

      {selected.length > 0 && (
        <Card className="m-3 flex max-h-[46%] shrink-0 flex-col overflow-hidden p-0">
          <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
            <Segmented size="sm" value={panel} onChange={setPanel} options={[{ value: "curves", label: "Curves" }, { value: "diff", label: "Side by side", disabled: !diffPair, title: diffPair ? undefined : "Select exactly two single runs" }]} />
            {diffPair && (
              <HubButton size="sm" variant="outline" className="ml-auto order-last" disabled={!disagreement} title={disagreement ? "The rows one gets right and the other wrong" : "Both runs need an evaluation of the same rows of the same data"} onClick={() => disagreement && void openErrors(disagreement)}>
                Where they disagree
              </HubButton>
            )}
            {panel === "curves" && (
              <SelectField size="sm" aria-label="Metric to draw" value={metric} onChange={(event) => setMetric(event.target.value)}>
                {historyMetrics.map((key) => (
                  <option key={key} value={key}>{key}</option>
                ))}
              </SelectField>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-3">
            {panel === "diff" && diffPair ? (
              <DiffPanel projectId={projectId} a={diffPair[0]} b={diffPair[1]} />
            ) : series.some((s) => s.points.length > 0) ? (
              <OverlayChart metric={metric} series={series} />
            ) : (
              <p className="text-[12.5px] text-muted-foreground">The selected runs recorded no {metric} by epoch.</p>
            )}
          </div>
        </Card>
      )}

      {compare && <CompareRunsDialog projectId={projectId} runs={rows ?? undefined} onClose={() => setCompare(false)} />}
      {errorsOpen?.kind === "evaluation" && <EvaluationErrorsDialog projectId={projectId} evaluationId={errorsOpen.evaluationId} compareWith={errorsOpen.compareWith} onClose={() => setErrorsOpen(null)} />}
      {errorsOpen?.kind === "research" && errorsOpen.run && <ResearchErrorsDialog run={errorsOpen.run} compareWith={errorsOpen.compareWith} onClose={() => setErrorsOpen(null)} />}
    </div>
  );
}

function SectionRows({ label, span, children }: { label: string; span: number; children: React.ReactNode }) {
  return (
    <>
      {label && (
        <tr>
          <th colSpan={span} scope="colgroup" className="border-b border-border/60 bg-foreground/[0.03] px-3 py-1 text-left font-mono text-[11px] font-normal text-muted-foreground">
            {label}
          </th>
        </tr>
      )}
      {children}
    </>
  );
}

function Line({ item, child, columns, slot, expanded, onExpand, onToggle, onStar, errors, onErrors }: { item: TableItem; child: boolean; columns: Column[]; slot: number | undefined; expanded: boolean; onExpand?: () => void; onToggle: () => void; onStar: () => void; errors: ErrorsTarget | null; onErrors: (target: ErrorsTarget) => void }) {
  const row = item.rows[0];
  const open = () => {
    if (row.kind === "research") requestOpenView({ view: "research" });
    else if (row.kind === "finetune-head" || row.kind === "finetune-kernel") requestOpenView({ view: "finetune" });
    else requestOpenView({ view: "model" });
  };
  return (
    <tr className={cn("hover:bg-foreground/[0.03]", slot !== undefined && "bg-primary/[0.06]")}>
      <td className="border-b border-border/40 px-2 py-1 whitespace-nowrap">
        <span className={cn("flex items-center gap-1", child && "pl-4")}>
          <input type="checkbox" checked={slot !== undefined} onChange={onToggle} aria-label={`Select ${item.name}`} className="h-3.5 w-3.5" style={slot !== undefined ? { accentColor: seriesColor(slot) } : undefined} />
          {!item.isGroup && (
            <button type="button" aria-pressed={row.starred} aria-label={row.starred ? "Remove the star" : "Star this run"} onClick={onStar} className={cn("grid h-5 w-5 place-items-center", row.starred ? "text-hub-warn" : "text-muted-foreground/60 hover:text-foreground")}>
              <Star aria-hidden className={cn("h-3 w-3", row.starred && "fill-current")} />
            </button>
          )}
          {onExpand && (
            <button type="button" aria-expanded={expanded} aria-label={expanded ? "Hide the runs of this group" : "Show the runs of this group"} onClick={onExpand} className="grid h-5 w-5 place-items-center text-muted-foreground">
              {expanded ? <ChevronDown aria-hidden className="h-3.5 w-3.5" /> : <ChevronRight aria-hidden className="h-3.5 w-3.5" />}
            </button>
          )}
        </span>
      </td>
      {columns.map((column) => (
        <td key={column.id} className={cn("max-w-[260px] truncate border-b border-border/40 px-2 py-1", (column.id.startsWith("metric:") || column.id.startsWith("param:")) && "font-mono text-[11.5px]")} title={cellText(item, column)}>
          {column.id === "name" ? (
            <span className="flex items-center gap-1.5">
              <span className="truncate font-medium">{cellText(item, column)}</span>
              <Tag tone="neutral">{KIND_LABEL[row.kind]}</Tag>
              {row.verifies && <Tag tone="neutral">repeat</Tag>}
              {row.verified && <Tag tone={row.verified === "not-reproduced" ? "danger" : "success"}>{row.verified}</Tag>}
            </span>
          ) : (
            cellText(item, column)
          )}
        </td>
      ))}
      <td className="border-b border-border/40 px-2 py-1 text-right whitespace-nowrap">
        <span className="inline-flex gap-2">
          {errors && <HubButton size="xs" variant="text" onClick={() => onErrors(errors)} title="Which rows this model gets wrong, and where">Errors</HubButton>}
          <HubButton size="xs" variant="text" onClick={open}>Open</HubButton>
        </span>
      </td>
    </tr>
  );
}
