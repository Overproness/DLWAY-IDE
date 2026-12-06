"use client";

// State and actions of the Research workspace. The screens render what this returns and call its
// actions; the work itself stays in lib/research. One action runs at a time — each is wrapped by
// `action`, which owns the busy flag, the abort signal behind Cancel, the error line and the
// refresh that follows. Saved state (sessions, sources, specification revisions, generations,
// runs) is re-read from IndexedDB on every "research changed" event, so the screens also follow
// work finished by a background job or another view.

import { useCallback, useEffect, useRef, useState } from "react";
import { getAISettings } from "@/lib/account-store";
import { researchUsage } from "@/lib/ai/client";
import { PROVIDERS } from "@/lib/ai/providers/registry";
import { activeProviderProfile, connectionLabel, imageInputStatus, readProviderSettings, type ImageInputStatus } from "@/lib/ai/settings";
import { useJobStore } from "@/lib/jobs/jobStore";
import { cancelJob, retryJob } from "@/lib/jobs/runner";
import type { Job } from "@/lib/jobs/types";
import { acceptExternalConfig, applyParameter, resolveConfig } from "@/lib/research/config/resolve";
import { runBrowser } from "@/lib/research/execution/browser";
import { prepareResearchVerification, recordResearchVerification, verifyResearchRun, type ResearchVerificationPlan } from "@/lib/repro/verify/research";
import type { VerificationRecord } from "@/lib/repro/verify/verdict";
import { emptyPaperFacts, loadPaperFacts, savePaperFacts } from "@/lib/research/paper/store";
import { emptyAnswer, paperRows, sameExperimentRevisions } from "@/lib/research/paper/compare";
import { DEFAULT_TRAINING, type PersistedModelGraph } from "@/components/studio/builder/types";
import { createAssetId, getActiveProjectId, getAsset as getProjectAsset, getProjectAssets, getProjectLockState, subscribeProjectLock, upsertAsset } from "@/lib/project-store";
import { saveModelGraph } from "@/lib/ml/modelDesigns";
import { runSeedGroup, DEFAULT_SEEDS } from "@/lib/research/execution/seeds";
import type { PaperFacts, PaperProtocolAnswer, ReportedEntry } from "@/lib/research/types";
import { figurePublication, publishRunFigures, type FigurePublication } from "@/lib/research/figures/coordinator";
import { compileProject } from "@/lib/research/generation/compile";
import { isLocalEndpoint } from "@/lib/research/extraction/local";
import { currentProjectFiles, publishGeneration, recoverPublication } from "@/lib/research/generation/publish";
import { mergeGeneratedFiles, type FileConflict } from "@/lib/research/generation/regenerate";
import { newId } from "@/lib/research/hash";
import { downloadArxiv } from "@/lib/research/ingestion/arxiv";
import { ingestFiles, type IngestOutcome } from "@/lib/research/ingestion/files";
import { exportResearchArchive } from "@/lib/research/portability/archive";
import { importSpec } from "@/lib/research/portability/spec";
import { selectSourceCandidate } from "@/lib/research/reconciliation/merge";
import { confirmReadings as markConfirmed, readingsToCheck } from "@/lib/research/reconciliation/ocrReview";
import { readOcrPreferences } from "@/lib/research/ocrPreferences";
import type { BlockEdit } from "@/lib/research/ingestion/pageText";
import {
  RESEARCH_CHANGED,
  createSession,
  deleteResearchSession,
  getSession,
  getSpec,
  listDocuments,
  listGenerations,
  listRuns,
  listVerifications,
  listSessions,
  listSpecs,
  recoverInterruptedRuns,
  saveRun,
  saveSpec,
  updateSession,
} from "@/lib/research/repository";
import { runSchema } from "@/lib/research/schemas";
import type {
  CandidateFact,
  EvidenceRef,
  Experiment,
  FigureSpec,
  GenerationManifest,
  GenerationTarget,
  PaperAssignment,
  PaperDocument,
  ResearchRun,
  ResearchSession,
  ResearchSpec,
} from "@/lib/research/types";
import type { PageReaderKind } from "@/lib/research/ingestion/localReaders";
import { enqueueAnalysis, enqueueFigures, enqueueOcr, enqueueVisionReading, registerResearchJobs, type OcrRequest } from "@/lib/research/workflow";
import { useRemoteRuntimeStore } from "@/lib/runtime/remoteRuntimeStore";
import { requestOpenView } from "@/lib/studioNavigation";
import { targetSupports, type Stage } from "./labels";

export type Observation = ResearchRun["history"][number];
export type RunMode = ResearchRun["mode"];
export type Conflict = ResearchSpec["conflicts"][number];
export type AssignableRole = "primary" | "supplement" | "reference";

/** What the evidence reader shows: the source spans behind one claim, or a whole source's text. */
export type ReaderRequest =
  | { kind: "evidence"; refs: EvidenceRef[]; label: string }
  | { kind: "document"; documentId: string; label: string };

/** A generation that touches files edited since the last one; published once each has a decision. */
export interface StagedGeneration {
  generation: GenerationManifest;
  spec: ResearchSpec;
  conflicts: FileConflict[];
}

/** Metric observations of the run in progress, for the live curve. */
export interface LiveRun {
  mode: RunMode;
  where: "browser" | "native";
  rows: Observation[];
}

export interface ProviderSummary {
  label: string;
  model: string;
  /** A model and a credential are both present. */
  ready: boolean;
  /** A currency ceiling is set; Research cannot price requests and refuses to send them. */
  currencyBudget: boolean;
  /** A person allowed page images to be sent to the provider (Settings → Research). Off until then. */
  shareImages: boolean;
  /** Whether the connection's model has been shown to read images. */
  imageInput: ImageInputStatus;
  /** The model runs on this machine or network: nothing is charged, so analysis is not capped. */
  local: boolean;
}

/** A request to read pages of a source with the user's AI provider, waiting for the person to confirm it. */
export interface VisionRequest {
  documentId: string;
  /** Pages to start with selected; none means the ones that look worst. */
  pages?: number[];
}

export interface UsageSummary {
  requests: number;
  tokens: number;
  maxRequests: number;
  maxTokens: number;
}

function readProvider(): ProviderSummary {
  const settings = getAISettings();
  const stored = readProviderSettings();
  return {
    label: connectionLabel(activeProviderProfile(stored), PROVIDERS[settings.provider]?.label ?? settings.provider),
    model: settings.model,
    ready: Boolean(settings.apiKey && settings.model),
    currencyBudget: settings.costTracking.dailyBudget !== null || settings.costTracking.monthlyBudget !== null,
    shareImages: stored?.research.shareImages ?? false,
    imageInput: imageInputStatus(activeProviderProfile(stored)),
    local: isLocalEndpoint(settings.provider, settings.baseUrl),
  };
}

function download(bytes: Uint8Array | string, name: string) {
  const blob = new Blob([typeof bytes === "string" ? bytes : new Uint8Array(bytes).buffer]);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Supplements belong to the one included primary paper. Linking them here, on every change,
 *  keeps the association independent of the order in which roles were assigned. */
function linkSupplements(assignments: PaperAssignment[]): PaperAssignment[] {
  const primaries = assignments.filter((a) => a.included && a.role === "primary");
  const primaryId = primaries.length === 1 ? primaries[0].documentId : null;
  return assignments.map((a) => {
    if (a.role !== "supplement") return { ...a, parentId: null };
    const stillPrimary = assignments.some((p) => p.role === "primary" && p.documentId === a.parentId);
    return { ...a, parentId: primaryId ?? (stillPrimary ? a.parentId : null) };
  });
}

/** Where to land when a session is opened: the furthest stage that has something to show. */
function resumeStage(spec: ResearchSpec | null, generation: GenerationManifest | null, runs: ResearchRun[]): Stage {
  if (!spec) return "Sources";
  if (spec.conflicts.some((conflict) => !conflict.resolvedAt)) return "Review";
  if (runs.length) return "Results";
  return generation ? "Generate & run" : "Review";
}

function isObservation(value: unknown): value is Observation {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.epoch === "number" && typeof row.value === "number" && typeof row.split === "string" && typeof row.metric === "string";
}

function describeObservation(row: Observation): string {
  return `${row.split} ${row.metric} ${row.value.toPrecision(5)} · epoch ${row.epoch}`;
}

export function useResearch(projectId: string) {
  const [loaded, setLoaded] = useState(false);
  const [sessions, setSessions] = useState<ResearchSession[]>([]);
  const [session, setSession] = useState<ResearchSession | null>(null);
  const [documents, setDocuments] = useState<PaperDocument[]>([]);
  const [spec, setSpec] = useState<ResearchSpec | null>(null);
  const [generation, setGeneration] = useState<GenerationManifest | null>(null);
  const [pendingPublications, setPendingPublications] = useState<GenerationManifest[]>([]);
  const [runs, setRuns] = useState<ResearchRun[]>([]);
  const [publications, setPublications] = useState<Record<string, FigurePublication>>({});
  const [verifications, setVerifications] = useState<Record<string, VerificationRecord[]>>({});
  const [paper, setPaper] = useState<PaperFacts>(emptyPaperFacts);
  const [sameRevisions, setSameRevisions] = useState<Record<string, Set<string>>>({});
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [provider, setProvider] = useState<ProviderSummary>(readProvider);

  const [stage, setStage] = useState<Stage>("Sources");
  const [preferredTarget, setPreferredTarget] = useState<GenerationTarget>("pytorch");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reader, setReader] = useState<ReaderRequest | null>(null);
  const [vision, setVision] = useState<VisionRequest | null>(null);
  const [staged, setStaged] = useState<StagedGeneration | null>(null);
  const [decisions, setDecisions] = useState<Record<string, "keep" | "replace">>({});
  const [includeSources, setIncludeSources] = useState(false);
  const [runtimeOpen, setRuntimeOpen] = useState(false);
  const [outcomes, setOutcomes] = useState<IngestOutcome[]>([]);
  const [live, setLive] = useState<LiveRun | null>(null);
  const [runFocus, setRunFocus] = useState<string | null>(null);

  const controller = useRef<AbortController | null>(null);
  const selectedId = useRef<string | null>(null);
  const restoredTargetGeneration = useRef<string | null>(null);
  const refreshSeq = useRef(0);
  const resume = useRef(true);
  const running = useRef(false);
  const liveRows = useRef<Observation[]>([]);
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readerTrigger = useRef<HTMLElement | null>(null);

  const jobs = useJobStore((state) => state.jobs);
  const remoteStatus = useRemoteRuntimeStore((state) => state.status);
  const activeJob: Job | undefined = Object.values(jobs).find(
    (job) =>
      job.projectId === projectId &&
      ["queued", "running"].includes(job.state) &&
      (job.input as { sessionId?: string })?.sessionId === session?.id,
  );

  // The latest OCR job of each source, by document id. The screens show one that is queued or running,
  // or failed (for its message), and ignore a finished one.
  const ocrJobs: Record<string, Job> = {};
  for (const job of Object.values(jobs)) {
    const documentId = (job.input as { documentId?: string })?.documentId;
    if (job.projectId !== projectId || job.kind !== "ocr" || !documentId) continue;
    if (!ocrJobs[documentId] || job.updatedAt > ocrJobs[documentId].updatedAt) ocrJobs[documentId] = job;
  }

  const refresh = useCallback(async () => {
    const sequence = ++refreshSeq.current;
    const available = await listSessions(projectId);
    const selected = available.find((s) => s.id === selectedId.current) ?? available[0] ?? null;
    selectedId.current = selected?.id ?? null;
    const allDocuments = await listDocuments(projectId);
    const latestSpec = selected?.latestSpecId ? await getSpec(selected.latestSpecId) : null;
    const generations = (await listGenerations(projectId))
      .filter((g) => g.sessionId === selected?.id)
      .sort((a, b) => b.createdAt - a.createdAt);
    const committed = generations.find((g) => g.status === "committed") ?? null;
    const sessionRuns = (await listRuns(projectId))
      .filter((run) => run.sessionId === selected?.id)
      .sort((a, b) => b.startedAt - a.startedAt);
    const published = await Promise.all(sessionRuns.map(async (run) => [run.id, await figurePublication(projectId, run.id)] as const));
    const verdicts = await Promise.all(sessionRuns.map(async (run) => [run.id, await listVerifications(projectId, run.id)] as const));
    const used = selected ? await researchUsage(selected.id) : null;
    const paperFacts = selected ? await loadPaperFacts(projectId, selected.id) : emptyPaperFacts();
    const same = latestSpec ? await sameExperimentRevisions(latestSpec, await listSpecs(projectId)) : {};
    // A newer refresh is already reading; let it be the one that lands.
    if (sequence !== refreshSeq.current) return;

    setSessions(available);
    setSession(selected);
    setDocuments(allDocuments);
    setSpec(latestSpec);
    setGeneration(committed);
    setPendingPublications(generations.filter((g) => g.status !== "committed" && g.createdAt > (committed?.createdAt ?? 0)));
    if (committed && restoredTargetGeneration.current !== committed.id) {
      restoredTargetGeneration.current = committed.id;
      setPreferredTarget(committed.target);
    }
    setRuns(sessionRuns);
    setPublications(Object.fromEntries(published.filter((entry): entry is readonly [string, FigurePublication] => !!entry[1])));
    setVerifications(Object.fromEntries(verdicts.filter(([, records]) => records.length > 0)));
    setUsage(used);
    setPaper(paperFacts);
    setSameRevisions(same);
    if (resume.current) {
      resume.current = false;
      setStage(resumeStage(latestSpec, committed, sessionRuns));
    }
    setLoaded(true);
  }, [projectId]);

  useEffect(() => {
    registerResearchJobs();
    const fail = (e: unknown) => setError(e instanceof Error ? e.message : "Research could not be loaded.");
    // Saved state is restored after mounting; a run left "running" by a closed tab is settled first. Settling writes, so
    // it waits for this tab to hold the project's write lock: Research opened just after the project (before the lock
    // is taken) showed LOCK_LOST until it was opened again.
    let recovered = false;
    const recover = () => {
      if (recovered || getProjectLockState() !== "leader" || getActiveProjectId() !== projectId) return false;
      recovered = true;
      void recoverInterruptedRuns(projectId).catch(fail).then(refresh).catch(fail);
      return true;
    };
    if (!recover()) void refresh().catch(fail);
    const stopLock = subscribeProjectLock(() => void recover());
    const changed = (event: Event) => {
      if ((event as CustomEvent).detail?.projectId === projectId) void refresh().catch(fail);
    };
    const providerChanged = () => setProvider(readProvider());
    window.addEventListener(RESEARCH_CHANGED, changed);
    window.addEventListener("studio:aiSettingsChanged", providerChanged);
    return () => {
      stopLock();
      window.removeEventListener(RESEARCH_CHANGED, changed);
      window.removeEventListener("studio:aiSettingsChanged", providerChanged);
      controller.current?.abort();
      if (liveTimer.current) clearTimeout(liveTimer.current);
    };
  }, [projectId, refresh]);

  /** Runs one piece of work at a time. Resolves true when it finished without an error. */
  const action = async (work: (signal: AbortSignal) => Promise<void>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    // An explicit action decides where the workspace goes next; do not also resume a stage.
    resume.current = false;
    setBusy(true);
    setError("");
    // The bar reports this action from here on, not the outcome of the previous one.
    setMessage("");
    const abort = new AbortController();
    controller.current = abort;
    try {
      await work(abort.signal);
      await refresh();
      return true;
    } catch (e) {
      if (abort.signal.aborted) setMessage("Cancelled.");
      else setError(e instanceof Error ? e.message : "Research action failed.");
      await refresh().catch(() => {});
      return false;
    } finally {
      controller.current = null;
      running.current = false;
      setBusy(false);
    }
  };

  const chosenExperiment = spec?.experiments.find((e) => e.id === session?.selectedExperimentId) ?? spec?.experiments[0];
  // The selected target can only compile experiments of its own family; after switching to an
  // experiment of the other family, the one target that can is used instead.
  const target: GenerationTarget =
    chosenExperiment && !targetSupports(preferredTarget, chosenExperiment.task)
      ? chosenExperiment.task === "classical_classification"
        ? "sklearn"
        : "pytorch"
      : preferredTarget;

  /** Opens the evidence reader and remembers what opened it, so closing returns focus there. */
  const openReader = (request: ReaderRequest) => {
    readerTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setReader(request);
  };

  // ── Live metric observations ──────────────────────────────────────────────

  const startLive = (mode: RunMode, where: LiveRun["where"], seed: Observation[] = []) => {
    liveRows.current = [...seed];
    setLive({ mode, where, rows: liveRows.current.slice() });
  };
  const observe = (row: Observation) => {
    liveRows.current.push(row);
    // Coalesced: a fast run reports many observations between two paints.
    if (liveTimer.current) return;
    liveTimer.current = setTimeout(() => {
      liveTimer.current = null;
      const rows = liveRows.current.slice();
      setLive((current) => (current ? { ...current, rows } : current));
      const last = rows.at(-1);
      if (last) setMessage(describeObservation(last));
    }, 120);
  };
  const stopLive = () => {
    if (liveTimer.current) clearTimeout(liveTimer.current);
    liveTimer.current = null;
    setLive(null);
  };
  /** The native runner reports either a metric observation as JSON or an event name. */
  const reportNative = (text: string) => {
    try {
      const value: unknown = JSON.parse(text);
      if (isObservation(value)) return observe(value);
    } catch {
      // An event name, not an observation.
    }
    setMessage(text);
  };

  /** Writes a change to the paper's numbers or answers; nothing about the specification changes. */
  const changePaper = (change: (facts: PaperFacts) => PaperFacts) =>
    action(async () => {
      if (!session) return;
      await savePaperFacts(projectId, session.id, change(await loadPaperFacts(projectId, session.id)));
    });

  // ── Generation ────────────────────────────────────────────────────────────

  const publish = async (next: GenerationManifest, accepted: ResearchSpec) => {
    const merged = mergeGeneratedFiles(generation?.baseline ?? {}, currentProjectFiles(next.projectId), next.files);
    if (merged.conflicts.length) {
      setStaged({ generation: next, spec: accepted, conflicts: merged.conflicts });
      setDecisions({});
      setMessage("Review each edited file before publication.");
      setStage("Generate & run");
      return;
    }
    await publishGeneration(next, accepted, generation ?? undefined);
    setStaged(null);
    setMessage("Project files saved. Static validation passed; execution has not run.");
    setStage("Generate & run");
  };

  const commitConfiguration = async (experiment: Experiment, extraFiles: Record<string, string> = {}) => {
    if (!spec || !session) return;
    const accepted = await saveSpec({
      ...spec,
      id: newId("spec"),
      revision: spec.revision + 1,
      hash: "",
      createdAt: Date.now(),
      experiments: spec.experiments.map((e) => (e.id === experiment.id ? experiment : e)),
      conflicts: spec.conflicts.map((c) =>
        c.experimentId === experiment.id && experiment.parameters[c.path]?.origin === "user-override"
          ? { ...c, userValue: experiment.parameters[c.path].effectiveValue, resolvedAt: Date.now(), reason: "Explicit configuration override" }
          : c.experimentId === experiment.id && experiment.parameters[c.path]?.status === "conflict"
            ? { ...c, selectedCandidateId: null, resolvedAt: null, reason: "Reset restored competing reported values. Select a source or override explicitly." }
            : c,
      ),
    });
    await updateSession(await getSession(session.id), { latestSpecId: accepted.id, state: "spec_ready" });
    setSpec(accepted);
    const compiled = await compileProject(accepted, experiment.id, target, currentProjectFiles(accepted.projectId));
    if (Object.keys(extraFiles).length) {
      const { sha256 } = await import("@/lib/research/hash");
      compiled.files = { ...compiled.files, ...extraFiles };
      compiled.baseline = { ...compiled.files };
      compiled.hashes = Object.fromEntries(
        await Promise.all(Object.entries(compiled.files).map(async ([path, content]) => [path, await sha256(content)])),
      );
    }
    await publish(compiled, accepted);
  };

  /** Saves a new specification revision that differs only in its figure intents. */
  const reviseFigures = async (figures: FigureSpec[]) => {
    if (!spec || !session) return;
    const accepted = await saveSpec({ ...spec, id: newId("spec"), hash: "", revision: spec.revision + 1, createdAt: Date.now(), figures });
    await updateSession(await getSession(session.id), { latestSpecId: accepted.id });
  };

  const continueNative = async (run: ResearchRun, signal: AbortSignal, reconcileOnly = false) => {
    const frozenGeneration = (await listGenerations(run.projectId)).find((item) => item.id === run.generationId);
    const frozenSpec = (await listSpecs(run.projectId)).find((item) => item.hash === run.specHash);
    if (!frozenGeneration || !frozenSpec) throw new Error("The original run snapshot is unavailable. Restore its Research archive before continuing.");
    const { runNative } = await import("@/lib/research/execution/native");
    const next = await runNative(frozenGeneration, frozenSpec, run.mode, signal, reportNative, run, reconcileOnly);
    // A repeat made to verify another run publishes nothing: it leaves its verdict beside the run it repeats.
    if (next.environment.verifyOf) await recordResearchVerification(run.projectId, next);
    else if (next.status === "completed") enqueueFigures(run.projectId, run.sessionId, next.id);
  };

  /** Starts reading the scanned pages of what was just added, unless this device is set to wait to be asked. */
  const readScannedSources = (added: IngestOutcome[]) => {
    if (!session || !readOcrPreferences().auto) return;
    for (const outcome of added) {
      const document = outcome.document;
      if (document?.ocr?.pending && document.blobHash) enqueueOcr(projectId, session.id, document);
    }
  };

  const changeAssignments = (change: (assignments: PaperAssignment[]) => PaperAssignment[]) => {
    if (!session) return;
    const assignments = linkSupplements(change(session.assignments));
    setSession({ ...session, assignments });
    void action(async () => {
      await updateSession(await getSession(session.id), { assignments, latestSpecId: null, state: "draft" });
    });
  };

  return {
    projectId,
    loaded,
    sessions,
    session,
    documents,
    spec,
    generation,
    pendingPublications,
    runs,
    publications,
    verifications,
    paper,
    sameRevisions,
    usage,
    provider,
    jobs,
    activeJob,
    ocrJobs,
    /** Values read from page images that still wait to be checked against their pages. */
    readings: spec ? readingsToCheck(spec.experiments) : [],
    remoteStatus,
    chosenExperiment,
    target,

    stage,
    setStage,
    busy,
    message,
    error,
    reader,
    staged,
    decisions,
    includeSources,
    setIncludeSources,
    runtimeOpen,
    setRuntimeOpen,
    outcomes,
    live,
    runFocus,
    setRunFocus,

    dismissError: () => setError(""),
    dismissMessage: () => setMessage(""),
    dismissOutcomes: () => setOutcomes([]),
    closeReader: () => {
      setReader(null);
      readerTrigger.current?.focus();
      readerTrigger.current = null;
    },
    showEvidence: (refs: EvidenceRef[], label: string) => {
      if (refs.length) openReader({ kind: "evidence", refs, label });
    },
    inspectDocument: (source: PaperDocument) => openReader({ kind: "document", documentId: source.id, label: source.title }),
    openProviderSettings: () => requestOpenView({ view: "settings", tab: "copilot", target: { anchor: "provider" } }),
    openCode: () => requestOpenView({ view: "code" }),
    openDashboard: () => requestOpenView({ view: "dashboard" }),
    openProjects: () => requestOpenView({ view: "projects" }),

    cancel: () => {
      controller.current?.abort();
      if (activeJob) cancelJob(activeJob.id);
    },

    // ── Sessions ────────────────────────────────────────────────────────────

    selectSession: (id: string) => {
      if (id === session?.id) return;
      selectedId.current = id;
      resume.current = true;
      setReader(null);
      setVision(null);
      setStaged(null);
      setDecisions({});
      setOutcomes([]);
      setRunFocus(null);
      setMessage("");
      setError("");
      void refresh().catch((e) => setError(e instanceof Error ? e.message : "Research session could not be opened."));
    },
    newSession: () =>
      action(async () => {
        const created = await createSession(projectId);
        selectedId.current = created.id;
        setReader(null);
        setStaged(null);
        setOutcomes([]);
        setRunFocus(null);
        setMessage("");
        setStage("Sources");
      }),
    /** Deletes a session (and what only it owns). Refuses while analysis for it is still running. */
    deleteSession: (id: string) =>
      action(async () => {
        const working = Object.values(useJobStore.getState().jobs).some(
          (job) => job.projectId === projectId && ["queued", "running"].includes(job.state) && (job.input as { sessionId?: string })?.sessionId === id,
        );
        if (working) throw new Error("This research is still being analysed or generated. Cancel that first, then delete it.");
        await deleteResearchSession(id);
        // Deleting the open session lands on the next one (or the empty start screen).
        if (selectedId.current === id) {
          selectedId.current = null;
          resume.current = true;
        }
        setReader(null);
        setStaged(null);
        setDecisions({});
        setOutcomes([]);
        setRunFocus(null);
        setMessage("Research deleted.");
      }),
    renameSession: (value: string) => {
      const title = value.trim();
      if (!session || !title || title === session.title) return;
      void action(async () => {
        await updateSession(await getSession(session.id), { title });
      });
    },

    // ── Sources ─────────────────────────────────────────────────────────────

    addFiles: (files: File[]) => {
      if (!session || !files.length) return;
      void action(async (signal) => {
        const result = await ingestFiles(session, files, {
          signal,
          onProgress: (filename, page, total) => setMessage(`${filename} · page ${page}/${total}`),
        });
        setOutcomes(result.outcomes);
        readScannedSources(result.outcomes);
        setMessage(result.outcomes.map((o) => `${o.filename}: ${o.error ?? (o.duplicate ? "duplicate reused" : "ready")}`).join("; "));
      });
    },
    fetchArxiv: (input: string) =>
      action(async (signal) => {
        if (!session) return;
        setMessage("Fetching the exact arXiv version…");
        const result = await downloadArxiv(input, signal);
        const ingested = await ingestFiles(session, [result.file], {
          signal,
          arxivId: result.id,
          sourceInput: input,
          metadata: result.metadata,
          onProgress: (filename, page, total) => setMessage(`${filename} · page ${page}/${total}`),
        });
        setOutcomes(ingested.outcomes);
        readScannedSources(ingested.outcomes);
        const failed = ingested.outcomes.find((o) => o.error);
        if (failed) throw new Error(`${failed.filename}: ${failed.error}`);
        setMessage(`arXiv ${result.id} added.`);
      }),
    /** Reads the scanned pages of one source, in the background. Pages already read are not read again. With `request`, reads exactly the pages it names, in the way it names, and replaces what is on them. */
    runOcr: (source: PaperDocument, request?: OcrRequest) => {
      if (!session) return;
      enqueueOcr(projectId, session.id, source, request);
    },
    /** The reading of pages with a model that is waiting for a person to confirm it, if any. */
    vision,
    askVision: (source: PaperDocument, pages?: number[]) => setVision({ documentId: source.id, pages }),
    closeVision: () => setVision(null),
    /** Starts reading `pages` with a model. Only called once the person confirmed; the provider also needs page images allowed. */
    confirmVision: (source: PaperDocument, pages: number[], turn: 0 | 90 | 180 | 270, reader: PageReaderKind = "provider") => {
      if (!session || (reader === "provider" && !readProvider().shareImages) || !pages.length) return;
      setVision(null);
      enqueueVisionReading(projectId, session.id, source, pages, turn, reader);
    },
    /** Replaces the blocks of one page with the corrected ones. */
    editPage: (documentId: string, pageNumber: number, edits: BlockEdit[]) =>
      action(async () => {
        const { editPageText } = await import("@/lib/research/ingestion/pageEdits");
        await editPageText(projectId, documentId, pageNumber, edits);
        setMessage(`Page ${pageNumber} saved. Analyze the sources again to use the corrected text.`);
      }),
    /** Takes one page back to the text the PDF itself holds. */
    restorePage: (documentId: string, pageNumber: number) =>
      action(async (signal) => {
        const { restorePageText } = await import("@/lib/research/ingestion/pageEdits");
        await restorePageText(projectId, documentId, pageNumber, { signal });
        setMessage(`Page ${pageNumber} is back to the text of the PDF.`);
      }),
    addManualText: (title: string, text: string) =>
      action(async () => {
        if (!session) return;
        const { addManualText } = await import("@/lib/research/ingestion/manual");
        await addManualText(await getSession(session.id), title, text);
        setMessage("Supplied text added as a source.");
      }),
    setIncluded: (documentId: string, included: boolean) =>
      changeAssignments((assignments) => assignments.map((a) => (a.documentId === documentId ? { ...a, included } : a))),
    setRole: (documentId: string, role: AssignableRole) =>
      changeAssignments((assignments) => assignments.map((a) => (a.documentId === documentId ? { ...a, role } : a))),
    removeSource: (documentId: string) => changeAssignments((assignments) => assignments.filter((a) => a.documentId !== documentId)),
    analyze: () => {
      if (!session) return;
      setError("");
      setMessage("");
      // Classical experiments are always resolved against scikit-learn; the target passed here
      // only reaches the neural families, which scikit-learn cannot compile.
      enqueueAnalysis(projectId, session.id, preferredTarget === "sklearn" ? "pytorch" : preferredTarget);
    },

    // ── Imports ─────────────────────────────────────────────────────────────

    importArchive: (file: File) =>
      action(async () => {
        const { importResearchArchive } = await import("@/lib/research/portability/import");
        const imported = await importResearchArchive(projectId, new Uint8Array(await file.arrayBuffer()));
        selectedId.current = imported.session.id;
        setSpec(imported.spec);
        setPreferredTarget(imported.generation.target);
        setReader(null);
        setRunFocus(null);
        await publish(imported.generation, imported.spec);
      }),
    importSpecFile: (file: File) =>
      action(async () => {
        if (file.size > 8 * 1024 * 1024) throw new Error("Specification exceeds 8 MiB.");
        const imported = await importSpec(projectId, JSON.parse(await file.text()));
        selectedId.current = imported.session.id;
        setReader(null);
        setRunFocus(null);
        setStage("Review");
      }),
    loadTutorial: () =>
      action(async () => {
        const imported = await importSpec(projectId, await (await fetch("/samples/research/tutorial-spec.json")).json());
        selectedId.current = imported.session.id;
        setPreferredTarget("tfjs");
        setReader(null);
        setRunFocus(null);
        setStage("Review");
      }),

    // ── Review ──────────────────────────────────────────────────────────────

    resolveConflict: (conflict: Conflict, candidate: CandidateFact) =>
      action(async () => {
        const experiment = spec?.experiments.find((e) => e.id === conflict.experimentId);
        if (!spec || !experiment || !session) return;
        const next = await saveSpec({
          ...spec,
          id: newId("spec"),
          hash: "",
          revision: spec.revision + 1,
          createdAt: Date.now(),
          experiments: spec.experiments.map((e) => (e.id === experiment.id ? selectSourceCandidate(e, candidate) : e)),
          conflicts: spec.conflicts.map((c) =>
            c.id === conflict.id ? { ...c, selectedCandidateId: candidate.id, resolvedAt: Date.now(), reason: "Selected reported candidate" } : c,
          ),
        });
        await updateSession(await getSession(session.id), { latestSpecId: next.id });
      }),
    /** Confirms values read from page images, all that wait or just the ones given. */
    confirmReadings: (which?: { experimentId: string; path: string }[]) =>
      action(async () => {
        if (!spec || !session) return;
        const chosen = which ?? readingsToCheck(spec.experiments);
        if (!chosen.length) return;
        const next = await saveSpec({
          ...spec,
          id: newId("spec"),
          hash: "",
          revision: spec.revision + 1,
          createdAt: Date.now(),
          experiments: markConfirmed(spec.experiments, chosen, Date.now()),
        });
        await updateSession(await getSession(session.id), { latestSpecId: next.id });
        setMessage(chosen.length === 1 ? "Value confirmed against its page." : `${chosen.length} values confirmed against their pages.`);
      }),
    exportSpec: () => {
      if (spec) download(JSON.stringify(spec, null, 2), "research-spec.json");
    },
    selectExperiment: (selectedExperimentId: string) => {
      if (!session) return;
      setSession({ ...session, selectedExperimentId });
      void action(async () => {
        await updateSession(await getSession(session.id), { selectedExperimentId });
      });
    },
    setTarget: setPreferredTarget,

    // ── Variants (M9, §4.6) ─────────────────────────────────────────────────

    /** Opens the experiment's network as an ordinary design in the Model Builder, linked to it. */
    editAsVariant: (experimentId: string) =>
      action(async () => {
        const experiment = spec?.experiments.find((e) => e.id === experimentId);
        if (!experiment || !session) return;
        const { designFromExperiment } = await import("@/lib/research/variants");
        const { graph, training } = designFromExperiment(experiment, target);
        const asset = saveModelGraph(projectId, null, { graph, training: { ...DEFAULT_TRAINING, ...training } as typeof DEFAULT_TRAINING, gridSnap: true, viewport: { x: 0, y: 0, zoom: 0.65 } }, { activate: true, newId: createAssetId("modelGraph") });
        if (!asset) throw new Error("The design could not be saved in the project.");
        upsertAsset({ ...asset, metadata: { ...asset.metadata, researchVariantOf: { sessionId: session.id, experimentId } } }, projectId);
        requestOpenView({ view: "model" });
      }),
    /** The designs opened as variants of an experiment. */
    variantDesigns: (experimentId: string) =>
      getProjectAssets(projectId)
        .filter((a) => a.type === "modelGraph" && (a.metadata.researchVariantOf as { sessionId?: string; experimentId?: string } | undefined)?.experimentId === experimentId && (a.metadata.researchVariantOf as { sessionId?: string }).sessionId === session?.id)
        .map((a) => ({ id: a.id, name: a.name, updatedAt: a.updatedAt })),
    /** Brings a design back as a new experiment: the same data and protocol, the design's network. */
    saveVariant: (experimentId: string, assetId: string) =>
      action(async () => {
        if (!spec || !session) return;
        const parent = spec.experiments.find((e) => e.id === experimentId);
        const graph = getProjectAsset(assetId, projectId)?.metadata.graph as PersistedModelGraph | undefined;
        if (!parent || !graph) throw new Error("The design or its experiment is gone.");
        const { addVariant, architectureFromDesign } = await import("@/lib/research/variants");
        const { architecture, issues } = architectureFromDesign(parent, graph, target);
        if (!architecture) throw new Error(issues.join(" "));
        const { spec: next, experiment } = addVariant(spec, parent.id, architecture, target);
        const accepted = await saveSpec({ ...next, id: newId("spec"), hash: "", revision: spec.revision + 1, createdAt: Date.now() });
        await updateSession(await getSession(session.id), { latestSpecId: accepted.id, selectedExperimentId: experiment.id });
        setMessage(`Added “${experiment.title}”. Generate it to run it; the paper's experiment is unchanged.`);
      }),

    // ── Configuration and generation ────────────────────────────────────────

    applyConfiguration: (experiment: Experiment) => action(async () => commitConfiguration(experiment)),
    generate: () =>
      action(async () => {
        if (!spec || !chosenExperiment) return;
        await publish(await compileProject(spec, chosenExperiment.id, target, currentProjectFiles(spec.projectId)), spec);
      }),
    applyEditedConfig: () =>
      action(async () => {
        if (!spec || !chosenExperiment) return;
        const doc = JSON.parse(currentProjectFiles(projectId)["configs/effective.json"]);
        if (doc.specHash !== spec.hash) throw new Error("Edited config belongs to a different specification.");
        await commitConfiguration(acceptExternalConfig(chosenExperiment, target, doc.values));
      }),
    setDecision: (path: string, decision: "keep" | "replace") => setDecisions((current) => ({ ...current, [path]: decision })),
    saveReviewedFiles: () =>
      action(async () => {
        if (!staged) return;
        await publishGeneration(staged.generation, staged.spec, generation ?? undefined, decisions);
        setStaged(null);
        setDecisions({});
        setMessage("Reviewed files saved. Static validation passed; execution has not run.");
      }),
    dismissStaged: () => {
      setStaged(null);
      setDecisions({});
      setMessage("");
    },
    recoverPending: (pending: GenerationManifest) =>
      action(async () => {
        await recoverPublication(pending);
        setMessage("Folder recovery checked. Review and regenerate to publish again.");
      }),
    exportArchive: () =>
      action(async () => {
        if (!spec || !generation) return;
        download(await exportResearchArchive(spec, generation, includeSources), "research-project.zip");
      }),

    // ── Data binding ────────────────────────────────────────────────────────

    bindDataset: (datasetId: string, versionId: string) =>
      action(async () => {
        if (!chosenExperiment) return;
        const { bindDataset } = await import("@/lib/research/execution/dataset");
        // A browser run of an image model binds the pictures themselves; a native one reads image folders on its machine.
        const pictures = chosenExperiment.task === "image_classification" && target === "tfjs" ? { inputShape: chosenExperiment.architecture.inputShape, onProgress: (done: number, total: number) => setMessage(`Reading pictures: ${done.toLocaleString()} of ${total.toLocaleString()}…`) } : undefined;
        const bound = await bindDataset(projectId, datasetId, versionId, target, pictures);
        let draft = applyParameter({ ...chosenExperiment, parameters: resolveConfig(chosenExperiment, target).provenance }, "dataPath", bound.path, "Pinned complete Data Hub version " + versionId);
        if (bound.pictures) {
          draft = applyParameter(draft, "label", "label", "The picture table's label column");
          draft = applyParameter(draft, "splitColumn", bound.pictures.split ? "split" : "", "The picture table's split column");
          draft = applyParameter(draft, "classOrder", bound.pictures.classes, "The classes of the bound training pictures, in order");
        }
        await commitConfiguration(draft, bound.files);
        setMessage(bound.pictures ? `Bound ${bound.rows.length.toLocaleString()} pictures in ${bound.pictures.classes.length} classes. ${bound.pictures.notes.join(" ")} Check the class order in Configuration.` : "Pinned complete data copied. Set feature, target and class order in Configuration before a full run.");
      }),
    bindJsonRows: (file: File) =>
      action(async () => {
        if (!chosenExperiment) return;
        if (file.size > 16 * 1024 * 1024) throw new Error("Dataset exceeds 16 MiB.");
        const rows = JSON.parse(await file.text());
        if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("Expected an array of row objects.");
        if (!rows.length || rows.length > 100000) throw new Error("Bind between 1 and 100,000 complete rows.");
        const content = JSON.stringify(rows);
        if (new TextEncoder().encode(content).length > 16 * 1024 * 1024) throw new Error("Portable rows exceed 16 MiB.");
        const { sha256 } = await import("@/lib/research/hash");
        const path = "data/bound-" + (await sha256(content)).slice(0, 16) + ".json";
        const draft = { ...chosenExperiment, parameters: resolveConfig(chosenExperiment, target).provenance };
        await commitConfiguration(applyParameter(draft, "dataPath", path, "Bound complete uploaded JSON dataset"), { [path]: content });
        setMessage("Full dataset saved: " + rows.length + " rows; configure features, target and class order before running.");
      }),

    // ── Runs ────────────────────────────────────────────────────────────────

    runInBrowser: (mode: RunMode) =>
      action(async (signal) => {
        if (!generation || !spec) return;
        startLive(mode, "browser");
        try {
          const run = await runBrowser(generation, spec, mode, signal, observe);
          enqueueFigures(projectId, spec.sessionId, run.id);
          setRunFocus(run.id);
          setStage("Results");
          setMessage("Training and evaluation completed. Measured figure publication is queued.");
        } finally {
          stopLive();
        }
      }),
    runNatively: (mode: RunMode) =>
      action(async (signal) => {
        if (!generation || !spec) return;
        const { runNative } = await import("@/lib/research/execution/native");
        startLive(mode, "native");
        try {
          const run = await runNative(generation, spec, mode, signal, reportNative);
          if (run.status === "completed") enqueueFigures(projectId, spec.sessionId, run.id);
          setRunFocus(run.id);
          setStage("Results");
        } finally {
          stopLive();
        }
      }),
    resumeNative: (run: ResearchRun) =>
      action(async (signal) => {
        startLive(run.mode, "native", run.history);
        try {
          await continueNative(run, signal);
        } finally {
          stopLive();
        }
      }),
    reconcileNative: (run: ResearchRun) =>
      action(async (signal) => {
        await continueNative(run, signal, true);
        setMessage("Verified existing remote artifacts. No training was started.");
      }),
    importRun: (file: File) =>
      action(async () => {
        if (!spec) return;
        if (file.size > 16 * 1024 * 1024) throw new Error("Run exceeds 16 MiB.");
        const data = JSON.parse(await file.text());
        const imported = runSchema.parse({ ...data, projectId, sessionId: spec.sessionId, generationId: generation?.id ?? data.generationId });
        if (imported.specHash !== spec.hash) throw new Error("Run was produced from a different specification.");
        await saveRun(imported);
        enqueueFigures(projectId, spec.sessionId, imported.id);
        setRunFocus(imported.id);
        setStage("Results");
      }),
    exportRun: (run: ResearchRun) => download(JSON.stringify(run, null, 2), run.id + ".json"),

    // ── The paper's numbers ─────────────────────────────────────────────────

    setReportedStatus: (id: string, status: ReportedEntry["status"]) => changePaper((facts) => ({ ...facts, reported: facts.reported.map((entry) => (entry.id === id ? { ...entry, status } : entry)) })),
    /** Adds a number, or replaces one a person corrected: a correction is the person's own, and confirmed. */
    saveReported: (entry: ReportedEntry) => changePaper((facts) => ({ ...facts, reported: facts.reported.some((item) => item.id === entry.id) ? facts.reported.map((item) => (item.id === entry.id ? entry : item)) : [...facts.reported, entry] })),
    saveProtocolAnswer: (experimentId: string, change: Partial<PaperProtocolAnswer>) =>
      changePaper((facts) => {
        const current = facts.protocols.find((item) => item.experimentId === experimentId) ?? emptyAnswer(experimentId);
        return { ...facts, protocols: [...facts.protocols.filter((item) => item.experimentId !== experimentId), { ...current, ...change, experimentId }] };
      }),
    /** Grouped bars on the Dashboard, the paper's comparable numbers beside ours (M9, §4.3). */
    addPaperFigure: (experimentId: string) =>
      action(async () => {
        if (!spec) return;
        const { paperFigureRows, publishPaperFigure } = await import("@/lib/research/figures/paperFigure");
        await publishPaperFigure(spec, experimentId, paperFigureRows(paperRows(spec, paper, runs, generation, experimentId, sameRevisions), runs), runs);
        requestOpenView({ view: "dashboard" });
      }),
    /** The fixed battery of simple models on the bound data (M9, §4.7), kept beside the paper's facts and never compared with them. */
    runBaselines: () =>
      action(async (signal) => {
        if (!generation || !spec || !session) return;
        const { runBaselines } = await import("@/lib/research/baselines/client");
        const found = await runBaselines(generation, spec, signal, (done, total, label) => setMessage(`Baseline ${done + 1} of ${total}: ${label}…`));
        const facts = await loadPaperFacts(projectId, session.id);
        const experimentId = found[0]?.experimentId;
        await savePaperFacts(projectId, session.id, { ...facts, baselines: [...(facts.baselines ?? []).filter((b) => b.experimentId !== experimentId), ...found] });
        setMessage(`${found.length} simple baselines trained. They are not from the paper.`);
      }),
    /** Full runs with seeds s, s+1, s+2 of the generated project, sharing a group the comparison reads. */
    runSeeds: () =>
      action(async (signal) => {
        if (!generation || !spec) return;
        const native = generation.target !== "tfjs";
        startLive("full", native ? "native" : "browser");
        try {
          const done = await runSeedGroup(generation, spec, DEFAULT_SEEDS, signal, {
            row: observe,
            text: reportNative,
            started: (index, count) => {
              liveRows.current = [];
              setMessage(`Seed ${index + 1} of ${count}…`);
            },
          });
          const first = done.find((run) => run.status === "completed");
          if (first) {
            enqueueFigures(projectId, spec.sessionId, first.id);
            setRunFocus(first.id);
          }
          setStage("Results");
          setMessage(`${done.filter((run) => run.status === "completed").length} of ${done.length} seeded runs completed.`);
        } finally {
          stopLive();
        }
      }),

    // ── Verification ────────────────────────────────────────────────────────

    /** What has to be true before a run can be done again; runs nothing. */
    checkVerification: (run: ResearchRun): Promise<ResearchVerificationPlan | null> => prepareResearchVerification(projectId, run.id),
    verifyRun: (plan: ResearchVerificationPlan) =>
      action(async (signal) => {
        startLive(plan.run.mode, plan.run.runtime.startsWith("native-") ? "native" : "browser");
        try {
          const { record } = await verifyResearchRun(plan, signal, { row: observe, text: reportNative });
          setRunFocus(plan.run.id);
          setStage("Results");
          setMessage(record ? record.summary : "The repeat is paused between segments. Resume it from Results to finish the check.");
        } finally {
          stopLive();
        }
      }),

    // ── Figures ─────────────────────────────────────────────────────────────

    reconcileFigures: (run: ResearchRun) =>
      action(async () => {
        if (!spec) return;
        await publishRunFigures(spec, run);
        setMessage("Result publication reconciled. Existing widgets retain their edits.");
      }),
    restoreFigures: (run: ResearchRun) =>
      action(async () => {
        if (!spec) return;
        const { restoreRunFigures } = await import("@/lib/research/figures/coordinator");
        await restoreRunFigures(spec, run);
        setMessage("Deleted generated figures restored. Existing edits retained.");
      }),
    retryFigureJob: (run: ResearchRun) => retryJob("research-figures-" + run.id),
    setFigureIncluded: (figure: FigureSpec, included: boolean) =>
      action(async () => {
        if (!spec) return;
        await reviseFigures(spec.figures.map((f) => (f.id === figure.id ? { ...f, included } : f)));
      }),
    saveFigure: (corrected: FigureSpec) =>
      action(async () => {
        if (!spec) return;
        await reviseFigures(spec.figures.map((f) => (f.id === corrected.id ? corrected : f)));
      }),
  };
}

export type ResearchController = ReturnType<typeof useResearch>;
