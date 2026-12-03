"use client";

// A kept run's X-ray in the Runs tab (M10): how many problems it found, the findings again (as they stood when the run ended; fixes are applied from the Run tab, on the run that is
// open), and the frames as a file.

import { useState } from "react";
import { Download } from "lucide-react";
import { getAsset } from "@/lib/project-store";
import { readXrayFrames, storedXrayOf } from "@/lib/xray/store";
import type { XrayFrame } from "@/lib/xray/rules";
import { downloadBlob } from "@/lib/download";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { HubButton } from "../datahub/ui/hub";
import { XrayFindings } from "./XrayFindings";
import { DEFAULT_TRAINING, type BuilderNodeData, type Connection, type TrainingSettings } from "./types";

export function XrayStored({ projectId, runId }: { projectId: string; runId: string }) {
  const [frames, setFrames] = useState<XrayFrame[] | null | undefined>(undefined);
  const asset = getAsset(runId, projectId);
  const stored = storedXrayOf(asset?.metadata);
  if (!asset || !stored) return null;
  const design = (asset.metadata.design ?? null) as { nodes?: BuilderNodeData[]; connections?: Connection[]; training?: Partial<TrainingSettings> } | null;
  const history = (asset.metadata.history ?? []) as { epoch: number; loss?: number; accuracy?: number; valLoss?: number; valAccuracy?: number }[];
  const open = () => void readXrayFrames(projectId, stored).then(setFrames);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pb-2 text-[11px] text-muted-foreground" aria-label="X-ray">
      <span>
        X-ray: {stored.probes} probe{stored.probes === 1 ? "" : "s"}, {stored.errors} error{stored.errors === 1 ? "" : "s"}, {stored.warnings} warning{stored.warnings === 1 ? "" : "s"}
      </span>
      <span className="flex-1" />
      <HubButton size="xs" variant="outline" onClick={open}>
        Show findings
      </HubButton>
      <Dialog open={frames !== undefined} onOpenChange={(next) => !next && setFrames(undefined)}>
        <DialogContent className="max-h-[86vh] max-w-[720px] overflow-y-auto">
          <DialogTitle className="font-display text-[15px] font-semibold tracking-tight">X-ray of this run</DialogTitle>
          <DialogDescription className="text-[12.5px] text-muted-foreground">What the probe found as the run trained. Fixes are applied from the Run tab, on a run that is open there.</DialogDescription>
          {frames === null ? (
            <p className="text-[12.5px] text-muted-foreground">The frames are no longer in this project&apos;s store.</p>
          ) : (
            frames && (
              <>
                <XrayFindings frames={frames as unknown as Record<string, unknown>[]} epochs={history} running={false} nodes={design?.nodes ?? []} connections={design?.connections ?? []} training={{ ...DEFAULT_TRAINING, ...design?.training }} rows={null} canEdit={false} onApplyGraphFix={() => undefined} onApplyTraining={() => undefined} onSelectNode={() => undefined} />
                <div>
                  <HubButton size="sm" variant="outline" onClick={() => downloadBlob(new Blob([JSON.stringify(frames)], { type: "application/json" }), "xray-frames.json")}>
                    <Download aria-hidden className="h-3 w-3" /> Download the frames (JSON)
                  </HubButton>
                </div>
              </>
            )
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
