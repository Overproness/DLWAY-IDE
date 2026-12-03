"use client";

// Fine-Tune: continue training a model on new rows and see whether it got better.
//
// Left, the project's fine-tuning runs. Beside it, either a new fine-tune — which base model, which
// data, what settings, and what the checks say about them — or one run: its epochs as they arrive,
// and, when it is over, the tuned model set against the base on the rows held out for validation.
// What each path does, and what it does not, is said where it is chosen (lib/fineTune/plan.ts).

import { memo } from "react";
import { Wand2 } from "lucide-react";
import type { DataRegistry } from "@/lib/dataHub/types";
import { Dot, HubButton, Tag, type HubTone } from "../datahub/ui/hub";
import { Card, Facts, SectionHeader } from "../research/kit";
import { HubScriptSection } from "./HubScript";
import { ProgressPanel, ResultPanel } from "./RunPanels";
import { RunsRail } from "./RunsRail";
import { HeadChecksCard, HeadDataCard, HeadModeCard, HeadSettingsCard, HeadStartBar } from "./HeadPanels";
import { BaseModelCard, ChecksCard, DatasetCard, MethodCallout, SettingsCard } from "./SetupPanels";
import { useFineTune, type FineTuneController } from "./useFineTune";
import type { RunView } from "./runView";
import { CapsuleStrip } from "../builder/CapsulePanel";
import { getActiveProject } from "@/lib/project-store";

const STATUS: Record<RunView["status"], { label: string; tone: HubTone }> = {
  running: { label: "running", tone: "accent" },
  done: { label: "finished", tone: "success" },
  stopped: { label: "stopped", tone: "warn" },
  failed: { label: "failed", tone: "danger" },
};

function StartBar({ ft }: { ft: FineTuneController }) {
  const { plan } = ft;
  const blocking = plan.findings.find((finding) => finding.severity === "blocking");
  const why = !ft.entry
    ? "Choose a base model."
    : !ft.dataset
      ? "Choose a dataset to fine-tune on."
      : plan.reason === "Reading the model…"
        ? "Reading the model…"
        : blocking
          ? "Fix what the checks above say."
          : null;
  return (
    <Card className="flex flex-wrap items-center gap-4 p-4">
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{why ?? "Ready."}</p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">
          {ft.waiting ?? "Training runs in this browser. The result is a new model; the base model is not changed."}
        </p>
      </div>
      <HubButton variant="gradient" size="lg" disabled={!plan.ready || ft.running} busy={ft.running} onClick={() => void ft.start()}>
        Start fine-tuning
      </HubButton>
    </Card>
  );
}

function Setup({ ft }: { ft: FineTuneController }) {
  const { plan } = ft;
  return (
    <>
      <BaseModelCard ft={ft} />
      <DatasetCard ft={ft} />
      <HeadModeCard ft={ft} />
      {/* A model that can be an encoder says what each choice does itself; the plan's one-line reason is for the rest. */}
      {!(ft.source === "huggingface" && ft.head.canTuneHead) && <MethodCallout ft={ft} />}
      {plan.method === "continue" && (
        <>
          <SettingsCard ft={ft} />
          <ChecksCard ft={ft} />
          <StartBar ft={ft} />
        </>
      )}
      {plan.method === "export-script" && ft.head.mode === "head" && (
        <>
          <HeadDataCard ft={ft} />
          <HeadSettingsCard ft={ft} />
          <HeadChecksCard ft={ft} />
          <HeadStartBar ft={ft} />
        </>
      )}
      {plan.method === "export-script" && ft.head.mode === "script" && (
        <>
          <ChecksCard ft={ft} />
          <HubScriptSection ft={ft} />
        </>
      )}
    </>
  );
}

function ScriptRecord({ view }: { view: RunView }) {
  const settings = view.hyperparams ?? {};
  return (
    <Card className="space-y-3 p-4">
      <SectionHeader title="Exported script" description="DLWAY wrote this script and did not run it. Run it on Colab, a GPU machine or a notebook; no model came back to this project." />
      <Facts
        items={[
          { label: "Fine-tunes", value: view.baseModelName },
          { label: "Settings", value: Object.entries(settings).map(([key, value]) => `${key} ${String(value)}`).join(" · ") || "-", mono: true },
        ]}
      />
    </Card>
  );
}

function RunScreen({ ft, view }: { ft: FineTuneController; view: RunView }) {
  const status = STATUS[view.status];
  const projectId = getActiveProject()?.id;
  // What a LoRA run on a kernel can be asked to do from here; the live run is looked at again where it is, a recorded one is picked up from its record.
  const kernel = view.method === "lora"
    ? {
        connected: ft.kernel.ready,
        onReconnect: () => void (view.key === "current" ? ft.kernel.reconnect() : view.runAssetId ? ft.kernel.resume(view.runAssetId) : undefined),
        onDetach: ft.kernel.detach,
        onDownload: (bundleAssetId: string, name: string) => void ft.kernel.downloadAdapter(bundleAssetId, name),
        onFetchAgain: (runAssetId: string) => void ft.kernel.fetchAgain(runAssetId),
        onRemove: (runAssetId: string) => void ft.kernel.removeFromKernel(runAssetId),
      }
    : undefined;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2.5 font-display text-[19px] font-semibold tracking-tight text-foreground">
            <Dot tone={status.tone} glow={view.status === "running"} size={8} />
            <span className="truncate">{view.title}</span>
          </h2>
          <p className="mt-1 text-[12.5px] text-muted-foreground">{view.method === "head" ? `A head on ${view.encoder?.modelId ?? view.baseModelName}` : view.method === "lora" ? `A LoRA adapter for ${view.baseModelName}, trained on ${view.kernel?.label ?? "a kernel"}` : view.baseModelName ? `Fine-tuned from ${view.baseModelName}` : "A fine-tuning run"}</p>
        </div>
        <Tag tone={status.tone} filled>{status.label}</Tag>
        <HubButton size="sm" variant="outline" onClick={ft.newFineTune} disabled={ft.running} title={ft.running ? "Stop the run first" : undefined}>
          New fine-tune
        </HubButton>
      </div>
      {view.method === "export-script" ? (
        <ScriptRecord view={view} />
      ) : (
        <>
          {(view.status === "running" || view.epochs.length > 0) && <ProgressPanel view={view} waiting={ft.waiting} onStop={ft.stop} kernel={kernel} />}
          {view.status !== "running" && <ResultPanel view={view} onTuneAgain={ft.tuneAgain} kernel={kernel} />}
          {/* What the run recorded of itself (M4); nothing until it has ended and its capsule is written. */}
          {view.runAssetId && view.status !== "running" && projectId && <CapsuleStrip runId={view.runAssetId} projectId={projectId} canVerify={false} className="px-0" />}
        </>
      )}
    </>
  );
}

function FineTuneScreenImpl({ dataRegistry }: { dataRegistry: DataRegistry }) {
  const ft = useFineTune(dataRegistry);
  const setup = ft.screen.kind === "setup";
  const openKey = ft.screen.kind === "run" ? ft.screen.key : null;
  return (
    <div className="hub-surface relative flex h-full min-h-0 flex-1 flex-col overflow-hidden text-foreground">
      <header className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border/70 px-4">
        <span aria-hidden className="hub-gradient grid h-6 w-6 shrink-0 place-items-center rounded-[7px] text-primary-foreground">
          <Wand2 className="h-3.5 w-3.5" />
        </span>
        <h1 className="font-display text-[14px] font-semibold tracking-tight text-foreground">Fine-Tune</h1>
        <span className="flex-1" />
        {ft.running && <Tag tone="accent" filled>a run is in progress</Tag>}
      </header>
      <div className="flex min-h-0 flex-1">
        <RunsRail current={ft.currentView} listed={ft.listed} openKey={openKey} onOpen={ft.showRun} onNew={ft.newFineTune} setupOpen={setup} />
        <div className="@container min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[880px] flex-col gap-4 px-6 py-6">
            {setup ? <Setup ft={ft} /> : ft.viewed ? <RunScreen ft={ft} view={ft.viewed} /> : <p className="text-[12.5px] text-muted-foreground">That run is no longer in the project.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

export const FineTuneScreen = memo(FineTuneScreenImpl);
