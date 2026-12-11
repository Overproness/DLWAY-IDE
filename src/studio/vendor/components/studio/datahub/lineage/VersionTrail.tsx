"use client";

// The chain the current version was built from, newest first, so a person can walk back through it from the Lineage tab.

import { useEffect, useState } from "react";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { HubButton, Panel, SectionLabel } from "../ui/hub";
import { describeVersion } from "../versionText";

export function VersionTrail({ datasetId }: { datasetId: string }) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  // A string, not the list: loading the history writes a new list each time, which would load it again for ever.
  const versionIds = useDatasetStore((s) => s.versionIdsByDataset[datasetId]?.join());
  const loadVersionHistory = useDatasetStore((s) => s.loadVersionHistory);
  const promoteVersion = useDatasetStore((s) => s.promoteVersion);
  const [history, setHistory] = useState<DatasetVersion[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadVersionHistory(datasetId).then((h) => !cancelled && setHistory(h));
    return () => {
      cancelled = true;
    };
  }, [datasetId, dataset, versionIds, loadVersionHistory]);

  if (!dataset || history.length < 2) return null;
  const byId = new Map(history.map((v) => [v.id, v]));
  const chain: DatasetVersion[] = [];
  for (let v = byId.get(dataset.currentVersionId); v && !chain.includes(v); v = v.parentVersionId ? byId.get(v.parentVersionId) : undefined) chain.push(v);
  const current = chain[0];
  const newest = history.reduce((a, b) => (b.versionNumber > a.versionNumber ? b : a));
  const goTo = (version: DatasetVersion) => {
    setError(null);
    promoteVersion(datasetId, version).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <>
      <SectionLabel>How v{current?.versionNumber} was made</SectionLabel>
      <Panel className="flex flex-col gap-1.5 px-[13px] py-[11px] text-[12px]">
        {chain.map((v) => (
          <div key={v.id} className="flex items-baseline gap-2">
            <span className="font-mono font-semibold">v{v.versionNumber}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={describeVersion(v)}>
              {describeVersion(v)}
            </span>
            {v.id === dataset.currentVersionId ? (
              <span className="font-mono text-[10px] text-primary">current</span>
            ) : (
              <HubButton variant="text" size="xs" disabled={v.status !== "ready"} onClick={() => goTo(v)}>
                Go back
              </HubButton>
            )}
          </div>
        ))}
        {current && newest.versionNumber > current.versionNumber && (
          <HubButton variant="text" size="xs" className="self-start" onClick={() => goTo(newest)}>
            Return to v{newest.versionNumber} (newest)
          </HubButton>
        )}
        {error && <span className="text-hub-danger">{error}</span>}
      </Panel>
    </>
  );
}
