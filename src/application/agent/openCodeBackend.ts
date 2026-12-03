/**
 * OpenCode as an optional agent backend: one chat turn is one run of the user's own `opencode`
 * CLI (see src-tauri/src/infrastructure/opencode_bridge.rs, which enforces the access level).
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { resolveMode, type CustomModeLike } from '../../domain/chat/chatModes';

export type OpenCodeAccess = 'none' | 'read' | 'edit' | 'full';

export interface OpenCodeStatus {
    available: boolean;
    path?: string;
    version?: string;
    reason?: string;
}

type OpenCodeEvent = { sessionId?: string | null } & (
    | { kind: 'text'; text: string }
    | { kind: 'tool'; tool: string; title: string; failed: boolean; error?: string | null }
    | { kind: 'progress' }
);

export interface Attachment {
    name?: string;
    path?: string;
    gist?: string;
    data?: string;
}

const STOPPED = 'stopped-by-user';

let cachedStatus: OpenCodeStatus | null = null;

export async function openCodeStatus(force = false): Promise<OpenCodeStatus> {
    // Only a working install is remembered: the user may be installing it right now.
    if (cachedStatus?.available && !force) return cachedStatus;
    try {
        cachedStatus = await invoke<OpenCodeStatus>('opencode_status');
    } catch (e) {
        cachedStatus = { available: false, reason: String(e) };
    }
    return cachedStatus;
}

/**
 * What this turn may do. Chat answers only; Planning and plan mode read; the other modes change
 * files, and run commands when auto-approve is on (the autonomous modes turn it on themselves).
 */
export function openCodeAccess(
    state: { agentMode?: string; customModes?: CustomModeLike[]; isPlanMode?: boolean; isYoloMode?: boolean },
    prompt: string,
): OpenCodeAccess {
    const mode = resolveMode(state.agentMode, state.customModes);
    if (mode.id === 'Chat') return 'none';
    const planning = prompt.includes('[PLAN_MODE: ON]') || (!!state.isPlanMode && !prompt.startsWith('[PROCEED]'));
    if (planning || mode.autonomy === 'read-only') return 'read';
    return state.isYoloMode ? 'full' : 'edit';
}

function describeAttachment(a: Attachment): string {
    const name = a.name || a.path || 'attachment';
    let text = a.data ?? '';
    if (text.startsWith('data:')) {
        const [header, body = ''] = text.split(',', 2);
        if (!header.startsWith('data:text/')) return `[Attached: ${name}. Its contents could not be passed to OpenCode.]`;
        text = new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
    }
    const lines = [`### Attached: ${name}${a.path && a.path !== name ? ` (${a.path})` : ''}`];
    if (a.gist) lines.push(a.gist);
    if (text) lines.push('```', text, '```');
    return lines.join('\n');
}

export function openCodePrompt(prompt: string, attachments: Attachment[]): string {
    return [prompt, ...attachments.map(describeAttachment)].join('\n\n');
}

function toolLine(e: Extract<OpenCodeEvent, { kind: 'tool' }>): string {
    const title = e.title.replace(/`/g, "'").replace(/\s+/g, ' ');
    const what = title ? `${e.tool}: \`${title}\`` : e.tool;
    return e.failed ? `_⚠ ${what} failed${e.error ? `: ${e.error.replace(/\s+/g, ' ')}` : ''}_` : `_⚙ ${what}_`;
}

/** OpenCode session of each conversation, per project folder. */
const sessions = new Map<string, string>();

/**
 * Run one turn and stream it into the chat. `store` is the app store (passed in, so this can be
 * tested without it).
 */
export async function runOpenCodeTurn(prompt: string, attachments: Attachment[], store: any): Promise<void> {
    // The chat panel has already added the user's message and an empty reply; other callers
    // (continuous mode, editor actions) may not have.
    const last = store.getState().agentMessages?.at(-1);
    if (!(last?.role === 'assistant' && !last.content)) {
        if (last?.role !== 'user') store.getState().addAgentMessage('user', prompt);
        store.getState().addAgentMessage('assistant', '');
    }
    store.getState().setIsAgentThinking(true);

    const state = store.getState();
    const key = `${state.activeAgentThreadId}\n${state.activeRoot}`;
    // A new or cleared conversation starts a new OpenCode session.
    const answeredBefore = state.agentMessages.slice(0, -1).some((m: any) => m.role === 'assistant' && m.content);
    if (!answeredBefore) sessions.delete(key);

    const parts: string[] = [];
    const show = () => store.getState().updateLastAgentMessage(parts.join('\n\n'));
    let unlisten: (() => void) | undefined;
    try {
        const status = await openCodeStatus();
        if (!status.available) throw new Error(status.reason ?? 'OpenCode is not available.');
        unlisten = await listen<OpenCodeEvent>('opencode-stream', ({ payload }) => {
            if (payload.sessionId) sessions.set(key, payload.sessionId);
            if (payload.kind === 'text') parts.push(payload.text);
            else if (payload.kind === 'tool') parts.push(toolLine(payload));
            else return;
            show();
        });
        const result = await invoke<{ text: string; sessionId: string | null }>('opencode_run', {
            prompt: openCodePrompt(prompt, attachments),
            sessionId: sessions.get(key) ?? null,
            access: openCodeAccess(state, prompt),
        });
        if (result.sessionId) sessions.set(key, result.sessionId);
        if (!parts.length) {
            parts.push(result.text || '_(OpenCode returned no text)_');
            show();
        }
    } catch (e: any) {
        const message = String(e?.message ?? e);
        // A session OpenCode no longer has would fail every following turn.
        if (/session not found|resource not found/i.test(message)) sessions.delete(key);
        parts.push(message.includes(STOPPED) ? '⏹ **Stopped by user.**' : `❌ **OpenCode:** ${message}`);
        show();
    } finally {
        unlisten?.();
        store.getState().setIsAgentThinking(false);
    }
}
