"use client";

// Your own steps: the list of the steps this project has, and the editor where one is written. A step is a name, the settings it asks for, and code in Python or JavaScript; once saved it is in the
// palette's "Your steps" group and works like any other step. The editor can try the step on a sample of a table before it is saved.

import { useMemo, useRef, useState } from "react";
import { Copy, Download, FilePlus2, Pencil, Play, Plus, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../../ui/dialog";
import { Input } from "../../../ui/input";
import { Label } from "../../../ui/label";
import { Textarea } from "../../../ui/textarea";
import { runStepOnMainThread } from "@/lib/ml/preprocessing/graph/graphRunner";
import { usePrepFlowStore } from "@/lib/ml/preprocessing/prepFlowStore";
import { CUSTOM_STEP_TEMPLATES } from "@/lib/ml/preprocessing/customSteps/templates";
import { useCustomSteps } from "@/lib/ml/preprocessing/customSteps/store";
import { buildCustomTransform } from "@/lib/ml/preprocessing/customSteps/transform";
import { newCustomStepId, paramsSchemaOf, validateDefinition, type CustomParam, type CustomParamType, type CustomStepDefinition } from "@/lib/ml/preprocessing/customSteps/types";
import { dfFromRecords, type DataFrame } from "@/lib/ml/preprocessing/types";
import { askConfirm } from "@/lib/askDialogs";

type Draft = Omit<CustomStepDefinition, "version" | "createdAt" | "updatedAt">;

const PARAM_TYPES: { value: CustomParamType; label: string }[] = [
  { value: "number", label: "Number" },
  { value: "text", label: "Text" },
  { value: "boolean", label: "Yes / no" },
  { value: "choice", label: "Choice" },
  { value: "column", label: "One column" },
  { value: "columns", label: "Several columns" },
];

/** A small table to try a step on when no dataset is open in PrepFlow. */
const BUILT_IN_SAMPLE: DataFrame = dfFromRecords([
  { id: 1, height: 150, weight: 52, group: "a", label: "low" },
  { id: 2, height: 160, weight: 61, group: "b", label: "low" },
  { id: 3, height: 170, weight: 70, group: "a", label: "high" },
  { id: 4, height: 180, weight: null, group: "b", label: "high" },
  { id: 5, height: 190, weight: 90, group: "a", label: "high" },
]);

/** The first rows of the first table open in PrepFlow, or the built-in one. */
function sampleTable(): { df: DataFrame; from: string } {
  const { nodeResults, graph } = usePrepFlowStore.getState();
  for (const node of graph?.nodes ?? []) {
    const result = node.data.kind === "source" ? nodeResults[node.id] : undefined;
    if (result?.status === "ok" && result.df.rowCount > 0) {
      const n = Math.min(result.df.rowCount, 200);
      return { df: { rowCount: n, columns: result.df.columns.map((c) => ({ ...c, values: c.values.slice(0, n) })) } as DataFrame, from: `the first ${n} rows of “${node.data.datasetName}”` };
    }
  }
  return { df: BUILT_IN_SAMPLE, from: "a small built-in table (attach a dataset in PrepFlow to try it on yours)" };
}

const blank = (): Draft => ({ ...CUSTOM_STEP_TEMPLATES[0].python, id: "" });

export function CustomStepsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const steps = useCustomSteps((s) => s.steps);
  const projectId = useCustomSteps((s) => s.projectId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const startNew = () => {
    setDraft(blank());
    setEditing(null);
    setProblem(null);
  };
  const edit = (step: CustomStepDefinition) => {
    const { version: _v, createdAt: _c, updatedAt: _u, ...rest } = step;
    void _v;
    void _c;
    void _u;
    setDraft(structuredClone(rest));
    setEditing(step.id);
    setProblem(null);
  };
  const close = (next: boolean) => {
    if (!next) setDraft(null);
    onOpenChange(next);
  };
  const download = (step: CustomStepDefinition) => {
    const text = useCustomSteps.getState().exportText(step.id);
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${step.id}.dlway-step.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    const result = await useCustomSteps.getState().importText(await file.text());
    if (result.ok) toast.success("Step added to “Your steps”.");
    else toast.error(result.message);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="flex max-h-[92dvh] max-w-5xl flex-col gap-3 overflow-hidden">
        <DialogHeader>
          <DialogTitle>{draft ? (editing ? "Edit your step" : "New step") : "Your steps"}</DialogTitle>
          <DialogDescription>
            {draft ? "Say what the step asks for and write what it does. It is added to the palette when you save." : "Steps you wrote for this project. They appear in the palette under “Your steps” and work like any other step."}
          </DialogDescription>
        </DialogHeader>
        {!projectId && <p className="text-sm text-destructive">Open a project first: steps are kept in the project.</p>}
        {!draft ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={startNew} disabled={!projectId}><FilePlus2 className="mr-1.5 h-4 w-4" />New step</Button>
              <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()} disabled={!projectId}><Upload className="mr-1.5 h-4 w-4" />Import a step file</Button>
              <input ref={fileInput} type="file" accept=".json,application/json" className="hidden" onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ""; }} />
            </div>
            {steps.length === 0 ? (
              <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
                No steps yet. A step can add or change columns, filter or add rows, learn something from the data (a scaler, a vocabulary) and apply it to new rows later, check the data and stop the run, or
                combine two tables, in Python or JavaScript. Start from an example and change it.
              </p>
            ) : (
              <ul className="min-h-0 flex-1 space-y-2 overflow-auto">
                {steps.map((step) => (
                  <li key={step.id} className="flex items-start gap-3 rounded-lg border p-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                        {step.name}
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal">{step.language === "python" ? "Python" : "JavaScript"}</span>
                        {step.learns && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal">learns from the data</span>}
                        {step.twoInputs && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal">two tables</span>}
                        {step.trainingOnly && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal">training only</span>}
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{step.description || "No description."}</p>
                      <p className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">{step.id} · version {step.version}</p>
                    </div>
                    <Button size="icon" variant="ghost" aria-label={`Edit ${step.name}`} onClick={() => edit(step)}><Pencil className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" aria-label={`Copy ${step.name}`} onClick={() => void useCustomSteps.getState().duplicate(step.id)}><Copy className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" aria-label={`Download ${step.name}`} onClick={() => download(step)}><Download className="h-4 w-4" /></Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${step.name}`}
                      onClick={() => {
                        void askConfirm("Flows that use it will show it as missing until it is added again.", { title: `Delete “${step.name}”?`, kind: "danger", okLabel: "Delete" }).then((ok) => { if (ok) void useCustomSteps.getState().remove(step.id); });
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <Editor
            draft={draft}
            setDraft={setDraft}
            editing={editing}
            problem={problem}
            onCancel={() => setDraft(null)}
            onSave={async () => {
              const id = editing ?? newCustomStepId(draft.name, steps.map((s) => s.id));
              const message = await useCustomSteps.getState().save({ ...draft, id });
              if (message) return setProblem(message);
              toast.success(editing ? "Step saved." : "Step added to “Your steps”.");
              setDraft(null);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Editor({ draft, setDraft, editing, problem, onCancel, onSave }: { draft: Draft; setDraft: (d: Draft) => void; editing: string | null; problem: string | null; onCancel: () => void; onSave: () => void | Promise<void> }) {
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const setParam = (i: number, patch: Partial<CustomParam>) => set({ params: draft.params.map((p, at) => (at === i ? { ...p, ...patch } : p)) });
  const liveProblem = useMemo(() => validateDefinition({ ...draft, id: draft.id || "user-draft", version: 1, createdAt: 0, updatedAt: 0 }), [draft]);

  return (
    <div className="grid min-h-0 flex-1 gap-4 overflow-auto lg:grid-cols-2">
      <div className="flex flex-col gap-3">
        {!editing && (
          <div className="space-y-1">
            <Label className="text-xs">Start from</Label>
            <select
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              value=""
              onChange={(e) => {
                const template = CUSTOM_STEP_TEMPLATES.find((t) => t.id === e.target.value);
                if (template) setDraft({ ...template[draft.language], id: draft.id });
              }}
            >
              <option value="">Choose an example…</option>
              {CUSTOM_STEP_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>{t.title}: {t.about}</option>
              ))}
            </select>
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor="cs-name" className="text-xs">Name</Label>
          <Input id="cs-name" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cs-desc" className="text-xs">What it does</Label>
          <Input id="cs-desc" value={draft.description} onChange={(e) => set({ description: e.target.value })} placeholder="One line, shown in the palette" />
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-xs font-medium">Language</span>
          {(["python", "javascript"] as const).map((language) => (
            <label key={language} className="flex items-center gap-1.5">
              <input type="radio" name="cs-language" checked={draft.language === language} onChange={() => set({ language })} />
              {language === "python" ? "Python" : "JavaScript"}
            </label>
          ))}
        </div>
        <div className="space-y-1.5 text-sm">
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={draft.learns} onChange={(e) => set({ learns: e.target.checked })} /><span>Learns from the data<span className="block text-xs text-muted-foreground">Has a <code>fit</code> function whose result is kept and used by <code>transform</code>, on these rows and on new ones. Learns from the training rows when the table is split.</span></span></label>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={draft.twoInputs} disabled={draft.trainingOnly} onChange={(e) => set({ twoInputs: e.target.checked })} /><span>Takes two tables<span className="block text-xs text-muted-foreground">The second table is given to <code>transform</code> as <code>other</code>.</span></span></label>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={draft.trainingOnly} disabled={draft.twoInputs} onChange={(e) => set({ trainingOnly: e.target.checked })} /><span>Training only<span className="block text-xs text-muted-foreground">Runs on the training rows of a split table and is left out when the model is used (for resampling).</span></span></label>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="text-xs">Settings the step asks for</Label>
            <Button size="sm" variant="outline" onClick={() => set({ params: [...draft.params, { key: `setting_${draft.params.length + 1}`, label: "Setting", type: "number" }] })}><Plus className="mr-1 h-3.5 w-3.5" />Add a setting</Button>
          </div>
          {draft.params.length === 0 && <p className="text-xs text-muted-foreground">None. Settings become a form for whoever uses the step, and reach your code in <code>params</code>.</p>}
          {draft.params.map((p, i) => (
            <div key={i} className="space-y-1.5 rounded-lg border p-2.5">
              <div className="flex items-center gap-2">
                <Input className="h-8 w-32 font-mono text-xs" value={p.key} onChange={(e) => setParam(i, { key: e.target.value })} aria-label="Name in the code" />
                <Input className="h-8 flex-1 text-xs" value={p.label} onChange={(e) => setParam(i, { label: e.target.value })} aria-label="Label" placeholder="Label" />
                <select className="h-8 rounded-md border bg-background px-1.5 text-xs" value={p.type} onChange={(e) => setParam(i, { type: e.target.value as CustomParamType, default: undefined })} aria-label="Kind of setting">
                  {PARAM_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
                <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Remove this setting" onClick={() => set({ params: draft.params.filter((_, at) => at !== i) })}><X className="h-4 w-4" /></Button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {p.type === "number" && (
                  <>
                    <Input className="h-8 w-24 text-xs" type="number" placeholder="default" value={typeof p.default === "number" ? p.default : ""} onChange={(e) => setParam(i, { default: e.target.value === "" ? undefined : Number(e.target.value) })} />
                    <Input className="h-8 w-20 text-xs" type="number" placeholder="min" value={p.min ?? ""} onChange={(e) => setParam(i, { min: e.target.value === "" ? undefined : Number(e.target.value) })} />
                    <Input className="h-8 w-20 text-xs" type="number" placeholder="max" value={p.max ?? ""} onChange={(e) => setParam(i, { max: e.target.value === "" ? undefined : Number(e.target.value) })} />
                  </>
                )}
                {p.type === "text" && <Input className="h-8 w-48 text-xs" placeholder="default" value={typeof p.default === "string" ? p.default : ""} onChange={(e) => setParam(i, { default: e.target.value })} />}
                {p.type === "boolean" && <label className="flex items-center gap-1.5"><input type="checkbox" checked={p.default === true} onChange={(e) => setParam(i, { default: e.target.checked })} />on by default</label>}
                {p.type === "choice" && (
                  <Input
                    className="h-8 flex-1 text-xs"
                    placeholder="options, separated by commas (mean, median)"
                    value={(p.options ?? []).map((o) => o.value).join(", ")}
                    onChange={(e) => {
                      const options = e.target.value.split(",").map((v) => v.trim()).filter(Boolean).map((v) => ({ value: v, label: v }));
                      setParam(i, { options, default: options[0]?.value });
                    }}
                  />
                )}
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={!!p.required} onChange={(e) => setParam(i, { required: e.target.checked })} />required</label>
                <Input className="h-8 min-w-40 flex-1 text-xs" placeholder="help text (optional)" value={p.description ?? ""} onChange={(e) => setParam(i, { description: e.target.value })} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <div className="space-y-1">
          <Label htmlFor="cs-code" className="text-xs">Code</Label>
          <Textarea id="cs-code" className="min-h-[300px] font-mono text-xs" spellCheck={false} value={draft.code} onChange={(e) => set({ code: e.target.value })} />
          <p className="text-[11px] text-muted-foreground">
            <code>df</code> is the rows, each a {draft.language === "python" ? "dict" : "object"} of column → value. Return the rows
            {draft.language === "python" ? " (or a pandas DataFrame)" : ""}, or {draft.language === "python" ? "a dict" : "an object"} <code>{"{rows, notes, passed}"}</code> to add notes or fail a check. List only the arguments you use.
            {draft.language === "python" ? " Packages you import (numpy, pandas, scipy, scikit-learn) are loaded for you." : ""}
          </p>
        </div>
        <TryIt draft={draft} />
        {(problem ?? liveProblem) && <p className="text-xs text-destructive">{problem ?? liveProblem}</p>}
        <div className="mt-auto flex justify-end gap-2">
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button onClick={() => void onSave()} disabled={!!liveProblem}>Save step</Button>
        </div>
      </div>
    </div>
  );
}

/** Tries the step as it is written on a sample table, before it is saved. */
function TryIt({ draft }: { draft: Draft }) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<{ df?: DataFrame; notes: string[]; failed: boolean; from: string; state?: string } | null>(null);
  const schema = paramsSchemaOf(draft);

  const run = async () => {
    const sample = sampleTable();
    setRunning(true);
    try {
      const def: CustomStepDefinition = { ...draft, id: draft.id || "user-draft", version: 1, createdAt: 0, updatedAt: 0 };
      const transform = buildCustomTransform(def);
      // The settings left empty take their defaults, and a column setting the first column that makes sense for the sample.
      const params: Record<string, unknown> = {};
      for (const p of def.params) {
        const given = values[p.key];
        if (given !== undefined && given !== "" && !(Array.isArray(given) && given.length === 0)) params[p.key] = given;
        else if (p.type === "column" || p.type === "columns") params[p.key] = [sample.df.columns.find((c) => c.type === "float64" || c.type === "int64")?.name ?? sample.df.columns[0]?.name].filter(Boolean);
      }
      const ran = await runStepOnMainThread(transform, params, def.twoInputs ? [sample.df, sample.df] : [sample.df]);
      if (!ran) return setOutput({ notes: ["The step needs two tables."], failed: true, from: sample.from });
      setOutput({ df: ran.df, notes: ran.log, failed: ran.assertionPassed === false, from: sample.from });
    } catch (error) {
      setOutput({ notes: [error instanceof Error ? error.message : String(error)], failed: true, from: sampleTable().from });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border bg-card/40 p-3">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void run()} disabled={running}><Play className="mr-1.5 h-3.5 w-3.5" />{running ? "Running…" : "Try it on a sample"}</Button>
        <span className="text-[11px] text-muted-foreground">{output ? `On ${output.from}.` : "Runs the code as written, without saving."}</span>
      </div>
      {Object.keys(schema.properties).length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {Object.entries(schema.properties).map(([key, field]) => (
            <label key={key} className="flex flex-col gap-0.5 text-[11px]">
              <span className="font-medium">{field.label}</span>
              <input
                className="h-7 rounded-md border bg-background px-2 text-xs"
                placeholder={field.type === "columns" ? "column name(s), comma separated; blank = first number column" : field.default !== undefined ? String(field.default) : ""}
                value={String(values[key] ?? "")}
                onChange={(e) => setValues({ ...values, [key]: field.type === "number" ? (e.target.value === "" ? undefined : Number(e.target.value)) : field.type === "boolean" ? e.target.value === "true" : field.type === "columns" ? e.target.value.split(",").map((v) => v.trim()).filter(Boolean) : e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      {output && (
        <div className="space-y-1.5">
          {output.notes.map((n, i) => <p key={i} className={`text-xs ${output.failed ? "text-destructive" : "text-muted-foreground"}`}>{n}</p>)}
          {output.df && output.df.columns.length > 0 && (
            <div className="max-h-48 overflow-auto rounded border">
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 bg-muted"><tr>{output.df.columns.map((c) => <th key={c.name} className="px-2 py-1 text-left font-medium">{c.name}</th>)}</tr></thead>
                <tbody>
                  {Array.from({ length: Math.min(output.df.rowCount, 12) }, (_, r) => (
                    <tr key={r} className="border-t">{output.df!.columns.map((c) => <td key={c.name} className="px-2 py-1 font-mono">{c.values[r] === null || c.values[r] === undefined ? "–" : String(c.values[r])}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
