"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import type { SaveFilesAdapterConfig } from "@/lib/pipelines/adapters/saveFilesAdapter";
import type { SaveToBucketAdapterConfig } from "@/lib/pipelines/adapters/saveToBucketAdapter";
import { BucketConnectionsDialog, useBucketConnections } from "./BucketConnectionsDialog";
import { SaveFilesForm } from "./SaveFilesForm";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

export function SaveToBucketForm({ config, connectedPorts, update }: { config: SaveToBucketAdapterConfig; connectedPorts: string[]; update: (config: SaveToBucketAdapterConfig) => void }) {
  const connections = useBucketConnections();
  const [managing, setManaging] = useState(false);
  const chosen = connections.find((c) => c.id === config.connectionId);

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Saves what is connected into a cloud bucket: the same files, in the same formats, as Save Files makes, sent from this browser straight to the bucket. The access key stays on this device and is not part of the pipeline.
      </p>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="bucket-connection">Bucket</FieldLabel>
        <div className="flex gap-1.5">
          <select id="bucket-connection" className={`${hubSelectClass} min-w-0 flex-1`} value={config.connectionId} onChange={(e) => update({ ...config, connectionId: e.target.value })}>
            <option value="">Choose a bucket…</option>
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.bucket})
              </option>
            ))}
            {config.connectionId && !chosen && <option value={config.connectionId}>(not in this browser)</option>}
          </select>
          <Button size="sm" variant="outline" onClick={() => setManaging(true)}>
            Manage…
          </Button>
        </div>
        {config.connectionId && !chosen && <p className="text-[11px] text-destructive">This pipeline names a bucket that is not saved in this browser. Connections are kept on the device that made them: add it here, or choose another.</p>}
        {chosen && !chosen.allowWrites && <p className="text-[11px] text-destructive">{chosen.name} is not set to allow pipelines to write. Open Manage… and turn it on.</p>}
        {chosen?.allowWrites && chosen.writePrefix && <p className="text-[10px] text-muted-foreground">Pipelines may write under {chosen.writePrefix}/ here.</p>}
      </div>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="bucket-folder">Folder in the bucket</FieldLabel>
        <Input id="bucket-folder" value={config.prefix} onChange={(e) => update({ ...config, prefix: e.target.value })} placeholder="exports/weekly" className="h-8 text-xs" maxLength={400} />
        <p className="text-[10px] text-muted-foreground">Part of each file&rsquo;s name in the bucket; there is no folder to create. Empty puts them at the top.</p>
      </div>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="bucket-existing">If a file with the same name is already there</FieldLabel>
        <select id="bucket-existing" className={`${hubSelectClass} w-full`} value={config.onExisting} onChange={(e) => update({ ...config, onExisting: e.target.value as SaveToBucketAdapterConfig["onExisting"] })}>
          <option value="rename">Keep it, add a number to the new file</option>
          <option value="replace">Replace it</option>
          <option value="fail">Stop the run</option>
        </select>
        <p className="text-[10px] text-muted-foreground">
          A file in a bucket cannot be added to. A file this step already saved there with the same content is left as it is and not sent again, so a run started again does not make copies. Each file is checked after it is sent: the bucket must hold as many bytes as were sent.
        </p>
      </div>

      <SaveFilesForm bucket config={config as unknown as SaveFilesAdapterConfig} connectedPorts={connectedPorts} update={(next) => update({ ...config, ...(next as unknown as Partial<SaveToBucketAdapterConfig>), onExisting: config.onExisting })} />

      <p className="text-[10px] text-muted-foreground">
        This step reaches outside your project, so it is never retried by itself. The bucket has to allow this site (its CORS setting); Manage… shows the rule to paste.
      </p>
      <BucketConnectionsDialog open={managing} onOpenChange={setManaging} onSaved={(c) => update({ ...config, connectionId: c.id })} />
    </>
  );
}
