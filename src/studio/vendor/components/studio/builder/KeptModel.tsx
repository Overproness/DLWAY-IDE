"use client";

// What a finished run kept, and where to go with it. It sits at the top of the dock's Run tab: the
// model's name and where it is, then the three things a trained model is usually for — tuning it
// further, deploying it, or putting it in a pipeline. Each opens the other module with this model
// already chosen (lib/ml/modelSaving.ts).

import { Check } from "lucide-react";
import { AddToPipelineMenu } from "@/components/studio/pipelines/AddToPipelineMenu";
import { openDeploymentWith, openFineTuneWith, type KeptModel } from "@/lib/ml/modelSaving";
import { stepForAsset, suggestedPipelineName } from "@/lib/pipelines/operations/addToPipeline";
import { getActiveProject } from "@/lib/project-store";
import { HubButton } from "../datahub/ui/hub";

export function KeptModelStrip({ kept }: { kept: KeptModel }) {
  const projectId = getActiveProject()?.id ?? null;
  return (
    <div role="status" aria-label="Kept model" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/70 bg-hub-success/[0.05] px-4 py-1.5">
      <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-hub-success" strokeWidth={2.5} />
      <span className="min-w-0 text-[12px] text-foreground/90">
        Kept <span className="font-semibold">{kept.name}</span>
        <span className="text-muted-foreground"> · {kept.location === "browser" ? "in this browser" : "in the project folder"}</span>
      </span>
      <span className="flex-1" />
      <span className="flex items-center gap-1.5">
        <HubButton size="xs" variant="outline" onClick={() => openFineTuneWith(kept.path)} title="Open Fine-Tune with this model chosen">
          Fine-tune
        </HubButton>
        <HubButton size="xs" variant="outline" onClick={() => openDeploymentWith(kept.path)} title="Deploy this model: Deployment opens with a page already built">
          Deploy
        </HubButton>
        {kept.assetId && projectId && (
          <AddToPipelineMenu
            projectId={projectId}
            what={`the model ${kept.name}`}
            suggestedName={suggestedPipelineName(kept.name)}
            className="grid h-[24px] w-[26px] shrink-0 place-items-center rounded-lg border border-border bg-foreground/[0.04] text-foreground transition-colors hover:bg-foreground/[0.08] [&>svg]:h-3 [&>svg]:w-3"
            step={() => stepForAsset(projectId, "modelArtifact", kept.assetId!)}
          />
        )}
      </span>
    </div>
  );
}
