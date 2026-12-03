// Automatic runs, honestly scoped (plan §11): a pipeline can run on an interval, daily at a time, on a
// cron schedule, or when a dataset gets a new version, but ONLY while its project is open in this browser
// tab — nothing runs while the browser is closed. What was due while the tab was away runs once when the
// project is open again (no backfill of every missed time), unless the schedule is set to skip missed times. Runs use the PUBLISHED revision; an overlapping trigger is
// skipped, never queued; and only the tab holding the project lock ever starts one.
//
// `schedulerTick` is the decision, written against injected dependencies so it is tested without
// timers; `startPipelineScheduler` wires the real ones and drives it.

import { getActiveProjectId, getAsset, getProjectLockState, subscribeProject } from "@/lib/project-store";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { listDefinitionsByProject, setTrigger } from "../definitions/revisionStore";
import { queryRunsByProject } from "../runs/store";
import { stableStringify } from "@/lib/stableStringify";
import { nextCronOccurrence, parseCron } from "../cron";
import { nextDailyOccurrence } from "../triggers";
import { nextCronIn, nextDailyIn, nextIntervalIn } from "../schedule";
import type { PipelineDefinition, PipelineRunStatus, PipelineTriggerConfig, TimedTriggerConfig } from "../types";
import { accessProjectFolder, listFilesIn } from "../portability/projectFolder";
import { parseFolderPath } from "../portability/folderPath";
import { matchesPattern } from "../filePattern";
import { hasActiveRuns, startRun, type StartRunInput, type StartRunResult } from "./coordinator";

export const SCHEDULER_TICK_MS = 30_000;
/**
 * A schedule counts as due this close before its time. A timer fires when it fires: a tick that lands a few milliseconds before a schedule's time is not "late" — it is the tick that
 * was meant for it, and without this the schedule waits a whole extra tick (an "every minute" schedule was running every 90 seconds, seen in a real browser).
 */
export const DUE_SLACK_MS = 2_000;

/** How late a scheduled time can be picked up and still count as on time. Later than this, the time was MISSED
 *  (the tab was closed or the machine asleep), and a schedule set to skip missed runs doesn't run it. */
export const MISSED_GRACE_MS = 5 * 60_000;

const ACTIVE: ReadonlySet<PipelineRunStatus> = new Set(["queued", "validating", "running", "cancelling"]);

export interface SchedulerDeps {
  now(): number;
  activeProjectId(): string | null;
  isLeader(): boolean;
  /** This tab is executing a run of its own. */
  runInFlightHere(): boolean;
  listDefinitions(projectId: string): Promise<PipelineDefinition[]>;
  /** Definition ids with a run in progress (any tab). */
  activeDefinitionIds(projectId: string): Promise<Set<string>>;
  startRun(input: StartRunInput): Promise<StartRunResult>;
  saveTrigger(definitionId: string, trigger: PipelineTriggerConfig): Promise<void>;
  /** The dataset's newest version, its parent, and whether a pipeline wrote it; null when the dataset is unknown. */
  newestVersion(projectId: string, datasetId: string): { versionId: string; parentVersionId: string | null; writtenByPipeline: boolean } | null;
  /** The names of the files in a folder of the project folder (paths from its root); null when the folder can't be looked into (no project folder open, no permission). */
  listFiles?(projectId: string, folder: string): Promise<string[] | null>;
}

export interface TickResult {
  started: string[];
  skipped: { definitionId: string; reason: string }[];
}

/** One pass: starts every automatic run that is due. Returns what it did, for tests and diagnostics. */
export async function schedulerTick(deps: SchedulerDeps): Promise<TickResult> {
  const result: TickResult = { started: [], skipped: [] };
  const projectId = deps.activeProjectId();
  if (!projectId || !deps.isLeader() || deps.runInFlightHere()) return result;

  const now = deps.now();
  const definitions = (await deps.listDefinitions(projectId)).filter((d) => !d.archived && d.trigger?.enabled);
  if (definitions.length === 0) return result;
  const busy = await deps.activeDefinitionIds(projectId);

  for (const definition of definitions) {
    const trigger = definition.trigger!;
    let due = false;
    let nextTrigger: PipelineTriggerConfig = trigger;

    let fileParameters: Record<string, string> | undefined;
    let arrived: string[] = [];
    if (trigger.kind === "fileArrival") {
      const names = deps.listFiles ? await deps.listFiles(projectId, trigger.folder) : null;
      if (names === null) {
        result.skipped.push({ definitionId: definition.id, reason: "The project folder can't be looked into (open it in the Code view, and allow access)." });
        continue;
      }
      const matching = names.filter((n) => matchesPattern(trigger.pattern, n.split("/").pop() ?? n));
      if (trigger.seen === undefined) {
        // the first look only notes what is there: files that were already in the folder start nothing
        await deps.saveTrigger(definition.id, { ...trigger, seen: matching });
        continue;
      }
      arrived = matching.filter((n) => !trigger.seen!.includes(n));
      // a file that is gone is forgotten, so putting it back counts as arriving again
      if (arrived.length === 0) {
        if (matching.length !== trigger.seen.length || matching.some((n, i) => n !== trigger.seen![i])) await deps.saveTrigger(definition.id, { ...trigger, seen: matching });
        continue;
      }
      nextTrigger = { ...trigger, seen: matching };
      if (trigger.fileParameter) fileParameters = { [trigger.fileParameter]: arrived[0] };
      due = true;
    } else if (trigger.kind !== "datasetVersion") {
      const dueAt = trigger.nextDueAt ?? now;
      due = now >= dueAt - DUE_SLACK_MS;
      if (due && trigger.catchUp === "skip" && now - dueAt > MISSED_GRACE_MS) {
        // Passed while nothing was running, and this schedule doesn't make those up: move on to the next one.
        await deps.saveTrigger(definition.id, skipMissed(trigger, now));
        result.skipped.push({ definitionId: definition.id, reason: "Its time passed while DLWAY wasn't running." });
        continue;
      }
    } else {
      const newest = deps.newestVersion(projectId, trigger.datasetId);
      if (!newest) {
        result.skipped.push({ definitionId: definition.id, reason: "The dataset it watches no longer exists." });
        continue;
      }
      if (trigger.lastVersionId === undefined || newest.versionId === trigger.lastVersionId) {
        if (trigger.lastVersionId === undefined) await deps.saveTrigger(definition.id, { ...trigger, lastVersionId: newest.versionId });
        continue;
      }
      // A new version. One a pipeline itself wrote, directly on top of the last version seen, never
      // starts a run (a pipeline feeding its own trigger would loop); it is just noted. A pipeline's
      // version stacked on someone else's upload still counts as new data.
      nextTrigger = { ...trigger, lastVersionId: newest.versionId };
      if (newest.writtenByPipeline && newest.parentVersionId === trigger.lastVersionId) {
        await deps.saveTrigger(definition.id, nextTrigger);
        continue;
      }
      due = true;
    }
    if (!due) continue;

    if (!definition.publishedRevisionId) {
      result.skipped.push({ definitionId: definition.id, reason: "It has not been published yet." });
      await deps.saveTrigger(definition.id, advance(nextTrigger, now, "Not run, publish the pipeline first."));
      continue;
    }
    if (busy.has(definition.id)) {
      result.skipped.push({ definitionId: definition.id, reason: "A run is already in progress." });
      continue; // stays due: it runs at the next tick after the current run ends
    }

    const started = await deps.startRun({
      projectId,
      revisionId: definition.publishedRevisionId,
      parameterValues: { ...trigger.parameterValues, ...fileParameters },
      triggerContext: { kind: trigger.kind === "datasetVersion" ? "datasetVersionEvent" : trigger.kind === "fileArrival" ? "fileArrival" : trigger.kind, scheduled: true, ...(arrived.length > 0 ? { files: arrived } : {}) },
    });
    if (started.ok) {
      result.started.push(definition.id);
      await deps.saveTrigger(definition.id, advance(nextTrigger, now, "Started."));
      // One automatic run at a time per tick: the next pipeline waits, so heavy steps never pile up.
      break;
    }
    result.skipped.push({ definitionId: definition.id, reason: started.issues[0]?.message ?? "It could not start." });
    await deps.saveTrigger(definition.id, advance(nextTrigger, now, `Could not start: ${started.issues[0]?.message ?? "validation failed"}`));
  }
  return result;
}

/** When a timed trigger comes due next after `now`; null when it never will (a cron expression that stopped making sense). */
function nextTime(trigger: TimedTriggerConfig, now: number): number | null {
  // a zone or a calendar changes when it comes due; without either, the clock of this computer as before
  const options = trigger.timeZone || trigger.calendar ? { timeZone: trigger.timeZone || undefined, calendar: trigger.calendar } : null;
  if (trigger.kind === "daily") return options ? nextDailyIn(trigger.atMinutes, now, options) : nextDailyOccurrence(trigger.atMinutes, now);
  if (trigger.kind === "interval") return options ? nextIntervalIn(trigger.everyMinutes, now, options) : now + trigger.everyMinutes * 60_000;
  const parsed = parseCron(trigger.expression);
  if (!parsed.ok) return null;
  return options ? nextCronIn(parsed.spec, now, options) : nextCronOccurrence(parsed.spec, now);
}

/** A timed trigger moved past a time it didn't run, without counting as having run. */
function skipMissed(trigger: TimedTriggerConfig, now: number): PipelineTriggerConfig {
  const next = nextTime(trigger, now);
  return next === null
    ? { ...trigger, enabled: false, lastMessage: "Stopped, this schedule never comes due again." }
    : { ...trigger, nextDueAt: next, lastMessage: "Skipped, its time passed while DLWAY wasn't running." };
}

/** The trigger after an attempt: a schedule moves to its next time, and the outcome is remembered. */
function advance(trigger: PipelineTriggerConfig, now: number, message: string): PipelineTriggerConfig {
  if (trigger.kind === "datasetVersion" || trigger.kind === "fileArrival") return { ...trigger, lastTriggeredAt: now, lastMessage: message };
  const next = nextTime(trigger, now);
  return next === null
    ? { ...trigger, lastTriggeredAt: now, enabled: false, lastMessage: `${message} This schedule never comes due again, so it is now off.` }
    : { ...trigger, lastTriggeredAt: now, nextDueAt: next, lastMessage: message };
}

/** Whether two triggers are the same setting (bookkeeping fields aside). */
export function sameTarget(current: PipelineTriggerConfig | undefined, next: PipelineTriggerConfig): boolean {
  if (!current || !current.enabled || current.kind !== next.kind) return false;
  // Values for the runs and the catch-up choice are part of what the person set: changed meanwhile, the bookkeeping backs off.
  if (stableStringify(current.parameterValues ?? {}) !== stableStringify(next.parameterValues ?? {})) return false;
  if (current.kind === "fileArrival") {
    const other = next as typeof current;
    return current.folder === other.folder && (current.pattern ?? "") === (other.pattern ?? "") && (current.fileParameter ?? "") === (other.fileParameter ?? "");
  }
  if (current.kind !== "datasetVersion" && current.catchUp !== (next as typeof current).catchUp) return false;
  if (current.kind !== "datasetVersion" && (current.timeZone ?? "") !== ((next as typeof current).timeZone ?? "")) return false;
  if (current.kind !== "datasetVersion" && stableStringify(current.calendar ?? null) !== stableStringify((next as typeof current).calendar ?? null)) return false;
  if (current.kind === "daily") return current.atMinutes === (next as typeof current).atMinutes;
  if (current.kind === "cron") return current.expression === (next as typeof current).expression;
  return current.kind === "interval" ? current.everyMinutes === (next as typeof current).everyMinutes : current.datasetId === (next as typeof current).datasetId;
}

export function realDeps(): SchedulerDeps {
  return {
    now: () => Date.now(),
    activeProjectId: () => getActiveProjectId(),
    isLeader: () => getProjectLockState() === "leader",
    runInFlightHere: () => hasActiveRuns(),
    listDefinitions: (projectId) => listDefinitionsByProject(projectId),
    activeDefinitionIds: async (projectId) => new Set((await queryRunsByProject(projectId)).filter((r) => ACTIVE.has(r.status)).map((r) => r.definitionId)),
    startRun,
    // The scheduler's own bookkeeping never overrides a schedule the user changed or removed while a
    // run was starting: it only applies to the trigger it was working from.
    saveTrigger: async (definitionId, trigger) => {
      await setTrigger(definitionId, trigger, { onlyIf: (current) => sameTarget(current, trigger) });
    },
    listFiles: async (projectId, folder) => {
      const parsed = parseFolderPath(folder);
      if (!parsed.ok) return null;
      try {
        const access = await accessProjectFolder(projectId, { prompt: false });
        if (!access.ok) return null;
        return (await listFilesIn(access.root, parsed.segments)).map((name) => [...parsed.segments, name].join("/"));
      } catch {
        return null;
      }
    },
    newestVersion: (projectId, datasetId) => {
      const dataset = useDatasetStore.getState().datasets[datasetId];
      if (!dataset || dataset.deletedAt) return null;
      const versionAsset = getAsset(dataset.currentVersionId, projectId);
      const version = useDatasetStore.getState().versions[dataset.currentVersionId];
      return {
        versionId: dataset.currentVersionId,
        parentVersionId: version?.parentVersionId ?? null,
        writtenByPipeline: typeof versionAsset?.metadata?.pipelineRunId === "string",
      };
    },
  };
}

/** Starts the scheduler: a pass every 30 s, and one shortly after the project changes (so a dataset
 *  trigger reacts to a new version within seconds). Idempotent; returns the stop function. */
let stopScheduler: (() => void) | null = null;

export function startPipelineScheduler(): () => void {
  if (stopScheduler) return stopScheduler;
  // The settings the engine reads (how many runs to keep, retry defaults) come from this browser's storage.
  void import("../settings").then((m) => m.loadPipelineSettings()).catch(() => {});
  const deps = realDeps();
  let running = false;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await import("../adapters");
      await schedulerTick(deps);
    } catch (err) {
      console.warn("Pipeline scheduler pass failed:", err);
    } finally {
      running = false;
    }
  };
  const interval = setInterval(() => void tick(), SCHEDULER_TICK_MS);
  // The first pass waits a little so the project store and datasets have loaded.
  const first = setTimeout(() => void tick(), 5_000);
  const unsubscribe = subscribeProject(() => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void tick(), 2_000);
  });
  stopScheduler = () => {
    clearInterval(interval);
    clearTimeout(first);
    if (debounce) clearTimeout(debounce);
    unsubscribe();
    stopScheduler = null;
  };
  return stopScheduler;
}
