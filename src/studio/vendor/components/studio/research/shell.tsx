"use client";

// The frame around every Research stage: the header (session switcher, imports, new session), the
// stage rail with what each stage currently holds, the notices that need attention wherever you
// are, the activity bar for work in progress, and the two screens shown before there is a session.
//
// The rail states what is true, not what was clicked: a generated project that has not run is
// never given the success mark — generation, execution and reproduction are separate claims.

import { useId, useMemo, useState } from "react";
import { BookOpen, Check, ChevronDown, FileJson, FileText, GraduationCap, Loader2, PackageOpen, Plus, Square, Trash2, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { resolveConfig, validateConfig } from "@/lib/research/config/resolve";
import type { GenerationTarget } from "@/lib/research/types";
import { cn } from "@/lib/utils";
import { Callout, HubButton, Tag } from "../datahub/ui/hub";
import { formatRelativeTime, plural } from "../datahub/ui/format";
import { Card, SelectField } from "./kit";
import { STAGES, TARGET_LABEL, sessionStateMeta, targetSupports, type Stage } from "./labels";
import { projectProgress } from "./progress";
import type { ResearchController } from "./useResearch";

// ─── Header ─────────────────────────────────────────────────────────────────

export function ResearchMark({ size = 24 }: { size?: number }) {
  return (
    <span aria-hidden style={{ width: size, height: size, borderRadius: size * 0.3 }} className="hub-gradient grid shrink-0 place-items-center text-primary-foreground">
      <BookOpen style={{ width: size * 0.56, height: size * 0.56 }} />
    </span>
  );
}

export function Header({ r, onImportSpec, onImportArchive }: { r: ResearchController; onImportSpec: () => void; onImportArchive: () => void }) {
  const state = r.session ? sessionStateMeta(r.session.state) : null;
  return (
    <header className="flex h-[50px] shrink-0 items-center gap-3 border-b border-border/70 px-4">
      <ResearchMark />
      <h1 className="font-display text-[14px] font-semibold tracking-tight text-foreground">Research</h1>
      {r.session && (
        <>
          <span aria-hidden className="text-muted-foreground/50">
            /
          </span>
          <SessionMenu r={r} />
        </>
      )}
      <span className="flex-1" />
      {r.session && state && (
        <span className="flex items-center gap-2">
          <Tag tone={state.tone} filled>
            {state.label}
          </Tag>
          <span className="font-mono text-[10.5px] text-muted-foreground" title="Session revision, every saved change advances it">
            r{r.session.revision}
          </span>
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <HubButton disabled={r.busy}>
            Import
            <ChevronDown aria-hidden className="h-3 w-3 opacity-70" />
          </HubButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64 text-xs">
          <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">Start without an AI connection</DropdownMenuLabel>
          <DropdownMenuItem onSelect={onImportSpec} className="gap-2 text-xs">
            <FileJson aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
            Import specification JSON
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onImportArchive} className="gap-2 text-xs">
            <PackageOpen aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
            Import Research ZIP
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void r.loadTutorial()} className="gap-2 text-xs">
            <GraduationCap aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
            Load original tutorial
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {r.sessions.length > 0 && (
        <HubButton disabled={r.busy} onClick={() => void r.newSession()}>
          <Plus aria-hidden className="h-3 w-3" />
          New research
        </HubButton>
      )}
    </header>
  );
}

function SessionMenu({ r }: { r: ResearchController }) {
  const session = r.session!;
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={r.busy}
          aria-label={`Research session: ${session.title}`}
          className="flex min-w-0 max-w-[420px] items-center gap-1.5 rounded-lg px-1.5 py-1 text-[13px] font-semibold text-foreground transition-colors hover:bg-foreground/[0.05] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="truncate">{session.title}</span>
          <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[60vh] w-[340px] overflow-y-auto">
        <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">{plural(r.sessions.length, "research session")} in this project</DropdownMenuLabel>
        {r.sessions.map((item) => {
          const meta = sessionStateMeta(item.state);
          return (
            <DropdownMenuItem key={item.id} onSelect={() => r.selectSession(item.id)} className="items-start gap-2 py-2">
              <Check aria-hidden className={cn("mt-0.5 h-3.5 w-3.5 shrink-0 text-primary", item.id !== session.id && "invisible")} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-medium">{item.title}</span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  {meta.label} · {plural(item.assignments.length, "source")} · {formatRelativeTime(item.updatedAt)}
                </span>
              </span>
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setConfirmingDelete(true)} className="gap-2 text-xs text-hub-danger focus:text-hub-danger">
          <Trash2 aria-hidden className="h-3.5 w-3.5" />
          Delete “{session.title}”…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{session.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the research from this project: its papers (unless another research uses them), the specification, analysis runs, results and figures. It can&apos;t be undone.
            Files already generated into your project, code, models and anything saved to your folder, are not touched.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className={buttonVariants({ variant: "destructive" })} onClick={() => void r.deleteSession(session.id)}>
            Delete research
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}

// ─── Stage rail ─────────────────────────────────────────────────────────────

type StepState = "todo" | "partial" | "done" | "attention" | "busy";
interface StepInfo {
  state: StepState;
  text: string;
}

function useStageInfo(r: ResearchController): Record<Stage, StepInfo> {
  const { session, spec, generation, runs, publications, staged, pendingPublications, activeJob, chosenExperiment, target, live } = r;
  const progress = spec ? projectProgress(spec, generation, runs, publications, r.verifications, r.paper) : null;

  const configuration = useMemo<StepInfo>(() => {
    if (!chosenExperiment) return { state: "todo", text: "After analysis" };
    try {
      const { config, provenance } = resolveConfig(chosenExperiment, target);
      const issues = new Set([
        ...Object.keys(validateConfig(chosenExperiment, target, config)),
        ...Object.entries(chosenExperiment.parameters)
          .filter(([, value]) => value.status === "blocking" || value.status === "conflict")
          .map(([path]) => path),
      ]).size;
      if (issues) return { state: "attention", text: `${plural(issues, "setting")} to resolve` };
      const overrides = Object.keys(config).filter((path) => provenance[path].origin === "user-override").length;
      return { state: "done", text: overrides ? plural(overrides, "override") : "Reported and default values" };
    } catch {
      return { state: "attention", text: "Target not compatible" };
    }
  }, [chosenExperiment, target]);

  const assignments = session?.assignments ?? [];
  const included = assignments.filter((a) => a.included);
  const primaries = included.filter((a) => a.role === "primary").length;
  const sources: StepInfo =
    activeJob?.kind === "extract"
      ? { state: "busy", text: "Analyzing" }
      : activeJob?.kind === "ocr"
        ? { state: "busy", text: "Reading scans" }
        : !assignments.length
        ? { state: "todo", text: "Add papers" }
        : primaries !== 1
          ? { state: "attention", text: primaries ? "Choose one primary" : "Choose the primary" }
          : { state: spec ? "done" : "todo", text: spec ? plural(included.length, "source") : "Ready to analyze" };

  const open = spec?.conflicts.filter((conflict) => !conflict.resolvedAt).length ?? 0;
  const review: StepInfo = !spec
    ? { state: "todo", text: "After analysis" }
    : open
      ? { state: "attention", text: `${plural(open, "decision")} needed` }
      : r.readings.length
        ? { state: "partial", text: `${plural(r.readings.length, "value")} to check` }
        : { state: "done", text: plural(spec.experiments.length, "experiment") };

  const generate: StepInfo = !spec
    ? { state: "todo", text: "After analysis" }
    : live
      ? { state: "busy", text: live.mode === "smoke" ? "Smoke check running" : "Full run in progress" }
      : staged
        ? { state: "attention", text: `${plural(staged.conflicts.length, "file")} to review` }
        : pendingPublications.length
          ? { state: "attention", text: "Recovery needed" }
          : !generation
            ? { state: "todo", text: "Not generated" }
            : generation.specHash !== spec.hash
              ? { state: "attention", text: "Out of date" }
              : generation.validation === "failed"
                ? { state: "attention", text: "Validation failed" }
                : progress?.fullRuns
                  ? { state: "done", text: "Full run completed" }
                  : progress?.smoke
                    ? { state: "done", text: "Smoke passed" }
                    : { state: "partial", text: "Generated · not run" };

  const completed = runs.filter((run) => run.status === "completed");
  const full = completed.filter((run) => run.mode === "full").length;
  const results: StepInfo = !spec
    ? { state: "todo", text: "After analysis" }
    : runs.some((run) => run.status === "execution_unknown")
      ? { state: "attention", text: "A run needs reconciling" }
      : !live && runs.some((run) => run.status === "running")
        ? { state: "partial", text: "A run is paused" }
        : full
          ? { state: "done", text: plural(full, "full run") }
          : completed.length
            ? { state: "partial", text: "Smoke results only" }
            : { state: "todo", text: runs.length ? "No completed run" : "No runs yet" };

  return { Sources: sources, Review: review, Configuration: configuration, "Generate & run": generate, Results: results };
}

function StepMarker({ index, state, active }: { index: number; state: StepState; active: boolean }) {
  const base = "grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border font-mono text-[10.5px] font-semibold";
  if (state === "busy") {
    return (
      <span aria-hidden className={cn(base, "border-primary/50 text-primary")}>
        <Loader2 className="h-3 w-3 animate-spin" />
      </span>
    );
  }
  if (state === "done") {
    return (
      <span aria-hidden className={cn(base, "border-hub-success/50 bg-hub-success/[0.12] text-hub-success")}>
        <Check className="h-3 w-3" strokeWidth={3} />
      </span>
    );
  }
  if (state === "attention") {
    return (
      <span aria-hidden className={cn(base, "border-hub-warn/60 bg-hub-warn/[0.12] text-hub-warn")}>
        !
      </span>
    );
  }
  return (
    <span aria-hidden className={cn(base, active || state === "partial" ? "border-primary/50 bg-primary/[0.1] text-primary" : "border-border text-muted-foreground")}>
      {index}
    </span>
  );
}

export function StageRail({ r }: { r: ResearchController }) {
  const info = useStageInfo(r);
  const idBase = useId();
  const experiments = r.spec?.experiments ?? [];
  return (
    <nav aria-label="Research stages" className="flex shrink-0 flex-wrap items-stretch gap-x-6 border-b border-border/70 px-4">
      <ol className="flex min-w-0 items-stretch overflow-x-auto">
        {STAGES.map((name, index) => {
          const active = r.stage === name;
          const disabled = name !== "Sources" && !r.spec;
          const id = `${idBase}-${index}`;
          return (
            <li key={name} className={cn("relative flex min-w-0 items-center gap-2.5 py-2.5 pr-5", index === 0 && "pl-0.5", disabled && "opacity-45")}>
              {index > 0 && <span aria-hidden className="h-px w-4 shrink-0 bg-border" />}
              <StepMarker index={index + 1} state={info[name].state} active={active} />
              <span className="flex min-w-0 flex-col gap-[1px]">
                {/* The button's stretched ::after makes the whole step the target while its text stays the stage name. */}
                <button
                  type="button"
                  aria-current={active ? "step" : undefined}
                  aria-describedby={id}
                  disabled={disabled}
                  onClick={() => r.setStage(name)}
                  className={cn(
                    "whitespace-nowrap text-left text-[12.5px] leading-tight outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-primary/40 disabled:cursor-not-allowed",
                    active ? "font-semibold text-foreground" : "font-medium text-foreground/70 hover:text-foreground",
                  )}
                >
                  {name}
                </button>
                <span id={id} className="whitespace-nowrap text-[11px] leading-tight text-muted-foreground">
                  {info[name].text}
                </span>
              </span>
              {active && <span aria-hidden className={cn("hub-gradient pointer-events-none absolute bottom-0 right-5 h-[2px] rounded-full", index === 0 ? "left-0.5" : "left-[26px]")} />}
            </li>
          );
        })}
      </ol>

      {r.spec && r.chosenExperiment && (
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2">
          <label className="flex min-w-0 items-center gap-2">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">Experiment</span>
            {experiments.length > 1 ? (
              <SelectField size="sm" aria-label="Experiment" className="max-w-[220px]" value={r.chosenExperiment.id} disabled={r.busy} onChange={(event) => r.selectExperiment(event.target.value)}>
                {experiments.map((experiment) => (
                  <option key={experiment.id} value={experiment.id}>
                    {experiment.title || experiment.id}
                  </option>
                ))}
              </SelectField>
            ) : (
              <span className="max-w-[220px] truncate text-[12px] font-medium text-foreground/90" title={r.chosenExperiment.title}>
                {r.chosenExperiment.title || r.chosenExperiment.id}
              </span>
            )}
          </label>
          <label className="flex min-w-0 items-center gap-2">
            <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-muted-foreground/80">Target</span>
            <SelectField size="sm" aria-label="Target" value={r.target} disabled={r.busy} onChange={(event) => r.setTarget(event.target.value as GenerationTarget)}>
              {(Object.keys(TARGET_LABEL) as GenerationTarget[]).map((target) => (
                <option key={target} value={target} disabled={!targetSupports(target, r.chosenExperiment!.task)}>
                  {TARGET_LABEL[target]}
                </option>
              ))}
            </SelectField>
          </label>
        </div>
      )}
    </nav>
  );
}

// ─── Notices and activity ───────────────────────────────────────────────────

export function Notices({ r }: { r: ResearchController }) {
  const diagnostic = r.session?.diagnostic;
  const state = r.session?.state;
  if (!r.error && !diagnostic && !r.pendingPublications.length) return null;
  return (
    <div className="flex max-h-[38%] shrink-0 flex-col gap-2 overflow-y-auto border-b border-border/70 px-4 py-2.5">
      {r.error && (
        <div role="alert">
          <Callout
            tone="danger"
            actions={
              <button type="button" aria-label="Dismiss error" onClick={r.dismissError} className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:text-foreground">
                <X className="h-3.5 w-3.5" />
              </button>
            }
          >
            <span className="whitespace-pre-line break-words">{r.error}</span>
          </Callout>
        </div>
      )}
      {diagnostic && diagnostic !== r.error && (
        <div role="alert">
          <Callout
            tone={state === "failed" ? "danger" : state === "cancelled" ? "neutral" : "warn"}
            actions={
              (state === "awaiting_credentials" || state === "budget_stopped") && (
                <HubButton size="sm" onClick={r.openProviderSettings}>
                  Open provider settings
                </HubButton>
              )
            }
          >
            <span className="whitespace-pre-line break-words">{diagnostic}</span>
          </Callout>
        </div>
      )}
      {r.pendingPublications.map((pending) => (
        <Callout
          key={pending.id}
          tone="warn"
          actions={
            <HubButton size="sm" disabled={r.busy} onClick={() => void r.recoverPending(pending)}>
              Recover folder publication
            </HubButton>
          }
        >
          Publication needs recovery: {pending.diagnostic ?? pending.status.replaceAll("_", " ")}
        </Callout>
      ))}
    </div>
  );
}

export function ActivityBar({ r }: { r: ResearchController }) {
  const working = r.busy || !!r.activeJob;
  const text = r.activeJob?.progress.stage ?? r.message;
  if (!working && !text) return null;
  return (
    <div role="status" aria-live="polite" className="flex h-9 shrink-0 items-center gap-2.5 border-t border-border/70 bg-background/80 px-4 text-[12px]">
      {working ? <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" /> : <span aria-hidden className="shrink-0 text-primary">◈</span>}
      <span className="min-w-0 flex-1 truncate text-foreground/90" title={text}>
        {text || r.activeJob?.title || "Working…"}
      </span>
      {r.activeJob && r.activeJob.progress.done > 0 && (
        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{plural(r.activeJob.progress.done, "step")} saved</span>
      )}
      {working ? (
        <HubButton size="xs" variant="outline" onClick={r.cancel}>
          <Square aria-hidden className="h-2.5 w-2.5" />
          Cancel
        </HubButton>
      ) : (
        <button type="button" aria-label="Dismiss message" onClick={r.dismissMessage} className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

// ─── Before there is a session ──────────────────────────────────────────────

export function NoProject({ onOpenProjects }: { onOpenProjects: () => void }) {
  return (
    <div className="hub-spotlight flex h-full items-center justify-center p-8 text-foreground">
      <div className="max-w-lg space-y-4 text-center">
        <span className="inline-flex">
          <ResearchMark size={44} />
        </span>
        <h1 className="font-display text-[22px] font-semibold tracking-tight">Research</h1>
        <p className="text-[13.5px] leading-relaxed text-muted-foreground">
          Turn papers into evidence-backed specifications, editable model projects and measured results. Create or open a project to begin.
        </p>
        <HubButton variant="gradient" size="lg" onClick={onOpenProjects}>
          Open Projects
        </HubButton>
      </div>
    </div>
  );
}

const STAGE_SUMMARY: Record<Stage, string> = {
  Sources: "Add the paper, its supplements and any reference papers.",
  Review: "Check what was extracted against the exact source quotes, and settle values the sources disagree on.",
  Configuration: "Every setting the code consumes, labelled as reported, default or your override.",
  "Generate & run": "Publish an editable project, run a synthetic smoke check, then a full run on bound data.",
  Results: "Measured metrics and paper-matched figures, kept apart from the paper's reported numbers.",
};

export function StartScreen({ r, onImportSpec, onImportArchive }: { r: ResearchController; onImportSpec: () => void; onImportArchive: () => void }) {
  return (
    <div className="hub-spotlight flex min-h-full flex-col items-center justify-center px-6 py-10">
      <div className="w-full max-w-[940px]">
        <div className="mx-auto max-w-[620px] text-center">
          <h2 className="font-display text-[27px] font-semibold leading-tight tracking-tight text-foreground">From a paper to a measured result</h2>
          <p className="mt-3 text-[13.5px] leading-relaxed text-muted-foreground">
            Research reads your papers, shows the source quote behind every extracted value, and turns the reviewed specification into a project you can edit, run and
            measure.
          </p>
        </div>

        <div className="mt-8 grid gap-3 @3xl:grid-cols-3">
          <Card tone="accent" className="flex flex-col p-5">
            <FileText aria-hidden className="h-5 w-5 text-primary" />
            <p className="mt-3 font-display text-[14.5px] font-semibold text-foreground">Start from papers</p>
            <p className="mt-1 flex-1 text-[12.5px] leading-relaxed text-muted-foreground">Add PDFs or an arXiv identifier. Analysis uses the AI provider configured in Settings.</p>
            <HubButton variant="gradient" size="lg" className="mt-4 self-start" disabled={r.busy} onClick={() => void r.newSession()}>
              <Plus aria-hidden className="h-3.5 w-3.5" />
              New research
            </HubButton>
          </Card>
          <Card className="flex flex-col p-5">
            <GraduationCap aria-hidden className="h-5 w-5 text-primary" />
            <p className="mt-3 font-display text-[14.5px] font-semibold text-foreground">Try the tutorial</p>
            <p className="mt-1 flex-1 text-[12.5px] leading-relaxed text-muted-foreground">A complete, original specification. Generate it, train it in the browser and see its figures. No AI connection needed.</p>
            <HubButton size="lg" className="mt-4 self-start" disabled={r.busy} onClick={() => void r.loadTutorial()}>
              Load original tutorial
            </HubButton>
          </Card>
          <Card className="flex flex-col p-5">
            <PackageOpen aria-hidden className="h-5 w-5 text-primary" />
            <p className="mt-3 font-display text-[14.5px] font-semibold text-foreground">Bring existing work</p>
            <p className="mt-1 flex-1 text-[12.5px] leading-relaxed text-muted-foreground">A specification JSON, or a Research ZIP with its code, runs and figures from another project.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <HubButton disabled={r.busy} onClick={onImportSpec}>
                Import specification JSON
              </HubButton>
              <HubButton disabled={r.busy} onClick={onImportArchive}>
                Import Research ZIP
              </HubButton>
            </div>
          </Card>
        </div>

        <ol className="mt-8 grid gap-x-5 gap-y-4 border-t border-border/70 pt-6 @2xl:grid-cols-2 @5xl:grid-cols-5">
          {STAGES.map((name, index) => (
            <li key={name}>
              <p className="flex items-center gap-2 text-[12.5px] font-semibold text-foreground">
                <span aria-hidden className="grid h-5 w-5 place-items-center rounded-full border border-border font-mono text-[10px] font-semibold text-muted-foreground">
                  {index + 1}
                </span>
                {name}
              </p>
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">{STAGE_SUMMARY[name]}</p>
            </li>
          ))}
        </ol>
        <p className="mt-6 text-center text-[11.5px] text-muted-foreground">
          <span aria-hidden className="mr-1.5 text-primary">
            ◈
          </span>
          Generated, executed and reproduced are tracked as three separate claims. A project that only generated is never shown as having run.
        </p>
      </div>
    </div>
  );
}
