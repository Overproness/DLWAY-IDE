"use client";
import { useState } from "react";
import { X } from "lucide-react";
import { HubButton, hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { configLeaves, parameterFitsLeaf } from "@/lib/pipelines/parameters";
import type { PipelineNode, PipelineParameter } from "@/lib/pipelines/types";

interface ParameterBindingsProps {
  operationId: string;
  config: unknown;
  bindings: Record<string, string> | undefined;
  parameters: PipelineParameter[];
  onChange: (bindings: Record<string, string> | undefined) => void;
}

const shorten = (value: unknown) => {
  const text = String(value);
  return text.length > 24 ? `${text.slice(0, 23)}…` : text;
};

/** Lets settings of one step take their value from the pipeline's parameters. A bound setting is
 *  replaced at run time, so the value saved in the step only matters again if the binding is removed. */
export function ParameterBindings({ operationId, config, bindings, parameters, onChange }: ParameterBindingsProps) {
  const [path, setPath] = useState("");
  const [parameterName, setParameterName] = useState("");

  const node = { operationId, config } as Pick<PipelineNode, "operationId" | "config">;
  const leaves = configLeaves(node);
  const bound = Object.entries(bindings ?? {});
  const free = leaves.filter((l) => !(l.path in (bindings ?? {})));
  const leaf = free.find((l) => l.path === path);
  const fitting = leaf ? parameters.filter((p) => parameterFitsLeaf(p, leaf)) : [];

  const setBindings = (next: Record<string, string>) => onChange(Object.keys(next).length > 0 ? next : undefined);

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Parameters</h4>

      {parameters.length === 0 && bound.length === 0 ? (
        <p className="text-xs text-muted-foreground">Add parameters in the Run panel to let a run change this step&rsquo;s settings without editing the pipeline.</p>
      ) : (
        <>
          {bound.length > 0 && (
            <ul className="space-y-1">
              {bound.map(([boundPath, name]) => {
                const stillASetting = leaves.some((l) => l.path === boundPath);
                const known = parameters.some((p) => p.name === name);
                return (
                  <li key={boundPath} className="flex items-center gap-1.5 rounded-md border border-border bg-card/55 px-2 py-1 text-[11px]">
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-mono">{boundPath}</span> <span className="text-muted-foreground">←</span> <span className="font-mono">{name}</span>
                      {!stillASetting && <span className="block text-destructive">This is no longer a setting of this step.</span>}
                      {!known && <span className="block text-destructive">This pipeline has no parameter “{name}”.</span>}
                    </span>
                    <button
                      type="button"
                      aria-label={`Stop using parameter ${name} for ${boundPath}`}
                      className="rounded p-0.5 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
                      onClick={() => setBindings(Object.fromEntries(bound.filter(([p]) => p !== boundPath)))}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {parameters.length > 0 && (
            <div className="space-y-1.5">
              <select
                aria-label="Setting to take from a parameter"
                className={`${hubSelectClass} w-full`}
                value={path}
                onChange={(e) => {
                  setPath(e.target.value);
                  setParameterName("");
                }}
              >
                <option value="">Set a setting from a parameter…</option>
                {free.map((l) => (
                  <option key={l.path} value={l.path}>
                    {l.path} ({shorten(l.value)})
                  </option>
                ))}
              </select>
              {leaf && (
                <div className="flex items-center gap-1.5">
                  <select aria-label="Parameter to use" className={`${hubSelectClass} min-w-0 flex-1`} value={parameterName} onChange={(e) => setParameterName(e.target.value)}>
                    <option value="">{fitting.length === 0 ? `No ${leaf.type === "string" ? "text or one-of" : leaf.type} parameter` : "Parameter…"}</option>
                    {fitting.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name} (default {shorten(p.default)})
                      </option>
                    ))}
                  </select>
                  <HubButton
                    variant="outline"
                    size="sm"
                    disabled={!parameterName}
                    onClick={() => {
                      setBindings({ ...(bindings ?? {}), [leaf.path]: parameterName });
                      setPath("");
                      setParameterName("");
                    }}
                  >
                    Use
                  </HubButton>
                </div>
              )}
            </div>
          )}
          <p className="text-[10px] text-muted-foreground">
            A setting that takes its value from a parameter is replaced by it every run. The value saved above is ignored until you stop using the parameter.
          </p>
        </>
      )}
    </div>
  );
}
