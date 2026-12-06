"use client";

// Where a deployment starts: choose a model. Each model of the project says whether it can be deployed as it is and, when it cannot, what to
// do about it. Nothing here asks a person to configure anything: pressing Deploy makes the deployment with every setting derived.

import { useMemo, useState } from "react";
import { Boxes, RefreshCw } from "lucide-react";
import { browserModelAssetId, isBrowserModelPath } from "@/lib/ml/browserModels";
import { designOfModel, openModelDesign } from "@/lib/ml/modelSaving";
import { requestSavedModels, getWorkspace, subscribeWorkspace } from "@/lib/workspace-store";
import { formatBytes } from "@/lib/deploy/card";
import { stepForAsset, suggestedPipelineName } from "@/lib/pipelines/operations/addToPipeline";
import { AddToPipelineMenu } from "@/components/studio/pipelines/AddToPipelineMenu";
import { useEffect } from "react";
import { cn } from "@/lib/utils";
import { HubButton, Segmented, Tag, Dot, type HubTone } from "../datahub/ui/hub";
import { Card, EmptyState } from "../research/kit";
import { ClassicalModelsNote } from "./ClassicalModelsNote";
import { HubStart } from "./HubStart";
import { ImportStart } from "./ImportStart";
import { RunOnnxNote } from "./RunOnnxNote";
import { useGlances, type Glance } from "./readiness";
import type { DeploymentController } from "./useDeployment";

const READY: Record<Glance["state"], { label: string; tone: HubTone }> = {
  checking: { label: "Checking…", tone: "neutral" },
  ready: { label: "Ready to deploy", tone: "success" },
  warning: { label: "Deployable, with a warning", tone: "warn" },
  blocked: { label: "Needs one answer", tone: "danger" },
};

export function StartPanel({ controller }: { controller: DeploymentController }) {
  const { models, projectId } = controller;
  const { startTab: which, setStartTab: setWhich } = controller;
  const glances = useGlances(models);
  const [diskAccess, setDiskAccess] = useState(() => getWorkspace().hasDiskAccess);
  useEffect(() => subscribeWorkspace((w) => setDiskAccess(w.hasDiskAccess)), []);
  // The models that were trained from a graph in this project can be opened as that design.
  const designs = useMemo(() => new Map(models.map((m) => [m.path, designOfModel(m.path)] as const)), [models]);

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5 px-6 py-8">
      <div>
        <h2 className="font-display text-[30px] font-semibold leading-tight tracking-tight text-foreground">Put a model in front of people</h2>
        <p className="mt-2 max-w-[68ch] text-[13.5px] leading-relaxed text-muted-foreground">
          Pick a model you trained, a model from Hugging Face, or a model made elsewhere that you bring in as files. DLWAY builds a web page for it from what the model takes and gives (or from what its task needs), checks it, and gives you the files or sends them to your own Hugging Face or GitHub. The model runs in the visitor&apos;s browser: nothing is hosted by DLWAY.
        </p>
      </div>
      <Segmented
        value={which}
        onChange={setWhich}
        options={[
          { value: "trained", label: "Models you trained" },
          { value: "hub", label: "A Hugging Face model" },
          { value: "file", label: "A model file" },
        ]}
        className="self-start"
      />

      {which === "hub" ? (
        <HubStart controller={controller} />
      ) : which === "file" ? (
        <ImportStart controller={controller} />
      ) : (
        <>
          <ClassicalModelsNote projectId={projectId} onDeploy={controller.deployClassical} />
          <RunOnnxNote controller={controller} />
          {models.length === 0 ? (
            <EmptyState
              icon={<Boxes className="h-5 w-5" />}
              title={diskAccess ? "No trained models found in this project" : "No trained models yet"}
              actions={
                <HubButton variant="outline" onClick={() => requestSavedModels()}>
                  <RefreshCw className="mr-1.5 h-3 w-3" /> Rescan
                </HubButton>
              }
            >
              Train a model in the Model Builder, or run a TF.js script that calls <code className="rounded bg-foreground/10 px-1">dlway.saveModel(...)</code>. Models trained in a pipeline are kept in this browser and appear here.
              {!diskAccess && " Models saved to the project folder appear once a folder is open in the Explorer."}
            </EmptyState>
          ) : (
            <ul className="grid gap-3 @2xl:grid-cols-2 @4xl:grid-cols-3">
              {models.map((entry) => {
                const glance = glances.get(entry.path)!;
                const ready = READY[glance.state];
                const design = designs.get(entry.path);
                const starting = controller.starting === entry.path;
                return (
                  <li key={entry.path}>
                    <Card className={cn("flex h-full flex-col gap-2 p-4", glance.state === "blocked" && "border-hub-danger/30")}>
                      <div className="flex items-start gap-2">
                        <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-foreground">{entry.name}</span>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{formatBytes(entry.sizeBytes)}</span>
                      </div>
                      <p className="text-[12.5px] text-muted-foreground">{glance.summary || entry.modality.input}</p>
                      <div>
                        <Tag tone={ready.tone} filled mono={false}>
                          <Dot tone={ready.tone} size={6} />
                          {ready.label}
                        </Tag>
                      </div>
                      {glance.note && <p className="text-[12px] leading-snug text-muted-foreground">{glance.note}</p>}
                      <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
                        <HubButton variant={glance.state === "blocked" ? "outline" : "gradient"} size="md" busy={starting} disabled={!!controller.starting || glance.state === "checking"} onClick={() => void controller.deploy(entry)}>
                          {glance.state === "blocked" ? "Review" : "Deploy"}
                          <span className="sr-only"> {entry.name}</span>
                        </HubButton>
                        {design && (
                          <button type="button" className="text-[12px] text-primary underline-offset-2 hover:underline" title={design.changedSince ? "The design has been edited since this model was trained" : "Open the model graph this model was trained from"} onClick={() => openModelDesign(entry.path)}>
                            Open its design{design.changedSince ? " (edited since)" : ""}
                          </button>
                        )}
                        {isBrowserModelPath(entry.path) && projectId && (
                          <span className="ml-auto">
                            <AddToPipelineMenu projectId={projectId} what={`the model ${entry.name}`} suggestedName={suggestedPipelineName(entry.name)} step={() => stepForAsset(projectId, "modelArtifact", browserModelAssetId(entry.path))} />
                          </span>
                        )}
                      </div>
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
