"use client";

// Stage 3 — Configuration. Every setting the generated code consumes for the chosen experiment and
// target, as one searchable table: the value, where it comes from (reported in a source, a named
// DLWAY default, or your override) and — one click away — which code reads it, what the sources
// said and how to get back to the pinned baseline.
//
// Edits form a draft. Nothing is written until Apply, which saves a new specification revision and
// regenerates the project through the same three-way merge as any other generation.

import { useMemo, useState } from "react";
import { ChevronDown, Quote, RotateCcw, Search, Undo2 } from "lucide-react";
import { activeDefinition, applyParameter, configuredArchitecture, resetParameter, resolveConfig, validateConfig } from "@/lib/research/config/resolve";
import type { ParameterDefinition, ParameterGroup } from "@/lib/research/config/definitions";
import { inferShapes } from "@/lib/research/generation/shapeInference";
import type { Experiment, ResolvedValue, Scalar } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { Callout, Hint, HubButton, Pill, SectionLabel, Tag } from "../datahub/ui/hub";
import { plural } from "../datahub/ui/format";
import { Card, Facts, MonoChip, PageColumn, SelectField, Switch, TextInput } from "./kit";
import { TARGET_LABEL, TARGET_SHORT, formatDateTime, formatScalar, originMeta } from "./labels";
import type { ResearchController } from "./useResearch";
import { VariantsCard } from "./VariantsCard";

const GROUPS: ParameterGroup[] = ["Model", "Data", "Optimization", "Training", "Evaluation", "Runtime"];

type Filter = "all" | "reported" | "defaults" | "overrides" | "changed" | "issues";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "reported", label: "Reported" },
  { id: "defaults", label: "Defaults" },
  { id: "overrides", label: "Overrides" },
  { id: "changed", label: "Changed" },
  { id: "issues", label: "Needs attention" },
];

export function ConfigurationStage({ r }: { r: ResearchController }) {
  const experiment = r.chosenExperiment!;
  let failure: string | null = null;
  try {
    resolveConfig(experiment, r.target);
  } catch (error) {
    failure = error instanceof Error ? error.message : "Configuration is unavailable for this target.";
  }
  if (failure) {
    return (
      <PageColumn>
        <div role="alert">
          <Callout tone="danger">
            {failure} {TARGET_LABEL[r.target]} cannot build this experiment, choose a compatible target in the stage bar, or select another experiment in Review.
          </Callout>
        </div>
      </PageColumn>
    );
  }
  // A new revision, target or experiment starts from its own saved values, never from a stale draft.
  return <ConfigurationEditor key={r.spec!.id + r.target + experiment.id} r={r} experiment={experiment} />;
}

function ConfigurationEditor({ r, experiment }: { r: ResearchController; experiment: Experiment }) {
  const target = r.target;
  const initial = useMemo(() => ({ ...experiment, parameters: resolveConfig(experiment, target).provenance }), [experiment, target]);
  const [draft, setDraft] = useState(initial);
  const [text, setText] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [audit, setAudit] = useState<string | null>(null);

  const { config, provenance, definitions } = resolveConfig(draft, target);
  const errors: Record<string, string> = { ...validateConfig(draft, target, config), ...invalid };
  const active = definitions.filter((definition) => activeDefinition(definition, config));
  const changed = definitions.filter((definition) => JSON.stringify(initial.parameters[definition.id].effectiveValue) !== JSON.stringify(provenance[definition.id].effectiveValue));
  const changedIds = new Set(changed.map((definition) => definition.id));

  let trace: { id: string; shape: number[] }[] = [];
  try {
    trace = inferShapes(configuredArchitecture(draft, config), target).operations.map((node) => ({ id: node.operation.id, shape: node.shape }));
  } catch (error) {
    errors.architecture = error instanceof Error ? error.message : "Invalid graph";
  }

  const needsAttention = (definition: ParameterDefinition) => !!errors[definition.id] || provenance[definition.id].status === "blocking" || provenance[definition.id].status === "conflict";
  const matches: Record<Filter, (definition: ParameterDefinition) => boolean> = {
    all: () => true,
    reported: (definition) => provenance[definition.id].origin === "reported",
    defaults: (definition) => provenance[definition.id].origin === "dlway-default",
    overrides: (definition) => provenance[definition.id].origin === "user-override",
    changed: (definition) => changedIds.has(definition.id),
    issues: needsAttention,
  };
  const needle = query.trim().toLowerCase();
  const visible = active.filter((definition) => matches[filter](definition) && (!needle || definition.label.toLowerCase().includes(needle) || definition.id.toLowerCase().includes(needle)));

  const clearField = (id: string) => {
    setText((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
    setInvalid((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  };
  const edit = (id: string, value: Scalar) => {
    setDraft((current) => applyParameter(current, id, value));
    setInvalid((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  };
  const reset = (id: string, value: ResolvedValue) => {
    setDraft((previous) => ({ ...previous, parameters: { ...previous.parameters, [id]: resetParameter(value) } }));
    clearField(id);
  };
  const discard = () => {
    setDraft(initial);
    setText({});
    setInvalid({});
  };
  const scrollToGroup = (group: ParameterGroup) => {
    const section = document.getElementById(`research-config-${group}`);
    const scroller = section?.closest("main");
    if (section && scroller) scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
  };

  const issueCount = Object.keys(errors).length;

  return (
    <div className="flex min-h-full flex-col">
      <PageColumn className="flex-1 space-y-5">
        <div>
          <SectionLabel>
            {experiment.title || experiment.id} · {TARGET_SHORT[target]}
          </SectionLabel>
          <h2 className="mt-1 font-display text-[22px] font-semibold leading-tight tracking-tight text-foreground">Project configuration</h2>
          <p className="mt-1.5 max-w-[80ch] text-[12.5px] leading-relaxed text-muted-foreground">
            Every active setting has a runtime binding and a recorded origin. Paper values, defaults and overrides stay distinguishable, and settings that do not apply
            to the current choices are left out rather than shown as decoration.
          </p>
        </div>

        <VariantsCard r={r} experiment={experiment} />

        <Card className="px-4 py-3">
          <SectionLabel right={errors.architecture ? undefined : `${TARGET_SHORT[target]} shapes, batch dimension excluded`}>Shape trace</SectionLabel>
          {errors.architecture ? (
            <p role="alert" className="mt-2 text-[12.5px] leading-relaxed text-hub-danger">
              {errors.architecture}
            </p>
          ) : (
            <p aria-live="polite" className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1.5 font-mono text-[11.5px]">
              <span className="rounded-md border border-border px-1.5 py-px text-muted-foreground">input [{draft.architecture.inputShape.join(", ")}]</span>
              {trace.map((node) => (
                <span key={node.id} className="flex items-center gap-1.5">
                  <span aria-hidden className="text-muted-foreground/60">
                    →
                  </span>
                  <span className="rounded-md border border-border bg-foreground/[0.03] px-1.5 py-px text-foreground/90">
                    {node.id} [{node.shape.join(", ")}]
                  </span>
                </span>
              ))}
            </p>
          )}
        </Card>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label className="relative block w-full max-w-[280px]">
            <span className="sr-only">Filter settings</span>
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <TextInput type="search" placeholder="Filter settings…" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-8" />
          </label>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show settings by origin">
            {FILTERS.map(({ id, label }) => {
              const count = active.filter(matches[id]).length;
              return (
                <Pill key={id} size="sm" active={filter === id} aria-pressed={filter === id} disabled={id !== "all" && count === 0 && filter !== id} onClick={() => setFilter(id)}>
                  {label}
                  <span className="font-mono text-[10px] opacity-70">{count}</span>
                </Pill>
              );
            })}
          </div>
        </div>

        <div className="grid items-start gap-6 @5xl:grid-cols-[150px_minmax(0,1fr)]">
          <nav aria-label="Setting groups" className="hidden @5xl:sticky @5xl:top-5 @5xl:block">
            <ul className="space-y-0.5">
              {GROUPS.map((group) => {
                const inGroup = visible.filter((definition) => definition.group === group);
                const flagged = inGroup.some(needsAttention);
                return (
                  <li key={group}>
                    <button
                      type="button"
                      disabled={!inGroup.length}
                      onClick={() => scrollToGroup(group)}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
                    >
                      <span className="flex-1">{group}</span>
                      {flagged && <span aria-label="needs attention" className="h-1.5 w-1.5 rounded-full bg-hub-danger" />}
                      <span className="font-mono text-[10.5px] text-muted-foreground">{inGroup.length}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          <div className="min-w-0 space-y-5">
            {visible.length === 0 && (
              <p className="rounded-[12px] border border-dashed border-border px-6 py-8 text-center text-[12.5px] text-muted-foreground">No setting matches this filter.</p>
            )}
            {GROUPS.map((group) => {
              const inGroup = visible.filter((definition) => definition.group === group);
              if (!inGroup.length) return null;
              return (
                <section key={group} id={`research-config-${group}`} aria-label={`${group} settings`}>
                  <div className="mb-2 flex items-baseline gap-2">
                    <h3 className="font-display text-[14.5px] font-semibold tracking-tight text-foreground">{group}</h3>
                    <span className="font-mono text-[11px] text-muted-foreground">{inGroup.length}</span>
                  </div>
                  <Card className="divide-y divide-border">
                    {inGroup.map((definition) => (
                      <ParameterRow
                        key={definition.id}
                        definition={definition}
                        value={provenance[definition.id]}
                        text={text[definition.id]}
                        error={errors[definition.id]}
                        changed={changedIds.has(definition.id)}
                        auditOpen={audit === definition.id}
                        onToggleAudit={() => setAudit(audit === definition.id ? null : definition.id)}
                        onText={(input) => setText((previous) => ({ ...previous, [definition.id]: input }))}
                        onInvalid={(message) => setInvalid((previous) => ({ ...previous, [definition.id]: message }))}
                        onEdit={(next) => edit(definition.id, next)}
                        onReset={() => reset(definition.id, provenance[definition.id])}
                        onEvidence={() => r.showEvidence(provenance[definition.id].evidence, definition.label)}
                      />
                    ))}
                  </Card>
                </section>
              );
            })}
            {target !== "sklearn" && (
              <Hint>
                Smoke checks run this configuration with 2 epochs, batch size 8 and the CPU on synthetic data. Those overrides belong to the smoke check only and never
                change the values here.
              </Hint>
            )}
          </div>
        </div>
      </PageColumn>

      <div className="sticky bottom-0 z-10 border-t border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1240px] flex-wrap items-center gap-x-4 gap-y-2 px-6 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] text-foreground/90" title={changed.map((definition) => definition.label).join(", ")}>
              <span className="font-semibold">{changed.length} changed parameters</span>
              {changed.length ? ": " + changed.map((definition) => definition.label).join(", ") : ""}
            </p>
            {issueCount > 0 && (
              <p role="alert" className="mt-0.5 truncate text-[11.5px] text-hub-danger" title={errors.architecture}>
                {errors.architecture ?? `${plural(issueCount, "setting")} must be fixed before applying.`}
              </p>
            )}
          </div>
          <HubButton disabled={r.busy || !changed.length} onClick={discard}>
            <Undo2 aria-hidden className="h-3 w-3" />
            Discard changes
          </HubButton>
          <HubButton variant="gradient" size="lg" disabled={r.busy || issueCount > 0 || !changed.length} onClick={() => void r.applyConfiguration(draft)}>
            Apply configuration and regenerate
          </HubButton>
        </div>
      </div>
    </div>
  );
}

function ParameterRow({
  definition,
  value,
  text,
  error,
  changed,
  auditOpen,
  onToggleAudit,
  onText,
  onInvalid,
  onEdit,
  onReset,
  onEvidence,
}: {
  definition: ParameterDefinition;
  value: ResolvedValue;
  text: string | undefined;
  error: string | undefined;
  changed: boolean;
  auditOpen: boolean;
  onToggleAudit: () => void;
  onText: (input: string) => void;
  onInvalid: (message: string) => void;
  onEdit: (value: Scalar) => void;
  onReset: () => void;
  onEvidence: () => void;
}) {
  const fieldId = "research-parameter-" + definition.id;
  const numeric = definition.type === "integer" || definition.type === "number";
  const bounds = definition.range;
  const sliderValue = Number(value.effectiveValue);
  const origin = originMeta(value.origin);
  const resettable = !!value.defaultRule || value.reportedCandidates.length > 0;
  const options = definition.options ?? [];
  const current = String(value.effectiveValue ?? "");

  return (
    <div className={cn("px-4 py-3", changed && "bg-primary/[0.035]")}>
      <div className="grid items-start gap-x-5 gap-y-2 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,280px)_auto]">
        <div className="min-w-0">
          <label htmlFor={fieldId} className="text-[13px] font-medium text-foreground">
            {definition.label}
          </label>
          <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
            {value.defaultRule?.reason ?? (value.origin === "reported" ? "Reported in the source." : "Explicit user configuration.")}
          </p>
        </div>

        <div className="min-w-0">
          {definition.type === "boolean" ? (
            <div className="flex h-8 items-center gap-2.5">
              <Switch id={fieldId} checked={value.effectiveValue === true} onChange={onEdit} />
              <span className="font-mono text-[11.5px] text-muted-foreground">{value.effectiveValue === true ? "true" : "false"}</span>
            </div>
          ) : definition.type === "enum" ? (
            <SelectField id={fieldId} className="w-full font-mono" value={current} aria-invalid={!!error} onChange={(event) => onEdit(event.target.value)}>
              {/* A reported spelling outside the supported set is shown as it is, not swapped for the first option. */}
              {!options.includes(current) && <option value={current}>{current || "-"} (not supported)</option>}
              {options.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </SelectField>
          ) : (
            <TextInput
              id={fieldId}
              type={numeric ? "number" : "text"}
              step={definition.type === "integer" ? 1 : "any"}
              min={definition.min}
              max={definition.max}
              value={text ?? (definition.type === "list" ? JSON.stringify(value.effectiveValue) : String(value.effectiveValue ?? ""))}
              aria-invalid={!!error}
              placeholder={definition.type === "list" ? '["name", "name"]' : undefined}
              className="font-mono text-[12px]"
              onChange={(event) => {
                const input = event.target.value;
                onText(input);
                try {
                  const parsed = definition.type === "list" ? JSON.parse(input) : numeric ? (input.trim() ? Number(input) : null) : input;
                  if (definition.type === "list" && (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string"))) throw new Error("Use a JSON array of names.");
                  onEdit(parsed);
                } catch {
                  onInvalid("Use a JSON array of names.");
                }
              }}
            />
          )}
          {numeric && bounds && (
            <input
              aria-label={definition.label + " slider"}
              type="range"
              min={definition.log ? Math.log10(bounds[0]) : bounds[0]}
              max={definition.log ? Math.log10(bounds[1]) : bounds[1]}
              step={definition.log ? 0.01 : definition.type === "integer" ? 1 : (bounds[1] - bounds[0]) / 1000}
              value={definition.log ? Math.log10(Math.max(bounds[0], sliderValue)) : sliderValue}
              className="mt-2 block h-1 w-full cursor-pointer accent-primary"
              onChange={(event) => {
                const next = definition.log ? 10 ** Number(event.target.value) : Number(event.target.value);
                onEdit(next);
                onText(String(next));
              }}
            />
          )}
          {definition.type === "list" && Array.isArray(value.effectiveValue) && value.effectiveValue.length > 0 && !error && (
            <p className="mt-1.5 flex flex-wrap gap-1" aria-label={`${definition.label} in order`}>
              {value.effectiveValue.map((item, index) => (
                <MonoChip key={`${index}-${item}`}>
                  <span className="mr-1 text-muted-foreground">{index + 1}</span>
                  {item}
                </MonoChip>
              ))}
            </p>
          )}
          {error && (
            <p role="alert" className="mt-1 text-[11.5px] text-hub-danger">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5 @3xl:justify-end">
          {value.status === "blocking" && <Tag tone="danger">blocked</Tag>}
          {value.status === "conflict" && <Tag tone="warn">conflict</Tag>}
          {value.status === "needs-review" && (
            <Tag tone="warn" title="Read from a picture of a page, by OCR or by a model. Check it against the page in Review.">
              read from a scan
            </Tag>
          )}
          <Tag tone={origin.tone} filled={value.origin !== "dlway-default"} title={`Origin: ${value.origin}`}>
            {origin.label}
          </Tag>
          {changed && (
            <Tag tone="accent" title="Changed in this draft; not applied yet">
              edited
            </Tag>
          )}
          <button
            type="button"
            aria-expanded={auditOpen}
            aria-label={`Audit and reset ${definition.label}`}
            title="Audit and reset"
            onClick={onToggleAudit}
            className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", auditOpen && "rotate-180")} />
          </button>
        </div>
      </div>

      {auditOpen && (
        <div className="mt-3 rounded-[10px] border border-border bg-background px-3.5 py-3">
          <Facts
            items={[
              { label: "Setting", value: definition.id, mono: true },
              { label: "Read by", value: definition.consumer, mono: true },
              {
                label: "Written to",
                value: (
                  <span className="flex flex-wrap gap-1">
                    {definition.files.map((file) => (
                      <MonoChip key={file}>{file}</MonoChip>
                    ))}
                  </span>
                ),
              },
              {
                label: "Reported",
                value: value.reportedCandidates.length ? (
                  <span className="flex flex-wrap gap-1">
                    {value.reportedCandidates.map((candidate) => (
                      <MonoChip key={candidate.id}>
                        {formatScalar(candidate.value)}
                        {candidate.unit ? ` ${candidate.unit}` : ""}
                      </MonoChip>
                    ))}
                  </span>
                ) : (
                  <span className="text-muted-foreground">Not stated in the sources</span>
                ),
              },
              ...(value.derivation ? [{ label: "Derivation", value: value.derivation.formula }] : []),
              ...(value.defaultRule ? [{ label: "Default rule", value: `${value.defaultRule.id} v${value.defaultRule.version} → ${formatScalar(value.defaultRule.value)}`, mono: true }] : []),
            ]}
          />
          <div className="mt-3 border-t border-border pt-2.5">
            <p className="text-[11.5px] font-medium text-foreground/90">{plural(value.overrides.length, "recorded override")}</p>
            {value.overrides.length > 0 && (
              <ul className="mt-1 space-y-0.5">
                {value.overrides.map((override, index) => (
                  <li key={index} className="text-[11.5px] leading-snug text-muted-foreground">
                    <span className="font-mono text-foreground/80">{formatScalar(override.previousValue)}</span> ({override.previousOrigin}) replaced · {override.reason} ·{" "}
                    {formatDateTime(override.at)}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {value.evidence.length > 0 && (
              <HubButton size="sm" variant="outline" onClick={onEvidence}>
                <Quote aria-hidden className="h-3 w-3" />
                View source evidence
              </HubButton>
            )}
            {resettable && (
              <HubButton size="sm" variant="outline" onClick={onReset}>
                <RotateCcw aria-hidden className="h-3 w-3" />
                Reset to pinned baseline
              </HubButton>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
