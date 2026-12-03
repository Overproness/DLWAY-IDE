"use client";

// The deployment of a classical model: its saved file read from the project, what it takes and gives worked out from it, and the bundle built and checked like any other. The model is scored by
// the runtime that ships in the bundle, so no library is loaded.

import { useEffect, useMemo, useState } from "react";
import type { AppSpec } from "@/lib/deploy/app/spec";
import { buildClassicalBundle } from "@/lib/deploy/bundle/classical";
import { loadRuntimeFiles } from "@/lib/deploy/bundle/runtimeFiles";
import { runChecks } from "@/lib/deploy/checks/run";
import { resolveClassicalSignature } from "@/lib/deploy/classical/signature";
import { profileForModel, type ModelProfile } from "@/lib/deploy/profile";
import { getDeployment, saveRelease, trimReleases } from "@/lib/deploy/records";
import type { ResolvedSignature, SignatureCorrections } from "@/lib/deploy/signature/types";
import { estimateBuildBytes, roomForBuild } from "@/lib/deploy/storage";
import { loadClassicalModelOfAsset } from "@/lib/ml/classical/register";
import type { ClassicalModelFile } from "@/lib/ml/classical/types";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { findPrep, type FoundPrep } from "@/lib/deploy/prep/find";
import { lowerPrep, type Lowered } from "@/lib/deploy/prep/lower";
import { IDLE_BUILD, NO_VARIANTS, type BuildState } from "./buildState";

const BUILD_DELAY_MS = 600;

/** The classical model behind a deployment and what its page asks for: the raw columns when it was trained on data a fitted preparation made and that preparation can travel with it. */
export function useClassicalModel(projectId: string | null, assetId: string | null, corrections: SignatureCorrections) {
  const [read, setRead] = useState<{ id: string; file: ClassicalModelFile | null; profile: ModelProfile | null; prep: FoundPrep | null } | null>(null);
  useEffect(() => {
    if (!projectId || !assetId) return;
    let alive = true;
    void (async () => {
      const file = await loadClassicalModelOfAsset(projectId, assetId).catch(() => null);
      const profile = file ? await profileForModel(projectId, assetId).catch(() => null) : null;
      // The preparation is found the same way as a network's: up the model's lineage to the nearest fitted preprocessing. A classical file carries none of its own.
      const prep = file ? await findPrep(projectId, assetId, { featureNames: file.encoding.headers } as ModelArtifactFile).catch(() => null) : null;
      if (alive) setRead({ id: assetId, file, profile, prep });
    })();
    return () => {
      alive = false;
    };
  }, [projectId, assetId]);
  const mine = read && read.id === assetId ? read : null;
  // A model that reads some columns as text takes them as they are: only a model of numbers is put behind the program.
  const lowered = useMemo<Lowered | null>(() => {
    const file = mine?.file;
    if (!file || !mine.prep) return null;
    const numeric = file.encoding.mode !== "mixed" || file.encoding.headers.every((_, i) => file.encoding.isNumeric?.[i] !== false);
    return numeric ? lowerPrep(mine.prep.source, file.encoding.headers) : null;
  }, [mine]);
  const resolved = useMemo<ResolvedSignature | null>(
    () => (mine?.file ? resolveClassicalSignature(mine.file, mine.profile?.profile, corrections, lowered?.ok ? { lowered, rawProfile: mine.prep?.rawProfile } : undefined) : null),
    [mine, corrections, lowered],
  );
  return { file: mine?.file ?? null, profile: mine?.profile ?? null, resolved, found: mine?.prep ?? null, lowered, loading: !!assetId && !mine, error: mine && !mine.file ? "This model's saved copy is no longer in this browser's storage. Train it again." : null };
}

export interface ClassicalBuildInput {
  projectId: string | null;
  deploymentId: string | null;
  file: ClassicalModelFile | null;
  modelHash: string | null;
  resolved: ResolvedSignature | null;
  name: string;
  app: AppSpec | null;
  nonce: number;
}

export function useClassicalBuild({ projectId, deploymentId, file, modelHash, resolved, name, app, nonce }: ClassicalBuildInput): BuildState {
  const [built, setBuilt] = useState<{ key: string; state: BuildState } | null>(null);
  const signature = resolved?.ready ? resolved.signature : null;
  const key = [deploymentId, modelHash, signature ? JSON.stringify(signature) : "", app ? JSON.stringify(app) : "", name, nonce].join("|");
  const ready = !!(projectId && deploymentId && file && signature && app);
  const same = !!built && built.key.startsWith(`${deploymentId}|`);
  const findings = useMemo(() => resolved?.findings ?? [], [resolved]);

  useEffect(() => {
    if (!projectId || !deploymentId || !file || !signature || !app) return;
    let cancelled = false;
    const done = (state: BuildState) => !cancelled && setBuilt({ key, state });
    const timer = setTimeout(async () => {
      try {
        const room = await roomForBuild(projectId, estimateBuildBytes(JSON.stringify(file).length));
        if (cancelled) return;
        if (!room.ok) return void done({ status: "refused", bundle: null, report: null, error: null, refused: room });
        const runtime = await loadRuntimeFiles();
        const bundle = await buildClassicalBundle({ file, signature, name, app, runtime });
        const report = await runChecks({ bundle, findings });
        if (cancelled) return;
        done({ status: "ready", bundle, report, error: null, refused: null, variants: NO_VARIANTS });
        await saveRelease(projectId, deploymentId, bundle, report, { modelHash, destination: "build" });
        await trimReleases(projectId, deploymentId, getDeployment(projectId, deploymentId)?.trim);
      } catch (error) {
        done({ status: "error", bundle: null, report: null, error: error instanceof Error ? error.message : String(error), refused: null });
      }
    }, BUILD_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Only what goes into the build restarts it, which `key` names; the deployment record changes whenever a release is stored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, projectId, !!file]);

  if (!file) return IDLE_BUILD;
  if (!ready) return { ...(same ? built!.state : IDLE_BUILD), status: resolved && !resolved.ready ? "blocked" : "building", error: null };
  return built && built.key === key ? built.state : { ...(same ? built!.state : IDLE_BUILD), status: "building", error: null };
}
