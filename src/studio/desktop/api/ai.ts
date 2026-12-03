// /api/studio/ai/*, /api/studio/research/{task,ocr,arxiv}: the web's own route files run in the page, with the server
// pieces they lean on (accounts, rate limits, policy storage, Node networking) replaced by desktop versions in
// desktop/overrides/. The model call goes through Rust, so there is no CORS and a model on this computer works.
//
// The routes that keep state in the web's database (settings, policy, execution approvals) are written out here
// against the person's local settings.
import { z } from 'zod';
import * as completion from '@/app/api/studio/ai/completion/route';
import * as models from '@/app/api/studio/ai/models/route';
import * as test from '@/app/api/studio/ai/test/route';
import * as turn from '@/app/api/studio/ai/agent/turn/route';
import * as researchTask from '@/app/api/studio/research/task/route';
import * as researchOcr from '@/app/api/studio/research/ocr/route';
import * as arxiv from '@/app/api/studio/research/arxiv/route';
import { AIError, errorEnvelope } from '@/lib/ai/errors';
import { boundedJson } from '@/lib/ai/http';
import { assertGrantScope } from '@/lib/ai/agent/grant-policy';
import { agentControlsSchema, restrictionsSchema } from '@/lib/ai/policy';
import { assertServerFeature, getServerAiPolicy, writeLocalAiSettings } from '@/lib/ai/server-policy';
import { asNextRequest } from '../shims/next-server';
import { json, registerRoute } from './router';

type RouteModule = Partial<Record<'GET' | 'POST' | 'PATCH' | 'DELETE', (request: never) => Response | Promise<Response>>>;

function mount(path: string, module: RouteModule) {
    registerRoute(
        (p) => p === path,
        async (request) => {
            const method = request.method as keyof RouteModule;
            const handler = module[method];
            if (!handler) return json({ error: `${request.method} is not available here.` }, 405);
            return handler(asNextRequest(request) as never);
        },
    );
}

const grants = new Map<string, { planHash: string; expiresAt: number }>();

export function registerAiRoutes(): void {
    mount('/api/studio/ai/completion', completion);
    mount('/api/studio/ai/models', models);
    mount('/api/studio/ai/test', test);
    mount('/api/studio/ai/agent/turn', turn);
    mount('/api/studio/research/task', researchTask);
    mount('/api/studio/research/ocr', researchOcr);
    mount('/api/studio/research/arxiv', arxiv);

    registerRoute(
        (p) => p === '/api/studio/ai/settings',
        async (request) => {
            try {
                if (request.method === 'PATCH') {
                    const body = z.object({ restrictions: restrictionsSchema, controls: agentControlsSchema }).strict().parse(await boundedJson(request, 32768));
                    writeLocalAiSettings(body);
                    return json({ policy: await getServerAiPolicy() });
                }
                return json({ policy: await getServerAiPolicy(), usage: { requests: 0, tokens: 0, surfaces: {}, costUsd: null } });
            } catch (error) {
                const invalid = error instanceof z.ZodError;
                return json(errorEnvelope(invalid ? new AIError('SCHEMA_INVALID', 'Invalid AI settings.') : error), invalid ? 400 : error instanceof AIError ? error.status : 503);
            }
        },
    );

    // There is no organisation on the desktop: its policy is read-only and empty, and nobody administers it.
    registerRoute(
        (p) => p === '/api/studio/ai/policy',
        async (request) => {
            if (request.method === 'PATCH') return json(errorEnvelope(new AIError('FORBIDDEN', 'Only organization administrators can change industry policy.', false, 403)), 403);
            return json({ policy: await getServerAiPolicy(), organizationPolicy: null, audit: [] });
        },
    );
    registerRoute(
        (p) => p === '/api/studio/ai/policy/members',
        () => json(errorEnvelope(new AIError('FORBIDDEN', 'Organization administration is required.', false, 403)), 403),
    );

    registerRoute(
        (p) => p === '/api/studio/ai/agent/approvals',
        async (request, url) => {
            try {
                const id = url.searchParams.get('id');
                if (request.method === 'DELETE') {
                    if (id) grants.delete(id);
                    return json({ revoked: true });
                }
                if (request.method === 'GET') {
                    const grant = id ? grants.get(id) : undefined;
                    return grant && grant.expiresAt > Date.now() ? json({ valid: true, planHash: grant.planHash }) : json({ code: 'APPROVAL_EXPIRED', message: 'Execution approval expired, was revoked, or its policy changed.' }, 403);
                }
                const body = z
                    .object({ projectId: z.string().min(1).max(200), planHash: z.string().regex(/^[a-f0-9]{64}$/), capabilities: z.array(z.string().max(150)).min(1).max(100), destinations: z.array(z.string().url()).max(100) })
                    .strict()
                    .parse(await boundedJson(request, 32768));
                const policy = await getServerAiPolicy();
                assertServerFeature(policy, 'globalAgent', body.projectId);
                try {
                    assertGrantScope(policy, body.projectId, body.capabilities, body.destinations);
                } catch (error) {
                    throw new AIError('FORBIDDEN', error instanceof Error ? error.message : 'Execution scope is not permitted.', false, 403);
                }
                const grantId = crypto.randomUUID();
                const expiresAt = Date.now() + 86_400_000;
                grants.set(grantId, { planHash: body.planHash, expiresAt });
                return json({ id: grantId, expiresAt });
            } catch (error) {
                return json(errorEnvelope(error instanceof z.ZodError ? new AIError('SCHEMA_INVALID', 'Invalid execution approval.') : error), error instanceof AIError ? error.status : 400);
            }
        },
    );
}
