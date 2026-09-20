// Pure helpers factored out of useModuleJob.ts / JobConsole.tsx so the
// ring-buffer and formatting logic is unit-testable without React.

/** Appends `next` to `prev`, keeping only the last `max` entries. */
export function appendCapped<T>(prev: T[], next: T[], max: number): T[] {
    const appended = [...prev, ...next];
    return appended.length > max ? appended.slice(appended.length - max) : appended;
}

/** Formats a millisecond duration as "m:ss". */
export function formatElapsed(ms: number): string {
    const secs = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
}
