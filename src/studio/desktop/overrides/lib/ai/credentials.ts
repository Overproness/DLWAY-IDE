// The web keeps an AI connection's key in the page's storage when "remember" is on. On the desktop a remembered key
// lives in the system keychain (docs/mvs/decisions.md D-16), and the page never holds it: `getCredential` gives a
// stand-in, `dlway-secret:<name>`, which the network layer (overrides/lib/net/safe-fetch.ts) turns into a header Rust
// fills from the keychain. A key that is not remembered stays in this page's memory for the session, as on the web.
import { getAiPolicySnapshot } from '@/lib/ai/policy-state';
import { secrets } from '../../../platform/egress';

const memory = new Map<string, string>();
/** Connections whose key is in the keychain. Filled at start by `loadStoredCredentials`. */
const stored = new Set<string>();
const LEGACY_PREFIX = 'studio:credential:';

export const SECRET_TOKEN = 'dlway-secret:';

/** Connections made from the IDE's settings (host/aiProfiles.ts) use the IDE's own keys: `ide.<key name>`. */
const IDE_PREFIX = 'ide.';
/** The Ollama connection: Ollama takes no key, but a connection must carry one. */
const LOCAL_REF = 'ide.local';
const LOCAL_KEY = 'ollama';

/** The keychain name of a connection's key: the IDE's entry (`dlway.ai.<name>`) or one of the Studio's own. */
export function secretNameFor(ref: string): string {
    const clean = (text: string) => text.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
    return ref.startsWith(IDE_PREFIX) ? `dlway.ai.${clean(ref.slice(IDE_PREFIX.length))}` : `dlway.ai.studio.${clean(ref)}`;
}

const restricted = () => {
    const mode = getAiPolicySnapshot()?.mode;
    return !!mode && mode !== 'normal';
};

export function getCredential(ref: string): string {
    if (ref === LOCAL_REF) return LOCAL_KEY;
    if (memory.has(ref)) return memory.get(ref)!;
    if (restricted()) return '';
    return stored.has(ref) ? SECRET_TOKEN + secretNameFor(ref) : '';
}

export function setCredential(ref: string, key: string, remember: boolean): void {
    if (restricted()) remember = false;
    // The stand-in comes back when a form saves a connection without retyping its key: nothing changed.
    if (key.startsWith(SECRET_TOKEN)) return;
    if (!key) {
        deleteCredential(ref);
        return;
    }
    const name = secretNameFor(ref);
    if (remember) {
        memory.delete(ref);
        stored.add(ref);
        void secrets.set(name, key).catch((error) => {
            stored.delete(ref);
            memory.set(ref, key);
            console.warn('[studio] the key could not be saved in the system keychain; it is kept for this session only', error);
        });
    } else {
        memory.set(ref, key);
        stored.delete(ref);
        void secrets.delete(name).catch(() => {});
    }
}

export function deleteCredential(ref: string): void {
    memory.delete(ref);
    stored.delete(ref);
    void secrets.delete(secretNameFor(ref)).catch(() => {});
    try {
        localStorage.removeItem(LEGACY_PREFIX + ref);
    } catch {
        // No storage: nothing to remove.
    }
}

/**
 * At start: learns which connections have a key in the keychain, and moves keys an older build left in the page's
 * storage into the keychain (deleting the page's copy once it is there).
 */
export async function loadStoredCredentials(refs: Iterable<string>): Promise<void> {
    const wanted = new Set(refs);
    try {
        for (const key of Object.keys(localStorage)) if (key.startsWith(LEGACY_PREFIX)) wanted.add(key.slice(LEGACY_PREFIX.length));
    } catch {
        // No storage.
    }
    wanted.delete(LOCAL_REF);
    await Promise.all(
        [...wanted].map(async (ref) => {
            const name = secretNameFor(ref);
            let legacy: string | null = null;
            try {
                legacy = localStorage.getItem(LEGACY_PREFIX + ref);
            } catch {
                legacy = null;
            }
            try {
                if (legacy) {
                    await secrets.set(name, legacy);
                    localStorage.removeItem(LEGACY_PREFIX + ref);
                    stored.add(ref);
                } else if (await secrets.has(name)) {
                    stored.add(ref);
                } else {
                    stored.delete(ref);
                }
            } catch (error) {
                // Kept for this session so the connection still works; the page's copy stays until the keychain works.
                if (legacy) memory.set(ref, legacy);
                console.warn('[studio] the system keychain could not be read', error);
            }
        }),
    );
}
