"use client";

// What the Runs tab gains from the experiment tracker (M5): tags, a note and a star on a run; the mean and 95% interval of a group of runs that repeat one experiment with other seeds; and a
// dialog that answers "is A really better than B?" for two runs or two groups, with the difference and its interval first (lib/experiments/compare.ts).

import { useEffect, useMemo, useState } from "react";
import { Star } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { annotateRun } from "@/lib/experiments/annotations";
import { compareRuns, type Comparison } from "@/lib/experiments/compare";
import { groupStat, groupsOf, isUnitMetric, metricOfGroup, type RunGroup } from "@/lib/experiments/groups";
import { rowsOfProject, tagsOf, type RunRow } from "@/lib/experiments/index";
import { sameRowsOf, type SameRows } from "@/lib/experiments/sameRows";
import { lowerIsBetter } from "@/lib/experiments/table";
import { getAsset, subscribeProject } from "@/lib/project-store";
import { cn } from "@/lib/utils";
import { HubButton, Tag } from "../datahub/ui/hub";
import { SelectField } from "../research/kit";
import { MicroLabel } from "./ui";

/** Re-reads when the project changes (an annotation is a change to it). */
export function useProjectTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => subscribeProject(() => setTick((value) => value + 1)), []);
  return tick;
}

const fixed = (value: number) => (Math.abs(value) >= 100 ? value.toFixed(1) : value.toFixed(4));

/** Tags, a note and a star for one run. */
export function RunAnnotations({ projectId, runId, canEdit }: { projectId: string; runId: string; canEdit: boolean }) {
  const tick = useProjectTick();
  const metadata = getAsset(runId, projectId)?.metadata ?? {};
  const tags = Array.isArray(metadata.tags) ? (metadata.tags as string[]) : [];
  const starred = metadata.starred === true;
  const stored = typeof metadata.note === "string" ? metadata.note : "";
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const all = useMemo(() => tagsOf(rowsOfProject(projectId)), [projectId, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const addTag = (text: string) => {
    const tag = text.trim();
    if (!tag) return;
    annotateRun(projectId, runId, { tags: [...tags, tag] });
    setDraft("");
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-4 pb-2" aria-label="Tags and notes">
      <button
        type="button"
        disabled={!canEdit}
        aria-pressed={starred}
        aria-label={starred ? "Remove the star" : "Star this run"}
        title={starred ? "Starred" : "Star this run to find it again"}
        onClick={() => annotateRun(projectId, runId, { starred: !starred })}
        className={cn("grid h-6 w-6 place-items-center rounded-md hover:bg-foreground/[0.06] disabled:opacity-50", starred ? "text-hub-warn" : "text-muted-foreground")}
      >
        <Star aria-hidden className={cn("h-3.5 w-3.5", starred && "fill-current")} />
      </button>
      {tags.map((tag) => (
        <button key={tag} type="button" disabled={!canEdit} title={`Remove the tag ${tag}`} onClick={() => annotateRun(projectId, runId, { tags: tags.filter((t) => t !== tag) })} className="disabled:cursor-default">
          <Tag tone="neutral">{tag} ×</Tag>
        </button>
      ))}
      {canEdit && (
        <>
          <input
            value={draft}
            list={`run-tags-${runId}`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && addTag(draft)}
            onBlur={() => addTag(draft)}
            placeholder="add a tag"
            aria-label="Add a tag"
            className="h-6 w-28 rounded-md border border-border bg-transparent px-2 font-mono text-[11px] outline-none focus:border-primary"
          />
          <datalist id={`run-tags-${runId}`}>
            {all.filter((tag) => !tags.includes(tag)).map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>
          <input
            value={note ?? stored}
            onChange={(event) => setNote(event.target.value)}
            onBlur={() => {
              if (note !== null && note !== stored) annotateRun(projectId, runId, { note });
              setNote(null);
            }}
            placeholder="a note"
            aria-label="A note on this run"
            className="h-6 min-w-[8rem] flex-1 rounded-md border border-border bg-transparent px-2 text-[11.5px] outline-none focus:border-primary"
          />
        </>
      )}
      {!canEdit && stored && <span className="text-[11.5px] text-muted-foreground">{stored}</span>}
    </div>
  );
}

/** For a run that is one of a group: the group's mean and interval on the figure the run list shows. */
export function GroupSummary({ projectId, runId }: { projectId: string; runId: string }) {
  const tick = useProjectTick();
  const group = useMemo(() => {
    const rows = rowsOfProject(projectId);
    const mine = rows.find((row) => row.id === runId);
    return mine?.group ? (groupsOf(rows).find((g) => g.id === mine.group) ?? null) : null;
  }, [projectId, runId, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!group || group.rows.length < 2) return null;
  const metric = group.rows.some((row) => row.metrics.valAccuracy !== undefined) ? "valAccuracy" : group.rows.some((row) => row.metrics.valLoss !== undefined) ? "valLoss" : "loss";
  const stat = groupStat(metricOfGroup(group, metric).values, { unit: isUnitMetric(metric) });
  if (!stat) return null;
  return (
    <p className="shrink-0 px-4 pb-2 text-[11.5px] leading-snug text-muted-foreground">
      <span className="font-medium text-foreground/90">One of {group.rows.length} runs of this experiment</span> (seeds {group.seeds.filter((s) => s !== null).join(", ")}): {metric} {fixed(stat.mean)}
      {stat.low !== null && stat.high !== null ? ` (95% CI ${fixed(stat.low)} to ${fixed(stat.high)})` : ""}{stat.caution ? `, ${stat.caution}` : ""}.
    </p>
  );
}

interface Choice {
  id: string;
  label: string;
  rows: RunRow[];
  group: RunGroup | null;
}

/** Whether every run of both sides drew its hold-out from one seed. */
const sharesSplit = (a: Choice, b: Choice): boolean => {
  const seeds = [...a.rows, ...b.rows].map((row) => row.params.splitSeed);
  return seeds[0] !== undefined && seeds.every((seed) => seed === seeds[0]);
};

/** "Is A really better than B?" for two runs or two groups of the same project. The Experiments view passes every run it shows (Research runs too); the Runs tab has the project's training runs. */
export function CompareRunsDialog({ projectId, onClose, runs, initialA, initialB }: { projectId: string; onClose: () => void; runs?: RunRow[]; initialA?: string; initialB?: string }) {
  const rows = useMemo(() => (runs ?? rowsOfProject(projectId)).filter((row) => row.status === "completed" && !row.verifies), [projectId, runs]);
  const choices = useMemo<Choice[]>(() => {
    const groups = groupsOf(rows);
    const inGroup = new Set(groups.flatMap((g) => g.rows.map((r) => r.id)));
    return [
      ...groups.filter((g) => g.rows.length >= 2).map((group) => ({ id: `group:${group.id}`, label: `${group.name}: ${group.rows.length} runs (seeds ${group.seeds.filter((s) => s !== null).join(", ")})`, rows: group.rows, group })),
      ...rows.filter((row) => !inGroup.has(row.id)).map((row) => ({ id: `run:${row.id}`, label: `${row.name}, 1 run${row.seed !== null ? ` (seed ${row.seed})` : ""}`, rows: [row], group: null })),
    ];
  }, [rows]);
  const [a, setA] = useState(initialA && choices.some((c) => c.id === initialA) ? initialA : (choices[0]?.id ?? ""));
  const [b, setB] = useState(initialB && choices.some((c) => c.id === initialB) ? initialB : (choices[1]?.id ?? ""));
  const choiceA = choices.find((c) => c.id === a);
  const choiceB = choices.find((c) => c.id === b);
  const metrics = useMemo(() => {
    const shared = (choiceA?.rows ?? []).flatMap((r) => Object.keys(r.metrics)).filter((m) => (choiceB?.rows ?? []).some((r) => r.metrics[m] !== undefined));
    return [...new Set(shared)];
  }, [choiceA, choiceB]);
  const [chosenMetric, setMetric] = useState("");
  const preferred = ["testAccuracy", "test.accuracy", "valAccuracy", "accuracy", "testRmse"].find((name) => metrics.includes(name));
  const metric = metrics.includes(chosenMetric) ? chosenMetric : (preferred ?? metrics[0] ?? "");

  // The rows both sides answered are read from the evaluations their models kept, which takes a moment.
  const pairKey = choiceA && choiceB && metric && choiceA.id !== choiceB.id ? `${choiceA.id}|${choiceB.id}|${metric}` : null;
  const [paired, setPaired] = useState<{ key: string; value: SameRows } | null>(null);
  useEffect(() => {
    if (!pairKey || !choiceA || !choiceB) return;
    let live = true;
    sameRowsOf(projectId, choiceA.rows, choiceB.rows, metric)
      .catch((error: unknown): SameRows => ({ rows: null, note: `On the same rows: the kept answers could not be read (${error instanceof Error ? error.message : String(error)}).` }))
      .then((value) => live && setPaired({ key: pairKey, value }));
    return () => {
      live = false;
    };
  }, [projectId, pairKey, choiceA, choiceB, metric]);
  const same = paired && paired.key === pairKey ? paired.value : null;

  const result: Comparison | null = useMemo(() => {
    if (!choiceA || !choiceB || !metric || choiceA.id === choiceB.id || !same) return null;
    const read = (choice: Choice) => {
      const values: number[] = [];
      const seeds: (number | null)[] = [];
      for (const row of choice.rows) if (row.metrics[metric] !== undefined) {
        values.push(row.metrics[metric]);
        seeds.push(row.seed);
      }
      return { name: choice.group?.name ?? choice.rows[0].name, values, seeds };
    };
    // Runs are paired by seed only when every run on both sides held out the same rows (a shared split seed); else each seed changed the split too, and the two sets of runs are compared.
    return compareRuns({ a: read(choiceA), b: read(choiceB), metric: { name: metric, direction: lowerIsBetter(metric) ? "lower" : "higher" }, sameSplit: sharesSplit(choiceA, choiceB), ...(same.rows ? { rows: same.rows } : { rowsNote: same.note }) });
  }, [choiceA, choiceB, metric, same]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[640px] gap-0 overflow-hidden rounded-[14px] border-border bg-background p-0 sm:rounded-[14px]">
        <div className="border-b border-border/70 px-5 pb-3.5 pt-4 pr-12">
          <DialogTitle className="font-display text-[15px] font-semibold tracking-tight">Is A really better than B?</DialogTitle>
          <DialogDescription className="mt-1 text-[12.5px] leading-snug text-muted-foreground">
            Two runs, or two groups of runs, and one number. The difference comes first, with its 95% interval; “better” is said only when the difference is larger than the variation from run to run.
          </DialogDescription>
        </div>
        <div className="space-y-3 px-5 py-4">
          {choices.length < 2 ? (
            <p className="text-[12.5px] text-muted-foreground">There are fewer than two runs or groups to compare. Choose 3 or 5 under Runs in Training settings to repeat a run with other seeds.</p>
          ) : (
            <>
              <div className="grid grid-cols-[28px_minmax(0,1fr)] items-center gap-x-2 gap-y-2 text-[12.5px]">
                <MicroLabel>A</MicroLabel>
                <SelectField value={a} onChange={(event) => setA(event.target.value)} aria-label="A">
                  {choices.map((choice) => (
                    <option key={choice.id} value={choice.id}>{choice.label}</option>
                  ))}
                </SelectField>
                <MicroLabel>B</MicroLabel>
                <SelectField value={b} onChange={(event) => setB(event.target.value)} aria-label="B">
                  {choices.map((choice) => (
                    <option key={choice.id} value={choice.id}>{choice.label}</option>
                  ))}
                </SelectField>
                <MicroLabel>on</MicroLabel>
                <SelectField value={metric} onChange={(event) => setMetric(event.target.value)} aria-label="Metric">
                  {metrics.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </SelectField>
              </div>
              {result ? (
                <div className="space-y-2 rounded-lg border border-border/70 p-3">
                  <div className="flex items-center gap-2">
                    <Tag tone={result.verdict === "no-reliable-difference" ? "neutral" : "success"} filled>
                      {result.verdict === "a-better" ? "A is better" : result.verdict === "b-better" ? "B is better" : "No reliable difference"}
                    </Tag>
                  </div>
                  <p className="text-[12.5px] leading-snug text-foreground/90">{result.text}</p>
                  {result.notes.length > 0 && <p className="text-[11.5px] leading-snug text-muted-foreground">{result.notes.join(" ")}</p>}
                  <p className="text-[11.5px] leading-snug text-muted-foreground">
                    {same?.rows ? `${same.note} ` : ""}
                    {sharesSplit(choiceA!, choiceB!) ? "Every run held out the same rows, so runs with the same seed are paired." : "Across seeds, each seed changed the rows held out as well as the starting weights, so that part compares the two sets of runs, not run against run."}
                  </p>
                </div>
              ) : (
                <p className="text-[12.5px] text-muted-foreground">{pairKey && !same ? "Reading each run's answers…" : "Choose two different runs or groups, and a number they both have."}</p>
              )}
            </>
          )}
        </div>
        <div className="flex justify-end border-t border-border/70 px-5 py-3">
          <HubButton onClick={onClose}>Close</HubButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
