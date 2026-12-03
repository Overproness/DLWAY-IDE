"use client";

// Stage 2 — Review. What analysis extracted, laid out for checking against the papers: decisions
// where sources disagree come first because they block generation, then the values that were read
// from scanned pages (they wait to be checked against the page, but do not block anything), then each
// experiment with its architecture as a layer table, then what had to be assumed. Every extracted item
// opens its source span in the evidence reader.

import { useMemo, useState } from "react";
import { ArrowRight, Check, CheckCheck, Download, Quote } from "lucide-react";
import { resolveConfig } from "@/lib/research/config/resolve";
import { SUPPORTED_OPERATIONS, inferShapes } from "@/lib/research/generation/shapeInference";
import { completeArchitecture } from "@/lib/research/schemas";
import type { CandidateFact, EvidenceRef, Experiment, GenerationTarget, PaperDocument, ResolvedValue } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { Callout, HubButton, SectionLabel, Tag } from "../datahub/ui/hub";
import { plural } from "../datahub/ui/format";
import { Card, Facts, MonoChip, NotStated, PageColumn, SectionHeader } from "./kit";
import { PageCrop } from "./PageCrop";
import { PaperFactsPanel } from "./PaperFactsPanel";
import { formatCandidateValue, formatScalar, shortHash, taskLabel, targetSupports } from "./labels";
import type { Conflict, ResearchController } from "./useResearch";

export function ReviewStage({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  const open = spec.conflicts.filter((conflict) => !conflict.resolvedAt);
  const conflicts = [...open, ...spec.conflicts.filter((conflict) => conflict.resolvedAt)];
  // What was left out of a model's answers is listed apart from the settings that took a default.
  const leftOut = spec.assumptions.filter((text) => text.startsWith("Left out "));
  const assumed = spec.assumptions.filter((text) => !text.startsWith("Left out "));
  // An incomplete network is said on its experiment; this counts the reported settings that cannot be carried out.
  const blocked = assumed.filter((text) => text.includes("Generation is blocked") && !text.includes("/architecture: ")).length;

  return (
    <PageColumn className="space-y-7">
      <div>
        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
          <div className="min-w-0 flex-1">
            <SectionLabel>Specification r{spec.revision}</SectionLabel>
            <h2 className="mt-1 font-display text-[22px] font-semibold leading-tight tracking-tight text-foreground">{spec.title}</h2>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-muted-foreground">
              <span>
                {plural(spec.experiments.length, "experiment")} · {plural(spec.figures.length, "figure intent")} ·
              </span>
              <span className={open.length ? "font-semibold text-hub-warn" : undefined}>{plural(open.length, "unresolved conflict")}</span>
              <span>
                · {plural(assumed.length, "assumed value")} · {plural(spec.sources.length, "source")}
              </span>
              {r.readings.length > 0 && <span className="font-semibold text-hub-warn">· {plural(r.readings.length, "value")} to check against the page</span>}
            </p>
          </div>
          <HubButton onClick={r.exportSpec}>
            <Download aria-hidden className="h-3 w-3" />
            Export specification
          </HubButton>
          <HubButton variant="gradient" onClick={() => r.setStage("Configuration")}>
            Continue to configuration
            <ArrowRight aria-hidden className="h-3 w-3" />
          </HubButton>
        </div>
      </div>

      {conflicts.length > 0 && (
        <section aria-label="Decisions">
          <SectionHeader
            title="Decisions"
            count={open.length ? `${open.length} open` : "all settled"}
            description={
              open.length
                ? "The sources report different values for the same thing. Nothing is chosen for you: pick the value to use, or override it in Configuration. Generation waits until every decision is settled."
                : "Each disagreement between sources has an explicit choice on record."
            }
          />
          <div className="mt-3 space-y-3">
            {conflicts.map((conflict) => (
              <ConflictCard key={conflict.id} r={r} conflict={conflict} />
            ))}
          </div>
        </section>
      )}

      {r.readings.length > 0 && <ReadingsToCheck r={r} />}

      <section aria-label="Experiments">
        <SectionHeader
          title="Experiments"
          count={spec.experiments.length}
          description="What will be built. Each operation carries the quote it was read from; dimensions are never filled in from general knowledge."
        />
        <div className="mt-3 space-y-3">
          {spec.experiments.map((experiment) => (
            <ExperimentCard key={experiment.id} r={r} experiment={experiment} selected={experiment.id === r.chosenExperiment?.id} single={spec.experiments.length === 1} />
          ))}
        </div>
      </section>

      <PaperFactsPanel r={r} />

      {leftOut.length > 0 && <LeftOut notes={leftOut} />}

      {assumed.length > 0 && <Assumptions assumptions={assumed} experiments={spec.experiments} blocked={blocked} onOpenConfiguration={() => r.setStage("Configuration")} />}

      <section aria-label="Sources used">
        <SectionHeader title="Sources used" count={spec.sources.length} description="The documents this specification revision was reconciled from, pinned by content hash." />
        <ul className="mt-3 divide-y divide-border rounded-[12px] border border-border bg-card/70">
          {spec.sources.map((source) => (
            <li key={source.documentId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
              <Tag tone={source.role === "primary" ? "accent" : "neutral"}>{source.role}</Tag>
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground" title={source.title}>
                {source.title}
              </span>
              {source.arxivId && <Tag tone="accent">arXiv {source.arxivId}</Tag>}
              <span className="font-mono text-[10.5px] text-muted-foreground" title={source.hash}>
                sha256 {shortHash(source.hash, 12)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </PageColumn>
  );
}

// ─── Values read from page images ────────────────────────────────────────

/** Values taken from scanned pages by OCR. Each is used as read until it is confirmed; none of them blocks generation. */
function ReadingsToCheck({ r }: { r: ResearchController }) {
  const spec = r.spec!;
  const items = r.readings.flatMap(({ experimentId, path }) => {
    const experiment = spec.experiments.find((item) => item.id === experimentId);
    const value = experiment?.parameters[path];
    return experiment && value ? [{ experiment, path, value, label: describePath(experiment, path, r.target) }] : [];
  });

  return (
    <section aria-label="Values read from scanned pages">
      <SectionHeader
        title="Check against the page"
        count={`${items.length} to check`}
        description="These values were read from pictures of pages, by OCR or by a model, which mix up characters such as 1 and l, 5 and S, or the e of an exponent. They are used as read. Look at the line each came from, check the value, then confirm it. Generation does not wait for this."
      />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <HubButton variant="solid" disabled={r.busy} onClick={() => void r.confirmReadings()}>
          <CheckCheck aria-hidden className="h-3 w-3" />
          Confirm all as read
        </HubButton>
        <span className="text-[11.5px] text-muted-foreground">Confirm all only once you have looked at the pages that matter to you.</span>
      </div>
      <ul className="mt-3 space-y-2">
        {items.map(({ experiment, path, value, label }) => (
          <ReadingRow key={`${experiment.id}:${path}`} r={r} experiment={experiment} path={path} value={value} label={label} showExperiment={spec.experiments.length > 1} />
        ))}
      </ul>
    </section>
  );
}

/** One value read from a page image: what was read, the line it came from cut out of the page, and the way to confirm it. */
function ReadingRow({ r, experiment, path, value, label, showExperiment }: { r: ResearchController; experiment: Experiment; path: string; value: ResolvedValue; label: string; showExperiment: boolean }) {
  const first = value.evidence[0];
  const source = first ? r.documents.find((item) => item.id === first.documentId) : undefined;
  const [doubtful, setDoubtful] = useState(false);
  return (
    <li className="rounded-[12px] border border-hub-warn/40 bg-hub-warn/[0.04] px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h4 className="text-[13.5px] font-semibold text-foreground">{label}</h4>
            <code className="font-mono text-[15px] font-semibold text-foreground">{formatScalar(value.effectiveValue)}</code>
            {showExperiment && <span className="text-[11.5px] text-muted-foreground">in {experiment.title || experiment.id}</span>}
            {doubtful && (
              <Tag tone="warn" filled title="The engine was unsure of this text, or two readings of the page disagree about it">
                doubtful
              </Tag>
            )}
          </div>
          {first && (
            <p className="mt-1 text-[12px] leading-relaxed text-foreground/75">
              <span className="italic">“{first.quote}”</span>
              <span className="ml-1.5 font-mono text-[10.5px] text-muted-foreground">
                {source?.filename ?? "source"} · p. {first.page} · {first.method === "vision" ? "AI read" : "OCR"}
              </span>
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <HubButton size="sm" variant="outline" disabled={!value.evidence.length} onClick={() => r.showEvidence(value.evidence, `${label}: ${formatScalar(value.effectiveValue)}`)}>
            <Quote aria-hidden className="h-3 w-3" />
            Show page
          </HubButton>
          <HubButton size="sm" variant="solid" disabled={r.busy} onClick={() => void r.confirmReadings([{ experimentId: experiment.id, path }])}>
            <Check aria-hidden className="h-3 w-3" strokeWidth={3} />
            Confirm
          </HubButton>
        </div>
      </div>
      {first && (
        <div className="mt-2.5">
          <PageCrop document={source} evidence={first} onDoubt={setDoubtful} />
        </div>
      )}
    </li>
  );
}

// ─── Decisions ──────────────────────────────────────────────────────────────

/** "learningRate" → "Learning rate"; structural claims name the part of the architecture. */
function describePath(experiment: Experiment | undefined, path: string, target: GenerationTarget): string {
  if (path.startsWith("structure.operation.")) return `Operation “${path.slice("structure.operation.".length)}”`;
  if (path.startsWith("structure.")) return `Architecture ${path.slice("structure.".length)}`;
  if (!experiment) return path;
  try {
    const compatible = targetSupports(target, experiment.task) ? target : experiment.task === "classical_classification" ? "sklearn" : "pytorch";
    return resolveConfig(experiment, compatible).definitions.find((definition) => definition.id === path)?.label ?? path;
  } catch {
    return path;
  }
}

function ConflictCard({ r, conflict }: { r: ResearchController; conflict: Conflict }) {
  const experiment = r.spec!.experiments.find((item) => item.id === conflict.experimentId);
  const label = describePath(experiment, conflict.path, r.target);
  const resolved = !!conflict.resolvedAt;
  const overridden = resolved && !conflict.selectedCandidateId;
  return (
    <article className={cn("rounded-[12px] border px-4 py-3.5", resolved ? "border-border bg-card/70" : "border-hub-warn/45 bg-hub-warn/[0.04]")}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <h4 className="text-[13.5px] font-semibold text-foreground">{label}</h4>
        <strong className="font-mono text-[11px] font-normal text-muted-foreground">{conflict.path}</strong>
        <Tag tone={resolved ? "success" : conflict.severity === "blocking" ? "warn" : "neutral"} filled>
          {resolved ? "resolved" : conflict.severity}
        </Tag>
        {experiment && r.spec!.experiments.length > 1 && <span className="text-[11.5px] text-muted-foreground">in {experiment.title || experiment.id}</span>}
      </div>
      <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{conflict.reason}</p>
      {overridden && (
        <p className="mt-2 text-[12.5px] text-foreground/90">
          Settled by an explicit value: <MonoChip>{formatScalar(conflict.userValue)}</MonoChip>
        </p>
      )}
      <div className="mt-3 grid gap-2 @2xl:grid-cols-2">
        {conflict.candidates.map((candidate) => (
          <Candidate
            key={candidate.id}
            candidate={candidate}
            documents={r.documents}
            selected={conflict.selectedCandidateId === candidate.id}
            busy={r.busy}
            onEvidence={() => r.showEvidence(candidate.evidence, `${label}: ${formatCandidateValue(candidate.path, candidate.value)}`)}
            onUse={() => void r.resolveConflict(conflict, candidate)}
          />
        ))}
      </div>
    </article>
  );
}

function Candidate({
  candidate,
  documents,
  selected,
  busy,
  onEvidence,
  onUse,
}: {
  candidate: CandidateFact;
  documents: PaperDocument[];
  selected: boolean;
  busy: boolean;
  onEvidence: () => void;
  onUse: () => void;
}) {
  const first = candidate.evidence[0];
  const source = first ? documents.find((item) => item.id === first.documentId) : undefined;
  return (
    <div className={cn("flex flex-col rounded-[10px] border bg-background px-3.5 py-3", selected ? "border-primary/55 shadow-[0_0_0_1px_hsl(var(--primary)/0.25)]" : "border-border")}>
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all font-mono text-[15px] font-semibold leading-snug text-foreground">
          {formatCandidateValue(candidate.path, candidate.value)}
          {candidate.unit && <span className="ml-1 text-[11px] font-normal text-muted-foreground">{candidate.unit}</span>}
        </code>
        {selected && (
          <Tag tone="accent" filled>
            <Check aria-hidden className="h-2.5 w-2.5" strokeWidth={3} />
            in use
          </Tag>
        )}
      </div>
      {first && (
        <>
          <p className="mt-1.5 truncate font-mono text-[10.5px] text-muted-foreground" title={source?.filename}>
            {source?.filename ?? "unavailable source"} · p. {first.page}
          </p>
          <p className="mt-1 line-clamp-2 text-[12px] italic leading-relaxed text-foreground/75">“{first.quote}”</p>
        </>
      )}
      <div className="mt-3 flex items-center gap-2">
        <HubButton size="sm" variant="outline" onClick={onEvidence} disabled={!candidate.evidence.length}>
          <Quote aria-hidden className="h-3 w-3" />
          Evidence
        </HubButton>
        <HubButton size="sm" variant={selected ? "outline" : "solid"} disabled={busy || selected} onClick={onUse}>
          Use value
        </HubButton>
      </div>
    </div>
  );
}

// ─── Experiments ────────────────────────────────────────────────────────────

function ExperimentCard({ r, experiment, selected, single }: { r: ResearchController; experiment: Experiment; selected: boolean; single: boolean }) {
  const { architecture, dataset } = experiment;
  // Shapes come from the same inference the compiler runs, against the target this experiment can use.
  const shapes = useMemo(() => {
    const target: GenerationTarget = experiment.task === "classical_classification" ? "sklearn" : r.target === "sklearn" ? "pytorch" : r.target;
    if (!completeArchitecture(architecture)) return { byId: new Map<string, number[]>(), output: null, error: "The paper's network was not read completely, so no project can be generated for it. What was read is below." };
    try {
      const compiled = inferShapes(architecture, target);
      return { byId: new Map(compiled.operations.map((node) => [node.operation.id, node.shape])), output: compiled.outputShape, error: null };
    } catch (error) {
      return { byId: new Map<string, number[]>(), output: null, error: error instanceof Error ? error.message : "The architecture could not be checked." };
    }
  }, [architecture, experiment.task, r.target]);
  const supported = (kind: string) => SUPPORTED_OPERATIONS.includes(kind) || kind === "logistic_regression";

  return (
    <Card className={cn("overflow-hidden", selected && !single && "border-primary/45")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-4">
        <h4 className="min-w-0 flex-1 font-display text-[15.5px] font-semibold text-foreground">{experiment.title || experiment.id}</h4>
        <Tag tone={experiment.task === "unsupported" ? "danger" : "neutral"}>{taskLabel(experiment.task)}</Tag>
        {!single &&
          (selected ? (
            <Tag tone="accent" filled>
              <Check aria-hidden className="h-2.5 w-2.5" strokeWidth={3} />
              selected to build
            </Tag>
          ) : (
            <HubButton size="sm" disabled={r.busy} onClick={() => r.selectExperiment(experiment.id)}>
              Build this experiment
            </HubButton>
          ))}
      </div>

      <div className="grid gap-x-8 gap-y-3 px-4 py-3.5 @3xl:grid-cols-2">
        <Facts
          items={[
            { label: "Dataset", value: dataset.name ? `${dataset.name}${dataset.version ? ` · ${dataset.version}` : ""}` : <NotStated /> },
            { label: "Protocol", value: dataset.protocol || <NotStated /> },
            { label: "Preprocessing", value: dataset.preprocessing || <NotStated /> },
          ]}
        />
        <Facts
          items={[
            { label: "Input", value: architecture.inputShape.length ? `[${architecture.inputShape.join(", ")}] · ${architecture.layout}` : <NotStated />, mono: true },
            { label: "Output", value: `${architecture.output}${shapes.output ? ` · [${shapes.output.join(", ")}]` : ""}`, mono: true },
            { label: "Experiment id", value: experiment.id, mono: true },
          ]}
        />
      </div>

      {experiment.task === "unsupported" && (
        <Callout tone="danger" className="mx-4 mb-3">
          This task has no verified template. It stays in the specification, but no runnable project can be generated for it.
        </Callout>
      )}
      {shapes.error && (
        <Callout tone="warn" className="mx-4 mb-3">
          {shapes.error}
        </Callout>
      )}

      <div className="overflow-x-auto border-t border-border">
        <table className="w-full min-w-[640px] border-collapse text-left text-[12.5px]">
          <caption className="sr-only">Architecture of {experiment.title || experiment.id}, in execution order</caption>
          <thead>
            <tr className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">
              <th scope="col" className="w-10 px-4 py-2 font-normal">
                #
              </th>
              <th scope="col" className="px-2 py-2 font-normal">
                Operation
              </th>
              <th scope="col" className="px-2 py-2 font-normal">
                Reads from
              </th>
              <th scope="col" className="px-2 py-2 font-normal">
                Parameters
              </th>
              <th scope="col" className="px-2 py-2 font-normal">
                Output shape
              </th>
              <th scope="col" className="px-4 py-2 text-right font-normal">
                Source
              </th>
            </tr>
          </thead>
          <tbody>
            {architecture.operations.map((operation, index) => {
              const shape = shapes.byId.get(operation.id);
              const params = Object.entries(operation.params);
              return (
                <tr key={operation.id} className="border-t border-border/70 align-top">
                  <td className="px-4 py-2 font-mono text-[11px] text-muted-foreground">{index + 1}</td>
                  <td className="px-2 py-2">
                    <span className="font-mono text-[12px] font-semibold text-foreground">{operation.id}</span>
                    <Tag tone={supported(operation.kind) ? "accent" : "danger"} className="ml-2 align-middle" title={supported(operation.kind) ? undefined : "No verified mapping for this operation"}>
                      {operation.kind}
                    </Tag>
                    {operation.id === architecture.outputId && (
                      <Tag tone="neutral" className="ml-1.5 align-middle">
                        output
                      </Tag>
                    )}
                  </td>
                  <td className="px-2 py-2 font-mono text-[11.5px] text-foreground/80">{operation.inputs.join(" + ")}</td>
                  <td className="px-2 py-2">
                    {params.length ? (
                      <span className="flex flex-wrap gap-1">
                        {params.map(([key, value]) => (
                          <MonoChip key={key}>
                            {key}={formatScalar(value)}
                          </MonoChip>
                        ))}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/70">-</span>
                    )}
                  </td>
                  <td className="px-2 py-2 font-mono text-[11.5px] text-foreground/80">{shape ? `[${shape.join(", ")}]` : "-"}</td>
                  <td className="px-4 py-2 text-right">
                    <EvidenceLink evidence={operation.evidence} onOpen={() => r.showEvidence(operation.evidence, `${operation.id} · ${operation.kind}`)} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {experiment.metrics.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border px-4 py-2.5">
          <SectionLabel className="mr-1">Metrics</SectionLabel>
          {experiment.metrics.map((metric) => (
            <MonoChip key={`${metric.name}-${metric.split}`} title={metric.definition}>
              {metric.name} · {metric.split} · {metric.unit}
            </MonoChip>
          ))}
        </div>
      )}
    </Card>
  );
}

function EvidenceLink({ evidence, onOpen }: { evidence: EvidenceRef[]; onOpen: () => void }) {
  if (!evidence.length) return <span className="text-[11.5px] text-muted-foreground/70" title="This item was imported without source evidence">no evidence</span>;
  return (
    <button type="button" onClick={onOpen} className="inline-flex items-center gap-1 whitespace-nowrap text-[11.5px] font-medium text-primary hover:underline">
      <Quote aria-hidden className="h-3 w-3" />
      p. {[...new Set(evidence.map((ref) => ref.page))].join(", ")}
    </button>
  );
}

// ─── Assumptions ────────────────────────────────────────────────────────────

const PREVIEW = 8;

/** What a model said that the paper's own lines did not hold, so that nothing was stored for it. */
function LeftOut({ notes }: { notes: string[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? notes : notes.slice(0, PREVIEW);
  return (
    <section aria-label="Left out of the reading">
      <SectionHeader
        title="Left out of the reading"
        count={notes.length}
        description="The model said these, and the lines it pointed at do not hold them, so nothing was stored for them. If the paper does state one, set it in Configuration or add the number yourself."
      />
      <ul className="mt-3 divide-y divide-border rounded-[12px] border border-border bg-card/70">
        {shown.map((note, index) => (
          <li key={index} className="px-4 py-2 text-[12px] leading-relaxed text-muted-foreground">
            {note.replace(/^Left out /, "")}
          </li>
        ))}
      </ul>
      {notes.length > PREVIEW && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-[12px] font-medium text-primary hover:underline">
          {all ? "Show fewer" : `Show all ${notes.length}`}
        </button>
      )}
    </section>
  );
}

function Assumptions({
  assumptions,
  experiments,
  blocked,
  onOpenConfiguration,
}: {
  assumptions: string[];
  experiments: Experiment[];
  blocked: number;
  onOpenConfiguration: () => void;
}) {
  const [all, setAll] = useState(false);
  // Analysis writes "<experiment>/<parameter>: <reason>"; an imported specification may carry plain
  // sentences instead, which are shown as written. Blocked fields come first.
  const rows = assumptions
    .map((text) => {
      const match = /^([^\s/]+)\/([^\s:]+): ([\s\S]*)$/.exec(text);
      const blocking = text.includes("Generation is blocked");
      if (match && experiments.some((experiment) => experiment.id === match[1])) return { experimentId: match[1], path: match[2], reason: match[3], blocking };
      return { experimentId: "", path: "", reason: text, blocking };
    })
    .sort((a, b) => Number(b.blocking) - Number(a.blocking));
  const shown = all ? rows : rows.slice(0, PREVIEW);
  return (
    <section aria-label="Assumed values">
      <SectionHeader
        title="Assumed values"
        count={assumptions.length}
        description="Settings the sources do not state. Each takes a named DLWAY default and stays editable in Configuration, none of them is a claim about the paper."
        right={
          <HubButton size="sm" onClick={onOpenConfiguration}>
            Edit in Configuration
          </HubButton>
        }
      />
      {blocked > 0 && (
        <Callout tone="danger" className="mt-3">
          {plural(blocked, "reported field")} {blocked === 1 ? "has" : "have"} no verified executable mapping. Generation is blocked until {blocked === 1 ? "it is" : "they are"} resolved.
        </Callout>
      )}
      <ul className="mt-3 divide-y divide-border rounded-[12px] border border-border bg-card/70">
        {shown.map((row, index) =>
          row.path ? (
            <li key={index} className="grid gap-x-4 gap-y-0.5 px-4 py-2 @2xl:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-mono text-[11.5px] text-foreground/90" title={row.path}>
                  {row.path}
                </span>
                {row.blocking && <Tag tone="danger">blocked</Tag>}
                {experiments.length > 1 && <span className="truncate text-[11px] text-muted-foreground">{row.experimentId}</span>}
              </span>
              <span className="text-[12px] leading-relaxed text-muted-foreground">{row.reason}</span>
            </li>
          ) : (
            <li key={index} className="px-4 py-2 text-[12.5px] leading-relaxed text-foreground/85">
              {row.reason}
            </li>
          ),
        )}
      </ul>
      {rows.length > PREVIEW && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-[12px] font-medium text-primary hover:underline">
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </section>
  );
}
