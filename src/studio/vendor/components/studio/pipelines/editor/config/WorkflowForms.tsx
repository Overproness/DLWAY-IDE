"use client";
// The settings of the workflow steps — Set variables, Variables to table, Wait, Loop — and what every step can be told apart from what it does: steps to run after, what to do when it fails, a breakpoint, a note.
import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { LoopConfig, LoopMode } from "@/lib/pipelines/adapters/loopAdapter";
import { portsOf } from "@/lib/pipelines/adapters/registry";
import type { VariablesToTableConfig } from "@/lib/pipelines/adapters/variablesToTableAdapter";
import type { WaitConfig } from "@/lib/pipelines/adapters/waitAdapter";
import { getRevision, listDefinitionsByProject } from "@/lib/pipelines/definitions/revisionStore";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import type { SetVariablesConfig } from "@/lib/pipelines/variables";
import type { ReadFolderFileConfig } from "@/lib/pipelines/adapters/readFolderFileAdapter";
import { LinkVersion } from "./LinkVersion";
import type { PipelineDefinition, PipelineNode, PipelineRevision, StepBreakpoint, StepFailureHandling } from "@/lib/pipelines/types";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

const small = "h-8 text-xs";

// ── Set variables ─────────────────────────────────────────────────────────────────────────────────

export function SetVariablesForm({ config, tableConnected, update }: { config: SetVariablesConfig; tableConnected: boolean; update: (config: SetVariablesConfig) => void }) {
  const columns = config.fromRow?.columns ?? [];
  const assignments = config.assignments ?? [];
  const setColumns = (next: { column: string; variable: string }[]) => update({ ...config, fromRow: next.length > 0 || config.fromRow?.rowNumber ? { ...config.fromRow, columns: next } : undefined });
  const setAssignments = (next: { name: string; expression: string }[]) => update({ ...config, assignments: next.length > 0 ? next : undefined });
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Works out values the steps after this one use. A setting of a later step can take a variable the way it takes a parameter (under &ldquo;Settings from parameters&rdquo;), and that step must come after this one &mdash; along the wires,
        or by &ldquo;Run after&rdquo;. The table wired in goes on unchanged.
      </p>
      <div className="space-y-2">
        <FieldLabel>From a row of the table</FieldLabel>
        {!tableConnected && <p className="text-[11px] text-muted-foreground">Connect a table to this step&rsquo;s input to take values from it.</p>}
        {columns.map((c, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <Input className={small} placeholder="Column" aria-label="Column" value={c.column} onChange={(e) => setColumns(columns.map((x, j) => (j === i ? { ...x, column: e.target.value } : x)))} />
            <span className="text-xs text-muted-foreground">→</span>
            <Input className={small} placeholder="Variable" aria-label="Variable" value={c.variable} onChange={(e) => setColumns(columns.map((x, j) => (j === i ? { ...x, variable: e.target.value } : x)))} />
            <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label="Remove" onClick={() => setColumns(columns.filter((_, j) => j !== i))}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" className="h-7 gap-1" onClick={() => setColumns([...columns, { column: "", variable: "" }])}>
            <Plus className="h-3 w-3" /> Take a column
          </Button>
          {columns.length > 0 && (
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              from row
              <Input className="h-7 w-16 text-xs" type="number" min={1} aria-label="Row number" value={config.fromRow?.rowNumber ?? 1} onChange={(e) => update({ ...config, fromRow: { columns, rowNumber: Math.max(1, Number(e.target.value) || 1) } })} />
            </label>
          )}
        </div>
      </div>
      <div className="space-y-2 border-t border-border pt-3">
        <FieldLabel>Formulas</FieldLabel>
        {assignments.map((a, i) => (
          <div key={i} className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Input className={small} placeholder="Variable" aria-label="Variable name" value={a.name} onChange={(e) => setAssignments(assignments.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <span className="text-xs text-muted-foreground">=</span>
              <Button size="icon" variant="ghost" className="ml-auto h-8 w-8 shrink-0" aria-label="Remove" onClick={() => setAssignments(assignments.filter((_, j) => j !== i))}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            <Input className={`${small} font-mono`} placeholder={'CONCAT("sales_", UPPER([region]))'} aria-label="Formula" value={a.expression} onChange={(e) => setAssignments(assignments.map((x, j) => (j === i ? { ...x, expression: e.target.value } : x)))} />
          </div>
        ))}
        <Button size="sm" variant="outline" className="h-7 gap-1" onClick={() => setAssignments([...assignments, { name: "", expression: "" }])}>
          <Plus className="h-3 w-3" /> Add a formula
        </Button>
        <p className="text-[10px] text-muted-foreground">A formula can use the pipeline&rsquo;s parameters, the variables set before it and the columns taken above, written in brackets: [region]. Text, numbers and dates all work: UPPER, CONCAT, ROUND, TODAY, and the rest of the formula library.</p>
      </div>
    </>
  );
}

export function VariablesToTableForm({ config, update }: { config: VariablesToTableConfig; update: (config: VariablesToTableConfig) => void }) {
  return (
    <>
      <p className="text-xs text-muted-foreground">Puts the run&rsquo;s parameters and variables in a table of one row, a column for each, so a value worked out in the run can be saved, joined to data or reported.</p>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="vars-names">Which ones</FieldLabel>
        <Input id="vars-names" className={small} placeholder="All of them" value={(config.names ?? []).join(", ")} onChange={(e) => update({ ...config, names: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
        <p className="text-[10px] text-muted-foreground">Names separated by commas; blank takes every parameter and every variable set so far.</p>
      </div>
    </>
  );
}

// ── Wait ──────────────────────────────────────────────────────────────────────────────────────────

export function WaitForm({ config, update }: { config: WaitConfig; update: (config: WaitConfig) => void }) {
  const datasets = Object.values(useDatasetStore((s) => s.datasets)).filter((d) => d.projectId === config.projectId && !d.deletedAt);
  return (
    <>
      <p className="text-xs text-muted-foreground">Holds the run here until something happens. What is wired in goes on afterwards. The project has to stay open in this tab while it waits.</p>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="wait-until">Wait until</FieldLabel>
        <select id="wait-until" className={`${hubSelectClass} w-full`} value={config.until} onChange={(e) => update({ projectId: config.projectId, until: e.target.value as WaitConfig["until"], ...(e.target.value === "seconds" ? { seconds: 60 } : {}) })}>
          <option value="seconds">some seconds have passed</option>
          <option value="time">a time arrives</option>
          <option value="file">a file turns up in the project folder</option>
          <option value="datasetVersion">a dataset gets a new version</option>
        </select>
      </div>
      {config.until === "seconds" && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="wait-seconds">Seconds</FieldLabel>
          <Input id="wait-seconds" className={small} type="number" min={0} value={config.seconds ?? 60} onChange={(e) => update({ ...config, seconds: Math.max(0, Number(e.target.value) || 0) })} />
        </div>
      )}
      {config.until === "time" && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="wait-time">Time</FieldLabel>
          <Input id="wait-time" className={small} placeholder="07:30 or 2026-10-20T07:30" value={config.time ?? ""} onChange={(e) => update({ ...config, time: e.target.value })} />
          <p className="text-[10px] text-muted-foreground">A time of day waits for the next one. At most a day.</p>
        </div>
      )}
      {config.until === "file" && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="wait-path">File</FieldLabel>
          <Input id="wait-path" className={small} placeholder="incoming/orders.csv" value={config.path ?? ""} onChange={(e) => update({ ...config, path: e.target.value })} />
        </div>
      )}
      {config.until === "datasetVersion" && (
        <div className="space-y-1.5">
          <FieldLabel htmlFor="wait-dataset">Dataset</FieldLabel>
          <select id="wait-dataset" className={`${hubSelectClass} w-full`} value={config.datasetId ?? ""} onChange={(e) => update({ ...config, datasetId: e.target.value })}>
            <option value="">Choose…</option>
            {datasets.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
      )}
      {(config.until === "file" || config.until === "datasetVersion") && (
        <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
          <div className="space-y-1">
            <FieldLabel htmlFor="wait-every">Look every (s)</FieldLabel>
            <Input id="wait-every" className={small} type="number" min={1} value={config.checkEverySeconds ?? 5} onChange={(e) => update({ ...config, checkEverySeconds: Math.max(1, Number(e.target.value) || 5) })} />
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor="wait-giveup">Give up after (s)</FieldLabel>
            <Input id="wait-giveup" className={small} type="number" min={1} value={config.giveUpAfterSeconds ?? 600} onChange={(e) => update({ ...config, giveUpAfterSeconds: Math.max(1, Number(e.target.value) || 600) })} />
          </div>
          <div className="col-span-2 space-y-1">
            <FieldLabel htmlFor="wait-timeout">When it never comes</FieldLabel>
            <select id="wait-timeout" className={`${hubSelectClass} w-full`} value={config.onTimeout ?? "fail"} onChange={(e) => update({ ...config, onTimeout: e.target.value as "fail" | "continue" })}>
              <option value="fail">fail the step</option>
              <option value="continue">carry on, with a warning</option>
            </select>
          </div>
        </div>
      )}
    </>
  );
}

// ── Read file ─────────────────────────────────────────────────────────────────────────────────────

export function ReadFolderFileForm({ config, update }: { config: ReadFolderFileConfig; update: (config: ReadFolderFileConfig) => void }) {
  return (
    <>
      <p className="text-xs text-muted-foreground">Reads a file of the project folder as a dataset. Set the path from a parameter (under &ldquo;Settings from parameters&rdquo;) and a &ldquo;new file&rdquo; schedule hands it the file that arrived.</p>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="file-path">File</FieldLabel>
        <Input id="file-path" className={small} placeholder="incoming/orders.csv" value={config.path} onChange={(e) => update({ ...config, path: e.target.value })} />
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="file-format">Kind of file</FieldLabel>
        <select id="file-format" className={`${hubSelectClass} w-full`} value={config.format} onChange={(e) => update({ ...config, format: e.target.value as ReadFolderFileConfig["format"] })}>
          <option value="auto">From its name</option>
          <option value="csv">CSV</option>
          <option value="tsv">TSV</option>
          <option value="json">JSON (a list of rows)</option>
          <option value="ndjson">JSON, a row to a line</option>
          <option value="parquet">Parquet</option>
        </select>
      </div>
    </>
  );
}

// ── Loop ──────────────────────────────────────────────────────────────────────────────────────────

const MODE_LABEL: Record<LoopMode, string> = {
  count: "a number of times",
  values: "a list of values",
  columns: "each column of the table",
  groups: "each group of a column",
  chunks: "chunks of rows",
  repeat: "repeat on the result until a condition",
};

export function LoopForm({ config, definitionId, update }: { config: LoopConfig; definitionId?: string; update: (config: LoopConfig) => void }) {
  const [pipelines, setPipelines] = useState<PipelineDefinition[] | null>(null);
  const [revisionState, setRevisionState] = useState<{ key: string; revision: PipelineRevision | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listDefinitionsByProject(config.projectId).then((all) => {
      if (!cancelled) setPipelines(all.filter((d) => !d.archived));
    });
    return () => {
      cancelled = true;
    };
  }, [config.projectId]);
  const chosen = pipelines?.find((d) => d.id === config.pipelineId);
  const revisionKey = chosen?.publishedRevisionId ?? "";
  useEffect(() => {
    if (!revisionKey) return;
    let cancelled = false;
    void getRevision(revisionKey).then((revision) => {
      if (!cancelled) setRevisionState({ key: revisionKey, revision: revision ?? null });
    });
    return () => {
      cancelled = true;
    };
  }, [revisionKey]);
  const revision = revisionState?.key === revisionKey ? revisionState.revision : null;
  const names = (revision?.parameterSchema ?? []).map((p) => p.name);
  const results = (revision?.nodes ?? []).flatMap((n) => (portsOf(n.operationId, n.config)?.outputs ?? []).filter((p) => p.kind === "Dataset" || p.kind === "PredictionDataset" || p.kind === "DatasetPartitions").map((p) => ({ value: `${n.id}\u0000${p.name}`, label: `${operationLabel(n.operationId)} (${n.id.slice(-6)}) → ${p.name}` })));
  const choices = (pipelines ?? []).filter((d) => d.publishedRevisionId && d.id !== definitionId);
  const set = (patch: Partial<LoopConfig>) => update({ ...config, ...patch });
  const paramSelect = (label: string, key: "itemParameter" | "indexParameter" | "datasetParameter" | "versionParameter") => (
    <div className="space-y-1">
      <FieldLabel>{label}</FieldLabel>
      <select className={`${hubSelectClass} w-full`} aria-label={label} value={config[key] ?? ""} onChange={(e) => set({ [key]: e.target.value || undefined } as Partial<LoopConfig>)}>
        <option value="">None</option>
        {names.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </div>
  );
  const rowsMode = config.mode === "groups" || config.mode === "chunks" || config.mode === "repeat";
  return (
    <>
      <p className="text-xs text-muted-foreground">Runs another pipeline&rsquo;s published version once for each pass and collects the tables the passes make into one. What a pass gets is handed to the parameters you name.</p>
      <div className="space-y-1.5">
        <FieldLabel htmlFor="loop-pipeline">Pipeline to run</FieldLabel>
        <select id="loop-pipeline" className={`${hubSelectClass} w-full`} value={config.pipelineId} onChange={(e) => set({ pipelineId: e.target.value, resultStepId: "", resultPort: "" })}>
          <option value="">{pipelines ? "Pick a pipeline…" : "Loading…"}</option>
          {choices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>
      <LinkVersion pipeline={chosen} linkedRevisionId={config.linkedRevisionId} onChange={(linkedRevisionId) => set({ linkedRevisionId })} />
      <div className="space-y-1.5">
        <FieldLabel htmlFor="loop-mode">Go over</FieldLabel>
        <select id="loop-mode" className={`${hubSelectClass} w-full`} value={config.mode} onChange={(e) => set({ mode: e.target.value as LoopMode })}>
          {(Object.keys(MODE_LABEL) as LoopMode[]).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        {config.mode === "count" && <Input className={small} type="number" min={1} max={200} aria-label="Passes" value={config.count ?? 3} onChange={(e) => set({ count: Math.max(1, Number(e.target.value) || 1) })} />}
        {config.mode === "values" && <Input className={small} placeholder="West, East, South" aria-label="Values" value={(config.values ?? []).join(", ")} onChange={(e) => set({ values: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />}
        {config.mode === "columns" && (
          <select className={`${hubSelectClass} w-full`} aria-label="Which columns" value={config.columnKind ?? "all"} onChange={(e) => set({ columnKind: e.target.value as "all" | "numeric" | "text" })}>
            <option value="all">every column</option>
            <option value="numeric">the numeric columns</option>
            <option value="text">the text columns</option>
          </select>
        )}
        {config.mode === "groups" && <Input className={small} placeholder="Column" aria-label="Group column" value={config.groupColumn ?? ""} onChange={(e) => set({ groupColumn: e.target.value })} />}
        {config.mode === "chunks" && <Input className={small} type="number" min={1} aria-label="Rows in a chunk" value={config.chunkRows ?? 1000} onChange={(e) => set({ chunkRows: Math.max(1, Number(e.target.value) || 1) })} />}
        {config.mode === "repeat" && (
          <div className="space-y-1.5">
            <select className={`${hubSelectClass} w-full`} aria-label="Stop when" value={config.stopWhen ?? "noRows"} onChange={(e) => set({ stopWhen: e.target.value as "noRows" | "sameRowCount" | "condition" })}>
              <option value="noRows">a pass gives no rows</option>
              <option value="sameRowCount">a pass gives as many rows as the one before</option>
              <option value="condition">a formula is true</option>
            </select>
            {config.stopWhen === "condition" && <Input className={`${small} font-mono`} placeholder="[rows] < 5" aria-label="Stop condition" value={config.stopCondition ?? ""} onChange={(e) => set({ stopCondition: e.target.value })} />}
            <Input className={small} type="number" min={1} max={200} aria-label="Most passes" value={config.maxPasses ?? 25} onChange={(e) => set({ maxPasses: Math.max(1, Number(e.target.value) || 1) })} />
            <p className="text-[10px] text-muted-foreground">Most passes. The table wired in is what the first pass works on; each next pass works on the result of the one before.</p>
          </div>
        )}
      </div>
      {revision && (
        <div className="space-y-2 border-t border-border pt-3">
          <FieldLabel>What a pass gets</FieldLabel>
          {paramSelect("The item (number, value, column or group)", "itemParameter")}
          {paramSelect("The pass number", "indexParameter")}
          {rowsMode && paramSelect("The rows' dataset", "datasetParameter")}
          {rowsMode && paramSelect("The rows' version", "versionParameter")}
          {names.length === 0 && <p className="text-[11px] text-muted-foreground">That pipeline has no parameters, so a pass has nothing to be told. Give it some to vary the passes.</p>}
        </div>
      )}
      {revision && (
        <div className="space-y-1.5 border-t border-border pt-3">
          <FieldLabel htmlFor="loop-result">Each pass hands back</FieldLabel>
          <select
            id="loop-result"
            className={`${hubSelectClass} w-full`}
            value={config.resultStepId && config.resultPort ? `${config.resultStepId}\u0000${config.resultPort}` : ""}
            onChange={(e) => {
              const [resultStepId, resultPort] = e.target.value.split("\u0000");
              set({ resultStepId: resultStepId ?? "", resultPort: resultPort ?? "" });
            }}
          >
            <option value="">Choose a table…</option>
            {results.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </div>
      )}
      <div className="space-y-2 border-t border-border pt-3">
        <FieldLabel htmlFor="loop-collect">Collect</FieldLabel>
        <select id="loop-collect" className={`${hubSelectClass} w-full`} value={config.collect} onChange={(e) => set({ collect: e.target.value as "concatenate" | "last" })}>
          <option value="concatenate">all the passes&rsquo; tables, one under the other</option>
          <option value="last">only the last pass&rsquo;s table</option>
        </select>
        {config.collect === "concatenate" && (
          <div className="grid grid-cols-2 gap-2">
            <Input className={small} placeholder="Pass column" aria-label="Pass number column" value={config.iterationColumn ?? "iteration"} onChange={(e) => set({ iterationColumn: e.target.value })} />
            <Input className={small} placeholder="Item column (none)" aria-label="Item column" value={config.itemColumn ?? ""} onChange={(e) => set({ itemColumn: e.target.value || undefined })} />
          </div>
        )}
        {config.mode !== "repeat" && (
          <label className="flex items-center gap-2 text-[11px]">
            Passes at the same time
            <select className={`${hubSelectClass} w-20`} aria-label="Passes at the same time" value={config.parallel ?? 1} onChange={(e) => set({ parallel: Number(e.target.value) })}>
              {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        <label className="flex items-center gap-2 text-[11px]">
          A pass that fails
          <select className={`${hubSelectClass} w-40`} aria-label="A pass that fails" value={config.onPassFailure ?? "stop"} onChange={(e) => set({ onPassFailure: e.target.value as "stop" | "skip" })}>
            <option value="stop">stops the loop</option>
            <option value="skip">is left out, with a warning</option>
          </select>
        </label>
      </div>
    </>
  );
}

// ── What every step can be told ───────────────────────────────────────────────────────────────────

export interface StepExtras {
  runAfter?: string[];
  onFailure?: StepFailureHandling;
  breakpoint?: StepBreakpoint;
  comment?: string;
}

/** Steps to wait for, what to do when the step fails, a breakpoint and a note: for any step. */
export function StepBehaviour({ extras, others, projectId, onChange }: { extras: StepExtras; others: { id: string; label: string }[]; projectId?: string; onChange: (next: StepExtras) => void }) {
  const datasets = Object.values(useDatasetStore((s) => s.datasets)).filter((d) => (!projectId || d.projectId === projectId) && !d.deletedAt);
  const after = extras.runAfter ?? [];
  const failure = extras.onFailure;
  const breakpoint = extras.breakpoint;
  const patch = (p: Partial<StepExtras>) => {
    const next = { ...extras, ...p };
    onChange({
      ...(next.runAfter && next.runAfter.length > 0 ? { runAfter: next.runAfter } : {}),
      ...(next.onFailure ? { onFailure: next.onFailure } : {}),
      ...(next.breakpoint ? { breakpoint: next.breakpoint } : {}),
      ...(next.comment && next.comment.trim() !== "" ? { comment: next.comment } : {}),
    });
  };
  return (
    <details className="space-y-3 border-t border-border pt-3" open={after.length > 0 || !!failure || !!breakpoint || !!extras.comment}>
      <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Order, failure, breakpoint and note</summary>
      <div className="mt-2 space-y-3">
        <div className="space-y-1.5">
          <FieldLabel>Run after</FieldLabel>
          {others.length === 0 && <p className="text-[11px] text-muted-foreground">There are no other steps.</p>}
          <div className="max-h-28 space-y-0.5 overflow-auto">
            {others.map((o) => (
              <label key={o.id} className="flex items-center gap-1.5 text-[11px]">
                <input type="checkbox" checked={after.includes(o.id)} onChange={(e) => patch({ runAfter: e.target.checked ? [...after, o.id] : after.filter((x) => x !== o.id) })} /> {o.label}
              </label>
            ))}
          </div>
          <p className="text-[10px] text-muted-foreground">This step waits for these to finish, though nothing passes between them. Use it to order two steps that write to the same table, or a step that reads a variable another one sets.</p>
        </div>
        <div className="space-y-1.5">
          <FieldLabel htmlFor="on-failure">If the step fails</FieldLabel>
          <select id="on-failure" className={`${hubSelectClass} w-full`} value={failure ? "continue" : "stop"} onChange={(e) => patch({ onFailure: e.target.value === "continue" ? { action: "continue" } : undefined })}>
            <option value="stop">the run fails (the default)</option>
            <option value="continue">carry on without it</option>
          </select>
          {failure && (
            <div className="space-y-1.5">
              <select className={`${hubSelectClass} w-full`} aria-label="Fallback table" value={failure.fallback?.datasetId ?? ""} onChange={(e) => patch({ onFailure: { ...failure, fallback: e.target.value ? { datasetId: e.target.value } : undefined } })}>
                <option value="">No fallback table (what depends on it is skipped)</option>
                {datasets.map((d) => <option key={d.id} value={d.id}>Use “{d.name}” instead</option>)}
              </select>
              <Input className={small} placeholder="Variable for the error message (optional)" aria-label="Message variable" value={failure.messageVariable ?? ""} onChange={(e) => patch({ onFailure: { ...failure, messageVariable: e.target.value || undefined } })} />
              <p className="text-[10px] text-muted-foreground">The run ends with a warning that says the step failed. The step&rsquo;s work is rolled back. A later step can use the message through the variable.</p>
            </div>
          )}
        </div>
        <div className="space-y-1.5">
          <FieldLabel htmlFor="breakpoint">Breakpoint</FieldLabel>
          <select id="breakpoint" className={`${hubSelectClass} w-full`} value={breakpoint?.when ?? ""} onChange={(e) => patch({ breakpoint: e.target.value ? ({ when: e.target.value as StepBreakpoint["when"], ...(e.target.value === "rowsBelow" || e.target.value === "rowsAbove" ? { rows: 100 } : {}) } as StepBreakpoint) : undefined })}>
            <option value="">None</option>
            <option value="always">Always stop before this step</option>
            <option value="rowsBelow">Stop when the table coming in has fewer rows than…</option>
            <option value="rowsAbove">Stop when the table coming in has more rows than…</option>
            <option value="expression">Stop when a formula is true</option>
          </select>
          {(breakpoint?.when === "rowsBelow" || breakpoint?.when === "rowsAbove") && <Input className={small} type="number" min={0} aria-label="Rows" value={breakpoint.rows ?? 100} onChange={(e) => patch({ breakpoint: { ...breakpoint, rows: Math.max(0, Number(e.target.value) || 0) } })} />}
          {breakpoint?.when === "expression" && <Input className={`${small} font-mono`} placeholder="[limit] > 100" aria-label="Breakpoint formula" value={breakpoint.expression ?? ""} onChange={(e) => patch({ breakpoint: { ...breakpoint, expression: e.target.value } })} />}
          {breakpoint && <p className="text-[10px] text-muted-foreground">The run stops before this step and waits, so the tables before it can be looked at. Resume it from the run&rsquo;s details, or cancel.</p>}
        </div>
        <div className="space-y-1.5">
          <FieldLabel htmlFor="step-note">Note</FieldLabel>
          <textarea id="step-note" className="w-full rounded border border-border bg-background px-2 py-1 text-xs" rows={2} maxLength={500} placeholder="Why this step is here" value={extras.comment ?? ""} onChange={(e) => patch({ comment: e.target.value })} />
        </div>
      </div>
    </details>
  );
}

/** The other steps of the pipeline as choices for "Run after": their ids with what they do. */
export function otherSteps(nodes: Pick<PipelineNode, "id" | "operationId">[], selfId: string): { id: string; label: string }[] {
  return nodes.filter((n) => n.id !== selfId).map((n) => ({ id: n.id, label: `${operationLabel(n.operationId)} (${n.id.slice(-6)})` }));
}
