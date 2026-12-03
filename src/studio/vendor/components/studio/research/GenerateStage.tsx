"use client";

// Stage 4 — Generate & run. Three steps down the page: publish the editable project, bind real
// data for full runs, run it. The rail on the right is the ladder of claims this stage climbs —
// generated, smoke-checked, fully run, figures published — each stated separately, because a
// project that generated has not run and a run that completed has not reproduced a paper.

import { useMemo, type ReactNode } from "react";
import { ChevronRight, Code2, Download, FileCog, Play, RefreshCw, Server, SlidersHorizontal, Sparkles } from "lucide-react";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { resolveConfig } from "@/lib/research/config/resolve";
import { currentProjectFiles } from "@/lib/research/generation/publish";
import type { FileConflict } from "@/lib/research/generation/regenerate";
import type { GenerationManifest, GenerationTarget } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { Callout, Dot, Hint, HubButton, SectionLabel, Tag, type HubTone } from "../datahub/ui/hub";
import { formatRelativeTime, plural } from "../datahub/ui/format";
import { LearningCurve } from "./charts";
import { DatasetBinding } from "./DatasetBinding";
import { PaperDataset } from "./PaperDataset";
import { REGISTRY } from "@/lib/research/datasets/registry";
import { Card, CheckItem, ChoiceGroup, CodeBlock, Disclosure, EmptyState, FileButton, MonoChip, PageColumn, Switch, type CheckState } from "./kit";
import { TARGET_LABEL, TARGET_SHORT, shortId, validationMeta } from "./labels";
import { projectProgress } from "./progress";
import type { ResearchController, RunMode } from "./useResearch";

const NATIVE_COMMANDS = [
  "python -m pip install -r requirements.txt",
  "python train.py --config configs/smoke.json --run-id smoke",
  "python evaluate.py --run-id smoke --split test",
  "python plot_results.py --run-id smoke",
].join("\n");
const NODE_COMMANDS = ["npm install", "node train.mjs --config configs/smoke.json --run-id smoke", "node self_test.mjs"].join("\n");

const KEY_FILES: [path: string, purpose: string][] = [
  ["research/spec.json", "Reviewed identity, sources, evidence and decisions"],
  ["configs/effective.json", "Executable configuration for full runs"],
  ["configs/smoke.json", "The same configuration with the smoke overrides"],
  ["configs/provenance.json", "Defaults, overrides and what consumes each value"],
  ["src/model.py", "The concrete model"],
  ["src/runtime.py", "Deterministic training, evaluation and inference"],
  ["src/runtime.mjs", "The model and deterministic runtime"],
  ["train.py", "Training entry point"],
  ["train.mjs", "Train, evaluate, save and reload"],
  ["self_test.py", "Real train / evaluate / checkpoint validation in a fresh run"],
  ["self_test.mjs", "Real train / evaluate / checkpoint validation in a fresh run"],
  ["REPRODUCTION.md", "Deviations, assumptions and smoke overrides"],
];

const REMOTE_STATUS: Record<string, { label: string; tone: HubTone }> = {
  ready: { label: "ready", tone: "success" },
  running: { label: "busy", tone: "accent" },
  connecting: { label: "connecting", tone: "accent" },
  reconnecting: { label: "reconnecting", tone: "warn" },
  error: { label: "needs attention", tone: "danger" },
  disconnected: { label: "not connected", tone: "neutral" },
};

export function GenerateStage({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  const experiment = r.chosenExperiment!;
  const { generation, target } = r;
  const files = currentProjectFiles(r.projectId);
  const stale = !!generation && generation.specHash !== spec.hash;
  const otherTarget = !!generation && generation.target !== target;
  // A project holds one generated project at a time. When another session published after this
  // one, the files now in the project are that session's, and this one must be generated again.
  let publishedId: string | null = null;
  try {
    publishedId = JSON.parse(files[".dlway/research/generation.json"] ?? "null")?.id ?? null;
  } catch {
    // An edited marker says nothing about which generation the files belong to.
  }
  const displaced = !!generation && !!publishedId && publishedId !== generation.id;
  // The runners check the configuration on disk against the current specification and refuse a
  // mismatch; saying so here saves starting a run only to have it rejected.
  const refused = stale
    ? `This project was generated from an earlier specification revision, so a run would be refused. Generate it again to run r${spec.revision}.`
    : displaced
      ? "The files in this project belong to another generation, so a run would be refused. Generate this session's project again first."
      : null;

  // What a full run would train on, as the saved configuration states it.
  const data = useMemo(() => {
    try {
      const { config } = resolveConfig(experiment, target);
      return {
        path: typeof config.dataPath === "string" ? config.dataPath : "",
        benchmark: typeof config.datasetSource === "string" ? (REGISTRY.find((entry) => entry.id === config.datasetSource)?.name ?? "") : "",
        features: Array.isArray(config.features) ? config.features.length : 0,
        classes: Array.isArray(config.classOrder) ? config.classOrder.length : 0,
      };
    } catch {
      return null;
    }
  }, [experiment, target]);

  return (
    <PageColumn>
      <div className="grid items-start gap-6 @5xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-4">
          {r.staged && <FileConflicts r={r} conflicts={r.staged.conflicts} />}

          <Step number={1} title="Editable project" summary="Concrete files in this project, configuration, model, runtime and entry points. Static validation reads them; it does not run them.">
            {!generation ? (
              <EmptyState icon={<Sparkles className="h-5 w-5" />} title="No project generated yet" className="border-0 py-6">
                Generates {TARGET_LABEL[target]} files for “{experiment.title || experiment.id}” from specification r{spec.revision}. Files you have edited are never
                overwritten without asking.
              </EmptyState>
            ) : (
              <GeneratedProject generation={generation} stale={stale} otherTarget={otherTarget} displaced={displaced} target={target} revision={spec.revision} />
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <HubButton variant={!generation || stale || otherTarget || displaced ? "gradient" : "ghost"} disabled={r.busy} onClick={() => void r.generate()}>
                {generation ? <RefreshCw aria-hidden className="h-3 w-3" /> : <Sparkles aria-hidden className="h-3 w-3" />}
                Generate editable project
              </HubButton>
              <HubButton disabled={r.busy || !generation} title="Validates configs/effective.json as edited in Code and applies it as overrides" onClick={() => void r.applyEditedConfig()}>
                <FileCog aria-hidden className="h-3 w-3" />
                Review and apply edited config
              </HubButton>
              {generation && (
                <>
                  <HubButton onClick={r.openCode}>
                    <Code2 aria-hidden className="h-3 w-3" />
                    Open Code
                  </HubButton>
                  <span className="mx-1 hidden h-5 w-px bg-border @2xl:block" />
                  <HubButton disabled={r.busy} onClick={() => void r.exportArchive()}>
                    <Download aria-hidden className="h-3 w-3" />
                    Export ZIP
                  </HubButton>
                  <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
                    <Switch checked={r.includeSources} onChange={r.setIncludeSources} label="Include PDFs" />
                    Include PDFs
                  </label>
                </>
              )}
            </div>
          </Step>

          <Step number={2} title="Data for full runs" summary="Smoke checks use synthetic data. A full run needs the complete dataset, copied into the project so the run stays reproducible.">
            <DataStatus data={data} files={files} browser={target === "tfjs"} classification={experiment.task.includes("classification")} tabular={experiment.task !== "image_classification"} />
            <div className="mt-4 space-y-3">
              <PaperDataset name={experiment.dataset.name} native={r.target === "pytorch" && experiment.task === "image_classification"} />
              <div>
                <p className="mb-1.5 text-[12px] font-medium text-foreground/90">From Data Hub</p>
                <DatasetBinding busy={r.busy} pictures={target === "tfjs" && experiment.task === "image_classification"} onBind={(datasetId, versionId) => void r.bindDataset(datasetId, versionId)} />
              </div>
              {target === "tfjs" && (
                <div>
                  <p className="mb-1.5 text-[12px] font-medium text-foreground/90">From a file</p>
                  <FileButton label="Bind full dataset (JSON array of rows)" accept=".json" disabled={r.busy} onFiles={(picked) => void r.bindJsonRows(picked[0])}>
                    Bind full dataset (JSON array of rows)
                  </FileButton>
                  <p className="mt-1.5 text-[11.5px] text-muted-foreground">Up to 100,000 rows and 16 MB. Saved as a content-addressed file in the project.</p>
                </div>
              )}
            </div>
            <div className="mt-4 flex items-center gap-2 border-t border-border pt-3">
              <p className="min-w-0 flex-1 text-[11.5px] leading-snug text-muted-foreground">After binding, set the feature columns, target column and class order. They are never guessed from the data.</p>
              <HubButton size="sm" onClick={() => r.setStage("Configuration")}>
                <SlidersHorizontal aria-hidden className="h-3 w-3" />
                Data settings
              </HubButton>
            </div>
          </Step>

          <Step number={3} title="Run" summary="Runs train, evaluate on the held-out split, save the checkpoint and reload it. Completed runs are frozen and publish their figures automatically.">
            {!generation ? (
              <p className="text-[12.5px] text-muted-foreground">Generate the project first.</p>
            ) : (
              <RunPanel r={r} generation={generation} refused={refused} />
            )}
          </Step>
        </div>

        <aside aria-label="Reproduction ladder" className="space-y-4 @5xl:sticky @5xl:top-6">
          <Ladder r={r} />
        </aside>
      </div>
    </PageColumn>
  );
}

function Step({ number, title, summary, children }: { number: number; title: string; summary: string; children: ReactNode }) {
  return (
    <Card className="p-5">
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-px grid h-6 w-6 shrink-0 place-items-center rounded-full border border-border font-mono text-[11px] font-semibold text-muted-foreground">
          {number}
        </span>
        <div className="min-w-0">
          <h3 className="font-display text-[15px] font-semibold tracking-tight text-foreground">{title}</h3>
          <p className="mt-0.5 max-w-[78ch] text-[12.5px] leading-relaxed text-muted-foreground">{summary}</p>
        </div>
      </div>
      <div className="mt-4 @2xl:pl-9">{children}</div>
    </Card>
  );
}

// ─── Step 1 ─────────────────────────────────────────────────────────────────

function GeneratedProject({
  generation,
  stale,
  otherTarget,
  displaced,
  target,
  revision,
}: {
  generation: GenerationManifest;
  stale: boolean;
  otherTarget: boolean;
  displaced: boolean;
  target: GenerationTarget;
  revision: number;
}) {
  const validation = validationMeta(generation.validation);
  const paths = Object.keys(generation.files);
  // Folder → file count, e.g. "configs 6 · src 9 · research 5".
  const folders = paths.reduce<Record<string, number>>((counts, path) => {
    const folder = path.includes("/") ? path.slice(0, path.indexOf("/")) : "(root)";
    return { ...counts, [folder]: (counts[folder] ?? 0) + 1 };
  }, {});
  const keyFiles = KEY_FILES.filter(([path]) => paths.includes(path));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="text-[13.5px] font-semibold text-foreground">{TARGET_LABEL[generation.target]} project</span>
        <Tag tone={validation.tone} filled>
          {validation.label}
        </Tag>
        <span className="font-mono text-[11px] text-muted-foreground">
          {plural(paths.length, "file")} · generated {formatRelativeTime(generation.createdAt)} · {shortId(generation.id)}
        </span>
      </div>
      {generation.diagnostic && (
        <div role="alert">
          <Callout tone="warn">{generation.diagnostic}</Callout>
        </div>
      )}
      {displaced && (
        <Callout tone="warn">
          The files now in this project come from a different generation, another research session published after this one. Generate again to bring this
          session&apos;s project back before running it.
        </Callout>
      )}
      {stale && <Callout tone="warn">These files were generated from an earlier specification revision. Generate again to apply r{revision}.</Callout>}
      {otherTarget && !stale && (
        <Callout tone="warn">
          The saved project targets {TARGET_SHORT[generation.target]}; the selected target is {TARGET_SHORT[target]}. Generating replaces the target-specific files.
        </Callout>
      )}
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(folders).map(([folder, count]) => (
          <MonoChip key={folder}>
            {folder} <span className="ml-1 text-muted-foreground">{count}</span>
          </MonoChip>
        ))}
      </div>
      <Disclosure summary="Key files">
        <ul className="divide-y divide-border rounded-[9px] border border-border">
          {keyFiles.map(([path, purpose]) => (
            <li key={path} className="grid gap-x-4 px-3 py-1.5 @2xl:grid-cols-[210px_minmax(0,1fr)]">
              <span className="truncate font-mono text-[11.5px] text-foreground/90">{path}</span>
              <span className="text-[12px] text-muted-foreground">{purpose}</span>
            </li>
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}

function FileConflicts({ r, conflicts }: { r: ResearchController; conflicts: FileConflict[] }) {
  const undecided = conflicts.filter((conflict) => !r.decisions[conflict.path]).length;
  return (
    <Card tone="warn" className="p-5">
      <h3 className="font-display text-[15px] font-semibold tracking-tight text-foreground">Edited file conflicts</h3>
      <p className="mt-1 max-w-[80ch] text-[12.5px] leading-relaxed text-muted-foreground">
        {plural(conflicts.length, "file")} changed since the last generation and would also change now. Nothing has been written. Decide for each one whether to keep your
        version or take the generated one.
      </p>
      <ul className="mt-4 space-y-2">
        {conflicts.map((conflict) => (
          <li key={conflict.path} className="rounded-[10px] border border-border bg-background px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-semibold text-foreground" title={conflict.path}>
                {conflict.path}
              </span>
              {conflict.generated === null && <Tag tone="neutral">no longer generated</Tag>}
              <ChoiceGroup
                label={`Decision for ${conflict.path}`}
                value={r.decisions[conflict.path]}
                disabled={r.busy}
                onChange={(decision) => r.setDecision(conflict.path, decision)}
                options={[
                  { value: "keep", label: "Keep edited file" },
                  { value: "replace", label: conflict.generated === null ? "Remove it" : "Replace with generated file" },
                ]}
              />
            </div>
            <Disclosure summary="Compare the two versions" className="mt-2.5">
              <div className="grid gap-2 @3xl:grid-cols-2">
                <FilePane title="Your edited file" content={conflict.current} />
                <FilePane title="Generated file" content={conflict.generated} />
              </div>
            </Disclosure>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <HubButton variant="gradient" disabled={r.busy || undecided > 0} onClick={() => void r.saveReviewedFiles()}>
          Save reviewed files
        </HubButton>
        <HubButton disabled={r.busy} onClick={r.dismissStaged}>
          Not now
        </HubButton>
        {undecided > 0 && <span className="text-[11.5px] text-muted-foreground">{plural(undecided, "file")} still to decide</span>}
      </div>
    </Card>
  );
}

function FilePane({ title, content }: { title: string; content: string | null }) {
  return (
    <div className="min-w-0">
      <SectionLabel className="mb-1">{title}</SectionLabel>
      {content === null ? (
        <p className="rounded-[9px] border border-dashed border-border px-3 py-3 text-[12px] text-muted-foreground">The generator no longer produces this file.</p>
      ) : (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[9px] border border-border bg-foreground/[0.03] p-3 font-mono text-[11px] leading-relaxed text-foreground/90">
          {content}
        </pre>
      )}
    </div>
  );
}

// ─── Step 2 ─────────────────────────────────────────────────────────────────

function DataStatus({
  data,
  files,
  browser,
  classification,
  tabular,
}: {
  data: { path: string; features: number; classes: number; benchmark: string } | null;
  files: Record<string, string>;
  /** Browser runs read the rows from the project's files; native runs may use a path on the machine. */
  browser: boolean;
  classification: boolean;
  tabular: boolean;
}) {
  const datasets = useDatasetStore((state) => state.datasets);
  if (!data) return null;
  const copied = !!data.path && Object.hasOwn(files, data.path);
  // The receipt written at binding time; trusted only while it names the path still configured.
  let receipt: { datasetId?: string; versionId?: string; rowCount?: number } | null = null;
  try {
    const parsed = JSON.parse(files["research/dataset-binding.json"] ?? "null");
    if (parsed?.dataPath === data.path) receipt = parsed;
  } catch {
    // An edited receipt is the user's file, not provenance.
  }
  const source = receipt?.datasetId ? (datasets[receipt.datasetId]?.name ?? receipt.datasetId) : null;

  const checks: { state: CheckState; title: string; detail?: ReactNode }[] = [
    data.benchmark
      ? { state: "done", title: `${data.benchmark} is downloaded by the runtime`, detail: "The machine that runs it downloads the pinned files, checks each one against its hash and keeps them for next time. The official test set is the test set." }
      : data.path
      ? {
          state: copied || !browser ? "done" : "warn",
          title: copied ? "Dataset bound" : "Data path set",
          detail: (
            <>
              <span className="font-mono">{data.path}</span>
              {copied
                ? " · stored in this project"
                : browser
                  ? " · not among this project's files, so a browser run cannot read it. Bind the dataset again."
                  : " · not a project file; it must exist on the machine that runs it"}
              {source ? ` · from ${source}` : ""}
              {receipt?.rowCount != null ? ` · ${receipt.rowCount.toLocaleString()} rows` : ""}
            </>
          ),
        }
      : { state: "todo", title: "No data bound", detail: "Full runs are refused until a dataset is bound. Smoke checks are unaffected." },
  ];
  if (tabular) checks.push({ state: data.features ? "done" : "todo", title: data.features ? `${plural(data.features, "feature column")} in order` : "Feature columns not set" });
  // A browser run of a picture model reads the class order too; a native one reads it on its machine.
  if (classification && (tabular || browser)) checks.push({ state: data.classes ? "done" : "todo", title: data.classes ? `${plural(data.classes, "class", "classes")} in order` : "Class order not set" });
  return (
    <ul className="space-y-2.5">
      {checks.map((check) => (
        <CheckItem key={check.title} state={check.state} title={check.title} detail={check.detail} />
      ))}
    </ul>
  );
}

// ─── Step 3 ─────────────────────────────────────────────────────────────────

function RunPanel({ r, generation, refused }: { r: ResearchController; generation: GenerationManifest; refused: string | null }) {
  const native = generation.target !== "tfjs";
  const remote = REMOTE_STATUS[r.remoteStatus] ?? REMOTE_STATUS.disconnected;
  const blocked = r.busy || !!refused || (native && r.remoteStatus !== "ready");
  const run = (mode: RunMode) => void (native ? r.runNatively(mode) : r.runInBrowser(mode));
  const liveMetric = r.live?.rows.some((row) => row.metric === "loss") ? "loss" : r.live?.rows[0]?.metric;

  return (
    <div className="space-y-4">
      {refused && (
        <Callout
          tone="warn"
          actions={
            <HubButton size="sm" disabled={r.busy} onClick={() => void r.generate()}>
              Generate again
            </HubButton>
          }
        >
          {refused}
        </Callout>
      )}

      {native && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-background px-3.5 py-2.5">
          <Server aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-[12.5px] font-medium text-foreground">
              Python runtime
              <span className="flex items-center gap-1.5 font-normal text-muted-foreground">
                <Dot tone={remote.tone} glow={r.remoteStatus === "ready"} />
                {remote.label}
              </span>
            </p>
            <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
              Running sends this frozen project to the connected Python kernel and executes its code in an isolated run folder. Needs Python 3.11+ with the project&apos;s
              requirements.
            </p>
          </div>
          <HubButton size="sm" onClick={() => r.setRuntimeOpen(true)}>
            Open runtime controls
          </HubButton>
        </div>
      )}

      {r.live ? (
        <div role="group" aria-label="Run in progress" className="rounded-[10px] border border-primary/35 bg-primary/[0.04] px-4 py-3.5">
          <SectionLabel right={r.live.where === "browser" ? "browser worker" : "python runtime"}>{r.live.mode === "smoke" ? "Smoke check running" : "Full run in progress"}</SectionLabel>
          {liveMetric ? (
            <LearningCurve rows={r.live.rows} metric={liveMetric} className="mt-3" />
          ) : (
            <p className="mt-2 text-[12.5px] text-muted-foreground">Waiting for the first epoch…</p>
          )}
          <p className="mt-2.5 text-[11.5px] leading-snug text-muted-foreground">Cancel from the bar below. A cancelled run is kept as cancelled and publishes nothing.</p>
        </div>
      ) : (
        <div className="grid gap-3 @3xl:grid-cols-2">
          <RunChoice
            title="Smoke check"
            points={
              generation.target === "sklearn"
                ? ["Synthetic data, the configured estimator", "Proves the project fits, evaluates and reloads", "Not a result about the paper"]
                : ["Synthetic data · 2 epochs · batch 8 · CPU", "Proves the project trains, evaluates and reloads", "Not a result about the paper"]
            }
            action={
              <HubButton variant="solid" disabled={blocked} onClick={() => run("smoke")}>
                <Play aria-hidden className="h-3 w-3" />
                {native ? "Run native smoke" : "Run smoke"}
              </HubButton>
            }
          />
          <RunChoice
            title="Full run"
            points={[
              "The bound dataset and the effective configuration",
              "Evaluates every held-out row",
              generation.target === "pytorch" ? "Trains in two-epoch segments you can resume" : generation.target === "sklearn" ? "Fits on the training rows only" : "Runs in a browser worker: the CPU, or the graphics card when the device is gpu",
            ]}
            action={
              <HubButton variant="solid" disabled={blocked} onClick={() => run("full")}>
                <Play aria-hidden className="h-3 w-3" />
                {native ? "Run native full" : "Run full"}
              </HubButton>
            }
          />
        </div>
      )}

      <Disclosure summary="Run it outside the Studio">
        <p className="mb-2 text-[12px] leading-relaxed text-muted-foreground">
          {native ? "In an isolated Python 3.11+ environment, from the project folder:" : "With Node 22+, from the project folder:"} The run writes{" "}
          <span className="font-mono">runs/&lt;id&gt;/run.json</span>, which you can import below.
        </p>
        <CodeBlock code={native ? NATIVE_COMMANDS : NODE_COMMANDS} />
      </Disclosure>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
        <FileButton label="Import completed run.json" accept=".json" disabled={r.busy} onFiles={(picked) => void r.importRun(picked[0])} size="sm">
          Import completed run.json
        </FileButton>
        <p className="min-w-0 flex-1 text-[11.5px] leading-snug text-muted-foreground">
          Accepts a run produced from exactly this specification. Completed runs are immutable and cannot be imported over.
        </p>
      </div>
    </div>
  );
}

function RunChoice({ title, points, action }: { title: string; points: string[]; action: ReactNode }) {
  return (
    <div className="flex flex-col rounded-[10px] border border-border bg-background px-4 py-3.5">
      <p className="text-[13.5px] font-semibold text-foreground">{title}</p>
      <ul className="mt-1.5 flex-1 space-y-1">
        {points.map((point) => (
          <li key={point} className="flex items-start gap-1.5 text-[12px] leading-snug text-muted-foreground">
            <ChevronRight aria-hidden className="mt-[2px] h-3 w-3 shrink-0 text-muted-foreground/60" />
            {point}
          </li>
        ))}
      </ul>
      <div className="mt-3">{action}</div>
    </div>
  );
}

// ─── Ladder ─────────────────────────────────────────────────────────────────

function Ladder({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  const { generation } = r;
  const progress = projectProgress(spec, generation, r.runs, r.publications, r.verifications, r.paper);

  const rungs: { state: CheckState; title: string; detail: string }[] = [
    {
      state: progress.openDecisions ? "warn" : "done",
      title: "Specification reviewed",
      detail: progress.openDecisions ? `${plural(progress.openDecisions, "decision")} still open, generation is blocked` : `Revision r${spec.revision}, no open decisions`,
    },
    {
      state: !generation ? "todo" : progress.current ? "done" : "warn",
      title: "Project generated",
      detail: !generation ? "Not generated yet" : progress.current ? "Files are static-checked. That alone executes nothing." : "Generated from an earlier revision",
    },
    {
      state: progress.smoke ? "done" : "todo",
      title: "Smoke check passed",
      detail: progress.smoke ? "Trains, evaluates and reloads on synthetic data" : "Not run for this project",
    },
    {
      state: progress.fullRuns ? "done" : "todo",
      title: "Full run completed",
      detail: progress.fullRuns ? `${plural(progress.fullRuns, "run")} on bound data` : "No completed run on bound data",
    },
    {
      state: progress.verifiedRuns ? "done" : progress.failedVerifications ? "warn" : "todo",
      title: "Verified",
      detail: progress.verifiedRuns
        ? `${plural(progress.verifiedRuns, "full run")} done again with the same result`
        : progress.failedVerifications
          ? "A repeat did not come out the same: see Results"
          : "No full run has been done again to check it (Results, Verify)",
    },
    {
      state: progress.compared ? "done" : progress.incomparable ? "warn" : "todo",
      title: "Compared with the paper",
      detail: progress.compared
        ? progress.verdicts.join(", ")
        : progress.incomparable
          ? "Not comparable: see why in Results"
          : "Confirm a reported number in Review, then run it",
    },
    {
      state: progress.figures ? "done" : "todo",
      title: "Figures published",
      detail: progress.figures
        ? `${plural(progress.figures, "figure")} in Dashboard from ${plural(progress.publishedRuns, "run")}`
        : progress.publishedRuns
          ? "Publication ran, but no figure had the measurements it needs"
          : "Published automatically after an evaluated run",
    },
  ];

  return (
    <Card className="p-4">
      <SectionLabel>Reproduction ladder</SectionLabel>
      <ol className="mt-3 space-y-3">
        {rungs.map((rung) => (
          <CheckItem key={rung.title} state={rung.state} title={rung.title} detail={rung.detail} />
        ))}
      </ol>
      <Hint className={cn("mt-4")}>Each rung is its own claim. A completed run measures this project on this data, whether it matches the paper is a comparison you make in Results.</Hint>
    </Card>
  );
}
