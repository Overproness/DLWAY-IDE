"use client";

// The two screens' worth of "progress saved in this browser" (lib/ml/browserCheckpoints.ts, module plan M14 §3.2):
//   • ResumeOffer: a bar on the canvas when the model's last run stopped before its last epoch ("Training fashion-cnn stopped at epoch 7 of 20"), with Resume and Discard; when the GPU was
//     lost (usually out of memory, M7) it offers to go again with half the batch, from the checkpoint when there is one;
//   • CheckpointSettings: the setting and the slots, in the Training dialog, with what each holds and Discard.
// Both read the slots from this browser's private storage; nothing here leaves the device.

import { useCallback, useEffect, useState } from "react";
import { getActiveProjectId } from "@/lib/project-store";
import { browserCheckpointsEnabled, deleteBrowserCheckpoint, describeSlot, listBrowserCheckpoints, resumableSlot, setBrowserCheckpoints, type CheckpointSlot } from "@/lib/ml/browserCheckpoints";
import { smallerBatch } from "@/lib/training/gpuLoss";
import { Callout, HubButton } from "../datahub/ui/hub";
import { Switch } from "../research/kit";

/** The slots of the open project, read again when `refreshOn` changes (a run started or ended) and after each Discard. */
export function useCheckpointSlots(refreshOn: unknown): { slots: CheckpointSlot[]; discard: (name: string) => Promise<void> } {
  const [slots, setSlots] = useState<CheckpointSlot[]>([]);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    const projectId = getActiveProjectId();
    if (!projectId) return;
    let alive = true;
    void listBrowserCheckpoints(projectId).then((found) => {
      if (alive) setSlots(found);
    });
    return () => {
      alive = false;
    };
  }, [refreshOn, bump]);
  const discard = useCallback(async (name: string) => {
    const projectId = getActiveProjectId();
    if (projectId) await deleteBrowserCheckpoint(projectId, name);
    setBump((n) => n + 1);
  }, []);
  return { slots, discard };
}

/** A bar for a run that stopped part-way. Resume turns the training setting on and starts the run; the run says it began from the checkpoint. */
export function ResumeOffer({ modelName, running, canResume, onResume, gpuLost, batchSize, onRetrySmaller }: { modelName: string; running: boolean; canResume: boolean; onResume: (slot: CheckpointSlot) => void; gpuLost?: boolean; batchSize?: number; onRetrySmaller?: (batch: number, resume: boolean) => void }) {
  const { slots, discard } = useCheckpointSlots(running);
  const slot = running ? null : resumableSlot(slots, modelName);
  if (!running && gpuLost && onRetrySmaller) {
    const batch = smallerBatch(batchSize ?? 32);
    return (
      <div className="shrink-0 border-b border-border/70 px-4 py-2">
        <Callout
          tone="warn"
          actions={
            <>
              <HubButton size="sm" variant="solid" disabled={!canResume || batch >= (batchSize ?? 32)} onClick={() => onRetrySmaller(batch, !!slot)}>
                {slot ? `Resume from epoch ${slot.epoch} with batch ${batch}` : `Train again with batch ${batch}`}
              </HubButton>
              {slot && (
                <HubButton size="sm" variant="outline" onClick={() => void discard(slot.name)}>
                  Discard
                </HubButton>
              )}
            </>
          }
        >
          The GPU was lost during the last run, which running out of its memory is the usual cause of. The browser started a fresh one. A smaller batch needs less memory{slot ? "; the weights kept after the last checkpoint are still here" : ""}.
        </Callout>
      </div>
    );
  }
  if (!slot) return null;
  return (
    <div className="shrink-0 border-b border-border/70 px-4 py-2">
    <Callout
      tone="accent"
      actions={
        <>
          <HubButton size="sm" variant="solid" disabled={!canResume} onClick={() => onResume(slot)}>
            Resume from epoch {slot.epoch}
          </HubButton>
          <HubButton size="sm" variant="outline" onClick={() => void discard(slot.name)}>
            Discard
          </HubButton>
        </>
      }
    >
      Training <strong className="font-semibold">{slot.name}</strong> stopped at epoch {slot.epoch} of {slot.totalEpochs} (power or browser closed, or stopped by you). Its weights were saved in this browser. Resuming starts the optimizer fresh, so the run is a warm start, not a bit-for-bit continuation.
    </Callout>
    </div>
  );
}

/** The setting and the slots, for the Training dialog. */
export function CheckpointSettings({ disabled }: { disabled?: boolean }) {
  const [on, setOn] = useState(() => browserCheckpointsEnabled());
  const { slots, discard } = useCheckpointSlots(on);
  const total = slots.reduce((sum, s) => sum + s.bytes, 0);
  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-4">
        <label htmlFor="training-browser-checkpoints" className="min-w-0">
          <span className="block text-[12.5px] text-foreground/90">Save progress in this browser</span>
          <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">
            For a project with no folder: the weights are kept in this browser&apos;s own storage after each checkpoint, so a power cut or a closed tab costs one epoch. With a folder open, checkpoints go to its <code>checkpoints/</code> folder as before.
          </span>
        </label>
        <Switch
          id="training-browser-checkpoints"
          checked={on}
          disabled={disabled}
          onChange={(next) => {
            setBrowserCheckpoints(next);
            setOn(next);
          }}
        />
      </div>
      {slots.length > 0 && (
        <ul className="divide-y divide-border/60 rounded-md border border-border/70 text-[11.5px]" aria-label="Saved progress">
          {slots.map((slot) => (
            <li key={slot.name} className="flex items-center gap-2 px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium text-foreground/90">{slot.name}</span> <span className="text-muted-foreground">· {describeSlot(slot)}{slot.finished ? " · finished" : ""}</span>
              </span>
              <HubButton size="sm" variant="text" onClick={() => void discard(slot.name)} aria-label={`Discard saved progress of ${slot.name}`}>
                Discard
              </HubButton>
            </li>
          ))}
          <li className="px-2.5 py-1 text-muted-foreground">{(total / 1024 / 1024).toFixed(total < 1024 * 1024 ? 2 : 1)} MB kept in this browser for this project</li>
        </ul>
      )}
    </div>
  );
}
