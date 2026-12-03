"use client";

// "Export bundle" — picks which versions of each selected dataset go into a .dlway file (all by
// default), shows the real size of that selection (blobs shared between versions count once), and
// where it will be saved. The export itself runs as a background job.

import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { bundleFileName, canPickSaveFile, chooseBundleTarget, listExportableVersions, type BundleTarget, type ExportableVersion } from "@/lib/dataHub/bundle/exportBundle";
import { BUNDLE_MAX_BYTES } from "@/lib/dataHub/bundle/format";
import { canUseFolderAccess, ensureSubdirectory, getProjectFolder } from "@/lib/dataHub/bundle/projectFolder";
import { enqueueBundleExport } from "@/lib/jobs/handlers/bundleExport";
import { cn } from "@/lib/utils";
import { Callout, HubButton, LoadingMessage, SectionLabel, Segmented } from "../ui/hub";
import { formatBytes, formatVersionDate } from "../ui/format";

const GIT_LARGE_FILE_BYTES = 100 * 1024 * 1024;

export function ExportBundleDialog({ projectId, datasetIds, open, onClose, onStarted }: { projectId: string; datasetIds: string[]; open: boolean; onClose: () => void; onStarted?: (fileName: string) => void }) {
  const datasets = useDatasetStore((s) => s.datasets);
  const [versionsByDataset, setVersionsByDataset] = useState<Record<string, ExportableVersion[]> | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [destination, setDestination] = useState<"choose" | "project" | "download">("choose");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const idsKey = datasetIds.join("|");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const loaded: Record<string, ExportableVersion[]> = {};
      for (const id of idsKey.split("|").filter(Boolean)) loaded[id] = await listExportableVersions(id).catch(() => []);
      if (cancelled) return;
      setVersionsByDataset(loaded);
      setSelected(new Set(Object.values(loaded).flatMap((list) => list.map((v) => v.version.id))));
      setError(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, idsKey]);

  // Versions often share files; each blob counts once, as it will in the bundle.
  const totalBytes = useMemo(() => {
    const blobs = new Map<string, number>();
    for (const list of Object.values(versionsByDataset ?? {})) {
      for (const v of list) if (selected.has(v.version.id)) for (const b of v.blobs) blobs.set(b.hash, b.size);
    }
    return [...blobs.values()].reduce((sum, n) => sum + n, 0);
  }, [versionsByDataset, selected]);

  const names = datasetIds.map((id) => datasets[id]?.name ?? id);
  const fileName = bundleFileName(names);
  const archived = datasetIds.filter((id) => datasets[id]?.archive);
  const emptyDatasets = versionsByDataset ? datasetIds.filter((id) => !(versionsByDataset[id] ?? []).some((v) => selected.has(v.version.id))) : [];
  const folderAvailable = canUseFolderAccess();

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const start = async () => {
    setError(null);
    setStarting(true);
    try {
      let target: BundleTarget | null;
      if (destination === "project") {
        const folder = await getProjectFolder(projectId, { prompt: true });
        if (!folder) {
          setError("DLWAY needs access to the project folder to save there. Choose a location instead, or allow access.");
          return;
        }
        target = { kind: "directory", dir: await ensureSubdirectory(folder, [".dlway", "bundles"]), name: fileName };
      } else if (destination === "download") {
        target = { kind: "download", name: fileName };
      } else {
        target = await chooseBundleTarget(fileName);
      }
      if (!target) return;
      const selections = datasetIds.map((id) => ({ datasetId: id, versionIds: (versionsByDataset?.[id] ?? []).filter((v) => selected.has(v.version.id)).map((v) => v.version.id) }));
      enqueueBundleExport(projectId, { selections, fileName }, target);
      onStarted?.(fileName);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[80vh] max-w-xl flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="font-display text-base">Export bundle</DialogTitle>
          <DialogDescription className="text-xs">
            A .dlway file with the versions you pick, their files, recipes, schema and structure. Import it into any DLWAY project, or commit it to the project&apos;s repo.
          </DialogDescription>
        </DialogHeader>

        {!versionsByDataset ? (
          <LoadingMessage>Reading versions…</LoadingMessage>
        ) : (
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
            {datasetIds.map((id) => {
              const list = versionsByDataset[id] ?? [];
              const allOn = list.length > 0 && list.every((v) => selected.has(v.version.id));
              return (
                <div key={id} className="flex flex-col gap-1.5">
                  <SectionLabel
                    right={
                      <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            for (const v of list) {
                              if (allOn) next.delete(v.version.id);
                              else next.add(v.version.id);
                            }
                            return next;
                          })
                        }
                      >
                        {allOn ? "none" : "all"}
                      </button>
                    }
                  >
                    {datasets[id]?.name ?? id}
                  </SectionLabel>
                  {list.map(({ version, bytes }) => (
                    <label key={version.id} htmlFor={`export-${version.id}`} className={cn("flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-xs", selected.has(version.id) ? "border-primary/40 bg-primary/[0.05]" : "border-border")}>
                      <input id={`export-${version.id}`} type="checkbox" checked={selected.has(version.id)} onChange={() => toggle(version.id)} className="accent-[hsl(var(--primary))]" />
                      <span className="font-mono font-semibold">v{version.versionNumber}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{version.label ?? (version.recipeRef ? "transform recipe" : version.createdBy)}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">{formatVersionDate(version.createdAt)}</span>
                      <span className="w-16 text-right font-mono text-[11px]">{formatBytes(bytes)}</span>
                    </label>
                  ))}
                  {list.length === 0 && <span className="text-xs text-muted-foreground">No versions found.</span>}
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <div className="flex items-center gap-2.5 text-xs">
            <span className="text-muted-foreground">Save to</span>
            <Segmented
              size="sm"
              value={destination}
              onChange={setDestination}
              options={[
                { value: "choose", label: canPickSaveFile() ? "Choose location…" : "Downloads" },
                ...(canPickSaveFile() ? [{ value: "download" as const, label: "Downloads" }] : []),
                { value: "project", label: "Project folder", disabled: !folderAvailable },
              ]}
            />
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">
              {fileName} · {formatBytes(totalBytes)}
            </span>
          </div>
          {destination === "project" && <span className="text-[11px] text-muted-foreground">Saved as .dlway/bundles/{fileName} inside the project folder.</span>}
          {(destination === "download" || (!canPickSaveFile() && destination === "choose")) && <span className="text-[11px] text-muted-foreground">Downloads builds the file in memory, so very large bundles may fail. Choose a location to stream straight to disk.</span>}
          {totalBytes > GIT_LARGE_FILE_BYTES && <Callout tone="warn">Over 100 MB: GitHub rejects files this large unless the repo uses Git LFS.</Callout>}
          {totalBytes > BUNDLE_MAX_BYTES && <Callout tone="danger">A bundle can hold at most 4 GB. Deselect some versions.</Callout>}
          {archived.length > 0 && <Callout tone="warn">{archived.map((id) => datasets[id]?.name).join(", ")} {archived.length === 1 ? "is" : "are"} archived to disk. Restore first to export.</Callout>}
          {error && <Callout tone="danger">{error}</Callout>}
          <div className="flex justify-end gap-2">
            <HubButton variant="ghost" onClick={onClose}>
              Cancel
            </HubButton>
            <HubButton
              variant="gradient"
              busy={starting}
              disabled={starting || !versionsByDataset || emptyDatasets.length > 0 || archived.length > 0 || totalBytes > BUNDLE_MAX_BYTES}
              title={emptyDatasets.length > 0 ? "Pick at least one version of each dataset" : undefined}
              onClick={() => void start()}
            >
              Export bundle
            </HubButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
