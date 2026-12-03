"use client";

// For a run made by "Apply and compare" (M10): what the fix did, beside the run it was tried against. With one run on each side the difference is said as it is, not as a verdict;
// with groups of seeds, M5's comparison says whether it is more than run-to-run variation.

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { compareRuns } from "@/lib/experiments/compare";
import { groupsOf } from "@/lib/experiments/groups";
import { rowsOfProject, type RunRow } from "@/lib/experiments/index";
import { repeatBoth } from "@/lib/ml/applyAndCompare";
import { designOfRun } from "@/lib/ml/runHistory";
import { HubButton } from "../datahub/ui/hub";
import { CompareRunsDialog, useProjectTick } from "./ExperimentsPanel";

const PREFERRED = ["valLoss", "valAccuracy", "loss", "accuracy"] as const;
const lowerIsBetter = (metric: string) => metric.toLowerCase().includes("loss");
const fixed = (value: number) => (Math.abs(value) >= 10 ? value.toFixed(2) : value.toFixed(4));

export function VariantComparison({ projectId, runId, canEdit }: { projectId: string; runId: string; canEdit: boolean }) {
  const tick = useProjectTick();
  const [open, setOpen] = useState(false);
  const data = useMemo(() => {
    const training = designOfRun(projectId, runId)?.training as { compareWith?: string; compareFix?: string } | undefined;
    if (!training?.compareWith) return null;
    const rows = rowsOfProject(projectId);
    const mine = rows.find((row) => row.id === runId);
    const original = rows.find((row) => row.id === training.compareWith);
    if (!mine || !original) return null;
    const groups = groupsOf(rows);
    const groupOf = (row: RunRow) => (row.group ? (groups.find((g) => g.id === row.group) ?? null) : null);
    return { fix: training.compareFix ?? "a change", mine, original, mineGroup: groupOf(mine), originalGroup: groupOf(original) };
  }, [projectId, runId, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  const metric = PREFERRED.find((name) => data.original.metrics[name] !== undefined && data.mine.metrics[name] !== undefined);
  const grouped = (data.mineGroup?.rows.length ?? 0) > 1 && (data.originalGroup?.rows.length ?? 0) > 1;

  let text = "The two runs share no figure to compare yet.";
  if (metric && grouped) {
    const read = (name: string, rows: RunRow[]) => ({ name, values: rows.filter((r) => r.metrics[metric] !== undefined).map((r) => r.metrics[metric]), seeds: rows.filter((r) => r.metrics[metric] !== undefined).map((r) => r.seed) });
    text = compareRuns({ a: read("without it", data.originalGroup!.rows), b: read("with it", data.mineGroup!.rows), metric: { name: metric, direction: lowerIsBetter(metric) ? "lower" : "higher" }, sameSplit: false }).text;
  } else if (metric) {
    const before = data.original.metrics[metric];
    const after = data.mine.metrics[metric];
    const better = lowerIsBetter(metric) ? after < before : after > before;
    const word = Math.abs(after - before) < 1e-9 ? "unchanged" : better ? "better" : "worse";
    text = `${metric} ${fixed(before)} → ${fixed(after)}, ${word} on this run (one run each: repeat both for a stronger answer).`;
  }

  return (
    <div className="shrink-0 px-4 pb-2 text-[11.5px] leading-snug text-muted-foreground" aria-label="Compared with the run before the fix">
      <p>
        <span className="font-medium text-foreground/90">Fix tried: {data.fix}.</span> Against “{data.original.name}”: {text}
      </p>
      <span className="mt-1 flex flex-wrap gap-1.5">
        <HubButton size="xs" variant="outline" onClick={() => setOpen(true)}>Compare…</HubButton>
        {!grouped && canEdit && (
          <HubButton
            size="xs"
            variant="outline"
            title="Queues two more seeds of each design, so the comparison is over three runs each"
            onClick={() => {
              const result = repeatBoth(projectId, data.original.id, data.mine.id);
              if (result.ok) toast.success(`Queued ${result.queued} runs: three seeds of each design.`);
              else toast.error(result.reason);
            }}
          >
            Repeat both with 3 seeds
          </HubButton>
        )}
      </span>
      {open && (
        <CompareRunsDialog
          projectId={projectId}
          initialA={data.originalGroup && grouped ? `group:${data.originalGroup.id}` : `run:${data.original.id}`}
          initialB={data.mineGroup && grouped ? `group:${data.mineGroup.id}` : `run:${data.mine.id}`}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
