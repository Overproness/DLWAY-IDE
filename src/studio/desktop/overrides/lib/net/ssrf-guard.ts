// The web's SSRF guard resolves addresses with Node's DNS. On the desktop the check is made in Rust, per request
// (src-tauri/src/domain/studio/egress.rs); this module keeps the names the vendored code imports.
export type UrlGuardResult = { ok: true; url: URL } | { ok: false; error: string };

export interface UrlGuardOptions {
    allowPrivate?: boolean;
}

/** Local model servers are the point of the desktop, so private hosts are allowed for the callers that ask. */
export function allowPrivateHostsFor(_envFlag: string): boolean {
    return true;
}

export async function assertSafeExternalUrl(raw: string, _options: UrlGuardOptions = {}): Promise<UrlGuardResult> {
    try {
        const url = new URL(raw);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return { ok: false, error: 'Only http and https addresses without credentials can be fetched.' };
        return { ok: true, url };
    } catch {
        return { ok: false, error: 'That is not a valid address.' };
    }
}
