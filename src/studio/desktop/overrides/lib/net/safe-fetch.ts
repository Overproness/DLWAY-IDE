// The web's safeFetch makes server-side requests that cannot reach private networks. On the desktop the request
// goes through Rust (src-tauri/src/domain/studio/egress.rs), which applies the same rule (no private addresses for
// public hosts) and no CORS. A model server on this computer or network is allowed when the caller says so
// (`allowPrivate`, true for AI providers: Ollama and LM Studio are the point).
import { AIError } from '@/lib/ai/errors';
import { egressAllowHost, egressFetch } from '../../../platform/egress';
import { SECRET_TOKEN } from '../ai/credentials';

/**
 * Keys kept in the keychain reach this layer as a stand-in (`dlway-secret:<name>`, see ../ai/credentials.ts). Such
 * headers are handed to Rust as secret headers, which it fills from the keychain; the page never sees the key.
 */
export function splitSecretHeaders(headers: Record<string, string> = {}): { headers: Record<string, string>; secretHeaders: Record<string, string> } {
    const plain: Record<string, string> = {};
    const secret: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
        if (value.startsWith(SECRET_TOKEN)) secret[name] = `raw:${value.slice(SECRET_TOKEN.length)}`;
        else if (/^bearer /i.test(value) && value.slice(7).startsWith(SECRET_TOKEN)) secret[name] = `bearer:${value.slice(7 + SECRET_TOKEN.length)}`;
        else plain[name] = value;
    }
    return { headers: plain, secretHeaders: secret };
}

export async function safeFetch(
    raw: string,
    options: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; maxBytes: number; redirectHosts?: string[]; allowPrivate?: boolean; redirects?: number },
): Promise<Response> {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new AIError('UNSAFE_ENDPOINT', 'Endpoint requires HTTPS and must not contain credentials.');
    const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
    // A server elsewhere on the person's network is reached only because they configured its address.
    if (options.allowPrivate && !loopback && url.protocol === 'http:') await egressAllowHost(url.hostname);
    try {
        const { headers, secretHeaders } = splitSecretHeaders(options.headers);
        const response = await egressFetch(raw, { method: options.method, headers, secretHeaders, body: options.body, publicWeb: true, local: !!options.allowPrivate, maxBytes: options.maxBytes, signal: options.signal, timeoutSecs: 120 });
        // The web reads the whole answer before returning it; so does this.
        const bytes = await response.arrayBuffer();
        return new Response([204, 205, 304].includes(response.status) ? null : bytes, { status: response.status, headers: response.headers });
    } catch (error) {
        if (error instanceof AIError) throw error;
        if (options.signal?.aborted) throw new AIError('CANCELLED', 'Request cancelled or timed out.', false, 502);
        const text = error instanceof Error ? error.message : String(error);
        if (/larger than/.test(text)) throw new AIError('RESPONSE_TOO_LARGE', 'Upstream response exceeded the size limit.');
        throw new AIError('NETWORK_FAILED', `Upstream connection failed: ${text}`, true, 502);
    }
}
