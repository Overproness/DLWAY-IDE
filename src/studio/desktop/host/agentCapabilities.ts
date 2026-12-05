// The Studio's capabilities that the IDE's agent can call as tools (docs/native-port/14 step 4, docs/mvs/modules/20-ai.md
// §2-3). They are the web Studio Agent's own (`lib/ai/agent/*-capabilities.ts`), run here in the frame with the project's
// stores, under the same AI switches as on the web (Settings → DLWAY Studio → Studio AI: "Studio Agent"). The IDE asks
// before running one that changes the project; this side checks the input against the capability's schema.
import type { AgentCapabilityInfo, AgentCapabilityResult } from '../bridge';

/** The capabilities offered to the IDE's agent: the plan's table, plus what two of them need first (dashboard.read for
 *  dashboard.configure's hash, pipelines.inspect for pipelines.execute's). */
export const AGENT_CAPABILITIES = [
    'project.inventory',
    'project.inspectAsset',
    'data.profile',
    'builder.describe',
    'builder.explain',
    'builder.edit',
    'prepflow.save',
    'pipelines.list',
    'pipelines.inspect',
    'pipelines.execute',
    'dashboard.read',
    'dashboard.configure',
] as const;

const offered = (id: string): boolean => (AGENT_CAPABILITIES as readonly string[]).includes(id);

async function catalog() {
    const module = await import('@/lib/ai/agent/catalog');
    await module.loadStudioCapabilities();
    return module;
}

/** The project the Studio has open, once it has loaded it. The web's active project id is remembered from the last
 *  session, so it is there before the folder's records are; the folder bound (`bindProject`, after the records are
 *  loaded) is the sign that the project can be read. */
async function activeProject(timeoutMs = 30_000): Promise<string> {
    const [{ getActiveProjectId }, { currentFolder }] = await Promise.all([import('@/lib/project-store'), import('./project')]);
    const started = Date.now();
    for (;;) {
        const id = currentFolder() ? getActiveProjectId() : null;
        if (id) return id;
        if (Date.now() - started > timeoutMs) throw new Error('The Studio has no project open. Open a folder first.');
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
}

async function policy() {
    const { getServerAiPolicy } = await import('@/lib/ai/server-policy');
    return getServerAiPolicy();
}

export async function describeAgentCapabilities(): Promise<AgentCapabilityInfo[]> {
    const [{ getStudioCapability, capabilityOffReason }, { z }, current] = await Promise.all([catalog(), import('zod'), policy()]);
    const out: AgentCapabilityInfo[] = [];
    for (const id of AGENT_CAPABILITIES) {
        const capability = getStudioCapability(id);
        if (!capability) continue;
        out.push({
            id,
            title: capability.title,
            description: capability.description,
            effects: capability.effects,
            inputSchema: z.toJSONSchema(capability.inputSchema, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>,
            unavailable: capabilityOffReason(capability, current),
        });
    }
    return out;
}

export async function runAgentCapability(id: string, input: unknown): Promise<AgentCapabilityResult> {
    if (!offered(id)) throw new Error(`${id} is not one of the Studio tools the IDE's agent can use.`);
    const { getStudioCapability, capabilityOffReason, assertCapabilityDestination } = await catalog();
    const capability = getStudioCapability(id);
    if (!capability) throw new Error(`The Studio has no capability ${id}.`);
    const projectId = await activeProject();
    const current = await policy();
    const off = capabilityOffReason(capability, current, projectId);
    if (off) throw new Error(off);
    const parsed = capability.inputSchema.safeParse(input ?? {});
    if (!parsed.success) throw new Error(`The input does not fit ${id}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`);
    const values = parsed.data as Record<string, unknown>;
    assertCapabilityDestination(capability, values, current);
    const controller = new AbortController();
    const result = await capability.execute(values, {
        projectId,
        runId: crypto.randomUUID(),
        stepId: crypto.randomUUID(),
        idempotencyKey: crypto.randomUUID(),
        policy: current,
        signal: controller.signal,
        progress: () => {},
        recordJob: async () => {},
    });
    return {
        summary: result.summary,
        outputs: result.outputs ?? {},
        artifacts: (result.artifacts ?? []).map((a) => ({ label: a.label, module: a.module, assetId: a.assetId, path: a.path })),
    };
}
