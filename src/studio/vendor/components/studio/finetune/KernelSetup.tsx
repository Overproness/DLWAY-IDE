"use client";

// "Run it on a kernel": the card beside the LoRA script. A kernel is a Jupyter or Kaggle server the person attached from the Python runtime
// button; this says whether one is attached, what it is like (GPU, packages, whether it can reach the Hub), where the data goes, and starts the
// run. The run itself then shows on the run screen.

import { useCallback, useState } from "react";
import { RefreshCw, Server } from "lucide-react";
import type { RememberedSplit } from "@/lib/fineTune/kernel/records";
import { HubButton } from "../datahub/ui/hub";
import { Card, Facts, SectionHeader, SelectField } from "../research/kit";
import type { FineTuneController } from "./useFineTune";

export type OomPolicy = "same-numbers" | "allow-precision-change" | "off";
const OOM_KEY = "dlway:finetune:oom-recovery";
const OOM_POLICIES: OomPolicy[] = ["same-numbers", "allow-precision-change", "off"];

/** What the person chose to happen when the GPU runs out of memory, kept in this browser. */
export function useOomRecovery(): [OomPolicy, (value: OomPolicy) => void] {
  const [policy, setPolicy] = useState<OomPolicy>(() => {
    try {
      const stored = window.localStorage.getItem(OOM_KEY);
      return OOM_POLICIES.includes(stored as OomPolicy) ? (stored as OomPolicy) : "same-numbers";
    } catch {
      return "same-numbers";
    }
  });
  const choose = useCallback((value: OomPolicy) => {
    setPolicy(value);
    try {
      window.localStorage.setItem(OOM_KEY, value);
    } catch {
      // The choice is only a convenience: it still applies to this run.
    }
  }, []);
  return [policy, choose];
}

export interface KernelMemorySetup {
  policy: OomPolicy;
  onPolicy: (value: OomPolicy) => void;
  /** What an earlier run of this model on this GPU finished at, when it had to shrink. */
  remembered: RememberedSplit | null;
  /** The run starts at that split. */
  startSmall: boolean;
  onStartSmall: (value: boolean) => void;
  batchSize: number;
}

export function KernelRunCard({ ft, onStart, rowCount, memory }: { ft: FineTuneController; onStart: (() => void) | null; rowCount: number | null; memory?: KernelMemorySetup }) {
  const { kernel } = ft;
  const { preflight } = kernel;
  const blocked = !kernel.ready || ft.running || !onStart;
  const why = ft.running ? "A run is in progress." : !kernel.attached ? null : !kernel.ready ? "The kernel is not ready." : !onStart ? "Finish choosing the model, the data and the columns above." : null;

  return (
    <Card className="space-y-3 p-4">
      <SectionHeader
        title="Run it on a kernel"
        description="DLWAY sends the script and your rows to the Jupyter or Kaggle server you attached, starts the run there as a process of its own, and shows it as it goes. It keeps going if you close this tab, and the adapter comes back into this project when it ends."
        right={
          kernel.attached ? (
            <HubButton size="sm" variant="outline" onClick={() => void kernel.check()} disabled={preflight.state === "checking" || ft.running} title="Look at the kernel again">
              <RefreshCw aria-hidden className="h-3.5 w-3.5" /> Check
            </HubButton>
          ) : undefined
        }
      />
      {!kernel.attached ? (
        <p className="flex items-start gap-2.5 rounded-[10px] border border-dashed border-border px-4 py-4 text-[12.5px] leading-relaxed text-muted-foreground">
          <Server aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            No kernel is attached. Open the <strong className="font-medium text-foreground">Where Python runs</strong> menu at the top of the Studio (it says Your own compute) and choose <strong className="font-medium text-foreground">Kaggle</strong> or <strong className="font-medium text-foreground">Jupyter server</strong> to attach one. On Kaggle: start a notebook with a GPU and Internet on, then copy its Jupyter Server URL. This card can then start the run there.
          </span>
        </p>
      ) : (
        <>
          {preflight.state === "checking" && <p className="text-[12.5px] text-muted-foreground">Looking at {kernel.label}…</p>}
          {preflight.state === "failed" && <p className="text-[12.5px] text-hub-danger">Could not look at the kernel: {preflight.message}</p>}
          {preflight.state === "ready" && (
            <Facts
              items={[
                { label: "Kernel", value: `${kernel.label} · Python ${preflight.info.python} on ${preflight.info.platform}`, mono: false },
                { label: "GPU", value: preflight.info.gpu ? `${preflight.info.gpu}${preflight.info.gpuMemoryGB ? ` · ${preflight.info.gpuMemoryGB} GB` : ""}` : "none", mono: false },
                {
                  label: "Packages",
                  value:
                    Object.entries(preflight.info.packages)
                      .map(([name, version]) => `${name} ${version ?? "not installed"}`)
                      .join(" · ") + ". What is missing is installed first.",
                  mono: false,
                },
                { label: "Hugging Face", value: preflight.info.internet === null ? "not checked" : preflight.info.internet ? "reachable" : "not reachable", mono: false },
                ...(preflight.info.freeDiskGB !== null ? [{ label: "Disk", value: `${preflight.info.freeDiskGB} GB free`, mono: false }] : []),
              ]}
            />
          )}
          {preflight.state === "ready" &&
            preflight.warnings.map((warning) => (
              <p key={warning} className="flex items-start gap-2 rounded-[9px] border border-hub-warn/40 bg-hub-warn/[0.06] px-3 py-2 text-[12px] leading-snug">
                <span aria-hidden className="mt-[1px] text-hub-warn">!</span>
                <span>{warning}</span>
              </p>
            ))}
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            {rowCount !== null ? `${rowCount.toLocaleString()} rows` : "Your rows"} leave this browser for the kernel{kernel.relay ? ", through DLWAY's server (a public Jupyter server is reached through its relay)" : ""}, and stay in a folder there until you remove them. A gated Hugging Face model needs its token set on the kernel itself.
          </p>
          {memory && (
            <div className="space-y-2 rounded-[10px] border border-border/70 px-3 py-2.5">
              <label className="flex flex-wrap items-center gap-2 text-[12.5px]" htmlFor="ft-oom">
                <span className="font-medium text-foreground">If the GPU runs out of memory</span>
                <SelectField id="ft-oom" className="w-[290px]" value={memory.policy} onChange={(event) => memory.onPolicy(event.target.value as OomPolicy)}>
                  <option value="same-numbers">Recover automatically (same results per step)</option>
                  <option value="allow-precision-change">Also allow half precision (changes the numbers)</option>
                  <option value="off">Stop the run</option>
                </SelectField>
              </label>
              <p className="text-[11.5px] leading-snug text-muted-foreground">
                {memory.policy === "off"
                  ? "The run ends with PyTorch's own error if the GPU runs out of memory."
                  : `The same step of ${memory.batchSize} rows is redone in smaller pieces, then with activation checkpointing${memory.policy === "allow-precision-change" ? ", then in half precision" : ""}. Every recovery is listed on the run, and nothing is lost.`}
              </p>
              {memory.remembered && memory.policy !== "off" && (
                <label className="flex items-center gap-2 text-[12px] text-foreground/90">
                  <input type="checkbox" checked={memory.startSmall} onChange={(event) => memory.onStartSmall(event.target.checked)} className="h-3.5 w-3.5 accent-[hsl(var(--primary))]" />
                  Start at {memory.remembered.microBatch} × {memory.remembered.accumulation}: the last run of this model on this GPU needed it, and still used {memory.remembered.effectiveBatch} rows per step.
                </label>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 border-t border-border/70 pt-3">
            <HubButton variant="gradient" size="md" disabled={blocked} onClick={() => onStart?.()}>
              Send the data and start
            </HubButton>
            {why && <span className="text-[12px] text-muted-foreground">{why}</span>}
          </div>
        </>
      )}
    </Card>
  );
}
