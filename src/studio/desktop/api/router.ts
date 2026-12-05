// The web Studio calls its own server under /api/. On the desktop there is no server: those
// requests are answered here, in the page (docs/mvs/02-studio-host.md H-9). Routes that are not
// ported yet answer 501 with a sentence the Studio's error handling can show.

import { egressFetch } from '../platform/egress';
import { carriesStandIn, fetchWithHfToken } from '../platform/net/huggingface';

type Handler = (request: Request, url: URL) => Response | Promise<Response>;

interface Route {
    test: (path: string) => boolean;
    handle: Handler;
}

export const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const noContent = () => new Response(null, { status: 204 });

const LOCAL_PROFILE = {
    plan: 'max',
    provider: 'local',
    hasPassword: false,
    twoFactorEnabled: false,
    twoFactorMethod: null,
    usage: { apiCalls: 0, storageGb: 0, modelsDeployed: 0 },
    activity: [],
    connectedServices: {},
};

const routes: Route[] = [
    { test: (p) => p === '/api/user/me', handle: () => json(LOCAL_PROFILE) },
    // No accounts and nothing sent anywhere on the desktop.
    { test: (p) => p.startsWith('/api/auth/'), handle: () => json({}) },
    { test: (p) => /^\/api\/(analytics|feedback|contact|waitlist)(\/|$)/.test(p), handle: noContent },
];

export const NOT_ON_DESKTOP = 'This feature is not available in DLWAY Desktop yet.';

export function registerRoute(test: Route['test'], handle: Handler): void {
    routes.unshift({ test, handle });
}

export async function handleApi(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = routes.find((r) => r.test(url.pathname));
    if (!route) return json({ error: NOT_ON_DESKTOP }, 501);
    try {
        return await route.handle(request, url);
    } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
}

/** The model server on this computer as the web's lib/ai/offline.ts keeps it (`LOCAL_MODEL_KEY`, a loopback origin it
 *  checked before keeping), read here without that module so this file stays free of the web's imports. */
function getLocalModelOrigin(): string | null {
    try {
        return window.localStorage.getItem('dlway:ai-local-model') || null;
    } catch {
        return null;
    }
}

/** A request to the model server on this computer, made through Rust (egress allows loopback for it). */
async function localModelFetch(href: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input instanceof Request ? input : href, init);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
        headers[name] = value;
    });
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : new Uint8Array(await request.arrayBuffer());
    return egressFetch(href, { method: request.method, headers, body: body && body.byteLength ? body : undefined, local: true, signal: init?.signal ?? undefined, timeoutSecs: 600 });
}

let installed = false;

export function installApiRouter(): void {
    if (installed) return;
    installed = true;
    const realFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const href = input instanceof Request ? input.url : String(input);
        const url = new URL(href, window.location.href);
        if (url.origin === window.location.origin && url.pathname.startsWith('/api/')) {
            return handleApi(new Request(input instanceof Request ? input : url.href, init));
        }
        // The model server on this computer (Ollama): asked from the page it must allow the app's origin, which
        // Ollama does not for the packaged app (http://tauri.localhost); through Rust nothing is needed.
        if (url.origin === getLocalModelOrigin()) return localModelFetch(url.href, input, init);
        // The Hugging Face token is a stand-in in the page; Rust sends the real one (platform/net/huggingface.ts).
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        if (carriesStandIn(headers)) {
            return fetchWithHfToken(url.href, { method: init?.method ?? (input instanceof Request ? input.method : 'GET'), headers, body: init?.body, signal: init?.signal ?? (input instanceof Request ? input.signal : undefined) });
        }
        return realFetch(input, init);
    };
}
