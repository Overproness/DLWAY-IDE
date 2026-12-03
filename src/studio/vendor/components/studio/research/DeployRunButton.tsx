"use client";

// "Deploy" on a Research run (M11 §4.7): the run's model, with its scaling in front, becomes a model of the project and Deployment opens on it. The model card says
// which paper it reproduces and how its numbers compared.

import { useState } from "react";
import { Rocket } from "lucide-react";
import { toast } from "sonner";
import { deployableRun, deployResearchRun } from "@/lib/research/deployRun";
import { paperRows, paperVerdictLabel } from "@/lib/research/paper/compare";
import type { ResearchRun } from "@/lib/research/types";
import { requestOpenView } from "@/lib/studioNavigation";
import { HubButton } from "../datahub/ui/hub";
import { loadTf } from "../deployment/studioTf";
import type { ResearchController } from "./useResearch";

export function DeployRunButton({ r, run }: { r: ResearchController; run: ResearchRun }) {
  const [busy, setBusy] = useState(false);
  if (!r.spec || deployableRun(run)) return null;
  const spec = r.spec;

  const deploy = async () => {
    setBusy(true);
    try {
      // The run's numbers beside the paper's, where they can be compared.
      const comparisons = paperRows(spec, r.paper, r.runs, r.generation, run.experimentId, r.sameRevisions)
        .filter((row) => row.runIds.includes(run.id) && row.comparison.verdict !== null)
        .map((row) => ({ metric: row.entry.metric, ours: row.comparison.ours.mean, paper: row.comparison.paper.value, verdict: paperVerdictLabel(row.comparison) }));
      const { deploymentId } = await deployResearchRun(await loadTf(), spec, run, comparisons);
      requestOpenView({ view: "deploy", target: { deploymentId } });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The run could not be deployed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <HubButton onClick={() => void deploy()} busy={busy} title="Make this run's model into a web page or app (Deployment)">
      <Rocket aria-hidden className="h-3 w-3" />
      Deploy
    </HubButton>
  );
}
