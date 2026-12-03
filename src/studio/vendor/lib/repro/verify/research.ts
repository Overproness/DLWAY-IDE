// Doing a Research run again (M4, §5.3): a new run of the same frozen generation with the configuration the run recorded, judged against it by the same verdict as a Builder run.
// What has to be true is checked first (`prepareResearchVerification`), the run is made by the same runners as any other and kept in the list as a verification, and the verdict is
// written beside the original, which is itself never changed.

import { capsuleOfResearchRun, type ResearchRun } from "../capsule/fromResearchRun";
import type { Capsule } from "../capsule/schema";
import type { Check } from "./preconditions";
import { TOLERANCES, type Tolerance } from "./tolerance";
import { couldNotRun, judge, type VerificationRecord } from "./verdict";
import { fingerprint, newId } from "@/lib/research/hash";
import { currentProjectFiles } from "@/lib/research/generation/publish";
import { listGenerations, listRuns, listSpecs, saveVerification } from "@/lib/research/repository";
import type { GenerationManifest, ResearchSpec } from "@/lib/research/types";

export interface ResearchVerificationPlan {
  run: ResearchRun;
  generation: GenerationManifest | null;
  spec: ResearchSpec | null;
  checks: Check[];
  canRun: boolean;
  /** The rows a full browser run reads, when they come from the project's files rather than the generation's. */
  rows: Record<string, unknown>[] | null;
  expected: Tolerance;
}

const codePattern = (native: boolean) => (native ? /\.(py|mjs)$/ : /\.mjs$/);

/** The checks, from what was read. Pure, so each case can be tested without a browser. */
export function researchChecks(input: {
  run: ResearchRun;
  generation: GenerationManifest | null;
  spec: ResearchSpec | null;
  /** The hash of the generation's own code files; null with no generation. */
  generationCodeHash: string | null;
  /** The project's files as they are now, for data bound outside the generation. */
  projectFiles: Record<string, string>;
}): { checks: Check[]; canRun: boolean; dataFrom: "synthetic" | "generation" | "project" | null; expected: Tolerance } {
  const { run, generation, spec } = input;
  const native = run.runtime.startsWith("native-");
  const checks: Check[] = [];

  if (run.status !== "completed") checks.push({ id: "design", state: "fail", title: "The run did not finish", detail: "Only a completed run has results to compare a repeat with." });
  else if (!generation || generation.status !== "committed") checks.push({ id: "design", state: "fail", title: "The generated project is gone", detail: "The generation this run was made from is not here. Restore it from a Research archive." });
  else if (!spec) checks.push({ id: "design", state: "fail", title: "The specification is gone", detail: "The specification this run was made from is not here." });
  else checks.push({ id: "design", state: "ok", title: "The generated project is here", detail: "The files and the specification the run was made from are kept." });

  const dataPath = typeof run.config.dataPath === "string" && run.config.dataPath ? run.config.dataPath : null;
  let dataFrom: "synthetic" | "generation" | "project" | null = null;
  if (run.mode === "smoke") {
    dataFrom = "synthetic";
    checks.push({ id: "data", state: "ok", title: "The data is made from the seed", detail: "A smoke check reads synthetic rows, which the seed draws again." });
  } else if (dataPath && generation?.files[dataPath] !== undefined) {
    dataFrom = "generation";
    checks.push({ id: "data", state: "ok", title: "The data is part of the generated project", detail: `${dataPath} is kept with the generation. The run's data hash is compared after the repeat.` });
  } else if (dataPath && input.projectFiles[dataPath] !== undefined) {
    dataFrom = "project";
    checks.push({ id: "data", state: "note", title: "The data is read from the project's files", detail: `${dataPath} is not part of the frozen generation, so the file as it is now is read. The repeat's data hash says whether it is the same.` });
  } else {
    checks.push({ id: "data", state: "fail", title: "The rows this run read are not kept", detail: dataPath ? `${dataPath} is in neither the generation nor the project.` : "The run was handed its rows by whatever started it (a pipeline or the assistant), and they were not written into the project." });
  }

  if (generation && input.generationCodeHash !== null) {
    if (input.generationCodeHash === run.codeHash) checks.push({ id: "code", state: "ok", title: "The code is the code that ran", detail: "The generation's files have the hash the run recorded." });
    else checks.push({ id: "code", state: "note", title: "The code was edited before the run", detail: "The run read files that differ from the generation's own, and those edits are not kept. The repeat runs the generation's files and can only be similar." });
  }

  const seed = typeof run.config.seed === "number" && Number.isInteger(run.config.seed);
  if (!seed) checks.push({ id: "seed", state: "note", title: "The run has no seed", detail: "A repeat can come out near it but not the same." });
  else if (native && run.config.deterministic === false) checks.push({ id: "seed", state: "note", title: "Seeded, without deterministic algorithms", detail: `Seed ${run.config.seed}. On a GPU the last digits can differ between two runs.` });
  else checks.push({ id: "seed", state: "ok", title: "The run was seeded", detail: `Seed ${run.config.seed}.` });

  const sameCode = input.generationCodeHash === run.codeHash;
  // A browser run on the graphics card repeats to about the same numbers, not bit for bit; one on the CPU repeats exactly.
  const onCpu = native ? run.environment.device === "cpu" || run.runtime === "native-sklearn" : !run.environment.backend || run.environment.backend === "cpu";
  const expected = !seed || !sameCode ? TOLERANCES["similar-only"] : onCpu ? TOLERANCES.exact : TOLERANCES["same-gpu"];
  return { checks, canRun: !checks.some((check) => check.state === "fail"), dataFrom, expected };
}

export async function prepareResearchVerification(projectId: string, runId: string): Promise<ResearchVerificationPlan | null> {
  const run = (await listRuns(projectId)).find((item) => item.id === runId);
  if (!run) return null;
  const generation = (await listGenerations(projectId)).find((item) => item.id === run.generationId) ?? null;
  const spec = ((await listSpecs(projectId)) as ResearchSpec[]).find((item) => item.hash === run.specHash) ?? null;
  const native = run.runtime.startsWith("native-");
  const generationCodeHash = generation ? await fingerprint(Object.fromEntries(Object.entries(generation.files).filter(([path]) => codePattern(native).test(path)))) : null;
  const projectFiles = currentProjectFiles(projectId);
  const { checks, canRun, dataFrom, expected } = researchChecks({ run, generation, spec, generationCodeHash, projectFiles });
  const rows = !native && dataFrom === "project" ? (JSON.parse(projectFiles[String(run.config.dataPath)]) as Record<string, unknown>[]) : null;
  return { run, generation, spec, checks, canRun, rows, expected };
}

/** How the held-out answers of two runs compare, row by row: the same class, or for a number, the same to about three digits. */
export function predictionAgreement(original: ResearchRun, repeated: ResearchRun): { rows: number; agreement: number; exact: boolean } | null {
  if (original.predictions.length === 0 || repeated.predictions.length === 0) return null;
  const other = new Map(repeated.predictions.map((row) => [row.rowId, row]));
  const classification = original.classes.length > 0;
  let same = 0;
  let exact = original.predictions.length === repeated.predictions.length;
  for (const row of original.predictions) {
    const next = other.get(row.rowId);
    if (!next) {
      exact = false;
      continue;
    }
    if (classification ? next.predicted === row.predicted : Math.abs(next.predicted - row.predicted) <= Math.max(1e-6, 1e-3 * Math.abs(row.predicted))) same++;
    if (next.predicted !== row.predicted || next.scores.length !== row.scores.length || next.scores.some((score, i) => score !== row.scores[i])) exact = false;
  }
  return { rows: original.predictions.length, agreement: same / original.predictions.length, exact };
}

const sameNumbers = (a: Capsule, b: Capsule) => JSON.stringify([a.results.history, a.results.metrics]) === JSON.stringify([b.results.history, b.results.metrics]);

/** The verdict on a repeat of a Research run, from the two run records. */
export async function judgeResearchRuns(original: ResearchRun, repeated: ResearchRun): Promise<VerificationRecord> {
  const before = await capsuleOfResearchRun(original);
  const base = { id: newId("verification"), at: Date.now(), repeatedRunId: repeated.id, originalHash: before.hash };
  if (repeated.status !== "completed") {
    return { ...couldNotRun(repeated.diagnostic ?? `The repeat did not finish (${repeated.status}).`, TOLERANCES["similar-only"]), ...base, repeatedHash: null };
  }
  const after = await capsuleOfResearchRun(repeated);
  const answers = predictionAgreement(original, repeated);
  const verification = judge(before, after, {
    sameCode: original.codeHash === repeated.codeHash,
    predictions: answers ? { rows: answers.rows, agreement: answers.agreement } : null,
    sameOutputs: !!answers?.exact && sameNumbers(before, after),
  });
  return { ...verification, ...base, repeatedHash: after.hash };
}

/** Writes the verdict of a finished repeat beside the run it repeats. Null for a run that repeats nothing, or one still training. */
export async function recordResearchVerification(projectId: string, repeated: ResearchRun): Promise<VerificationRecord | null> {
  const originalId = repeated.environment.verifyOf;
  if (!originalId || repeated.status === "running" || repeated.status === "execution_unknown") return null;
  const original = (await listRuns(projectId)).find((item) => item.id === originalId);
  if (!original) return null;
  const record = await judgeResearchRuns(original, repeated);
  await saveVerification(projectId, originalId, record);
  return record;
}

/** Runs the repeat and records its verdict. A Python run that trains in segments is carried on until it has ended. */
export async function verifyResearchRun(
  plan: ResearchVerificationPlan,
  signal: AbortSignal,
  observe: { row: (row: ResearchRun["history"][number]) => void; text: (text: string) => void },
): Promise<{ run: ResearchRun; record: VerificationRecord | null }> {
  const { run, generation, spec } = plan;
  if (!plan.canRun || !generation || !spec) throw new Error(plan.checks.find((check) => check.state === "fail")?.detail ?? "This run cannot be done again from its record.");
  let repeated: ResearchRun;
  if (run.runtime.startsWith("native-")) {
    const { runNative } = await import("@/lib/research/execution/native");
    repeated = await runNative(generation, spec, run.mode, signal, observe.text, undefined, false, undefined, { config: run.config, verifyOf: run.id });
    const segments = Math.ceil(Number(run.config.epochs ?? 2) / 2) + 2;
    for (let segment = 0; segment < segments && repeated.status === "running" && repeated.environment.segmentState === "paused"; segment++) {
      signal.throwIfAborted();
      repeated = await runNative(generation, spec, run.mode, signal, observe.text, repeated);
    }
  } else {
    const { runBrowser } = await import("@/lib/research/execution/browser");
    repeated = await runBrowser(generation, spec, run.mode, signal, observe.row, plan.rows ?? undefined, undefined, { config: run.config, verifyOf: run.id });
  }
  return { run: repeated, record: await recordResearchVerification(run.projectId, repeated) };
}
