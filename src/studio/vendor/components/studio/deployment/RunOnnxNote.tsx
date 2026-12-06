"use client";

// The ONNX files that PyTorch runs exported themselves (lib/portable/importRuns.ts keeps each in the project's storage). A model the browser has no layers for has no TensorFlow.js copy
// to deploy, and a model that has one is better served by the file the run wrote than by a re-export of the copy: both come here, as "Deploy the exported file", which makes the same
// deployment as bringing the file in, held to what the run's own model answered.

import { useEffect, useState } from "react";
import { Cpu } from "lucide-react";
import { formatBytes } from "@/lib/deploy/card";
import { runsWithOnnx, type RunOnnx } from "@/lib/deploy/native";
import { getAsset, subscribeProject } from "@/lib/project-store";
import { HubButton, Tag } from "../datahub/ui/hub";
import { Card } from "../research/kit";
import type { DeploymentController } from "./useDeployment";

/** What tells one run of a design from another: when it finished, how far it got and how well it did ("Dec 6, 4:12 PM · stopped after 3 of 10 epochs · accuracy 96.9%"). */
function runLine(projectId: string, runAssetId: string): string {
  const meta = getAsset(runAssetId, projectId)?.metadata ?? {};
  const parts: string[] = [];
  if (typeof meta.ranAt === "number") parts.push(new Date(meta.ranAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
  const done = Number(meta.epochsCompleted);
  const total = Number(meta.totalEpochs);
  if (meta.runStatus === "stopped") parts.push(done > 0 ? `stopped after ${done} of ${total} epochs` : "stopped before the first epoch");
  else if (meta.runStatus === "failed") parts.push("failed");
  const metrics = (meta.metrics ?? {}) as Record<string, unknown>;
  const accuracy = [metrics.testAccuracy, metrics.valAccuracy, metrics.accuracy].find((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (accuracy !== undefined) parts.push(`accuracy ${(accuracy * 100).toFixed(1)}%`);
  return parts.join(" · ");
}

export function RunOnnxNote({ controller }: { controller: DeploymentController }) {
  const { projectId } = controller;
  const [runs, setRuns] = useState<RunOnnx[]>([]);
  useEffect(() => {
    if (!projectId) return setRuns([]);
    const read = () => setRuns(runsWithOnnx(projectId));
    read();
    return subscribeProject(read);
  }, [projectId]);
  if (!projectId || runs.length === 0) return null;
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-foreground">
        <Cpu className="h-4 w-4" /> Exported by PyTorch
      </div>
      <p className="text-[12.5px] leading-snug text-muted-foreground">
        These runs wrote an ONNX file of their own model. Deploying the file runs exactly what PyTorch trained, in the browser (ONNX Runtime) or in a Python app, and holds it to the answers the run gave for its sample rows.
      </p>
      <ul className="flex flex-col gap-2">
        {runs.map((run) => (
          <li key={run.runAssetId} className="flex flex-wrap items-center gap-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] text-foreground">{run.runName.replace(/, training$/, "")}</span>
              <span className="text-[12px] leading-snug text-muted-foreground">{runLine(projectId, run.runAssetId)}</span>
            </span>
            <Tag tone="neutral" mono>
              {formatBytes(run.size)}
            </Tag>
            <HubButton variant="gradient" size="md" busy={controller.starting === run.runAssetId} disabled={!!controller.starting} onClick={() => void controller.deployRunOnnx(run, run.classNames)}>
              Deploy the exported file
              <span className="sr-only"> of {run.runName}</span>
            </HubButton>
          </li>
        ))}
      </ul>
    </Card>
  );
}
