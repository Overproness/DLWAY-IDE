"use client";

// What the X-ray found, in the Run tab (M10): findings as the probe's frames arrive, each tied to its layer, with the evidence in words and the fixes that edit the design. A fix is only an offer:
// nothing changes until it is pressed, and a run that is going is never touched (a NaN loss is said, and the run's own check stops it).

import { useMemo } from "react";
import { AlertTriangle, Info } from "lucide-react";
import type { GraphFix } from "./shapes";
import type { BuilderNodeData, Connection, TrainingSettings } from "./types";
import { type EpochPoint, type XrayFinding, type XrayFix, type XrayFrame } from "@/lib/xray/rules";
import { xrayFindings } from "@/lib/xray/view";
import { cn } from "@/lib/utils";
import { HubButton } from "../datahub/ui/hub";
import { MicroLabel } from "./ui";

interface Props {
  frames: Record<string, unknown>[];
  epochs: EpochPoint[];
  running: boolean;
  nodes: BuilderNodeData[];
  connections: Connection[];
  training: TrainingSettings;
  rows: number | null;
  canEdit: boolean;
  onApplyGraphFix: (fix: GraphFix) => void;
  onApplyTraining: (patch: Partial<TrainingSettings>) => void;
  onSelectNode: (id: string) => void;
  /** Offered once the run has ended and kept its record: the fix made on a copy of what it ran, and queued to compare. */
  onApplyAndCompare?: (fix: XrayFix) => void;
}

const OPTIMIZERS = new Set(["adam", "adamw", "sgd", "rmsprop"]);

export function XrayFindings({ frames, epochs, running, nodes, connections, training, rows, canEdit, onApplyGraphFix, onApplyTraining, onSelectNode, onApplyAndCompare }: Props) {
  const findings = useMemo<XrayFinding[]>(() => xrayFindings({ frames, epochs, running, nodes, connections, batchSize: training.batchSize, rows }), [frames, epochs, running, nodes, connections, training.batchSize, rows]);

  if (frames.length === 0) return null;
  const disabled = (frames as unknown as XrayFrame[]).find((f) => f.disabled);

  const apply = (fix: XrayFix) => {
    if (fix.kind !== "training") return onApplyGraphFix(fix);
    if (fix.key === "earlyStoppingEnabled") return onApplyTraining({ earlyStoppingEnabled: fix.value as boolean });
    // a learning rate or a weight decay lives on the optimizer layer
    const optimizer = nodes.find((n) => OPTIMIZERS.has(n.type));
    if (optimizer) onApplyGraphFix({ kind: "set", label: fix.label, nodeId: optimizer.id, key: fix.key === "learningRate" ? "lr" : "weight_decay", value: fix.value as number });
  };
  const canApply = (fix: XrayFix) => canEdit && (fix.kind !== "training" || fix.key === "earlyStoppingEnabled" || nodes.some((n) => OPTIMIZERS.has(n.type) && (fix.key === "learningRate" || n.type === "adamw")));

  return (
    <section aria-label="X-ray" className="shrink-0 border-b border-border/70 px-4 py-2.5">
      <div className="flex items-center gap-2">
        <MicroLabel>X-ray</MicroLabel>
        <span className="font-mono text-[10.5px] text-muted-foreground">{frames.length} probe{frames.length === 1 ? "" : "s"}{running ? ", still going" : ""}</span>
      </div>
      {disabled && <p className="mt-1 text-[11.5px] text-muted-foreground">The probe stopped after a problem ({disabled.disabled}). The run itself was not affected.</p>}
      {findings.length === 0 ? (
        <p className="mt-1 text-[12px] text-muted-foreground">Nothing found so far: the layers are learning, the gradients reach the first layer, and no unit is dead.</p>
      ) : (
        <ul className="mt-1.5 space-y-2">
          {findings.map((finding) => (
            <li key={finding.id} className="flex items-start gap-2 text-[12px] leading-snug">
              {finding.severity === "error" ? <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hub-danger" /> : finding.severity === "warning" ? <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-hub-warn" /> : <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1">
                <span className={cn("block font-medium", finding.severity === "error" ? "text-hub-danger" : "text-foreground")}>
                  {finding.title}
                  {finding.live && <span className="ml-1.5 font-mono text-[10.5px] font-normal text-muted-foreground">so far</span>}
                </span>
                <span className="block text-muted-foreground">{finding.why}</span>
                {finding.evidence.text && <span className="block text-muted-foreground">{finding.evidence.text}</span>}
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  {finding.nodeIds.slice(0, 1).map((id) => (
                    <HubButton key={id} size="xs" variant="ghost" onClick={() => onSelectNode(id)}>Show layer</HubButton>
                  ))}
                  {finding.fixes.slice(0, 3).map((fix) => (
                    <span key={fix.label} className="inline-flex items-center">
                      <HubButton size="xs" variant="outline" disabled={!canApply(fix) || running} title={running ? "Apply it after the run ends" : fix.label} onClick={() => apply(fix)}>
                        {fix.label}
                      </HubButton>
                      {onApplyAndCompare && !running && canApply(fix) && (
                        <HubButton size="xs" variant="text" title={`Train a copy of this run with “${fix.label}” on the same data and seed, and compare the two`} aria-label={`Apply and compare: ${fix.label}`} onClick={() => onApplyAndCompare(fix)}>
                          and compare
                        </HubButton>
                      )}
                    </span>
                  ))}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
