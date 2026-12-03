// The model results (lib/ml/modelTables.ts) and the experiment tracker's runs (lib/experiments/liveTables.ts) as dashboard data sources, kept current: they are rebuilt whenever the project's
// records change, so a dashboard drawn from them updates as soon as a model is scored.
import { useEffect, useMemo, useState } from "react";
import type { DataSource } from "@/lib/dataHub/types";
import { getActiveProjectId, getAssetsByType, subscribeProject } from "@/lib/project-store";
import { liveModelSources } from "@/lib/ml/modelTables";
import { rowsOfProject, type RunRow } from "@/lib/experiments/index";
import { experimentSources } from "@/lib/experiments/liveTables";
import { researchRows } from "@/lib/experiments/research";
import { RESEARCH_CHANGED } from "@/lib/research/repository";

/** The live tables of the open project; the model tables appear once a model has been scored, the experiment tables once there is a run. */
export function useLiveModelSources(): DataSource[] {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    const stop = subscribeProject(bump);
    window.addEventListener(RESEARCH_CHANGED, bump);
    return () => {
      stop();
      window.removeEventListener(RESEARCH_CHANGED, bump);
    };
  }, []);
  // Research runs are kept in their own store, which is read in its own time.
  const [research, setResearch] = useState<{ projectId: string; rows: RunRow[] } | null>(null);
  useEffect(() => {
    const projectId = getActiveProjectId();
    if (!projectId) return;
    let live = true;
    researchRows(projectId)
      .catch(() => [] as RunRow[])
      .then((rows) => live && setResearch({ projectId, rows }));
    return () => {
      live = false;
    };
  }, [tick]);
  return useMemo(() => {
    void tick;
    const projectId = getActiveProjectId();
    if (!projectId) return [];
    const runs = [...rowsOfProject(projectId), ...(research?.projectId === projectId ? research.rows : [])];
    return [...liveModelSources(getAssetsByType("evaluationRun", projectId), getAssetsByType("modelArtifact", projectId), getAssetsByType("explanation", projectId)), ...experimentSources(runs)];
  }, [tick, research]);
}
