// The web Studio calls its own server under /api/. On the desktop there is no server: those
// requests are answered here, in the page (docs/mvs/02-studio-host.md H-9). Routes that are not
// ported yet answer 501 with a sentence the Studio's error handling can show.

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
        return realFetch(input, init);
    };
}
