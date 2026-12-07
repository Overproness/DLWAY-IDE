import { describe, expect, it } from 'vitest';
import { AHEAD, adoptedFileTrigger, adoptedTrigger, adoptedVersionTrigger, MAX_TIMES, scheduleOf, stateFits, versionStateFits, type ClockState, type FileState, type FileTriggerLike, type TriggerLike, type VersionTriggerLike } from '../nativeScheduleRules';

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 11, 6, 9, 0);
/** A plain interval, as the Studio's scheduler counts it without a zone or calendar. */
const every = (trigger: TriggerLike, after: number) => after + (trigger.everyMinutes ?? 0) * MINUTE;
const interval = (extra: Partial<TriggerLike> = {}): TriggerLike => ({ kind: 'interval', enabled: true, everyMinutes: 60, nextDueAt: T0, ...extra });

describe('the times a plan carries', () => {
    it('lists a schedule from its next due time, a month ahead', () => {
        const s = scheduleOf(interval(), every)!;
        expect(s.dueTimes[0]).toBe(T0);
        expect(s.dueTimes[1]).toBe(T0 + 60 * MINUTE);
        expect(s.dueTimes.at(-1)!).toBeLessThanOrEqual(T0 + AHEAD);
        expect(s.dueTimes.length).toBe(31 * 24 + 1);
        expect(s.everyMs).toBe(60 * MINUTE);
        expect(s.catchUp).toBe('once');
    });

    it('stops at a thousand times; Rust goes on from there for a plain interval only', () => {
        const s = scheduleOf(interval({ everyMinutes: 1 }), every)!;
        expect(s.dueTimes.length).toBe(MAX_TIMES);
        expect(s.everyMs).toBe(MINUTE);
        const zoned = scheduleOf(interval({ everyMinutes: 1, timeZone: 'Europe/Berlin' }), every)!;
        expect(zoned.everyMs).toBeUndefined();
        const daily = scheduleOf({ kind: 'daily', enabled: true, nextDueAt: T0, catchUp: 'skip' }, (_t, after) => after + 1_440 * MINUTE)!;
        expect(daily.everyMs).toBeUndefined();
        expect(daily.catchUp).toBe('skip');
    });

    it('has none for a schedule that is off, has no time yet, or is not timed', () => {
        expect(scheduleOf(interval({ enabled: false }), every)).toBeNull();
        expect(scheduleOf(interval({ nextDueAt: undefined }), every)).toBeNull();
        expect(scheduleOf({ kind: 'fileArrival', enabled: true }, every)).toBeNull();
        expect(scheduleOf(undefined, every)).toBeNull();
        // A cron expression that never comes due again: just its next time.
        expect(scheduleOf({ kind: 'cron', enabled: true, nextDueAt: T0 }, () => null)!.dueTimes).toEqual([T0]);
    });
});

describe('taking over what the native clock did', () => {
    const ran: ClockState = { lastDueAt: T0, lastRunAt: T0 + 400, lastStatus: 'succeeded', lastMessage: 'Ran without the Studio: saved out/a.csv.' };

    it('moves the schedule past the time it ran, as the Studio would have', () => {
        expect(adoptedTrigger(interval(), ran, every)).toEqual(interval({ nextDueAt: T0 + 400 + 60 * MINUTE, lastTriggeredAt: T0 + 400, lastMessage: ran.lastMessage }));
        // Missed times run once, for the latest.
        const late = { ...ran, lastDueAt: T0 + 120 * MINUTE, lastRunAt: T0 + 150 * MINUTE };
        expect(adoptedTrigger(interval(), late, every)!.nextDueAt).toBe(T0 + 210 * MINUTE);
    });

    it('does not count a skipped time as a run', () => {
        const skipped = { ...ran, lastStatus: 'skipped', lastMessage: 'Skipped, its time passed while DLWAY wasn’t running.' };
        const moved = adoptedTrigger(interval({ lastTriggeredAt: 5 }), skipped, every)!;
        expect(moved.lastTriggeredAt).toBe(5);
        expect(moved.lastMessage).toBe(skipped.lastMessage);
    });

    it('leaves alone a schedule it did nothing for since its next time', () => {
        expect(adoptedTrigger(interval({ nextDueAt: T0 + MINUTE }), ran, every)).toBeNull();
        expect(adoptedTrigger(interval({ enabled: false }), ran, every)).toBeNull();
        expect(adoptedTrigger(interval(), undefined, every)).toBeNull();
        expect(adoptedTrigger({ kind: 'datasetVersion', enabled: true }, ran, every)).toBeNull();
    });

    it('turns off a schedule that never comes due again', () => {
        const moved = adoptedTrigger<TriggerLike>({ kind: 'cron', enabled: true, nextDueAt: T0 }, ran, () => null)!;
        expect(moved.enabled).toBe(false);
        expect(moved.lastMessage).toContain('never comes due again');
    });
});

describe('taking over what the native clock saw and ran for a file trigger', () => {
    const trigger = (extra: Partial<FileTriggerLike> = {}): FileTriggerLike => ({ kind: 'fileArrival', enabled: true, folder: 'incoming', pattern: '*.csv', seen: ['incoming/a.csv'], ...extra });
    const state = (extra: Partial<FileState> = {}): FileState => ({
        folder: 'incoming',
        pattern: '*.csv',
        seen: ['incoming/a.csv', 'incoming/b.csv'],
        dataset: '',
        version: null,
        note: { at: T0, status: 'succeeded', message: 'Ran without the Studio for incoming/b.csv: saved out/b.csv.' },
        ...extra,
    });

    it('marks the files it saw as seen and notes its last run, as the Studio would have left the trigger', () => {
        expect(adoptedFileTrigger(trigger(), state())).toEqual(trigger({ seen: ['incoming/a.csv', 'incoming/b.csv'], lastTriggeredAt: T0, lastMessage: 'Ran without the Studio for incoming/b.csv: saved out/b.csv.' }));
        // A look that ran nothing still moves what is seen (a file that was added, or one that went).
        expect(adoptedFileTrigger(trigger(), state({ note: null, seen: [] }))).toEqual(trigger({ seen: [] }));
        // A run with nothing new to say about what is seen.
        expect(adoptedFileTrigger(trigger(), state({ seen: null }))).toEqual(trigger({ lastTriggeredAt: T0, lastMessage: expect.any(String) as unknown as string }));
    });

    it('leaves a trigger alone that is off, is not a file trigger, was set to something else since, or has nothing to take over', () => {
        expect(adoptedFileTrigger(trigger({ enabled: false }), state())).toBeNull();
        expect(adoptedFileTrigger({ kind: 'daily', enabled: true }, state())).toBeNull();
        expect(adoptedFileTrigger(trigger({ folder: 'other' }), state())).toBeNull();
        expect(adoptedFileTrigger(trigger({ pattern: '' }), state())).toBeNull();
        expect(adoptedFileTrigger(trigger(), state({ seen: null, note: null }))).toBeNull();
        expect(adoptedFileTrigger(trigger(), undefined)).toBeNull();
        expect(adoptedFileTrigger(undefined, state())).toBeNull();
        expect(stateFits(trigger({ pattern: undefined }), state({ pattern: '' }))).toBe(true);
    });
});

describe('taking over what the native clock saw and ran for a dataset-version trigger', () => {
    const trigger = (extra: Partial<VersionTriggerLike> = {}): VersionTriggerLike => ({ kind: 'datasetVersion', enabled: true, datasetId: 'd1', lastVersionId: 'v2', ...extra });
    const state = (extra: Partial<FileState> = {}): FileState => ({
        folder: '',
        pattern: '',
        seen: null,
        dataset: 'd1',
        version: 'v3',
        note: { at: T0, status: 'succeeded', message: 'Ran without the Studio for the new version of its dataset: saved out/sales-v3.csv.' },
        ...extra,
    });

    it('marks the version it saw last as seen and notes its last run', () => {
        expect(adoptedVersionTrigger(trigger(), state())).toEqual(trigger({ lastVersionId: 'v3', lastTriggeredAt: T0, lastMessage: 'Ran without the Studio for the new version of its dataset: saved out/sales-v3.csv.' }));
        // A look that ran nothing still moves the version seen (the first look, or one a pipeline wrote on top of the last).
        expect(adoptedVersionTrigger(trigger(), state({ note: null }))).toEqual(trigger({ lastVersionId: 'v3' }));
        // A run it could not make is noted, and the version stays as the Studio had it.
        expect(adoptedVersionTrigger(trigger(), state({ version: null, note: { at: T0, status: 'failed', message: 'A new version (v3) came, and a run without the Studio cannot read it.' } }))).toEqual(
            trigger({ lastTriggeredAt: T0, lastMessage: 'A new version (v3) came, and a run without the Studio cannot read it.' }),
        );
    });

    it('leaves a trigger alone that is off, is not a version trigger, watches another dataset, or has nothing to take over', () => {
        expect(adoptedVersionTrigger(trigger({ enabled: false }), state())).toBeNull();
        expect(adoptedVersionTrigger({ kind: 'fileArrival', enabled: true }, state())).toBeNull();
        expect(adoptedVersionTrigger(trigger({ datasetId: 'd2' }), state())).toBeNull();
        expect(adoptedVersionTrigger(trigger(), state({ version: null, note: null }))).toBeNull();
        expect(adoptedVersionTrigger(trigger(), undefined)).toBeNull();
        expect(adoptedVersionTrigger(undefined, state())).toBeNull();
        // The state of a file trigger (no dataset) is not a version trigger's.
        expect(versionStateFits(trigger(), state({ dataset: '' }))).toBe(false);
        expect(versionStateFits(trigger(), state())).toBe(true);
    });
});
