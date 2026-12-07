// The rules of schedules run without the Studio (docs/mvs/decisions.md D-26), with nothing of the page so they are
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

/** `domain::pipelines::files::FileState`: what the native clock saw and ran for a pipeline's file-arrival or dataset-version trigger (a pipeline has one trigger). */
export interface FileState {
    folder: string;
    pattern: string;
    seen: string[] | null;
    /** For a dataset-version trigger (docs/mvs/decisions.md D-39): the dataset the state was made for, and the version seen at the last look. */
    dataset: string;
    version: string | null;
    note: { at: number; status: string; message: string } | null;
}

/** The part of a dataset-version trigger these rules read (`PipelineTriggerConfig` of kind `datasetVersion`). */
export interface VersionTriggerLike {
    kind: string;
    enabled?: boolean;
    datasetId?: string;
    lastVersionId?: string;
    lastTriggeredAt?: number;
    lastMessage?: string;
}

/** The part of a file-arrival trigger these rules read (`PipelineTriggerConfig` of kind `fileArrival`). */
export interface FileTriggerLike {
    kind: string;
    enabled?: boolean;
    folder?: string;
    pattern?: string;
    seen?: string[];
    lastTriggeredAt?: number;
    lastMessage?: string;
}

/** Whether the state was made for the trigger as it is set now (another folder or pattern starts again). */
export const stateFits = (trigger: FileTriggerLike, state: FileState): boolean => state.folder === (trigger.folder ?? '') && state.pattern === (trigger.pattern ?? '');

/** The file-arrival trigger after what the native clock saw and ran, as the Studio's scheduler would have left it: the files seen then are seen now,
 *  and a run it made is the trigger's last. Null when there is nothing to take over (no such trigger, off, or a state of another setting). */
export function adoptedFileTrigger<T extends FileTriggerLike>(trigger: T | undefined | null, state: FileState | undefined): T | null {
    if (!trigger || !state || trigger.kind !== 'fileArrival' || !trigger.enabled || !stateFits(trigger, state)) return null;
    if (!state.seen && !state.note) return null;
    return { ...trigger, ...(state.seen ? { seen: state.seen } : {}), ...(state.note ? { lastTriggeredAt: state.note.at, lastMessage: state.note.message } : {}) };
}

/** Whether the state was made for the dataset the trigger watches now. */
export const versionStateFits = (trigger: VersionTriggerLike, state: FileState): boolean => state.dataset !== '' && state.dataset === (trigger.datasetId ?? '');

/** The dataset-version trigger after what the native clock saw and ran: the version it saw last is the one the trigger last saw, and a run it made is the trigger's
 *  last, so a version that came while no Studio module was open is not run again. Null when there is nothing to take over. */
export function adoptedVersionTrigger<T extends VersionTriggerLike>(trigger: T | undefined | null, state: FileState | undefined): T | null {
    if (!trigger || !state || trigger.kind !== 'datasetVersion' || !trigger.enabled || !versionStateFits(trigger, state)) return null;
    if (!state.version && !state.note) return null;
    return { ...trigger, ...(state.version ? { lastVersionId: state.version } : {}), ...(state.note ? { lastTriggeredAt: state.note.at, lastMessage: state.note.message } : {}) };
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
