"use client";

// The head-on-an-encoder half of the Fine-Tune screen's state: which encoder, which columns, what settings, the plan that follows
// (lib/fineTune/head/plan.ts), and the run. The screen's own hook (useFineTune) owns the run in progress, and hands this one a slot
// to begin, update and finish it in, so a head tune appears in the same run list and panels as any other fine-tune.

import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { suggestColumns } from "@/lib/fineTune/head/columns";
import { defaultHeadSettings, type HeadSettings } from "@/lib/fineTune/head/defaults";
import { encoderSupport, type EncoderSupport } from "@/lib/fineTune/head/encoderSupport";
import { planHeadTune, type HeadPlan } from "@/lib/fineTune/head/plan";
import { headHyperparams, recordHeadTune } from "@/lib/fineTune/head/records";
import { runHeadTune } from "@/lib/fineTune/head/run";
import type { HubModelDetail } from "@/lib/fineTune/hubSearch";
import type { DatasetChoice } from "@/lib/fineTune/plan";
import type { EncoderDtype, EncoderSpec } from "@/lib/ml/encoders";
import { getActiveProject } from "@/lib/project-store";
import type { LiveRun, RunStatus } from "./runView";

/** Where the head tune puts the run it is making: the screen's current run. */
export interface RunSlot {
  running: boolean;
  begin(run: LiveRun): void;
  patch(update: (run: LiveRun) => LiveRun): void;
  setWaiting(message: string | null): void;
  /** Hands over what stops the run, or clears it when the run is over. */
  setAbort(controller: AbortController | null): void;
  /** Hands over what the Stop button does when it is not an abort of work done here (a run on a kernel is asked to stop), or clears it. */
  setStopper(stop: (() => void) | null): void;
  /** Lets go of the run on the screen: it is no longer in progress here. */
  clear(): void;
}

export interface HeadTuneInput {
  hub: { selection: { modelId: string }; pipelineTag: string | null } | null;
  /** Undefined while the Hub is being asked; null when it could not say. */
  hubDetail: HubModelDetail | null | undefined;
  dataset: DatasetChoice | null;
  datasetAssetId: string | null;
  outputName: string;
  slot: RunSlot;
}

export type HeadMode = "head" | "script";

export function useHeadTune({ hub, hubDetail, dataset, datasetAssetId, outputName, slot }: HeadTuneInput) {
  const support = useMemo<EncoderSupport | null | undefined>(() => (hubDetail === undefined ? undefined : hubDetail === null ? null : encoderSupport(hubDetail)), [hubDetail]);
  const canTuneHead = !!support?.usable && (support.kind === "text" || support.kind === "image");
  /** A LoRA script has a template for text; there is none for pictures. */
  const canWriteScript = !!support?.usable && support.kind === "text";

  // What the person chose; a choice that no longer applies (another dataset, another model) falls back to what the data suggests.
  const [modeChoice, setModeChoice] = useState<HeadMode | null>(null);
  const mode: HeadMode = canTuneHead ? (canWriteScript ? (modeChoice ?? "head") : "head") : "script";
  const [dtypeChoice, setDtypeChoice] = useState<EncoderDtype | null>(null);
  const [columns, setColumns] = useState<{ input: string | null; label: string | null }>({ input: null, label: null });
  const suggested = useMemo(() => suggestColumns(dataset), [dataset]);
  const headers = dataset?.headers ?? [];
  const inputColumn = columns.input && headers.includes(columns.input) ? columns.input : suggested.input;
  const chosenLabel = columns.label && headers.includes(columns.label) ? columns.label : suggested.label;
  const labelColumn = chosenLabel === inputColumn ? null : chosenLabel;
  const [settings, setSettings] = useState<HeadSettings>(defaultHeadSettings);
  const patchSettings = useCallback((patch: Partial<HeadSettings>) => setSettings((current) => ({ ...current, ...patch })), []);
  const [rowsPerSecond, setRowsPerSecond] = useState<number | null>(null);

  const dtype: EncoderDtype | null = support?.options.find((option) => option.dtype === dtypeChoice)?.dtype ?? support?.options[0]?.dtype ?? null;
  const spec = useMemo<EncoderSpec | null>(() => (hub && support?.usable && support.kind && dtype ? { kind: support.kind, modelId: hub.selection.modelId, dtype, pooling: support.kind === "text" ? "mean" : "cls", normalize: true } : null), [hub, support, dtype]);

  const plan: HeadPlan = useMemo(
    () => planHeadTune({ encoder: hub ? { modelId: hub.selection.modelId, support } : null, dataset, inputColumn, labelColumn, rowsPerSecond }),
    [hub, support, dataset, inputColumn, labelColumn, rowsPerSecond],
  );

  const start = useCallback(async () => {
    if (slot.running || mode !== "head" || !plan.ready || !plan.rows || !spec) return;
    const rows = plan.rows;
    const controller = new AbortController();
    slot.setAbort(controller);
    const projectId = getActiveProject()?.id;
    const runSettings = settings;
    const name = outputName;
    const columnsUsed = { input: inputColumn!, label: labelColumn! };
    slot.setWaiting(null);
    slot.begin({
      status: "running",
      method: "head",
      title: name,
      baseModelName: spec.modelId,
      encoder: null,
      phase: { phase: "loading", status: "initiate" },
      epochs: [],
      base: null,
      outcome: null,
      settings: { epochs: runSettings.epochs, batchSize: runSettings.batchSize, learningRate: runSettings.learningRate, trainableLayers: 0, earlyStopPatience: runSettings.earlyStopPatience },
      hyperparams: headHyperparams(runSettings),
      classNames: plan.classNames,
      rows: { train: rows.train.length, val: rows.val.length, split: rows.split, droppedMissingTarget: rows.droppedBlankLabel, droppedUnseenLabel: 0, droppedBlankInput: rows.droppedBlankInput, leftOut: rows.leftOut },
      tunedModelAssetId: null,
      runAssetId: null,
    });

    const outcome = await runHeadTune({
      spec,
      rows: { train: rows.train, val: rows.val },
      classNames: plan.classNames,
      settings: runSettings,
      outputName: name,
      signal: controller.signal,
      onWaiting: slot.setWaiting,
      onPhase: (phase) => slot.patch((run) => ({ ...run, phase })),
      onEpoch: (point) => {
        slot.setWaiting(null);
        slot.patch((run) => ({ ...run, epochs: [...run.epochs, point] }));
      },
      onBase: (base) => slot.patch((run) => ({ ...run, base })),
    });
    slot.setAbort(null);
    slot.setWaiting(null);
    if (outcome.rowsPerSecond) setRowsPerSecond(outcome.rowsPerSecond);
    const recorded = await recordHeadTune({ datasetAssetId, inputColumn: columnsUsed.input, labelColumn: columnsUsed.label, classNames: plan.classNames, rows, settings: runSettings, outputName: name, outcome }, projectId);
    const status: RunStatus = outcome.error ? "failed" : outcome.stopped ? "stopped" : "done";
    slot.patch((run) => ({ ...run, status, phase: null, encoder: outcome.encoder, outcome, tunedModelAssetId: recorded.model?.id ?? null, runAssetId: recorded.trainingRun?.id ?? null }));
    if (outcome.error) toast.error("The head could not be tuned.", { description: outcome.error });
    else if (recorded.model) toast.success(`“${recorded.model.name}” was saved in this browser`, { description: outcome.stopped ? "Stopped by you; this is the best epoch so far." : `It reads ${outcome.encoder?.kind === "image" ? "a picture" : "a text"} through the encoder, and is in Deployment.` });
    else if (outcome.stopped) toast("Stopped. Nothing was kept.");
    else if (!outcome.artifact) toast.error("The run finished without producing a model.");
  }, [slot, mode, plan, spec, settings, outputName, inputColumn, labelColumn, datasetAssetId]);

  return {
    support,
    canTuneHead,
    canWriteScript,
    mode,
    setMode: setModeChoice,
    dtype,
    setDtype: setDtypeChoice,
    spec,
    inputColumn,
    labelColumn,
    setInputColumn: (input: string | null) => setColumns((current) => ({ ...current, input })),
    setLabelColumn: (label: string | null) => setColumns((current) => ({ ...current, label })),
    settings,
    patchSettings,
    resetSettings: () => setSettings(defaultHeadSettings()),
    plan,
    rowsPerSecond,
    start,
  };
}

export type HeadTuneController = ReturnType<typeof useHeadTune>;
