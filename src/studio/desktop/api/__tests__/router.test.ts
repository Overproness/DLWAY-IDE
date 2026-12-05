// The desktop's answers to the Studio's /api/ requests (docs/native-port/16 step 6): unknown routes say "not on
// Desktop", and the Hugging Face routes keep the token in the keychain and send it only through Rust.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const keychain = new Map<string, string>();
const sent: { url: string; init: Record<string, unknown> }[] = [];

vi.mock('../../platform/egress', () => ({
    egressFetch: vi.fn(async (url: string, init: Record<string, unknown> = {}) => {
        sent.push({ url, init });
        if (url.includes('/api/models?')) return new Response(JSON.stringify([{ id: 'owner/model', pipeline_tag: 'feature-extraction', downloads: 3, likes: 1, tags: ['onnx'], gated: false }]), { status: 200 });
        if (url.includes('/api/models/missing/model')) return new Response('{}', { status: 404 });
        return new Response(JSON.stringify({ id: 'owner/model', siblings: [{ rfilename: 'onnx/model.onnx' }] }), { status: 200 });
    }),
    secrets: {
        set: vi.fn(async (name: string, value: string) => void keychain.set(name, value)),
        has: vi.fn(async (name: string) => keychain.has(name)),
        delete: vi.fn(async (name: string) => void keychain.delete(name)),
    },
}));

const storage = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
    clear: () => storage.clear(),
    key: () => null,
    length: 0,
};

const { handleApi, NOT_ON_DESKTOP } = await import('../router');
const { registerHuggingFaceRoutes } = await import('../huggingface');
const { fetchWithHfToken, carriesStandIn, HF_STAND_IN, isHfHost } = await import('../../platform/net/huggingface');
registerHuggingFaceRoutes();

const call = (path: string, init?: RequestInit) => handleApi(new Request(`http://localhost${path}`, init));

describe('the desktop API router', () => {
    beforeEach(() => {
        keychain.clear();
        storage.clear();
        sent.length = 0;
    });

    it('answers a route that is not ported with 501 and a sentence', async () => {
        const response = await call('/api/studio/something/else');
        expect(response.status).toBe(501);
        expect(await response.json()).toEqual({ error: NOT_ON_DESKTOP });
    });

    it('keeps the Hugging Face token in the keychain, never in page storage', async () => {
        expect((await (await call('/api/studio/huggingface/credential')).json()).credential).toBeNull();
        const saved = await call('/api/studio/huggingface/credential', { method: 'POST', body: JSON.stringify({ secret: 'hf_secret_value' }) });
        expect(saved.status).toBe(201);
        expect(keychain.get('dlway.studio.huggingface')).toBe('hf_secret_value');
        expect([...storage.values()].join()).not.toContain('hf_secret_value');
        expect((await (await call('/api/studio/huggingface/credential')).json()).credential.hasCredential).toBe(true);
        expect((await call('/api/studio/huggingface/credential', { method: 'DELETE' })).status).toBe(200);
        expect(keychain.has('dlway.studio.huggingface')).toBe(false);
        expect((await call('/api/studio/huggingface/credential', { method: 'DELETE' })).status).toBe(404);
    });

    it('asks Rust to add the token to a search only when one is saved', async () => {
        await call('/api/studio/huggingface/models/search?q=minilm');
        expect(sent[0].init.secretHeaders).toBeUndefined();
        await call('/api/studio/huggingface/credential', { method: 'POST', body: JSON.stringify({ secret: 'hf_x' }) });
        const response = await call('/api/studio/huggingface/models/search?q=minilm&limit=5');
        expect((await response.json()).models[0]).toMatchObject({ modelId: 'owner/model', pipelineTag: 'feature-extraction' });
        expect(sent[1].init.secretHeaders).toEqual({ Authorization: 'bearer:dlway.studio.huggingface' });
        expect(sent[1].url).toContain('limit=5');
    });

    it('answers model details and refuses names that are not model names', async () => {
        expect((await (await call('/api/studio/huggingface/models/detail?modelId=owner/model')).json()).model.siblings).toEqual([{ fileName: 'onnx/model.onnx' }]);
        expect((await call('/api/studio/huggingface/models/detail?modelId=missing/model')).status).toBe(404);
        expect((await call('/api/studio/huggingface/models/detail?modelId=../etc')).status).toBe(400);
        expect((await call('/api/studio/huggingface/models/search')).status).toBe(400);
    });

    it('sends the stand-in token only to Hugging Face, with the real one added by Rust', async () => {
        expect(carriesStandIn(new Headers({ Authorization: `Bearer ${HF_STAND_IN}` }))).toBe(true);
        expect(carriesStandIn(new Headers({ Authorization: 'Bearer hf_real' }))).toBe(false);
        expect(isHfHost('https://cdn-lfs.huggingface.co/x')).toBe(true);
        expect(isHfHost('https://huggingface.co.evil.example/x')).toBe(false);
        await expect(fetchWithHfToken('https://example.com/', { headers: { Authorization: `Bearer ${HF_STAND_IN}` } })).rejects.toThrow(/only sent to Hugging Face/);
        await fetchWithHfToken('https://huggingface.co/api/whoami-v2', { headers: { Authorization: `Bearer ${HF_STAND_IN}`, Accept: 'application/json' } });
        const last = sent[sent.length - 1];
        expect(last.init.secretHeaders).toEqual({ Authorization: 'bearer:dlway.studio.huggingface' });
        expect(JSON.stringify(last.init.headers)).not.toContain(HF_STAND_IN);
    });
});
