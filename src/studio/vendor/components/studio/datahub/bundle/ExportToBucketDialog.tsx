"use client";

// "Export to a bucket" — writes the selected datasets (their current versions) to a folder of a connected cloud bucket: as their original files, as Parquet (tables), or as one .dlway
// bundle. Straight from this browser to the bucket, with the key this browser holds. Nothing is deleted; nothing is written over unless "replace" is chosen, and by default the export
// stops, having written nothing, when a name is taken. The export runs as a background job (lib/objectStore/exportJob.ts).

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { saveConnection } from "@/lib/objectStore/connections";
import { joinKey, type BucketExportFormat } from "@/lib/objectStore/exportJob";
import { PROVIDER_LABEL } from "@/lib/objectStore/types";
import { useBucketConnections } from "@/lib/objectStore/useBucketConnections";
import { enqueueBucketExport } from "@/lib/jobs/handlers/bundleExport";
import { Callout, FieldLabel, HubButton, Segmented, hubInputClass, hubSelectClass } from "../ui/hub";

export function ExportToBucketDialog({ projectId, datasetIds, open, onClose, onStarted }: { projectId: string; datasetIds: string[]; open: boolean; onClose: () => void; onStarted?: () => void }) {
  const connections = useBucketConnections();
  const datasets = useDatasetStore((s) => s.datasets);
  const versions = useDatasetStore((s) => s.versions);
  const writable = connections.filter((c) => !c.anonymous);
  const [connectionId, setConnectionId] = useState<string>("");
  const chosen = writable.find((c) => c.id === connectionId) ?? writable.find((c) => c.allowWrites) ?? writable[0] ?? null;
  const stamp = new Date().toISOString().slice(0, 10);
  const [folderTyped, setFolderTyped] = useState<string | null>(null);
  const folder = folderTyped ?? joinKey(chosen?.writePrefix ?? "dlway-exports", stamp);
  const allTables = datasetIds.every((id) => !!versions[datasets[id]?.currentVersionId ?? ""]?.primaryAssetPath);
  const [format, setFormat] = useState<BucketExportFormat>("original");
  const [onExisting, setOnExisting] = useState<"fail" | "rename" | "replace">("fail");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const names = datasetIds.map((id) => datasets[id]?.name ?? id);
  const allowedFolder = joinKey(chosen?.writePrefix ?? "");
  const outsideAllowed = !!allowedFolder && joinKey(folder) !== allowedFolder && !joinKey(folder).startsWith(`${allowedFolder}/`);

  const allowWriting = async () => {
    if (!chosen) return;
    await saveConnection({ ...chosen, allowWrites: true }, null, { remember: true });
  };

  const start = async () => {
    if (!chosen) return;
    if (onExisting === "replace" && !confirmReplace) {
      setConfirmReplace(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      enqueueBucketExport(projectId, { bucketExport: true, connectionId: chosen.id, datasetIds, folder: joinKey(folder), format, onExisting }, `Export to ${chosen.bucket}`);
      onStarted?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[80vh] max-w-lg flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="font-display text-base">Export to a bucket</DialogTitle>
          <DialogDescription className="text-xs">
            {names.length === 1 ? names[0] : `${names.length} datasets`}, written from this browser straight to the bucket. Nothing in the bucket is deleted, and nothing is written over unless you choose to.
          </DialogDescription>
        </DialogHeader>

        {writable.length === 0 ? (
          <Callout tone="warn">No bucket connection with a key yet. Add one in Add data → Cloud bucket (a public one cannot be written to), then export again.</Callout>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <FieldLabel>bucket</FieldLabel>
              <select id="export-connection" className={hubSelectClass} value={chosen?.id ?? ""} onChange={(e) => (setConnectionId(e.target.value), setFolderTyped(null), setConfirmReplace(false))}>
                {writable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {PROVIDER_LABEL[c.provider]} · {c.bucket}
                    {c.allowWrites ? "" : " (read-only)"}
                  </option>
                ))}
              </select>
            </label>
            {chosen && !chosen.allowWrites && (
              <Callout
                tone="warn"
                actions={
                  <HubButton variant="outline" size="sm" onClick={() => void allowWriting()}>
                    Allow writing
                  </HubButton>
                }
              >
                “{chosen.name}” was connected to read. Allow writing to it? Its key must also be allowed to write ({chosen.provider === "azure" ? "a SAS with Create and Write" : chosen.provider === "gcs" ? "the Storage Object Creator role" : "s3:PutObject"}), and its CORS rule must allow PUT.
              </Callout>
            )}
            <label className="flex flex-col gap-1">
              <FieldLabel>folder</FieldLabel>
              <input id="export-folder" className={hubInputClass} value={folder} onChange={(e) => (setFolderTyped(e.target.value), setConfirmReplace(false))} placeholder="exports/2026-11" />
              {outsideAllowed && <span className="text-[11px] text-hub-danger">This connection only allows writing under {chosen?.writePrefix}/.</span>}
            </label>
            <div className="flex items-center gap-2.5 text-xs">
              <FieldLabel>as</FieldLabel>
              <Segmented<BucketExportFormat>
                size="sm"
                value={format === "parquet" && !allTables ? "original" : format}
                onChange={setFormat}
                options={[
                  { value: "original", label: "Original files" },
                  { value: "parquet", label: "Parquet", disabled: !allTables, title: allTables ? "Each table as one Parquet file" : "Only tables can be written as Parquet" },
                  { value: "bundle", label: ".dlway bundle", title: "One file with the versions, recipes, schema and structure; import it into any DLWAY project" },
                ]}
              />
            </div>
            <div className="flex items-center gap-2.5 text-xs">
              <FieldLabel>if a name is taken</FieldLabel>
              <Segmented<"fail" | "rename" | "replace">
                size="sm"
                value={onExisting}
                onChange={(v) => (setOnExisting(v), setConfirmReplace(false))}
                options={[
                  { value: "fail", label: "Stop, write nothing" },
                  { value: "rename", label: "Number the new file" },
                  { value: "replace", label: "Replace it" },
                ]}
              />
            </div>
            {confirmReplace && <Callout tone="danger">Replacing writes over files in the bucket, and a bucket without versioning keeps no copy of what was there. Press Export again to go ahead.</Callout>}
            {error && <Callout tone="danger">{error}</Callout>}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
          <HubButton variant="outline" onClick={onClose}>
            Cancel
          </HubButton>
          <HubButton variant="gradient" busy={busy} disabled={!chosen || !chosen.allowWrites || outsideAllowed || busy} onClick={() => void start()}>
            {confirmReplace ? "Export and replace" : "Export"}
          </HubButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
