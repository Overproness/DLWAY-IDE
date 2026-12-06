// Schedules run without the Studio (docs/native-port/17 step J5). A plan carries the times its pipeline's schedule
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
import { adoptedTrigger, isTimed, scheduleOf as scheduleWith, type ClockState } from './nativeScheduleRules';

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
