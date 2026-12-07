// Schedules run without the Studio (docs/mvs/decisions.md D-26). A plan carries the times its pipeline's schedule
// comes due, worked out here with the web's own rules (time zones, business calendars, cron), so the native clock
// (src-tauri/src/domain/pipelines/clock.rs) runs it at those times while this frame's scheduler is not running. When
// the scheduler starts, it first adopts what the native clock ran, so a time run there is not run again here. The
// rules themselves are in nativeScheduleRules.ts.
import { invoke } from '@tauri-apps/api/core';
import { nextCronOccurrence, parseCron } from '@/lib/pipelines/cron';
import { nextCronIn, nextDailyIn, nextIntervalIn } from '@/lib/pipelines/schedule';
import { nextDailyOccurrence } from '@/lib/pipelines/triggers';
import type { PipelineTriggerConfig, TimedTriggerConfig } from '@/lib/pipelines/types';
import type { PlanSchedule } from './nativePlanLowering';
import { adoptedFileTrigger, adoptedTrigger, adoptedVersionTrigger, isTimed, scheduleOf as scheduleWith, stateFits, versionStateFits, type ClockState, type FileState } from './nativeScheduleRules';

/** When a timed trigger comes due next after `now`, as `nextTime` in lib/pipelines/runtime/scheduler.ts (not exported there). */
export function nextTime(trigger: PipelineTriggerConfig, now: number): number | null {
    if (!isTimed(trigger)) return null;
    const timed = trigger as TimedTriggerConfig;
    const options = timed.timeZone || timed.calendar ? { timeZone: timed.timeZone || undefined, calendar: timed.calendar } : null;
    if (timed.kind === 'daily') return options ? nextDailyIn(timed.atMinutes, now, options) : nextDailyOccurrence(timed.atMinutes, now);
    if (timed.kind === 'interval') return options ? nextIntervalIn(timed.everyMinutes, now, options) : now + timed.everyMinutes * 60_000;
    const parsed = parseCron(timed.expression);
    if (!parsed.ok) return null;
    return options ? nextCronIn(parsed.spec, now, options) : nextCronOccurrence(parsed.spec, now);
}

/** The times a pipeline's enabled timed trigger comes due; null for any other trigger. */
export const scheduleOf = (trigger: PipelineTriggerConfig | undefined): PlanSchedule | null => scheduleWith(trigger, nextTime);

/** Moves each schedule the native clock ran (or skipped) past that time, before this frame's scheduler looks. */
export async function adoptNativeRuns(root: string, projectId: string): Promise<number> {
    const states = await invoke<Record<string, ClockState>>('pipelines_native_clock', { root });
    if (Object.keys(states).length === 0) return 0;
    const { listDefinitionsByProject, setTrigger } = await import('@/lib/pipelines/definitions/revisionStore');
    let adopted = 0;
    for (const definition of await listDefinitionsByProject(projectId)) {
        const trigger = definition.trigger;
        const moved = adoptedTrigger(trigger, states[definition.id], nextTime);
        if (!trigger || !moved || !('nextDueAt' in trigger)) continue;
        // Only if no one changed the schedule meanwhile.
        const due = trigger.nextDueAt;
        await setTrigger(definition.id, moved, { onlyIf: (current) => !!current && 'nextDueAt' in current && current.nextDueAt === due });
        adopted += 1;
    }
    return adopted;
}

/** Takes over what the native clock saw and ran for file-arrival triggers (docs/mvs/decisions.md D-30): the files it saw are seen, its last run is the trigger's
 *  last, so a file that arrived while no Studio module was open is not run again. The same for dataset-version triggers (D-39): the version it saw last is the
 *  one the trigger last saw. What Rust kept is cleared once it is taken, or if it was for another setting. */
export async function adoptNativeFiles(root: string, projectId: string): Promise<number> {
    const states = await invoke<Record<string, FileState>>('pipelines_native_files', { root });
    if (Object.keys(states).length === 0) return 0;
    const { listDefinitionsByProject, setTrigger } = await import('@/lib/pipelines/definitions/revisionStore');
    let adopted = 0;
    const definitions = await listDefinitionsByProject(projectId);
    for (const [pipelineId, state] of Object.entries(states)) {
        const trigger = definitions.find((d) => d.id === pipelineId)?.trigger;
        let moved = false;
        let fits = false;
        if (trigger?.kind === 'fileArrival') {
            fits = stateFits(trigger, state);
            const taken = adoptedFileTrigger(trigger, state);
            if (taken) {
                const before = JSON.stringify(trigger.seen ?? null);
                // Only if no one changed the trigger meanwhile.
                await setTrigger(pipelineId, taken, { onlyIf: (current) => !!current && current.kind === 'fileArrival' && stateFits(current, state) && JSON.stringify(current.seen ?? null) === before });
                moved = true;
                adopted += 1;
            }
        } else if (trigger?.kind === 'datasetVersion') {
            fits = versionStateFits(trigger, state);
            const taken = adoptedVersionTrigger(trigger, state);
            if (taken) {
                const before = trigger.lastVersionId ?? null;
                await setTrigger(pipelineId, taken, { onlyIf: (current) => !!current && current.kind === 'datasetVersion' && versionStateFits(current, state) && (current.lastVersionId ?? null) === before });
                moved = true;
                adopted += 1;
            }
        }
        // Taken, or kept for a trigger that is not there (any more) or was set to something else: either way it is not wanted again.
        if (!trigger || moved || !fits) await invoke('pipelines_native_files_taken', { root, pipelineId });
    }
    return adopted;
}
