"use client";

// What the Deployment screen needs to know about a Hugging Face model, apart from what every deployment needs: what the Hub says about it (read once per session, and again when
// asked), and the build of its bundle. A trained model's build is useDeployment's own; this is the same lifecycle for a model that stays on the Hub: debounced, refused when the
// browser has no room for the copy of the weights the person asked for, stored as the deployment's latest build.

import { useCallback, useEffect, useMemo, useState } from "react";
import { getHfConnection } from "@/lib/huggingface/token";
import type { AppSpec } from "@/lib/deploy/app/spec";
import { loadHubRuntimeFiles } from "@/lib/deploy/bundle/runtimeFiles";
import type { BundleFile } from "@/lib/deploy/bundle/files";
import { buildHubBundle } from "@/lib/deploy/hub/bundle";
import { runHubChecks } from "@/lib/deploy/hub/checks";
import { fetchHubFacts, HubFactsError, type HubFacts } from "@/lib/deploy/hub/facts";
import { readHubSource, resolveHubStrings, type HubSource, type HubStrings } from "@/lib/deploy/hub/source";
import type { HubOptionValue } from "@/lib/deploy/hub/tasks";
import { fetchWeights, planWeights, type WeightPlan } from "@/lib/deploy/hub/weights";
import { getDeployment, saveHubSettings, saveRelease, trimReleases } from "@/lib/deploy/records";
import { roomForBuild } from "@/lib/deploy/storage";
import { IDLE_BUILD, type BuildState } from "./buildState";

export interface HubFactsState {
  facts: HubFacts | null;
  /** A sentence about why the Hub could not be asked, or about what it said. */
  error: string | null;
  loading: boolean;
  /** Asks again, whatever was kept. */
  refresh(): void;
}

const kept = new Map<string, HubFacts>();
const FACTS_TIMEOUT_MS = 8000;

/** What the Hub says about a model. Read once per session per model; an error is not kept, so the next ask tries again. */
export function useHubFacts(modelId: string | null): HubFactsState {
  const [state, setState] = useState<{ id: string; facts: HubFacts | null; error: string | null } | null>(null);
  const [nonce, setNonce] = useState(0);
  // What was read earlier in the session is used as it is; asking again is the person's to ask.
  const cached = modelId && nonce === 0 ? (kept.get(modelId) ?? null) : null;
  useEffect(() => {
    if (!modelId || cached) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FACTS_TIMEOUT_MS);
    void (async () => {
      try {
        // A private or gated model is only listed for an account that can read it.
        const connection = await getHfConnection().catch(() => null);
        const facts = await fetchHubFacts(modelId, { token: connection?.token ?? null, signal: controller.signal });
        kept.set(modelId, facts);
        setState({ id: modelId, facts, error: null });
      } catch (error) {
        if (controller.signal.aborted && !(error instanceof HubFactsError)) return void setState({ id: modelId, facts: null, error: "Hugging Face did not answer in time, so the model's sizes and licence are not shown. The page can still be set up." });
        setState({ id: modelId, facts: null, error: error instanceof Error ? error.message : String(error) });
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [modelId, nonce, cached]);
  const refresh = useCallback(() => {
    if (modelId) kept.delete(modelId);
    setState(null);
    setNonce((n) => n + 1);
  }, [modelId]);
  const here = state && state.id === modelId ? state : null;
  return { facts: cached ?? here?.facts ?? null, error: cached ? null : (here?.error ?? null), loading: !!modelId && !cached && !here, refresh };
}

export interface HubBuildInput {
  projectId: string | null;
  deploymentId: string | null;
  name: string;
  source: HubSource | null;
  strings: Record<string, string> | undefined;
  app: AppSpec | null;
  facts: HubFactsState;
  /** Changes to ask for a new build with the same inputs. */
  nonce: number;
}

export interface HubBuild {
  build: BuildState;
  /** How far the copy of the model's files has got, while it is being made. */
  copying: { done: number; total: number } | null;
  /** What a copy of the weights would hold, or why there cannot be one. */
  plan: WeightPlan | null;
}

const BUILD_DELAY_MS = 600;

export function useHubBuild({ projectId, deploymentId, name, source, strings, app, facts, nonce }: HubBuildInput): HubBuild {
  const [built, setBuilt] = useState<{ key: string; state: BuildState } | null>(null);
  const [copying, setCopying] = useState<{ done: number; total: number } | null>(null);
  const plan = useMemo(() => (source && source.weights === "bundle" ? planWeights(facts.facts, source) : null), [source, facts.facts]);

  const sourceKey = source ? JSON.stringify(source) : "";
  const appKey = app ? JSON.stringify(app) : "";
  const stringsKey = strings ? JSON.stringify(strings) : "";
  const factsKey = [facts.facts?.revision, facts.facts?.license, facts.facts?.gated, facts.facts?.private, !!facts.facts, facts.error].join("/");
  const buildKey = [deploymentId, sourceKey, stringsKey, appKey, name, factsKey, nonce].join("|");
  const inputsReady = !!(projectId && deploymentId && source && app) && !facts.loading;
  const same = !!built && built.key.startsWith(`${deploymentId}|`);
  const build: BuildState = !source ? IDLE_BUILD : !inputsReady ? { ...(same ? built.state : IDLE_BUILD), status: "building", error: null } : built && built.key === buildKey ? built.state : { ...(same ? built.state : IDLE_BUILD), status: "building", error: null };

  useEffect(() => {
    if (!projectId || !deploymentId || !source || !app || facts.loading) return;
    let cancelled = false;
    const done = (state: BuildState) => !cancelled && setBuilt({ key: buildKey, state });
    const run = async () => {
      try {
        const runtime = await loadHubRuntimeFiles();
        let weights: BundleFile[] | undefined;
        if (source.weights === "bundle" && plan?.ok) {
          const room = await roomForBuild(projectId, Math.ceil(plan.totalBytes * 1.1) + 200 * 1024);
          if (cancelled) return;
          if (!room.ok) return void done({ status: "refused", bundle: null, report: null, error: null, refused: room });
          const revision = source.revision ?? facts.facts?.revision;
          if (!revision) throw new Error("The Hub did not say which commit of the model to copy, so a copy cannot be made. Try again in a moment.");
          setCopying({ done: 0, total: plan.totalBytes });
          try {
            weights = await fetchWeights(plan, { modelId: source.modelId, revision, onProgress: (d, total) => !cancelled && setCopying({ done: d, total }) });
          } finally {
            setCopying(null);
          }
          if (cancelled) return;
        }
        const bundle = await buildHubBundle({ source, name, app, runtime, facts: facts.facts, weights, strings });
        const report = runHubChecks({ source, facts: facts.facts, factsError: facts.error, bundle, license: app.card.license });
        if (cancelled) return;
        done({ status: "ready", bundle, report, error: null, refused: null });
        await saveRelease(projectId, deploymentId, bundle, report, { modelHash: null, destination: "build" });
        await trimReleases(projectId, deploymentId, getDeployment(projectId, deploymentId)?.trim);
      } catch (error) {
        done({ status: "error", bundle: null, report: null, error: error instanceof Error ? error.message : String(error), refused: null });
      }
    };
    const timer = setTimeout(run, BUILD_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Only what goes into the build restarts it, which `buildKey` names; the deployment record changes whenever a release is stored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildKey, projectId, facts.loading]);

  return { build, copying, plan };
}

/** Everything the sections of a Hugging Face model's deployment need besides what every deployment has. */
export interface HubController {
  source: HubSource;
  /** The words only a Hub page has, with the person's wording over the defaults. */
  strings: HubStrings;
  facts: HubFactsState;
  /** What a copy of the model's files would hold, or why there cannot be one. Null while the files stay on the Hub. */
  plan: WeightPlan | null;
  /** How far the copy has got, while it is being made. */
  copying: { done: number; total: number } | null;
  /** Changes the model's settings. What is left out stays. */
  setSource(patch: Partial<Omit<HubSource, "dtype" | "options">> & { dtype?: Partial<HubSource["dtype"]>; options?: Record<string, HubOptionValue> }): void;
  setStrings(next: Record<string, string>): void;
  /** The commit the Hub is at now, when it is not the one the page is pinned to. */
  newerRevision: string | null;
  useLatestRevision(): void;
}

export interface HubControllerInput {
  projectId: string | null;
  deploymentId: string | null;
  source: HubSource | null;
  strings: Record<string, string> | undefined;
  facts: HubFactsState;
  built: HubBuild;
}

/** The Model section's handle on a Hugging Face deployment: its settings, what the Hub says, and the ways to change them. Null for any other deployment. */
export function useHubController({ projectId, deploymentId, source, strings, facts, built }: HubControllerInput): HubController | null {
  const latest = facts.facts?.revision ?? null;
  if (!source || !projectId || !deploymentId) return null;
  return {
    source,
    strings: resolveHubStrings(strings),
    facts,
    plan: built.plan,
    copying: built.copying,
    setSource: (patch) => {
      const next = readHubSource({ ...source, ...patch, dtype: { ...source.dtype, ...patch.dtype }, options: patch.options ?? source.options }, source);
      if (next) saveHubSettings(projectId, deploymentId, { source: next });
    },
    setStrings: (next) => void saveHubSettings(projectId, deploymentId, { strings: next }),
    newerRevision: latest && source.revision && latest !== source.revision ? latest : null,
    useLatestRevision: () => {
      if (latest) saveHubSettings(projectId, deploymentId, { source: { ...source, revision: latest } });
    },
  };
}
