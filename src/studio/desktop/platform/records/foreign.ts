// Records that come from a project folder this computer did not last write (someone else's folder, a copy, a
// folder another DLWAY wrote) are someone else's: nothing in them may start work by itself. docs/native-port/13
// step 1.
//
// Before such rows reach the working copy:
// - every pipeline trigger (schedule, new file, new dataset version) is switched off;
// - every "trusted" mark on a code step is removed, in drafts and in published revisions, so code has to be
//   reviewed and trusted again on this computer (the mark is only a hash of the code, which the folder supplies);
// - jobs that would start again by themselves (queued or running) are held until the person resumes them.
import type { Row } from './scope';

export interface Neutralized {
    schedules: number;
    trusted: number;
    jobs: number;
}

export const nothingNeutralized = (): Neutralized => ({ schedules: 0, trusted: 0, jobs: 0 });

/** A code step's trust mark: `{ codeHash, trustedAt }` (lib/pipelines/code/codeSnapshot.ts). */
const isTrustMark = (value: unknown): boolean => typeof value === 'object' && value !== null && 'codeHash' in value;

/** Removes every `trust` mark found anywhere in the value; returns how many. Walks plain objects and arrays only. */
function dropTrust(value: unknown, depth = 0): number {
    if (depth > 40 || typeof value !== 'object' || value === null) return 0;
    let removed = 0;
    if (Array.isArray(value)) {
        for (const item of value) removed += dropTrust(item, depth + 1);
        return removed;
    }
    const record = value as Record<string, unknown>;
    if ('trust' in record && isTrustMark(record.trust)) {
        delete record.trust;
        removed += 1;
    }
    for (const child of Object.values(record)) removed += dropTrust(child, depth + 1);
    return removed;
}

const HELD_NOTE = 'Held because this project folder came from another copy or another computer. Resume runs it.';

/** Changes the row in place so it cannot start work by itself; counts what it changed into `seen`. */
export function neutralizeForeignRow(store: string, row: Row, seen: Neutralized): void {
    if (store === 'pipelineDefinitions') {
        const trigger = row.trigger as { enabled?: boolean } | undefined;
        if (trigger && typeof trigger === 'object' && trigger.enabled !== false) {
            row.trigger = { ...trigger, enabled: false, lastMessage: 'Turned off because this project folder came from another copy or another computer.' };
            seen.schedules += 1;
        }
        seen.trusted += dropTrust(row.draft);
        return;
    }
    if (store === 'pipelineRevisions') {
        seen.trusted += dropTrust(row.nodes);
        return;
    }
    if (store === 'jobs') {
        const state = row.state;
        if ((state === 'queued' || state === 'running') && row.pause !== 'paused') {
            const logs = Array.isArray(row.logs) ? row.logs : [];
            row.state = 'queued';
            row.pause = 'paused';
            row.logs = [...logs, { timestamp: Date.now(), level: 'info', message: HELD_NOTE }];
            seen.jobs += 1;
        }
    }
}

/** What to tell the person, or null when nothing was changed. */
export function describeNeutralized(seen: Neutralized): string | null {
    const parts: string[] = [];
    if (seen.schedules > 0) parts.push(`${seen.schedules} pipeline schedule${seen.schedules === 1 ? ' was' : 's were'} turned off`);
    if (seen.trusted > 0) parts.push(`${seen.trusted} code step${seen.trusted === 1 ? '' : 's'} must be reviewed and trusted again before ${seen.trusted === 1 ? 'it runs' : 'they run'}`);
    if (seen.jobs > 0) parts.push(`${seen.jobs} waiting job${seen.jobs === 1 ? ' is' : 's are'} held until you resume ${seen.jobs === 1 ? 'it' : 'them'}`);
    if (parts.length === 0) return null;
    return `This project folder came from another copy or another computer, so nothing in it runs by itself: ${parts.join('; ')}.`;
}
