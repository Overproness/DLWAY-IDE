"use client";
import { ArrowRight, Minus, Pencil, Plus } from "lucide-react";
import { getAsset } from "@/lib/project-store";
import type { GraphDiff, SettingChange } from "@/lib/pipelines/definitions/diffGraphs";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

const TONE = { added: "text-hub-success", removed: "text-hub-danger", changed: "text-hub-warn" } as const;

function Setting({ change }: { change: SettingChange }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-1.5 pl-5 text-[10px] leading-snug text-muted-foreground">
      <span className="font-mono text-foreground/80">{change.path}</span>
      <span className="break-all">{change.before ?? "(not set)"}</span>
      <ArrowRight className="h-2.5 w-2.5 shrink-0" aria-label="became" />
      <span className="break-all text-foreground/90">{change.after ?? "(not set)"}</span>
    </li>
  );
}

/** A diff between two versions of a pipeline, in plain terms: steps, wires, parameters, and pinned graphs. `names` turns a step id into its name on the canvas. */
export function GraphDiffView({ diff, names, projectId, empty }: { diff: GraphDiff; names: Map<string, string>; projectId: string; empty: string }) {
  if (diff.identical) return <p className="text-xs text-muted-foreground" data-testid="diff-identical">{empty}</p>;
  const nameOf = (id: string) => names.get(id) ?? id;
  const Icon = { added: Plus, removed: Minus, changed: Pencil } as const;

  return (
    <div className="space-y-3 text-xs" data-testid="graph-diff">
      {diff.steps.length > 0 && (
        <section>
          <h4 className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Steps</h4>
          <ul className="space-y-1.5">
            {diff.steps.map((step) => {
              const StepIcon = Icon[step.kind];
              return (
                <li key={step.nodeId}>
                  <p className="flex items-center gap-1.5">
                    <StepIcon className={`h-3 w-3 shrink-0 ${TONE[step.kind]}`} aria-hidden />
                    <span className="font-medium">{nameOf(step.nodeId)}</span>
                    <span className="text-muted-foreground">
                      {step.kind === "added" ? `added · ${operationLabel(step.operationId)}` : step.kind === "removed" ? `removed · ${operationLabel(step.operationId)}` : "settings changed"}
                    </span>
                  </p>
                  {step.settings.length > 0 && (
                    <ul className="mt-0.5 space-y-0.5">
                      {step.settings.map((change) => (
                        <Setting key={change.path} change={change} />
                      ))}
                      {step.moreSettings > 0 && <li className="pl-5 text-[10px] text-muted-foreground">… and {step.moreSettings} more</li>}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {diff.wires.length > 0 && (
        <section>
          <h4 className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Connections</h4>
          <ul className="space-y-0.5">
            {diff.wires.map((wire, i) => (
              <li key={i} className="flex items-center gap-1.5">
                {wire.kind === "added" ? <Plus className={`h-3 w-3 ${TONE.added}`} aria-label="added" /> : <Minus className={`h-3 w-3 ${TONE.removed}`} aria-label="removed" />}
                <span>{nameOf(wire.from)}</span>
                <ArrowRight className="h-3 w-3 text-muted-foreground" aria-hidden />
                <span>{nameOf(wire.to)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {diff.parameters.length > 0 && (
        <section>
          <h4 className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Parameters</h4>
          <ul className="space-y-0.5">
            {diff.parameters.map((p) => (
              <li key={p.name}>
                <span className={TONE[p.kind]}>{p.kind}</span> <span className="font-mono">{p.name}</span>
                {p.detail && <span className="text-muted-foreground"> · {p.detail}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {diff.pinned.length > 0 && (
        <section>
          <h4 className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Pinned model graphs and workflows</h4>
          <ul className="space-y-1">
            {diff.pinned.map((p) => (
              <li key={p.assetId}>
                <span className={TONE[p.kind]}>{p.kind}</span> <span className="font-medium">{getAsset(p.assetId, projectId)?.name ?? p.assetId}</span>
                {p.lines.length > 0 && (
                  <ul className="mt-0.5 space-y-0.5">
                    {p.lines.map((line) => (
                      <li key={line} className="pl-5 text-[10px] text-muted-foreground">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
