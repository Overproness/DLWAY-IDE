"use client";

// Variants in Configuration (M9, §4.6): open the experiment's network in the Model Builder, change it there, and bring it back as a new experiment beside the paper's.

import { GitBranchPlus, PencilRuler } from "lucide-react";
import type { Experiment } from "@/lib/research/types";
import { HubButton } from "../datahub/ui/hub";
import { formatDateTime } from "./labels";
import { Card } from "./kit";
import type { ResearchController } from "./useResearch";

export function VariantsCard({ r, experiment }: { r: ResearchController; experiment: Experiment }) {
  if (r.target === "sklearn" || experiment.task === "classical_classification") return null;
  const designs = r.variantDesigns(experiment.id);
  const parent = experiment.variantOf ? r.spec!.experiments.find((e) => e.id === experiment.variantOf) : undefined;
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-[14px] font-semibold text-foreground">Variants</h3>
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            {parent ? `A variant of “${parent.title || parent.id}”, made in DLWAY. ` : ""}
            Change the network in the Model Builder, then add it here as a new experiment with the same data and settings. The paper&apos;s experiment stays as it is.
          </p>
        </div>
        <HubButton size="sm" variant="outline" disabled={r.busy} onClick={() => void r.editAsVariant(experiment.id)}>
          <PencilRuler aria-hidden className="h-3 w-3" /> Edit as a variant
        </HubButton>
      </div>
      {designs.length > 0 && (
        <ul className="mt-2 space-y-1">
          {designs.map((design) => (
            <li key={design.id} className="flex flex-wrap items-center gap-2 rounded-[9px] border border-border bg-background px-3 py-1.5 text-[12px]">
              <span className="min-w-0 flex-1 truncate">{design.name}</span>
              <span className="text-[10.5px] text-muted-foreground">{formatDateTime(design.updatedAt)}</span>
              <HubButton size="xs" variant="outline" disabled={r.busy} onClick={() => void r.saveVariant(experiment.id, design.id)}>
                <GitBranchPlus aria-hidden className="h-3 w-3" /> Add as experiment
              </HubButton>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
