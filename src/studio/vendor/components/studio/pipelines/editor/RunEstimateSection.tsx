"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { estimateRun, type RunEstimate } from "@/lib/pipelines/runtime/estimate";
import type { PipelineEdge, PipelineNode } from "@/lib/pipelines/types";
import { formatBytes } from "./runOutputs";

/** How long the pipeline must be left alone before it is looked at again: the numbers only matter once someone has stopped dragging. */
const QUIET_MS = 350;

/** "Before you run": what the source steps will read (version, rows, size), which steps use TensorFlow.js or run your own code, and a warning when a
 *  source is bigger than a step after it accepts. Measured numbers only — no guess at how long anything takes. */
export function RunEstimateSection({ projectId, nodes, edges }: { projectId: string; nodes: PipelineNode[]; edges: PipelineEdge[] }) {
  const [estimate, setEstimate] = useState<RunEstimate | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (nodes.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void estimateRun(projectId, nodes, edges)
        .then((result) => {
          if (!cancelled) setEstimate(result);
        })
        .catch(() => {
          if (!cancelled) setEstimate(null);
        });
    }, QUIET_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, nodes, edges]);

  if (nodes.length === 0 || !estimate || (estimate.reads.length === 0 && estimate.heavy.length === 0 && estimate.warnings.length === 0)) return null;
  const warned = estimate.warnings.length > 0;

  return (
    <div className="mt-2 text-[11px]" data-testid="run-estimate">
      <button type="button" aria-expanded={open || warned} className="flex w-full items-center gap-1 text-left text-muted-foreground hover:text-foreground" onClick={() => setOpen((v) => !v)}>
        {open || warned ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        Before you run
        {warned && (
          <span className="ml-1 flex items-center gap-0.5 text-hub-warn">
            <AlertTriangle className="h-3 w-3" aria-hidden /> {estimate.warnings.length === 1 ? "1 heads-up" : `${estimate.warnings.length} heads-ups`}
          </span>
        )}
      </button>
      {(open || warned) && (
        <div className="mt-1 space-y-1.5 rounded-md bg-foreground/[0.04] px-2 py-1.5">
          {estimate.warnings.map((warning, i) => (
            <p key={i} className="leading-snug text-hub-warn">
              {warning}
            </p>
          ))}
          {estimate.reads.length > 0 && (
            <ul className="space-y-0.5 text-muted-foreground">
              {estimate.reads.map((read) => (
                <li key={`${read.nodeId}:${read.datasetId}`}>
                  Reads <span className="text-foreground/90">{read.datasetName}</span>
                  {read.versionNumber !== undefined ? ` v${read.versionNumber}` : ""}
                  {read.rows !== undefined ? ` · ${read.rows.toLocaleString()} rows` : ""}
                  {read.bytes !== undefined ? ` · ${formatBytes(read.bytes)}` : ""}
                </li>
              ))}
            </ul>
          )}
          {estimate.heavy.length > 0 && (
            <ul className="space-y-0.5 text-muted-foreground">
              {estimate.heavy.map((step) => (
                <li key={step.nodeId}>
                  <span className="text-foreground/90">{step.label}</span> {step.why}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
