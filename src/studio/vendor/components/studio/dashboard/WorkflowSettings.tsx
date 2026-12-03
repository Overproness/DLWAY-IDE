"use client";
// The settings of a button that runs a workflow: which published pipeline, which control of the dashboard gives each of its parameters, which parameters take a file the viewer picks, the step to run from, and when to run.
import { useEffect, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { getActiveProjectId } from "@/lib/project-store";
import { getDefinition, getRevision, listDefinitionsByProject } from "@/lib/pipelines/definitions/revisionStore";
import { appWidgets, bindingProblems, type WorkflowBinding } from "@/lib/pipelines/dataApp";
import type { PipelineNode, PipelineParameter } from "@/lib/pipelines/types";
import type { DashboardParameter, MarksConfig } from "./types";

const selectClass = "h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs";

export function WorkflowSettings({ marks, onMarksChange, parameters }: { marks: MarksConfig; onMarksChange: (m: MarksConfig) => void; parameters: DashboardParameter[] }) {
  const binding = marks.buttonWorkflow;
  const [published, setPublished] = useState<{ id: string; name: string }[] | null>(null);
  const [revision, setRevision] = useState<{ parameters: PipelineParameter[]; nodes: PipelineNode[] } | null>(null);
  useEffect(() => {
    let live = true;
    const projectId = getActiveProjectId();
    if (!projectId) return void setPublished([]);
    void listDefinitionsByProject(projectId).then((all) => { if (live) setPublished(all.filter((d) => d.publishedRevisionId && !d.archived).map((d) => ({ id: d.id, name: d.name }))); }).catch(() => { if (live) setPublished([]); });
    return () => { live = false; };
  }, []);
  const definitionId = binding?.definitionId;
  useEffect(() => {
    let live = true;
    if (!definitionId) return void setRevision(null);
    void getDefinition(definitionId).then(async (d) => {
      const r = d?.publishedRevisionId ? await getRevision(d.publishedRevisionId) : undefined;
      if (live) setRevision(r ? { parameters: r.parameterSchema ?? [], nodes: r.nodes } : null);
    }).catch(() => { if (live) setRevision(null); });
    return () => { live = false; };
  }, [definitionId]);

  const set = (next: WorkflowBinding | undefined) => onMarksChange({ ...marks, buttonWorkflow: next });
  const patch = (p: Partial<WorkflowBinding>) => binding && set({ ...binding, ...p });
  const widgets = revision ? appWidgets(revision.parameters, {}) : [];
  const problems = binding && revision ? bindingProblems(binding, revision.parameters, parameters) : [];
  return (
    <div className="mt-1.5 space-y-1.5" data-workflow-settings>
      <select className={selectClass} aria-label="Pipeline to run" value={binding?.definitionId ?? ""} onChange={(e) => set(e.target.value ? { definitionId: e.target.value, mapping: {}, refreshAfter: true } : undefined)}>
        <option value="">{published === null ? "Loading…" : published.length === 0 ? "Publish a pipeline first" : "Choose the pipeline…"}</option>
        {(published ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
      {binding && revision && (
        <>
          {widgets.length === 0 && <p className="text-[10px] text-muted-foreground">This pipeline has no parameters: the button just runs it.</p>}
          {widgets.map((w) => {
            const uploaded = (binding.uploads ?? []).some((u) => u.parameter === w.parameter);
            return (
              <div key={w.parameter} className="rounded border border-studio-border p-1.5 text-[10px] text-muted-foreground">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-foreground" title={w.help}>{w.label}</span>
                  <label className="flex items-center gap-1">
                    <Checkbox checked={uploaded} onCheckedChange={(on) => {
                      const { [w.parameter]: _gone, ...mapping } = binding.mapping;
                      void _gone;
                      patch(on ? { mapping, uploads: [...(binding.uploads ?? []), { parameter: w.parameter, label: w.label }] } : { uploads: (binding.uploads ?? []).filter((u) => u.parameter !== w.parameter) });
                    }} /> takes a file
                  </label>
                </div>
                {!uploaded && (
                  <select className={selectClass} aria-label={`Control for ${w.label}`} value={binding.mapping[w.parameter] ?? ""} onChange={(e) => {
                    const { [w.parameter]: _old, ...rest } = binding.mapping;
                    void _old;
                    patch({ mapping: e.target.value ? { ...rest, [w.parameter]: e.target.value } : rest });
                  }}>
                    <option value="">Its own default</option>
                    {parameters.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                )}
              </div>
            );
          })}
          <label className="block text-[10px] text-muted-foreground">
            Run from this step (it and what comes after run again)
            <select className={`${selectClass} mt-0.5`} aria-label="Run from step" value={binding.fromNodeId ?? ""} onChange={(e) => patch({ fromNodeId: e.target.value || undefined })}>
              <option value="">The whole pipeline</option>
              {revision.nodes.map((n) => <option key={n.id} value={n.id}>{n.id}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <Checkbox checked={binding.runWhenChanged === true} onCheckedChange={(on) => patch({ runWhenChanged: on === true ? true : undefined })} /> Run again when a control changes
          </label>
          <label className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <Checkbox checked={binding.refreshAfter !== false} onCheckedChange={(on) => patch({ refreshAfter: on === false ? false : undefined })} /> Bring the dashboard’s data in again afterwards
          </label>
          {problems.map((p) => <p key={p} className="text-[10px] text-destructive">{p}</p>)}
        </>
      )}
    </div>
  );
}
