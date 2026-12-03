// /api/studio/kaggle/*: the web's Kaggle routes (app/api/studio/kaggle) ported to the desktop. The web keeps the
// person's API key encrypted on its server; here it lives in the system keychain and Rust adds it to the request,
// so it never reaches the page. Answers have the shapes the Data Hub's Kaggle import already reads.
import { egressFetch, secrets } from '../platform/egress';
import { json, registerRoute } from './router';

const BASE = 'https://www.kaggle.com/api/v1';
const SECRET = 'dlway.studio.kaggle';
const META_KEY = 'dlway.desktop.kaggle';
const MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024;
const MAX_RANGE_BYTES = 16 * 1024 * 1024;

interface Meta {
    username: string | null;
    /** A KGAT_ token (Bearer) rather than a legacy username and key (Basic). */
    token: boolean;
    lastTestedAt: string | null;
    lastTestStatus: 'ok' | 'failed' | null;
    lastTestMessage: string | null;
    updatedAt: string;
}

const readMeta = (): Meta | null => {
    try {
        return JSON.parse(localStorage.getItem(META_KEY) ?? 'null') as Meta | null;
    } catch {
        return null;
    }
};
const writeMeta = (meta: Meta | null) => (meta ? localStorage.setItem(META_KEY, JSON.stringify(meta)) : localStorage.removeItem(META_KEY));

const publicCredential = (meta: Meta) => ({
    service: 'kaggle',
    username: meta.username,
    hasCredential: true,
    lastTestedAt: meta.lastTestedAt,
    lastTestStatus: meta.lastTestStatus,
    lastTestMessage: meta.lastTestMessage,
    updatedAt: meta.updatedAt,
});

class KaggleError extends Error {
    constructor(
        message: string,
        readonly status = 502,
    ) {
        super(message);
    }
}

const REJECTED = 'Kaggle rejected these credentials, check your username and API key.';

async function kaggleFetch(path: string, init: { headers?: Record<string, string>; timeoutSecs?: number } = {}): Promise<Response> {
    const meta = readMeta();
    if (!meta) throw new KaggleError('No Kaggle credential saved, add one first', 404);
    return egressFetch(`${BASE}${path}`, {
        headers: { Accept: 'application/json', ...init.headers },
        secretHeaders: { Authorization: `${meta.token ? 'bearer' : 'basic'}:${SECRET}` },
        // Kaggle answers a download with a redirect to signed storage; that hop has no credential and goes to a public host.
        publicWeb: true,
        timeoutSecs: init.timeoutSecs ?? 15,
    });
}

function licenseName(raw: Record<string, unknown>): string | null {
    const direct = typeof raw.licenseName === 'string' ? raw.licenseName.trim() : '';
    let fromList = '';
    if (Array.isArray(raw.licenses)) {
        for (const entry of raw.licenses as unknown[]) {
            const name = entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined;
            if (typeof name === 'string' && name.trim()) {
                fromList = name.trim();
                break;
            }
        }
    }
    const name = direct || fromList;
    return name && name.toLowerCase() !== 'unknown' ? name : null;
}

function summary(raw: Record<string, unknown>) {
    const ref = String(raw.ref ?? '');
    const [ownerSlug, datasetSlug] = ref.split('/');
    return {
        ref,
        ownerSlug: ownerSlug ?? '',
        datasetSlug: datasetSlug ?? '',
        title: String(raw.title ?? ref),
        subtitle: (raw.subtitle as string | null) ?? null,
        totalBytes: Number(raw.totalBytes ?? 0),
        downloadCount: Number(raw.downloadCount ?? 0),
        voteCount: Number(raw.voteCount ?? 0),
        usabilityRating: raw.usabilityRating != null ? Number(raw.usabilityRating) : null,
        lastUpdated: (raw.lastUpdated as string | null) ?? null,
        licenseName: licenseName(raw),
    };
}

function checkStatus(response: Response, what: string): void {
    if (response.status === 401 || response.status === 403) throw new KaggleError(REJECTED, 401);
    if (response.status === 404) throw new KaggleError('Dataset not found.', 404);
    if (!response.ok) throw new KaggleError(`Kaggle ${what} failed: ${response.status} ${response.statusText}`);
}

const failure = (error: unknown) => {
    const status = error instanceof KaggleError ? error.status : 502;
    return json({ error: error instanceof Error ? error.message : String(error) }, status);
};

export function registerKaggleRoutes(): void {
    registerRoute(
        (p) => p === '/api/studio/kaggle/credential',
        async (request) => {
            if (request.method === 'GET') {
                const meta = readMeta();
                return json({ credential: meta && (await secrets.has(SECRET)) ? publicCredential(meta) : null });
            }
            if (request.method === 'DELETE') {
                if (!readMeta()) return json({ error: 'No Kaggle credential to delete' }, 404);
                await secrets.delete(SECRET);
                writeMeta(null);
                return json({ ok: true });
            }
            const input = (await request.json().catch(() => ({}))) as { username?: string; secret?: string };
            const key = input.secret?.trim() ?? '';
            const username = input.username?.trim() || null;
            if (!key) return json({ error: 'Enter your Kaggle API key.' }, 400);
            const token = key.startsWith('KGAT_');
            if (!token && !username) return json({ error: 'A Kaggle username is required for a legacy API key.' }, 400);
            // A token is the secret; a legacy key is the pair, which Rust turns into Basic authentication.
            await secrets.set(SECRET, token ? key : JSON.stringify({ username, key }));
            const meta: Meta = { username, token, lastTestedAt: null, lastTestStatus: null, lastTestMessage: null, updatedAt: new Date().toISOString() };
            writeMeta(meta);
            return json({ credential: publicCredential(meta) }, 201);
        },
    );

    registerRoute(
        (p) => p === '/api/studio/kaggle/credential/test',
        async () => {
            const meta = readMeta();
            if (!meta) return json({ error: 'No Kaggle credential saved' }, 404);
            try {
                const response = await kaggleFetch('/datasets/list?page=1&pageSize=1');
                if (response.status === 401 || response.status === 403) throw new Error(REJECTED);
                if (!response.ok) throw new Error(`Kaggle API returned ${response.status} ${response.statusText}`);
                await response.arrayBuffer();
                writeMeta({ ...meta, lastTestedAt: new Date().toISOString(), lastTestStatus: 'ok', lastTestMessage: 'Credentials verified' });
                return json({ ok: true, message: 'Credentials verified' });
            } catch (error) {
                const text = error instanceof Error ? error.message : String(error);
                writeMeta({ ...meta, lastTestedAt: new Date().toISOString(), lastTestStatus: 'failed', lastTestMessage: text });
                return json({ ok: false, error: text }, 400);
            }
        },
    );

    registerRoute(
        (p) => p === '/api/studio/kaggle/datasets/search',
        async (_request, url) => {
            const query = url.searchParams.get('q')?.trim();
            if (!query) return json({ error: "Missing query parameter 'q'" }, 400);
            const page = Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1);
            try {
                const response = await kaggleFetch(`/datasets/list?${new URLSearchParams({ search: query, page: String(page), pageSize: '20' })}`);
                checkStatus(response, 'search');
                const list = (await response.json()) as Record<string, unknown>[];
                return json({ datasets: Array.isArray(list) ? list.map(summary) : [] });
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => /^\/api\/studio\/kaggle\/datasets\/(?!search$|download$|download-range$)[^/]+\/[^/]+$/.test(p),
        async (_request, url) => {
            const [owner, dataset] = url.pathname.split('/').slice(-2).map(decodeURIComponent);
            try {
                const response = await kaggleFetch(`/datasets/view/${encodeURIComponent(owner)}/${encodeURIComponent(dataset)}`);
                checkStatus(response, 'dataset lookup');
                const raw = (await response.json()) as Record<string, unknown>;
                let files = Array.isArray(raw.files)
                    ? (raw.files as Record<string, unknown>[]).map((f) => ({ name: String(f.name ?? ''), totalBytes: Number(f.totalBytes ?? 0), description: (f.description as string | null) ?? null }))
                    : [];
                let filesTruncated = false;
                // /view returns no files for real datasets; the file catalogue has its own endpoint and continuation token.
                if (!files.length) {
                    let pageToken = '';
                    for (let page = 0; page < 10; page++) {
                        const params = new URLSearchParams({ pageSize: '200' });
                        if (pageToken) params.set('pageToken', pageToken);
                        const listed = await kaggleFetch(`/datasets/list/${encodeURIComponent(owner)}/${encodeURIComponent(dataset)}?${params}`);
                        if (!listed.ok) throw new KaggleError(`Kaggle file lookup failed: ${listed.status} ${listed.statusText}`);
                        const catalogue = (await listed.json()) as { datasetFiles?: Record<string, unknown>[]; nextPageToken?: string; errorMessage?: string };
                        if (catalogue.errorMessage) throw new KaggleError(catalogue.errorMessage);
                        files = files.concat((catalogue.datasetFiles ?? []).map((file) => ({ name: String(file.name ?? ''), totalBytes: Number(file.totalBytes ?? 0), description: typeof file.description === 'string' ? file.description : null })));
                        pageToken = catalogue.nextPageToken ?? '';
                        if (!pageToken) break;
                        if (page === 9) filesTruncated = true;
                    }
                }
                return json({
                    dataset: {
                        ...summary({ ...raw, ref: `${owner}/${dataset}` }),
                        files,
                        filesTruncated,
                        description: (raw.description as string | null) ?? null,
                        currentVersionNumber: raw.currentVersionNumber != null ? Number(raw.currentVersionNumber) : null,
                    },
                });
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => p === '/api/studio/kaggle/datasets/download',
        async (request) => {
            const { ownerSlug, datasetSlug } = (await request.json().catch(() => ({}))) as { ownerSlug?: string; datasetSlug?: string };
            if (!ownerSlug || !datasetSlug) return json({ error: 'Invalid download request' }, 400);
            try {
                const upstream = await kaggleFetch(`/datasets/download/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(datasetSlug)}`, { timeoutSecs: 600 });
                checkStatus(upstream, 'download');
                const declared = Number(upstream.headers.get('content-length') ?? '0');
                if (declared > MAX_DOWNLOAD_BYTES) return json({ error: `Dataset (${Math.round(declared / (1024 * 1024))}MB) exceeds the ${MAX_DOWNLOAD_BYTES / (1024 * 1024)}MB import limit` }, 413);
                const bytes = await upstream.arrayBuffer();
                if (bytes.byteLength > MAX_DOWNLOAD_BYTES) return json({ error: `Dataset exceeds the ${MAX_DOWNLOAD_BYTES / (1024 * 1024)}MB import limit` }, 413);
                return new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${datasetSlug}.zip"` } });
            } catch (error) {
                return failure(error);
            }
        },
    );

    registerRoute(
        (p) => p === '/api/studio/kaggle/datasets/download-range',
        async (request, url) => {
            const owner = url.searchParams.get('ownerSlug') ?? '';
            const dataset = url.searchParams.get('datasetSlug') ?? '';
            const slug = /^[\w.-]{1,200}$/;
            if (!slug.test(owner) || !slug.test(dataset)) return json({ error: 'That is not a valid Kaggle name.' }, 400);
            const match = /^bytes=(\d{1,15})-(\d{1,15})$/.exec(request.headers.get('range') ?? '');
            const from = Number(match?.[1]);
            const to = Number(match?.[2]);
            if (!match || to < from || to - from + 1 > MAX_RANGE_BYTES) {
                return json({ error: `Send one range of at most ${MAX_RANGE_BYTES / (1024 * 1024)} MB, for example Range: bytes=0-8388607.` }, 400);
            }
            try {
                const upstream = await kaggleFetch(`/datasets/download/${encodeURIComponent(owner)}/${encodeURIComponent(dataset)}`, { headers: { Range: `bytes=${from}-${to}`, Accept: '*/*' }, timeoutSecs: 120 });
                if (upstream.status === 416) return new Response(null, { status: 416, headers: { 'Content-Range': upstream.headers.get('content-range') ?? 'bytes */*' } });
                checkStatus(upstream, 'download');
                if (upstream.status !== 206 || !upstream.body) {
                    await upstream.body?.cancel().catch(() => {});
                    return json({ error: 'Kaggle did not serve this dataset in parts.', code: 'range-unsupported' }, 422);
                }
                const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes' };
                for (const name of ['content-range', 'content-length', 'etag']) {
                    const value = upstream.headers.get(name);
                    if (value) headers[name] = value;
                }
                return new Response(upstream.body, { status: 206, headers });
            } catch (error) {
                return failure(error);
            }
        },
    );
}
