"use client";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Callout, HubButton, hubInputClass } from "@/components/studio/datahub/ui/hub";
import { formatRelativeTime } from "@/components/studio/datahub/ui/format";
import { DEFAULT_KEEP_NEWEST, MAX_KEEP_NEWEST, type CompactionPlan, type CompactionResult } from "@/lib/pipelines/catalogue/compaction";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface Props {
  projectId: string;
  table: { datasetId: string; name: string };
  onClose: (changed: boolean) => void;
}

/** Shows which old versions of a table can be removed and which stay (with why), and removes the removable ones once confirmed. */
export function CompactTableDialog({ projectId, table, onClose }: Props) {
  const [keepText, setKeepText] = useState(String(DEFAULT_KEEP_NEWEST));
  const keepNewest = Math.max(1, Math.min(MAX_KEEP_NEWEST, Math.floor(Number(keepText)) || 1));
  const [planned, setPlanned] = useState<{ key: string; plan: CompactionPlan | null; error?: string } | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CompactionResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const key = `${table.datasetId}:${keepNewest}:${result ? "done" : "open"}`;

  useEffect(() => {
    let cancelled = false;
    void import("@/lib/pipelines/catalogue/compaction")
      .then((m) => m.planCompaction(projectId, table.datasetId, { keepNewest }))
      .then((plan) => {
        if (!cancelled) setPlanned({ key, plan });
      })
      .catch((err) => {
        if (!cancelled) setPlanned({ key, plan: null, error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, table.datasetId, keepNewest, key]);

  const current = planned && planned.key === key ? planned : null;
  const plan = current?.plan ?? null;

  const remove = async () => {
    if (!plan || plan.removable.length === 0 || !understood) return;
    setBusy(true);
    setFailure(null);
    try {
      const { applyCompaction } = await import("@/lib/pipelines/catalogue/compaction");
      setResult(await applyCompaction(projectId, table.datasetId, plan.removable.map((v) => v.id), { keepNewest }));
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(!!result && result.removed > 0)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Compact “{table.name}”</DialogTitle>
          <DialogDescription>
            Every run that rewrites this table adds a whole new version. This removes old versions nothing refers to, no pipeline, run in the history, model, evaluation or dashboard, and gives their storage back. The
            table&rsquo;s current version and the newest few always stay. Removing is permanent.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <>
            <Callout tone={result.removed > 0 ? "success" : "warn"}>
              {result.removed > 0 ? `Removed ${result.removed} version${result.removed === 1 ? "" : "s"} and gave back ${formatBytes(result.freedBytes)}.` : "Nothing was removed."}
              {result.spared > 0 ? ` ${result.spared} ${result.spared === 1 ? "was" : "were"} spared because something began to use ${result.spared === 1 ? "it" : "them"} after this list was made.` : ""}
            </Callout>
            <div className="flex justify-end">
              <HubButton variant="gradient" size="md" onClick={() => onClose(result.removed > 0)}>
                Done
              </HubButton>
            </div>
          </>
        ) : (
          <>
            <label className="block max-w-xs text-[11px] text-muted-foreground">
              Always keep the newest
              <input aria-label="Versions to always keep" type="number" min={1} max={MAX_KEEP_NEWEST} className={`${hubInputClass} mt-0.5`} value={keepText} onChange={(e) => setKeepText(e.target.value)} disabled={busy} />
            </label>

            {!current ? (
              <p className="text-xs text-muted-foreground">Working out what can go…</p>
            ) : current.error ? (
              <Callout tone="danger">{current.error}</Callout>
            ) : plan ? (
              <>
                <p className="text-xs" data-testid="compaction-summary">
                  {plan.removable.length === 0 ? (
                    <>Nothing can be removed: all {plan.kept.length} version{plan.kept.length === 1 ? "" : "s"} are the newest, current, or still used.</>
                  ) : (
                    <>
                      <strong>{plan.removable.length}</strong> version{plan.removable.length === 1 ? "" : "s"} can be removed, giving back about <strong>{formatBytes(plan.reclaimableBytes)}</strong>;{" "}
                      <strong>{plan.kept.length}</strong> stay.
                    </>
                  )}
                </p>
                <div className="grid max-h-[40vh] gap-3 overflow-auto md:grid-cols-2">
                  <section aria-label="Versions that stay">
                    <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Stay</h3>
                    <ul className="space-y-1 text-xs">
                      {plan.kept.map((k) => (
                        <li key={k.version.id} className="rounded border border-border px-2 py-1">
                          <span className="font-medium">v{k.version.versionNumber}</span> <span className="text-muted-foreground">{formatRelativeTime(k.version.createdAt)}</span>
                          <div className="text-[10px] leading-snug text-muted-foreground">{k.reasons.join(" · ")}</div>
                        </li>
                      ))}
                    </ul>
                  </section>
                  <section aria-label="Versions that would be removed">
                    <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Would be removed</h3>
                    {plan.removable.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">None.</p>
                    ) : (
                      <ul className="space-y-1 text-xs">
                        {plan.removable.map((v) => (
                          <li key={v.id} className="rounded border border-border px-2 py-1">
                            <span className="font-medium">v{v.versionNumber}</span> <span className="text-muted-foreground">{formatRelativeTime(v.createdAt)}</span>
                            <div className="text-[10px] text-muted-foreground">
                              {v.stats.rowCount === null ? "no data" : `${v.stats.rowCount.toLocaleString()} rows`} · {formatBytes(v.stats.totalBytes)}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
                {failure && <Callout tone="danger">{failure}</Callout>}
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} disabled={busy || plan.removable.length === 0} />
                  I understand removed versions can&rsquo;t be brought back.
                </label>
                <div className="flex justify-end gap-2">
                  <HubButton variant="outline" size="md" onClick={() => onClose(false)} disabled={busy}>
                    Cancel
                  </HubButton>
                  <HubButton variant="gradient" size="md" disabled={busy || !understood || plan.removable.length === 0} onClick={() => void remove()}>
                    {busy ? "Removing…" : `Remove ${plan.removable.length} version${plan.removable.length === 1 ? "" : "s"}`}
                  </HubButton>
                </div>
              </>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
