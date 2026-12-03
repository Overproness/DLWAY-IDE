// governance/AssetWarningsBanner.tsx
// The warnings of the datasets a dashboard reads, shown above it: what an owner said (deprecated, stale, a note), what lineage found (something it was made from has changed) and a sensitive label.
// Naming the dataset and saying why, so nobody takes numbers from a deprecated table without knowing it.
import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { governanceOf, warningsOf, type ShownWarning } from "@/lib/governance/assets";
import { effectiveLabelOf } from "@/lib/governance/assets";
import { getActiveProjectId, getAsset, subscribeProject } from "@/lib/project-store";

export interface DatasetWarning extends ShownWarning {
  assetId: string;
  assetName: string;
}

/** The warnings on some assets of a project, one list. */
export function warningsForAssets(projectId: string, assetIds: readonly string[]): DatasetWarning[] {
  const out: DatasetWarning[] = [];
  for (const id of new Set(assetIds)) {
    const asset = getAsset(id, projectId);
    if (!asset) continue;
    for (const w of warningsOf(governanceOf(id, projectId), asset, effectiveLabelOf(projectId, id))) out.push({ ...w, assetId: id, assetName: asset.name });
  }
  return out;
}

export function AssetWarningsBanner({ assetIds }: { assetIds: readonly string[] }) {
  const [tick, setTick] = useState(0);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  useEffect(() => subscribeProject(() => setTick((t) => t + 1)), []);
  void tick;
  const projectId = getActiveProjectId();
  if (!projectId) return null;
  const warnings = warningsForAssets(projectId, assetIds).filter((w) => !dismissed.has(`${w.assetId}:${w.kind}:${w.note}`));
  if (warnings.length === 0) return null;
  return (
    <div role="status" aria-label="Warnings about the data" className="flex flex-wrap items-start gap-2 border-b border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs" data-testid="asset-warnings">
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
      <ul className="flex-1 space-y-0.5">
        {warnings.map((w) => (
          <li key={`${w.assetId}:${w.kind}:${w.note}`}>
            <b>{w.assetName}</b> is {w.kind === "custom" ? "marked" : w.kind}: {w.note}
            {w.by ? <span className="text-muted-foreground"> ({w.by})</span> : null}
          </li>
        ))}
      </ul>
      <button className="text-muted-foreground hover:text-foreground" onClick={() => setDismissed(new Set([...dismissed, ...warnings.map((w) => `${w.assetId}:${w.kind}:${w.note}`)]))}>
        Dismiss
      </button>
    </div>
  );
}
