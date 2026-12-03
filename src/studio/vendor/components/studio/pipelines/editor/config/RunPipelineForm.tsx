"use client";
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import type { RunPipelineAdapterConfig } from "@/lib/pipelines/adapters/runPipelineAdapter";
import { portsOf } from "@/lib/pipelines/adapters/registry";
import { getRevision, listDefinitionsByProject } from "@/lib/pipelines/definitions/revisionStore";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";
import { rememberPipelineNames } from "@/lib/pipelines/operations/pipelineNames";
import { LinkVersion } from "./LinkVersion";
import { parameterDialog } from "@/lib/pipelines/parameterDialog";
import type { ParameterValue, PipelineDefinition, PipelineParameter, PipelineRevision } from "@/lib/pipelines/types";

const FieldLabel = ({ children, htmlFor }: { children: string; htmlFor?: string }) => (
  <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
    {children}
  </Label>
);

interface Loaded {
  projectId: string;
  pipelines: PipelineDefinition[];
}

function ParameterField({ parameter, value, onChange }: { parameter: PipelineParameter; value: ParameterValue | undefined; onChange: (value: ParameterValue | undefined) => void }) {
  const id = `nested-param-${parameter.name}`;
  const hint = `Blank uses its default (${String(parameter.default)}).`;
  let field;
  if (parameter.type === "boolean") {
    field = (
      <select id={id} className={`${hubSelectClass} w-full`} value={value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value === "true")}>
        <option value="">Default ({String(parameter.default)})</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  } else if (parameter.type === "enum") {
    field = (
      <select id={id} className={`${hubSelectClass} w-full`} value={value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}>
        <option value="">Default ({String(parameter.default)})</option>
        {(parameter.options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  } else if (parameter.type === "number") {
    field = (
      <Input
        id={id}
        type="number"
        step={parameter.integer ? 1 : "any"}
        value={typeof value === "number" ? value : ""}
        placeholder={String(parameter.default)}
        onChange={(e) => onChange(e.target.value === "" || !Number.isFinite(Number(e.target.value)) ? undefined : Number(e.target.value))}
        className="h-8 text-xs"
      />
    );
  } else {
    field = <Input id={id} value={typeof value === "string" ? value : ""} placeholder={String(parameter.default)} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} className="h-8 text-xs" />;
  }
  return (
    <div className="space-y-1">
      <FieldLabel htmlFor={id}>{parameter.label || parameter.name}</FieldLabel>
      {field}
      <p className="text-[10px] text-muted-foreground">{parameter.description ? `${parameter.description} ` : ""}{hint}</p>
    </div>
  );
}

/** "Run Pipeline": which of the project's published pipelines this step runs, the values for its parameters, and which of its results to hand on. */
export function RunPipelineForm({ config, definitionId, update }: { config: RunPipelineAdapterConfig; definitionId?: string; update: (config: RunPipelineAdapterConfig) => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [revisionState, setRevisionState] = useState<{ key: string; revision: PipelineRevision | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listDefinitionsByProject(config.projectId).then((all) => {
      rememberPipelineNames(all);
      if (!cancelled) setLoaded({ projectId: config.projectId, pipelines: all.filter((d) => !d.archived) });
    });
    return () => {
      cancelled = true;
    };
  }, [config.projectId]);

  const chosen = loaded?.pipelines.find((d) => d.id === config.pipelineId);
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

  const choices = (loaded?.pipelines ?? []).filter((d) => d.publishedRevisionId && d.id !== definitionId);
  const setParameter = (name: string, value: ParameterValue | undefined) => {
    const next = { ...(config.parameterValues ?? {}) };
    if (value === undefined) delete next[name];
    else next[name] = value;
    update({ ...config, parameterValues: Object.keys(next).length > 0 ? next : undefined });
  };

  const results = (revision?.nodes ?? []).flatMap((n) => (portsOf(n.operationId, n.config)?.outputs ?? []).map((p) => ({ value: `${n.id}\u0000${p.name}`, label: `${operationLabel(n.operationId)} (${n.id.slice(-6)}) → ${p.name}` })));
  const resultValue = config.resultStepId && config.resultPort ? `${config.resultStepId}\u0000${config.resultPort}` : "";

  return (
    <>
      <p className="text-xs text-muted-foreground">
        Runs another pipeline of this project and waits for it. It always runs that pipeline&rsquo;s <em>published</em> version, as a run of its own with its own history. If it fails, this step fails; if it stops at a quality gate, so does
        this one.
      </p>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="nested-pipeline">Pipeline to run</FieldLabel>
        <select
          id="nested-pipeline"
          className={`${hubSelectClass} w-full`}
          value={config.pipelineId}
          onChange={(e) => update({ projectId: config.projectId, pipelineId: e.target.value })}
        >
          <option value="">{loaded ? "Pick a pipeline…" : "Loading…"}</option>
          {config.pipelineId && !choices.some((d) => d.id === config.pipelineId) && loaded && <option value={config.pipelineId}>(not available: {chosen?.name ?? config.pipelineId})</option>}
          {choices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        {loaded && choices.length === 0 && <p className="text-[11px] text-muted-foreground">No other pipeline has been published yet. Publish one first, a nested pipeline always runs a published version.</p>}
        {chosen && !chosen.publishedRevisionId && <p className="text-[11px] text-destructive">&ldquo;{chosen.name}&rdquo; has no published version, publish it first.</p>}
      </div>

      <LinkVersion pipeline={chosen} linkedRevisionId={config.linkedRevisionId} onChange={(linkedRevisionId) => update({ ...config, linkedRevisionId })} />

      {revision && (revision.parameterSchema ?? []).length > 0 && (
        <div className="space-y-2 border-t border-border pt-3">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Its parameters</h4>
          {parameterDialog(revision.parameterSchema ?? [], config.parameterValues ?? {}).sections.map((section) => (
            <fieldset key={section.title ?? "__top"} className="space-y-2" data-parameter-group={section.title ?? ""}>
              {section.title && <legend className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{section.title}</legend>}
              {section.parameters.map((p) => (
                <ParameterField key={p.name} parameter={p} value={config.parameterValues?.[p.name]} onChange={(value) => setParameter(p.name, value)} />
              ))}
            </fieldset>
          ))}
        </div>
      )}
      {revision && (revision.parameterSchema ?? []).length === 0 && <p className="text-[11px] text-muted-foreground">This pipeline has no parameters, so it runs exactly as published.</p>}

      {revision && (
        <div className="space-y-1.5 border-t border-border pt-3">
          <FieldLabel htmlFor="nested-result">Hand on its result</FieldLabel>
          <select
            id="nested-result"
            className={`${hubSelectClass} w-full`}
            value={resultValue}
            onChange={(e) => {
              const [resultStepId, resultPort] = e.target.value.split("\u0000");
              update({ ...config, resultStepId: resultStepId || undefined, resultPort: resultPort || undefined });
            }}
          >
            <option value="">Nothing, just run it</option>
            {results.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
          <p className="text-[10px] text-muted-foreground">Connect this step&rsquo;s &ldquo;result&rdquo; output to a step that takes that kind of result. Connect anything to &ldquo;after&rdquo; to make it wait for that step first.</p>
        </div>
      )}
    </>
  );
}
