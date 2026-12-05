// /api/studio/huggingface/*: the web's Hugging Face routes (app/api/studio/huggingface) on the desktop
// (docs/native-port/14 step 2). The web keeps a saved token on its server; here it is the one Hugging Face token in
// the system keychain, the same one the Data Hub's imports use (overrides/lib/huggingface/token.ts). Rust adds it to
// the request, so it never reaches the page. Answers have the web routes' shapes.
import { egressFetch } from '../platform/egress';
import { forgetHfToken, HF_SECRET, hasHfToken, readHfMeta, saveHfToken } from '../platform/net/huggingface';
import { json, registerRoute } from './router';

const HUB = 'https://huggingface.co/api';

const publicCredential = () => {
    const meta = readHfMeta();
    return meta ? { service: 'huggingface', username: meta.account?.name ?? null, hasCredential: true, lastTestedAt: null, lastTestStatus: null, lastTestMessage: null, updatedAt: meta.updatedAt } : null;
};

async function hubGet(path: string): Promise<Response> {
    const withToken = await hasHfToken();
    return egressFetch(`${HUB}${path}`, {
        headers: { Accept: 'application/json' },
        ...(withToken ? { secretHeaders: { Authorization: `bearer:${HF_SECRET}` } } : {}),
        publicWeb: true,
        timeoutSecs: 10,
    });
}

const tags = (raw: Record<string, unknown>) => (Array.isArray(raw.tags) ? (raw.tags as string[]) : []);

export function registerHuggingFaceRoutes(): void {
    registerRoute(
        (p) => p === '/api/studio/huggingface/credential',
        async (request) => {
            if (request.method === 'GET') return json({ credential: (await hasHfToken()) ? publicCredential() : null });
            if (request.method === 'DELETE') {
                if (!(await hasHfToken())) return json({ error: 'No Hugging Face credential to delete' }, 404);
                await forgetHfToken();
                return json({ ok: true });
            }
            const input = (await request.json().catch(() => ({}))) as { secret?: string };
            const secret = input.secret?.trim() ?? '';
            if (!secret || secret.length > 300) return json({ error: 'Enter a Hugging Face access token.' }, 400);
            await saveHfToken(secret, { via: 'token' });
            return json({ credential: publicCredential() }, 201);
        },
    );

    registerRoute(
        (p) => p === '/api/studio/huggingface/models/search',
        async (_request, url) => {
            const query = url.searchParams.get('q')?.trim();
            if (!query) return json({ error: "Missing query parameter 'q'" }, 400);
            const limit = Math.min(30, Math.max(1, Number(url.searchParams.get('limit') ?? '20') || 20));
            const response = await hubGet(`/models?${new URLSearchParams({ search: query, limit: String(limit), full: 'false' })}`);
            if (!response.ok) return json({ error: `Hugging Face API returned ${response.status}` }, 502);
            const raw = (await response.json()) as Record<string, unknown>[];
            const models = raw.map((m) => ({
                modelId: String(m.id ?? m.modelId ?? ''),
                pipelineTag: (m.pipeline_tag as string | null) ?? null,
                downloads: Number(m.downloads ?? 0),
                likes: Number(m.likes ?? 0),
                lastModified: (m.lastModified as string | null) ?? null,
                tags: tags(m),
                gated: (m.gated as boolean | string) ?? false,
            }));
            return json({ models });
        },
    );

    registerRoute(
        (p) => p === '/api/studio/huggingface/models/detail',
        async (_request, url) => {
            const modelId = url.searchParams.get('modelId')?.trim();
            if (!modelId) return json({ error: "Missing query parameter 'modelId'" }, 400);
            const parts = modelId.split('/');
            if (parts.length > 2 || parts.some((part) => !/^[\w.-]+$/.test(part) || part === '.' || part === '..')) return json({ error: 'That is not a model name.' }, 400);
            const response = await hubGet(`/models/${modelId}`);
            if (response.status === 404) return json({ error: 'Model not found' }, 404);
            if (!response.ok) return json({ error: `Hugging Face API returned ${response.status}` }, 502);
            const raw = (await response.json()) as Record<string, unknown>;
            return json({
                model: {
                    modelId: String(raw.id ?? modelId),
                    pipelineTag: (raw.pipeline_tag as string | null) ?? null,
                    downloads: Number(raw.downloads ?? 0),
                    likes: Number(raw.likes ?? 0),
                    tags: tags(raw),
                    gated: (raw.gated as boolean | string) ?? false,
                    siblings: Array.isArray(raw.siblings) ? (raw.siblings as Record<string, unknown>[]).map((s) => ({ fileName: String(s.rfilename ?? '') })) : [],
                },
            });
        },
    );
}
