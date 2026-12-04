// Commands Rust refuses because a folder is not trusted (docs/native-port/13 step 2) come back as
// `untrusted|<folder>|<message>`. Kept apart from ipc.ts, which wraps every invoke with `trustAware`.

/** A command Rust refused because the folder is not trusted: `untrusted|<folder>|<message>`. */
export function parseUntrusted(error: unknown): { folder: string; message: string } | null {
    const text = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
    if (!text.startsWith('untrusted|')) return null;
    const rest = text.slice('untrusted|'.length);
    const split = rest.indexOf('|');
    if (split < 0) return { folder: '', message: rest };
    return { folder: rest.slice(0, split), message: rest.slice(split + 1) };
}

/** Event on `window` when a refusal came back, so the IDE can show its trust banner: detail = the folder. */
export const UNTRUSTED_EVENT = 'dlway:untrusted';

/**
 * Wraps an invoke: a refusal for want of trust is announced (UNTRUSTED_EVENT on the IDE window) and rethrown as
 * the plain message, so screens show a sentence and not the code.
 */
export function trustAware<F extends (...args: never[]) => Promise<unknown>>(call: F): F {
    return ((...args: Parameters<F>) =>
        call(...args).catch((error: unknown) => {
            const refused = parseUntrusted(error);
            if (!refused) throw error;
            try {
                const top = window.parent !== window ? window.parent : window;
                top.dispatchEvent(new CustomEvent(UNTRUSTED_EVENT, { detail: refused.folder }));
            } catch {
                // A frame of another origin cannot reach its parent; the message still says what to do.
            }
            throw refused.message;
        })) as F;
}
