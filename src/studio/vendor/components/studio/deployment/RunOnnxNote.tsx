"use client";

// The ONNX files that PyTorch runs exported themselves (lib/portable/importRuns.ts keeps each in the project's storage). A model the browser has no layers for has no TensorFlow.js copy
// to deploy, and a model that has one is better served by the file the run wrote than by a re-export of the copy: both come here, as "Deploy the exported file", which makes the same
// deployment as bringing the file in, held to what the run's own model answered.

import { useEffect, useState } from "react";
import { canServeLocally, serveProjectFile, stopServing, type LocalServer } from "@/lib/deploy/localServe";
import { Cpu } from "lucide-react";
import { formatBytes } from "@/lib/deploy/card";
import { PYTORCH_ONLY_SENTENCE } from "@/lib/portable/ir/layerSupport";
import { runsWithOnnx, type RunOnnx } from "@/lib/deploy/native";
import { getAsset, subscribeProject } from "@/lib/project-store";
import { HubButton, Tag } from "../datahub/ui/hub";
import { Card } from "../research/kit";
import type { DeploymentController } from "./useDeployment";

/** The design has a layer the browser has no TF.js layer for (plan 19 L): the run's ONNX file is the only form of its model, so there is nothing else to deploy. */
const onnxOnly = (projectId: string, runAssetId: string): boolean => getAsset(runAssetId, projectId)?.metadata?.onnxOnly === true;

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
  // The runs being served on this computer (the desktop app only), and why one could not be.
  const [served, setServed] = useState<Record<string, LocalServer>>({});
  const [serving, setServing] = useState<string | null>(null);
  const [serveError, setServeError] = useState<{ runAssetId: string; message: string } | null>(null);
  const canServe = canServeLocally();
  const serve = async (runAssetId: string) => {
    const path = getAsset(runAssetId, projectId ?? undefined)?.metadata?.portableOnnxPath;
    setServing(runAssetId);
    setServeError(null);
    try {
      if (typeof path !== "string") throw new Error("This run's ONNX file is not in the project's folder.");
      const started = await serveProjectFile(path);
      setServed((now) => ({ ...now, [runAssetId]: started }));
    } catch (error) {
      setServeError({ runAssetId, message: error instanceof Error ? error.message : "The model could not be served." });
    } finally {
      setServing(null);
    }
  };
  const stop = async (runAssetId: string) => {
    const server = served[runAssetId];
    setServed((now) => {
      const next = { ...now };
      delete next[runAssetId];
      return next;
    });
    if (server) await stopServing(server.id).catch(() => undefined);
  };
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
            {onnxOnly(projectId, run.runAssetId) && (
              <Tag tone="neutral" title={`${PYTORCH_ONLY_SENTENCE} The browser has no layer for this design, so this file is the only form of the model.`}>
                ONNX only
              </Tag>
            )}
            <Tag tone="neutral" mono>
              {formatBytes(run.size)}
            </Tag>
            {canServe &&
              (served[run.runAssetId] ? (
                <HubButton variant="outline" size="md" onClick={() => void stop(run.runAssetId)}>
                  Stop serving
                  <span className="sr-only"> {run.runName}</span>
                </HubButton>
              ) : (
                <HubButton variant="outline" size="md" busy={serving === run.runAssetId} disabled={serving !== null} onClick={() => void serve(run.runAssetId)}>
                  Serve on This Computer
                  <span className="sr-only"> {run.runName}</span>
                </HubButton>
              ))}
            <HubButton variant="gradient" size="md" busy={controller.starting === run.runAssetId} disabled={!!controller.starting} onClick={() => void controller.deployRunOnnx(run, run.classNames)}>
              Deploy the exported file
              <span className="sr-only"> of {run.runName}</span>
            </HubButton>
            {served[run.runAssetId] && (
              <p className="basis-full text-[12px] leading-snug text-muted-foreground">
                Answering on this computer only at <span className="font-mono text-foreground">{served[run.runAssetId].url}</span>: <span className="font-mono">GET /</span> says what the model takes and gives, <span className="font-mono">POST /predict</span> with{" "}
                <span className="font-mono">{"{\"inputs\": [[…], …]}"}</span> scores rows.
              </p>
            )}
            {serveError?.runAssetId === run.runAssetId && <p className="basis-full text-[12px] leading-snug text-hub-danger">{serveError.message}</p>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
