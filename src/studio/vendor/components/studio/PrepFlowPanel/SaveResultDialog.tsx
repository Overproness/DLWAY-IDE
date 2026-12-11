"use client";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { RadioGroup, RadioGroupItem } from "../../ui/radio-group";
import type { FlowSavePlan, FlowSaveTarget } from "../../../lib/ml/preprocessing/saveFlowResult";

export interface SaveChoice {
  target: FlowSaveTarget;
  label: string;
}

interface SaveResultDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The node whose output is being saved, and the size of that output. */
  nodeName: string;
  rows: number;
  columns: number;
  plan: FlowSavePlan;
  /** Pre-filled name for a new dataset, and the note a new version starts with. */
  defaultName: string;
  defaultLabel: string;
  /** Names already in the library, so a name that is taken can be said so. */
  existingNames: string[];
  saving: boolean;
  error: string | null;
  onSave: (choice: SaveChoice) => void;
}

/** Where a PrepFlow result goes. A new version of the dataset it was made from is the first choice (and the default for a workflow that reads one dataset): Versions then shows what the
 *  workflow changed and you can go back to any earlier version. A new dataset is there for a workflow that joins several tables, or when the result should stand apart. */
export function SaveResultDialog(props: SaveResultDialogProps) {
  // The form's own state starts over each time the dialog opens: it is mounted only while open, so its initial values are read then.
  return (
    <Dialog open={props.open} onOpenChange={(next) => !props.saving && props.onOpenChange(next)}>
      {props.open && <SaveResultBody {...props} />}
    </Dialog>
  );
}

function SaveResultBody({ onOpenChange, nodeName, rows, columns, plan, defaultName, defaultLabel, existingNames, saving, error, onSave }: SaveResultDialogProps) {
  const versionable = plan.sources.filter((s) => s.canTakeVersion);
  const [kind, setKind] = useState<"version" | "dataset">(plan.defaultKind === "version" && versionable.length > 0 ? "version" : "dataset");
  const [datasetId, setDatasetId] = useState(plan.defaultDatasetId ?? versionable[0]?.datasetId ?? "");
  const [name, setName] = useState(defaultName);
  const [label, setLabel] = useState(defaultLabel);

  const chosen = plan.sources.find((s) => s.datasetId === datasetId);
  const trimmed = name.trim();
  const nameTaken = kind === "dataset" && trimmed !== "" && existingNames.some((n) => n.toLowerCase() === trimmed.toLowerCase());
  const canSave = !saving && (kind === "version" ? !!chosen?.canTakeVersion : trimmed !== "");

  const save = () => {
    if (!canSave) return;
    onSave({ target: kind === "version" ? { kind: "version", datasetId } : { kind: "dataset", name: trimmed }, label: label.trim() });
  };

  return (
    <DialogContent className="max-w-lg">
      <DialogHeader>
        <DialogTitle>Save the result</DialogTitle>
        <DialogDescription>
          {nodeName}: {rows.toLocaleString()} rows × {columns} columns
        </DialogDescription>
      </DialogHeader>

      <RadioGroup value={kind} onValueChange={(v) => setKind(v as "version" | "dataset")} className="gap-2">
        <label className={`flex gap-2.5 rounded-md border p-3 text-sm ${kind === "version" ? "border-primary bg-primary/[0.05]" : ""} ${versionable.length === 0 ? "opacity-60" : "cursor-pointer"}`}>
          <RadioGroupItem value="version" disabled={versionable.length === 0} className="mt-0.5" />
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="font-medium">
              {versionable.length === 1 ? (
                <>
                  A new version of <span className="font-mono">{versionable[0].name}</span>
                </>
              ) : (
                "A new version of one of the datasets it reads"
              )}
            </span>
            <span className="text-xs text-muted-foreground">
              {versionable.length === 0
                ? "None of the datasets this reads can take a version (a live database query has no version history)."
                : "It becomes the newest version. The earlier versions stay in Versions and you can go back to any of them, so nothing is lost and no second copy of the dataset is made."}
            </span>
            {kind === "version" && versionable.length > 1 && (
              <select
                value={datasetId}
                onChange={(e) => setDatasetId(e.target.value)}
                aria-label="Dataset to add the version to"
                className="h-8 rounded-md border bg-background px-2 text-xs"
              >
                {versionable.map((s) => (
                  <option key={s.datasetId} value={s.datasetId}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            {kind === "version" && chosen?.versionNumber != null && chosen.currentVersionNumber != null && chosen.versionNumber !== chosen.currentVersionNumber && (
              <span className="text-[11px] text-warning">
                This workflow read v{chosen.versionNumber}, and the dataset has moved on to v{chosen.currentVersionNumber} since. The new version is made from this result, not from v{chosen.currentVersionNumber}.
              </span>
            )}
            {kind === "version" && (
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">What changed (shown in the version history)</span>
                <Input value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Version note" className="h-8 text-xs" maxLength={120} />
              </label>
            )}
          </span>
        </label>

        <label className={`flex cursor-pointer gap-2.5 rounded-md border p-3 text-sm ${kind === "dataset" ? "border-primary bg-primary/[0.05]" : ""}`}>
          <RadioGroupItem value="dataset" className="mt-0.5" />
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="font-medium">A new dataset</span>
            <span className="text-xs text-muted-foreground">Stands on its own in the library, with its own versions. Use it when the result is a different table, such as a join of several.</span>
            {kind === "dataset" && (
              <>
                <Label className="text-[11px] font-medium text-muted-foreground">Name</Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="New dataset name" className="h-8 text-xs" autoFocus />
                {nameTaken && <span className="text-[11px] text-warning">A dataset called “{trimmed}” already exists. Saving makes a second one with the same name.</span>}
              </>
            )}
          </span>
        </label>
      </RadioGroup>

      {error && <p className="rounded border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs text-destructive">{error}</p>}

      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
          Cancel
        </Button>
        <Button onClick={save} disabled={!canSave} className="gap-1.5">
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {saving ? "Saving…" : kind === "version" ? "Save as new version" : "Save as new dataset"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
