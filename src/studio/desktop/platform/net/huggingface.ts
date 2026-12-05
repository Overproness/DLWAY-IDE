// The Hugging Face token on the desktop (docs/native-port/14 step 2): kept in the system keychain, never in the page.
// The page holds a stand-in (`dlway-secret:<name>`); a request to Hugging Face that carries it goes through Rust
// (src-tauri/src/domain/studio/egress.rs), which puts the real token in the Authorization header.
import { egressFetch, secrets } from '../egress';

export const HF_SECRET = 'dlway.studio.huggingface';
export const HF_STAND_IN = `dlway-secret:${HF_SECRET}`;
const META_KEY = 'dlway.desktop.huggingface';

/** What is known about the connection, without the token. */
export interface HfMeta {
    via: 'token' | 'signin';
    account?: { name: string; fullName?: string; avatarUrl?: string };
    expiresAt?: number;
    scopes?: string[];
    updatedAt: string;
}

export function readHfMeta(): HfMeta | null {
    try {
        return JSON.parse(localStorage.getItem(META_KEY) ?? 'null') as HfMeta | null;
    } catch {
        return null;
    }
}

export function writeHfMeta(meta: HfMeta | null): void {
    if (meta) localStorage.setItem(META_KEY, JSON.stringify(meta));
    else localStorage.removeItem(META_KEY);
}

export async function saveHfToken(token: string, meta: Omit<HfMeta, 'updatedAt'>): Promise<void> {
    await secrets.set(HF_SECRET, token);
    writeHfMeta({ ...meta, updatedAt: new Date().toISOString() });
}

export async function forgetHfToken(): Promise<void> {
    await secrets.delete(HF_SECRET).catch(() => {});
    writeHfMeta(null);
}

export async function hasHfToken(): Promise<boolean> {
    return !!readHfMeta() && (await secrets.has(HF_SECRET).catch(() => false));
}

/** huggingface.co, hf.co and their subdomains (the file CDN and Xet storage). */
export function isHfHost(url: string): boolean {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return ['huggingface.co', 'hf.co'].some((base) => host === base || host.endsWith(`.${base}`));
    } catch {
        return false;
    }
}

/** True when the headers carry the stand-in token, so the request must go through Rust. */
export function carriesStandIn(headers: Headers): boolean {
    const value = headers.get('authorization') ?? '';
    return value.includes(HF_STAND_IN);
}

/** A page request to Hugging Face with the stand-in token, made through Rust with the real one. */
export async function fetchWithHfToken(url: string, init: RequestInit = {}): Promise<Response> {
    if (!isHfHost(url)) throw new TypeError('The Hugging Face token is only sent to Hugging Face.');
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
        if (name !== 'authorization') headers[name] = value;
    });
    let body: string | Uint8Array | undefined;
    if (typeof init.body === 'string') body = init.body;
    else if (init.body != null) {
        // Blobs, form data, streams: read into bytes, keeping the content type they imply.
        const read = new Request('https://huggingface.co/', { method: 'POST', body: init.body, duplex: 'half' } as RequestInit);
        body = new Uint8Array(await read.arrayBuffer());
        const type = read.headers.get('content-type');
        if (type && !headers['content-type']) headers['content-type'] = type;
    }
    return egressFetch(url, {
        method: init.method ?? 'GET',
        headers,
        body,
        secretHeaders: { Authorization: `bearer:${HF_SECRET}` },
        // Files are answered with a redirect to signed storage on another Hugging Face host.
        publicWeb: true,
        signal: init.signal ?? undefined,
        timeoutSecs: 600,
    });
}
