// The rules of schedules run without the Studio (docs/native-port/17 step J5), with nothing of the page so they are
// tested on their own; nativeSchedule.ts gives them the web's own `nextTime` (time zones, business calendars, cron).
import type { PlanSchedule } from './nativePlanLowering';

/** The part of a pipeline trigger these rules read (`PipelineTriggerConfig` in lib/pipelines/types.ts). */
export interface TriggerLike {
    kind: string;
    enabled?: boolean;
    nextDueAt?: number;
    everyMinutes?: number;
    timeZone?: string;
    calendar?: unknown;
    catchUp?: 'once' | 'skip';
    lastTriggeredAt?: number;
    lastMessage?: string;
}

/** `domain::pipelines::clock::ClockState`: what the native clock last did for a pipeline. */
export interface ClockState {
    lastDueAt: number;
    lastRunAt: number;
    lastStatus: string;
    lastMessage: string;
}

/** When a timed trigger comes due next after a time; null when it never will. */
export type NextTime<T> = (trigger: T, after: number) => number | null;

const DAY = 86_400_000;
/** At most this many times, and none further ahead than this; a plain interval goes on in Rust past them. */
export const MAX_TIMES = 1_000;
export const AHEAD = 31 * DAY;

export const isTimed = (trigger: TriggerLike | undefined | null): boolean =>
    !!trigger && (trigger.kind === 'daily' || trigger.kind === 'interval' || trigger.kind === 'cron');

/** The times an enabled timed trigger comes due, from its next due time; null for any other trigger. */
export function scheduleOf<T extends TriggerLike>(trigger: T | undefined | null, nextTime: NextTime<T>): PlanSchedule | null {
    if (!trigger || !isTimed(trigger) || !trigger.enabled || typeof trigger.nextDueAt !== 'number') return null;
    const first = trigger.nextDueAt;
    const dueTimes = [first];
    for (let at = first; dueTimes.length < MAX_TIMES; ) {
        const next = nextTime(trigger, at);
        if (next === null || next <= at || next > first + AHEAD) break;
        dueTimes.push(next);
        at = next;
    }
    const plainInterval = trigger.kind === 'interval' && !trigger.timeZone && !trigger.calendar && typeof trigger.everyMinutes === 'number';
    return { dueTimes, ...(plainInterval ? { everyMs: trigger.everyMinutes! * 60_000 } : {}), catchUp: trigger.catchUp === 'skip' ? 'skip' : 'once' };
}

/** The trigger after what the native clock did, as the Studio's scheduler would have left it; null when the native
 *  clock did nothing at or after the trigger's next due time (so there is nothing to take over). */
export function adoptedTrigger<T extends TriggerLike>(trigger: T | undefined | null, state: ClockState | undefined, nextTime: NextTime<T>): T | null {
    if (!trigger || !state || !isTimed(trigger) || !trigger.enabled || typeof trigger.nextDueAt !== 'number' || state.lastDueAt < trigger.nextDueAt) return null;
    const ran = state.lastStatus !== 'skipped';
    const next = nextTime(trigger, Math.max(state.lastRunAt, state.lastDueAt));
    const bookkeeping = ran ? { lastTriggeredAt: state.lastRunAt } : {};
    return next === null
        ? { ...trigger, ...bookkeeping, enabled: false, lastMessage: `${state.lastMessage} This schedule never comes due again, so it is now off.` }
        : { ...trigger, ...bookkeeping, nextDueAt: next, lastMessage: state.lastMessage };
}
