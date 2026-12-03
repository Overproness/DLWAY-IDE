"use client";

// The Hugging Face path: the script that fine-tunes the chosen model on the chosen data — written
// here, run elsewhere. The settings come from the controller; they are read into the same small graph
// the Model Builder draws a Hugging Face fine-tune with (builder/hubGraph.ts), and the script is
// written from that graph, so a setting here and a block there are one path. The graph can be opened
// on the builder's canvas, to be edited there.

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { hubGraphFromSettings, hubScriptFromGraph, type HubSettings } from "../builder/hubGraph";
import { openHubGraphInBuilder } from "../builder/hubGraphAsset";
import { HubButton } from "../datahub/ui/hub";
import { TextLeakNote } from "./TextLeakNote";
import { Card, SectionHeader } from "../research/kit";
import { HubSettingsCard, SCRIPT_TASKS } from "./SetupPanels";
import { ScriptGenPanel } from "./ScriptGenPanel";
import { KernelRunCard, useOomRecovery } from "./KernelSetup";
import { rememberedSplit } from "@/lib/fineTune/kernel/records";
import { findSplitColumn } from "@/lib/fineTune/plan";
import { getProjectAssets } from "@/lib/project-store";
import type { FineTuneController } from "./useFineTune";

/** The task, text column and label column the script is built with: what the person chose, else what the data suggests. */
export function resolveHubScript(ft: FineTuneController) {
  const headers = ft.dataset?.headers ?? [];
  const listed = ft.hub?.pipelineTag;
  const task = ft.hubScript.task ?? (SCRIPT_TASKS.some((entry) => entry.value === listed) ? (listed as string) : "text-classification");
  const labelled = SCRIPT_TASKS.find((entry) => entry.value === task)?.labelled ?? true;
  const textColumn = ft.hubScript.textColumn && headers.includes(ft.hubScript.textColumn) ? ft.hubScript.textColumn : (headers[0] ?? null);
  const suggested = [...headers].reverse().find((header) => header !== textColumn) ?? null;
  const chosen = ft.hubScript.labelColumn;
  const labelColumn = !labelled ? null : chosen === undefined ? suggested : chosen && headers.includes(chosen) ? chosen : null;
  return { task, labelled, textColumn, labelColumn };
}

export function HubScriptSection({ ft }: { ft: FineTuneController }) {
  const { hub, dataSource, hubScript, outputName, hubDetail } = ft;
  // The script needs the rows in hand to write them next to itself; a dataset read on demand is not offered here.
  const { task, labelled, textColumn, labelColumn } = resolveHubScript(ft);
  const blocked = !hub || !dataSource || !textColumn || (labelled && !labelColumn);

  const graph = useMemo(() => {
    if (blocked || !hub || !textColumn) return null;
    const settings: HubSettings = {
      modelId: hub.selection.modelId,
      task,
      textColumn,
      labelColumn: labelled ? labelColumn : null,
      learningRate: hubScript.learningRate,
      loraR: hubScript.loraR,
      loraAlpha: hubScript.loraAlpha,
      loraDropout: hubScript.loraDropout,
    };
    return hubGraphFromSettings(settings);
  }, [blocked, hub, task, textColumn, labelled, labelColumn, hubScript]);

  const bundle = useMemo(() => {
    if (!graph || !dataSource) return null;
    // What the script is told about the data — how long the texts are, which classes there are, the data's own
    // validation rows — is read from the rows when the graph is turned into a script.
    const result = hubScriptFromGraph(graph, { epochs: hubScript.epochs, batchSize: hubScript.batchSize, outputDir: outputName || "finetuned-model" }, dataSource, hubDetail ?? null);
    return result.ok ? result.bundle : null;
  }, [graph, dataSource, hubScript.epochs, hubScript.batchSize, outputName, hubDetail]);

  // What to do when the GPU runs out of memory, and whether to start at the split an earlier run on this GPU finished at.
  const [oomRecovery, setOomRecovery] = useOomRecovery();
  const [startSmall, setStartSmall] = useState(true);
  const gpu = ft.kernel.preflight.state === "ready" ? ft.kernel.preflight.info.gpu : null;

  // The same script, written to run as a job on a kernel: it reports to a file, stops when asked, and keeps its adapter apart.
  const kernelBase = useMemo(() => {
    if (!graph || !dataSource) return null;
    const result = hubScriptFromGraph(graph, { epochs: hubScript.epochs, batchSize: hubScript.batchSize, outputDir: "output", kernel: true, oomRecovery }, dataSource, hubDetail ?? null);
    return result.ok ? result.bundle : null;
  }, [graph, dataSource, hubScript.epochs, hubScript.batchSize, hubDetail, oomRecovery]);
  const remembered = useMemo(
    () => (hub && kernelBase ? rememberedSplit(getProjectAssets(), { baseModelName: hub.selection.modelId, gpu, maxLength: kernelBase.maxLength }) : null),
    // The project's runs change when a run ends; a run in progress changes what is offered when it is over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hub, kernelBase, gpu, ft.running],
  );
  const startAt = remembered && remembered.effectiveBatch === hubScript.batchSize && startSmall && oomRecovery !== "off" ? remembered : null;
  const kernelBundle = useMemo(() => {
    if (!graph || !dataSource || !kernelBase) return null;
    if (!startAt) return kernelBase;
    const result = hubScriptFromGraph(graph, { epochs: hubScript.epochs, batchSize: hubScript.batchSize, outputDir: "output", kernel: true, oomRecovery, microBatch: startAt.microBatch }, dataSource, hubDetail ?? null);
    return result.ok ? result.bundle : kernelBase;
  }, [graph, dataSource, kernelBase, startAt, hubScript.epochs, hubScript.batchSize, hubDetail, oomRecovery]);
  const startOnKernel = kernelBundle
    ? () =>
        void ft.kernel.start({
          script: kernelBundle.script,
          datasetCsv: kernelBundle.datasetCsv,
          modelId: kernelBundle.modelId,
          task: kernelBundle.task,
          outputName: outputName || "finetuned-model",
          datasetAssetId: ft.datasetAssetId,
          hyperparams: { epochs: hubScript.epochs, batchSize: hubScript.batchSize, learningRate: hubScript.learningRate, loraR: hubScript.loraR, loraAlpha: hubScript.loraAlpha, loraDropout: hubScript.loraDropout, maxLength: kernelBundle.maxLength },
          classNames: kernelBundle.classNames,
          data: dataSource ? { name: dataSource.name, headers: dataSource.headers, records: dataSource.records, textColumn: kernelBundle.textColumn, labelColumn: kernelBundle.labelColumn, splitColumn: findSplitColumn(dataSource) } : undefined,
        })
    : null;

  // Texts in both training and validation rows, said before a kernel run (only with a split column: otherwise the script holds rows out itself).
  const splitColumn = useMemo(() => (dataSource ? findSplitColumn(dataSource) : null), [dataSource]);

  const openGraph = () => {
    if (!graph) return;
    const opened = openHubGraphInBuilder(graph, { name: outputName || "finetuned-model", epochs: hubScript.epochs, batchSize: hubScript.batchSize, datasetAssetId: ft.datasetAssetId });
    if (!opened) toast.error("Open a project first: the graph is kept in it.");
  };

  return (
    <>
      {hub && dataSource && <HubSettingsCard ft={ft} task={task} textColumn={textColumn} labelColumn={labelColumn} />}
      {hub && dataSource && textColumn && splitColumn && <TextLeakNote headers={dataSource.headers} records={dataSource.records} textColumn={textColumn} labelColumn={labelColumn} splitColumn={splitColumn} />}
      {hub && dataSource && (
        <KernelRunCard
          ft={ft}
          onStart={startOnKernel}
          rowCount={dataSource.records.length}
          memory={{ policy: oomRecovery, onPolicy: setOomRecovery, remembered, startSmall: !!startAt, onStartSmall: setStartSmall, batchSize: hubScript.batchSize }}
        />
      )}
      <Card className="space-y-3 p-4">
        <SectionHeader
          title="Script"
          description="Add it to the project or download it with its requirements and the dataset, as a script or a notebook, to run yourself: nothing comes back to the project. To have DLWAY run it, attach a kernel and use the card above."
          right={
            graph ? (
              <HubButton size="sm" variant="outline" onClick={openGraph} title="Draw this fine-tune in the Model Builder: a pretrained model, an adapter and a head you can edit as blocks">
                Open as a graph
              </HubButton>
            ) : undefined
          }
        />
        {bundle ? (
          <ScriptGenPanel {...bundle} outputBaseName={outputName || "finetune"} onExported={(how) => ft.noteScriptExport(how, task)} />
        ) : (
          <p className="rounded-[10px] border border-dashed border-border px-4 py-5 text-[12.5px] leading-relaxed text-muted-foreground">
            {!hub ? "Choose a Hugging Face model above." : !dataSource ? "Choose a dataset to write the script for." : !textColumn ? "The dataset has no columns." : "Choose the column that holds the labels, or a task that has none."}
          </p>
        )}
      </Card>
    </>
  );
}
