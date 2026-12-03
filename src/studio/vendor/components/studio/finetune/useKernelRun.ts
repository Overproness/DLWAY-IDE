"use client";

// The kernel half of the Fine-Tune screen's state: whether a kernel is attached and what it is like, and a LoRA run on it: started, watched,
// stopped, picked up again after a reload, its adapter downloaded, its files removed from the kernel. The run itself is lib/fineTune/kernel;
// this hook is what shows it in the screen's own run list and panels, through the slot the screen's hook (useFineTune) hands it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { bringAdapterBack, driveKernelRun, type DriveEnd } from "@/lib/fineTune/kernel/drive";
import { KernelApi, newRunId, type KernelPreflight } from "@/lib/fineTune/kernel/api";
import { preflightWarnings } from "@/lib/fineTune/kernel/preflight";
import { KernelJob, type KernelJobView } from "@/lib/fineTune/kernel/job";
import { resultOf, type KernelProgress } from "@/lib/fineTune/kernel/protocol";
import { keepCapsuleStart, kernelRunAssetId, markKernelFilesRemoved, recordAdapterFetch, recordKernelRunProgress, recordKernelRunStart, type KernelRunMeta } from "@/lib/fineTune/kernel/records";
import { sealKernelCapsule, startKernelCapsule, type KernelCapsuleInput } from "@/lib/repro/capsule/kernelRun";
import type { FineTuneOutcome } from "@/lib/fineTune/run";
import { buildBundleZip, describeBundle } from "@/lib/ml/exportBundles";
import { RemoteKernelSession } from "@/lib/ml/tune/remoteKernelSession";
import { getActiveProject, getAsset } from "@/lib/project-store";
import { connectionLabel } from "@/lib/runtime/jupyter/connection";
import { useRemoteRuntimeStore } from "@/lib/runtime/remoteRuntimeStore";
import type { RunSlot } from "./useHeadTune";
import { viewFromAsset, type KernelRunView, type LiveRun, type RunStatus } from "./runView";

/** The pause between the pieces of the adapter: a relay answers a limited number of requests a minute, and a server may drop output sent too fast. */
const ADAPTER_PAUSE_MS = { relay: 800, direct: 150 } as const;

/** The most rows of data DLWAY sends to a kernel: it goes in pieces through calls of a few hundred KB each. */
export const MAX_DATASET_BYTES = 25 * 1024 * 1024;

export interface KernelStartInput {
  script: string;
  datasetCsv: string;
  modelId: string;
  task: string;
  outputName: string;
  datasetAssetId: string | null;
  hyperparams: Record<string, unknown>;
  classNames: string[];
  /** The rows the script reads, for the run's capsule. */
  data?: KernelCapsuleInput["data"];
}

export type Preflight = { state: "idle" } | { state: "checking" } | { state: "ready"; info: KernelPreflight; warnings: string[] } | { state: "failed"; message: string };

const STAGE_TEXT: Record<string, string> = {
  starting: "Starting on the kernel",
  installing: "Installing what the kernel lacks",
  loading: "Loading the model and the data",
  training: "Training",
  saving: "Saving the adapter",
  fetching: "Bringing the adapter back",
  lost: "Lost contact with the kernel",
};

export function kernelViewOf(meta: KernelRunMeta, view: KernelJobView, extra: { fetching: { done: number; total: number } | null }): KernelRunView {
  const { progress } = view;
  return {
    label: meta.label,
    runId: meta.runId,
    folder: meta.folder,
    stage: extra.fetching ? "fetching" : view.contact === "lost" ? "lost" : progress.stage,
    message: extra.fetching ? STAGE_TEXT.fetching : view.contact === "lost" ? STAGE_TEXT.lost : progress.message || STAGE_TEXT[progress.stage] || "",
    log: view.log.slice(-120),
    contact: view.contact,
    steps: progress.steps,
    stopping: view.stopping,
    adapterBundleId: null,
    fetching: extra.fetching,
    fetchError: null,
    filesOnKernel: true,
    files: progress.files,
    detached: false,
    recoveries: progress.recoveries,
    finalSettings: progress.finalSettings,
    memoryFailure: progress.failure,
  };
}

/** The live run's fields that come from what the kernel has said. */
function patchFromProgress(run: LiveRun, progress: KernelProgress, kernel: KernelRunView): LiveRun {
  return {
    ...run,
    epochs: progress.epochs,
    base: progress.baseline && progress.baseline.loss !== null ? { loss: progress.baseline.loss, ...(progress.baseline.accuracy !== null ? { accuracy: progress.baseline.accuracy } : {}) } : null,
    classNames: progress.classNames.length > 0 ? progress.classNames : run.classNames,
    rows: progress.rows ? { train: progress.rows.train, val: progress.rows.val, split: "held-out" } : run.rows,
    kernel,
  };
}

function outcomeOf(progress: KernelProgress, status: RunStatus): FineTuneOutcome {
  return { artifact: null, epochs: progress.epochs, result: resultOf(progress), stopped: status === "stopped", error: progress.error?.message ?? null, transient: false, code: "" };
}

/** A session on the attached kernel, started: its first call checks that the kernel answers. A kernel busy for a moment with something else is waited for. */
async function openKernelApi(): Promise<KernelApi> {
  const session = new RemoteKernelSession();
  for (let attempt = 0; ; attempt++) {
    try {
      await session.start();
      return new KernelApi(session);
    } catch (error) {
      const busy = error instanceof Error && /busy with another run/i.test(error.message);
      if (!busy || attempt >= 12) throw error;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
  }
}

const download = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

export function useKernelRun({ slot }: { slot: RunSlot }) {
  const config = useRemoteRuntimeStore((state) => state.config);
  const kernel = useRemoteRuntimeStore((state) => state.kernel);
  const status = useRemoteRuntimeStore((state) => state.status);
  const attached = !!config && !!kernel;
  const ready = attached && (status === "ready" || status === "running");
  const label = config ? connectionLabel(config) : null;
  const relay = config?.transport === "relay";

  // ── A look at the kernel ────────────────────────────────────────────────
  const [looked, setPreflight] = useState<Preflight>({ state: "idle" });
  // What was seen of a kernel that is no longer attached is not shown for the next one.
  const preflight = useMemo<Preflight>(() => (attached ? looked : { state: "idle" }), [attached, looked]);
  // What the last look at the kernel saw: the GPU the next run records itself against, so what fitted on it can be offered again, and its Python, for the capsule.
  const preflightSeen = useRef<KernelPreflight | null>(null);
  useEffect(() => {
    preflightSeen.current = preflight.state === "ready" ? preflight.info : null;
  }, [preflight]);
  const checkedFor = useRef<string | null>(null);
  const check = useCallback(async () => {
    const current = useRemoteRuntimeStore.getState();
    if (!current.config || !current.kernel) return;
    checkedFor.current = current.kernel.id;
    setPreflight({ state: "checking" });
    try {
      const info = await (await openKernelApi()).preflight();
      setPreflight({ state: "ready", info, warnings: preflightWarnings(info) });
    } catch (error) {
      setPreflight({ state: "failed", message: error instanceof Error ? error.message : String(error) });
    }
  }, []);
  // The first time a kernel is seen, and not while a run is going (a look occupies the kernel for a moment).
  useEffect(() => {
    if (!ready || slot.running || !kernel || checkedFor.current === kernel.id) return;
    void check();
  }, [ready, slot.running, kernel, check]);
  useEffect(() => {
    if (!attached) checkedFor.current = null;
  }, [attached]);

  // ── The run in this session ─────────────────────────────────────────────
  const jobRef = useRef<{ job: KernelJob; meta: KernelRunMeta; runAssetId: string; outputName: string; baseModelName: string; controller: AbortController } | null>(null);

  const supervise = useCallback(
    async (held: NonNullable<typeof jobRef.current>): Promise<DriveEnd | null> => {
      const projectId = getActiveProject()?.id;
      if (!projectId) return null;
      const { job, meta, runAssetId } = held;
      slot.setAbort(held.controller);
      slot.setStopper(() => void job.requestStop().catch((error) => toast.error("Could not ask the run to stop.", { description: error instanceof Error ? error.message : String(error) })));
      const end = await driveKernelRun({
        job,
        projectId,
        runAssetId,
        outputName: held.outputName,
        baseModelName: held.baseModelName,
        signal: held.controller.signal,
        fetchPauseMs: ADAPTER_PAUSE_MS[useRemoteRuntimeStore.getState().config?.transport ?? "direct"],
        onView: (view, extra) => slot.patch((run) => patchFromProgress({ ...run, status: "running" }, view.progress, kernelViewOf(meta, view, extra))),
      });
      slot.setAbort(null);
      slot.setStopper(null);
      const { progress } = end;
      if (end.outcome === "detached") {
        slot.clear();
        return end;
      }
      if (end.outcome === "lost") return end;

      const runStatus: RunStatus = end.outcome === "failed" ? "failed" : end.outcome === "stopped" ? "stopped" : "done";
      slot.patch((run) => ({
        ...patchFromProgress(run, progress, { ...kernelViewOf(meta, job.view, { fetching: null }), adapterBundleId: end.adapterBundleAssetId, fetchError: end.fetchError }),
        status: runStatus,
        outcome: outcomeOf(progress, runStatus),
        runAssetId,
      }));
      if (end.outcome === "failed") toast.error("The run on the kernel failed.", { description: progress.error?.message });
      else if (end.fetchError) toast.warning("The run finished, but its adapter was not brought back.", { description: end.fetchError });
      else if (end.adapterBundleAssetId) toast.success(`“${held.outputName}” adapter was saved in this project`, { description: end.outcome === "stopped" ? "Stopped by you; this is the best epoch so far." : "It is a LoRA adapter: download it and load it with PEFT." });
      else if (end.outcome === "stopped") toast("Stopped. Nothing was kept.");
      return end;
    },
    [slot],
  );

  /** Sends the script and the rows to the kernel and starts the run there. */
  const start = useCallback(
    async (input: KernelStartInput) => {
      if (slot.running) return;
      const connected = useRemoteRuntimeStore.getState();
      const projectId = getActiveProject()?.id;
      if (!connected.config || !connected.kernel) return void toast.error("Attach a kernel first: use the Python runtime button.");
      if (!projectId) return void toast.error("Open a project first: the run is recorded in it.");
      if (new Blob([input.datasetCsv]).size > MAX_DATASET_BYTES) return void toast.error("The data is too large to send to a kernel from here.", { description: `Up to ${MAX_DATASET_BYTES / 1024 / 1024} MB goes through the browser.` });

      let api: KernelApi;
      try {
        api = await openKernelApi();
      } catch (error) {
        return void toast.error("The kernel did not answer.", { description: error instanceof Error ? error.message : String(error) });
      }
      const runId = newRunId();
      const job = new KernelJob({ api, runId });
      const meta: KernelRunMeta = { label: connectionLabel(connected.config), provider: connected.config.provider, runId, folder: job.folder };
      const baseModelName = input.modelId;
      const record = recordKernelRunStart({ outputName: input.outputName, baseModelName, task: input.task, datasetAssetId: input.datasetAssetId, hyperparams: input.hyperparams, kernel: meta, startedAt: Date.now(), gpu: preflightSeen.current?.gpu ?? null }, projectId);
      if (!record) return void toast.error("The run could not be recorded in the project.");
      if (input.data) {
        try {
          const look = preflightSeen.current;
          const capsuleStart = await startKernelCapsule({ projectId, script: input.script, datasetAssetId: input.datasetAssetId, data: input.data, settings: { ...input.hyperparams, baseModel: baseModelName, task: input.task }, look: look ? { python: look.python, platform: look.platform, packages: look.packages, gpu: look.gpu, gpuMemoryGB: look.gpuMemoryGB } : null });
          keepCapsuleStart(record.id, capsuleStart, projectId);
        } catch {
          // The run goes ahead without a capsule.
        }
      }

      const controller = new AbortController();
      const held = { job, meta, runAssetId: record.id, outputName: input.outputName, baseModelName, controller };
      jobRef.current = held;
      const hyper = input.hyperparams as { epochs?: number; batchSize?: number; learningRate?: number };
      slot.setWaiting(null);
      slot.begin({
        status: "running",
        method: "lora",
        title: input.outputName,
        baseModelName,
        encoder: null,
        phase: null,
        kernel: kernelViewOf(meta, job.view, { fetching: null }),
        epochs: [],
        base: null,
        outcome: null,
        settings: { epochs: hyper.epochs ?? 0, batchSize: hyper.batchSize ?? 0, learningRate: hyper.learningRate ?? 0, trainableLayers: 0, earlyStopPatience: 0 },
        hyperparams: input.hyperparams as LiveRun["hyperparams"],
        classNames: input.classNames,
        rows: null,
        tunedModelAssetId: null,
        runAssetId: record.id,
      });
      slot.setAbort(controller);

      try {
        await job.start({ script: input.script, dataset: input.datasetCsv, datasetName: input.outputName }, controller.signal);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const progress = { ...job.view.progress, stage: "failed" as const, message: "The run could not be started", error: { message: `Could not start the run on the kernel: ${message}`, detail: null }, finished: true };
        recordKernelRunProgress(record.id, { progress, outcome: "failed" }, projectId);
        slot.setAbort(null);
        void job.cleanup().catch(() => undefined); // whatever of the files got there
        slot.patch((run) => ({ ...patchFromProgress(run, progress, { ...kernelViewOf(meta, { ...job.view, progress }, { fetching: null }), stage: "failed" }), status: "failed", outcome: outcomeOf(progress, "failed") }));
        toast.error("The run could not be started on the kernel.", { description: message });
        return;
      }
      await supervise(held);
    },
    [slot, supervise],
  );

  /** Looks at a run again: after contact was lost, or in a later session. `runAssetId` is the run's record. */
  const resume = useCallback(
    async (runAssetId: string) => {
      const projectId = getActiveProject()?.id;
      const connected = useRemoteRuntimeStore.getState();
      if (slot.running) return void toast("A run is already in progress.");
      if (!projectId || !connected.config || !connected.kernel) return void toast.error("Attach the kernel the run is on, then reconnect.");
      const asset = getAsset(runAssetId, projectId);
      const view = asset ? viewFromAsset(asset, (id) => getAsset(id, projectId)) : null;
      if (!asset || !view?.kernel) return void toast.error("This run's record does not say where it is.");
      const meta: KernelRunMeta = { label: connectionLabel(connected.config), provider: connected.config.provider, runId: view.kernel.runId, folder: view.kernel.folder };
      let api: KernelApi;
      try {
        api = await openKernelApi();
      } catch (error) {
        return void toast.error("The kernel did not answer.", { description: error instanceof Error ? error.message : String(error) });
      }
      const job = new KernelJob({ api, runId: meta.runId });
      const controller = new AbortController();
      const held = { job, meta, runAssetId, outputName: typeof asset.metadata.outputName === "string" ? asset.metadata.outputName : view.title, baseModelName: view.baseModelName, controller };
      jobRef.current = held;
      slot.begin({
        status: "running",
        method: "lora",
        title: view.title,
        baseModelName: view.baseModelName,
        encoder: null,
        phase: null,
        kernel: { ...view.kernel, label: meta.label, detached: false },
        epochs: view.epochs,
        base: view.base,
        outcome: null,
        settings: { epochs: view.hyperparams?.epochs ?? 0, batchSize: view.hyperparams?.batchSize ?? 0, learningRate: view.hyperparams?.learningRate ?? 0, trainableLayers: 0, earlyStopPatience: 0 },
        hyperparams: view.hyperparams,
        classNames: view.classNames,
        rows: view.rows,
        tunedModelAssetId: null,
        runAssetId,
      });
      await supervise(held);
    },
    [slot, supervise],
  );

  /** After contact was lost: the same run, looked at again from where it was. */
  const reconnect = useCallback(async () => {
    const held = jobRef.current;
    if (!held || slot.running === false) return;
    held.controller = new AbortController();
    await supervise(held);
  }, [slot, supervise]);

  /** Stops watching. The run goes on, on the kernel, and the project's record of it can be picked up again. */
  const detach = useCallback(() => {
    jobRef.current?.controller.abort();
    slot.clear();
  }, [slot]);

  // Leaving the screen stops the watching and nothing else.
  useEffect(() => () => jobRef.current?.controller.abort(), []);

  // ── What is done with a finished run ────────────────────────────────────
  const downloadAdapter = useCallback(async (bundleAssetId: string, name: string) => {
    const projectId = getActiveProject()?.id;
    const asset = projectId ? getAsset(bundleAssetId, projectId) : null;
    const bundle = asset ? describeBundle(asset) : null;
    if (!projectId || !bundle) return void toast.error("The adapter is no longer in this project.");
    const zip = await buildBundleZip(projectId, bundle);
    if (!zip) return void toast.error("A file of the adapter is missing from this browser's storage.");
    download(zip, `${name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "adapter"}-adapter.zip`);
  }, []);

  /** Tries again to bring the adapter of a run that ended back into the project. */
  const fetchAgain = useCallback(async (runAssetId: string) => {
    const projectId = getActiveProject()?.id;
    const connected = useRemoteRuntimeStore.getState();
    const asset = projectId ? getAsset(runAssetId, projectId) : null;
    const meta = asset?.metadata.kernel as KernelRunMeta | undefined;
    if (!projectId || !asset || !meta) return;
    if (!connected.config || !connected.kernel) return void toast.error("Attach the kernel the run is on first.");
    const job = new KernelJob({ api: await openKernelApi(), runId: meta.runId });
    const history = asset.metadata.evaluation as { classNames?: string[] } | undefined;
    toast("Bringing the adapter back…");
    const result = await bringAdapterBack({
      job,
      projectId,
      runAssetId,
      outputName: typeof asset.metadata.outputName === "string" ? asset.metadata.outputName : asset.name,
      baseModelName: typeof asset.metadata.baseModelName === "string" ? asset.metadata.baseModelName : "",
      classNames: history?.classNames ?? [],
      pauseMs: ADAPTER_PAUSE_MS[connected.config.transport],
    });
    recordAdapterFetch(runAssetId, result, projectId);
    await sealKernelCapsule(runAssetId, projectId).catch(() => null);
    if (result.fetchError) toast.error("The adapter was not brought back.", { description: result.fetchError });
    else toast.success("The adapter is in this project.");
  }, []);

  const removeFromKernel = useCallback(async (runAssetId: string) => {
    const projectId = getActiveProject()?.id;
    const asset = projectId ? getAsset(runAssetId, projectId) : null;
    const meta = asset?.metadata.kernel as KernelRunMeta | undefined;
    if (!projectId || !meta) return;
    try {
      const removed = await (await openKernelApi()).cleanup(meta.folder);
      if (removed) markKernelFilesRemoved(runAssetId, projectId);
      toast(removed ? "The run's files were removed from the kernel." : "Some of the run's files could not be removed.");
    } catch (error) {
      toast.error("Could not remove the files from the kernel.", { description: error instanceof Error ? error.message : String(error) });
    }
  }, []);

  return useMemo(
    () => ({ attached, ready, label, relay, preflight, check, start, resume, reconnect, detach, downloadAdapter, fetchAgain, removeFromKernel, runAssetIdFor: kernelRunAssetId }),
    [attached, ready, label, relay, preflight, check, start, resume, reconnect, detach, downloadAdapter, fetchAgain, removeFromKernel],
  );
}

export type KernelRunController = ReturnType<typeof useKernelRun>;
