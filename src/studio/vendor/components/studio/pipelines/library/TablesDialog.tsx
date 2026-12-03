"use client";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Dot } from "@/components/studio/datahub/ui/hub";
import { formatRelativeTime } from "@/components/studio/datahub/ui/format";
import { CompactTableDialog } from "./CompactTableDialog";
import type { PipelineTable, TableState } from "@/lib/pipelines/catalogue/tables";

const TONE: Record<TableState, "success" | "warn" | "danger" | "neutral"> = { fresh: "success", ok: "neutral", stale: "warn", failed: "danger", never: "neutral" };
const LABEL: Record<TableState, string> = { fresh: "Fresh", ok: "Refreshed", stale: "Stale", failed: "Refresh failed", never: "Not filled yet" };

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "Tables": the datasets pipelines keep up to date, with their key, size, when a run last refreshed them and whether that is recent enough. */
export function TablesButton({ projectId, onOpen }: { projectId: string; onOpen: (definitionId: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground">
        Tables
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Tables kept up to date by pipelines</DialogTitle>
            <DialogDescription>
              Every dataset a pipeline step writes to as its own output. A table is fresh when a run that succeeded refreshed it within two of its pipeline&rsquo;s scheduled runs; a refresh that fails never removes
              what was already there, so the table stays readable.
            </DialogDescription>
          </DialogHeader>
          {open && (
            <TablesBody
              projectId={projectId}
              onOpen={(id) => {
                setOpen(false);
                onOpen(id);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function TablesBody({ projectId, onOpen }: { projectId: string; onOpen: (definitionId: string) => void }) {
  const [state, setState] = useState<{ projectId: string; tables: PipelineTable[] } | null>(null);
  // The table being compacted, and a counter that makes the list read again once a compaction has changed it.
  const [compacting, setCompacting] = useState<PipelineTable | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void import("@/lib/pipelines/catalogue/tables")
      .then((m) => m.listPipelineTables(projectId))
      .then((tables) => {
        if (!cancelled) setState({ projectId, tables });
      })
      .catch(() => {
        if (!cancelled) setState({ projectId, tables: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, reload]);

  if (!state || state.projectId !== projectId) return <p className="text-xs text-muted-foreground">Reading tables…</p>;
  if (state.tables.length === 0) {
    return <p className="text-xs text-muted-foreground">No pipeline has written a table yet. A step that produces data (a recipe, New Rows, Upsert Rows, Fetch from URL…) creates one the first time it runs.</p>;
  }

  return (
    <div className="max-h-[55vh] overflow-auto rounded-md border border-border" aria-label="Tables kept up to date by pipelines">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-card text-[10px] uppercase tracking-wider text-muted-foreground">
          <tr>
            <th className="px-2.5 py-1.5">Table</th>
            <th className="px-2.5 py-1.5">Kept by</th>
            <th className="px-2.5 py-1.5">Key</th>
            <th className="px-2.5 py-1.5 text-right">Rows</th>
            <th className="px-2.5 py-1.5 text-right">Size</th>
            <th className="px-2.5 py-1.5 text-right">Versions</th>
            <th className="px-2.5 py-1.5">Last refreshed</th>
            <th className="px-2.5 py-1.5">Status</th>
            <th className="px-2.5 py-1.5" aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {state.tables.map((t) => (
            <tr key={t.datasetId} className="border-t border-border align-top">
              <td className="px-2.5 py-1.5 font-medium">{t.name}</td>
              <td className="px-2.5 py-1.5">
                {t.definitionName ? (
                  <button type="button" className="text-left text-primary hover:underline" onClick={() => onOpen(t.definitionId)}>
                    {t.definitionName}
                  </button>
                ) : (
                  <span className="text-muted-foreground">a pipeline that was deleted</span>
                )}
                <div className="text-[10px] text-muted-foreground">
                  {t.stepLabel}
                  {t.schedule ? ` · runs ${t.schedule}` : ""}
                </div>
              </td>
              <td className="px-2.5 py-1.5 text-muted-foreground">{t.keyColumns.length > 0 ? t.keyColumns.join(", ") : "-"}</td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">{t.rows === null ? "-" : t.rows.toLocaleString()}</td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">{formatBytes(t.bytes)}</td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">{t.versions}</td>
              <td className="px-2.5 py-1.5 text-muted-foreground">{t.lastRefreshedAt ? formatRelativeTime(t.lastRefreshedAt) : "never"}</td>
              <td className="px-2.5 py-1.5">
                <span className="flex items-center gap-1.5 font-medium">
                  <Dot tone={TONE[t.state]} />
                  {LABEL[t.state]}
                </span>
                <div className="mt-0.5 max-w-[16rem] text-[10px] leading-snug text-muted-foreground">{t.detail}</div>
              </td>
              <td className="px-2.5 py-1.5">
                <button
                  type="button"
                  disabled={t.versions < 2}
                  onClick={() => setCompacting(t)}
                  title={t.versions < 2 ? "There is only one version." : "Remove old versions nothing refers to"}
                  className="rounded-md border border-border px-2 py-1 text-[11px] hover:bg-foreground/[0.05] disabled:opacity-50"
                >
                  Compact…
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {compacting && (
        <CompactTableDialog
          projectId={projectId}
          table={compacting}
          onClose={(changed) => {
            setCompacting(null);
            if (changed) setReload((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
