/**
 * Headless side of the chat panel: backend event bookkeeping that must run
 * while the panel is mounted, independent of how it is drawn.
 *
 *  - ai-tool-call   → per-turn edited-file list (review banner) + trajectory
 *  - ai-tool-result → trajectory
 *  - ai-verify      → trajectory + live verify status for the activity strip
 *  - plan-approval-required → plan card waiting for Approve / Reject
 *  - ollama-progress → model load / tokens-per-second telemetry
 *
 * Ref-counted so StrictMode double-mounts don't double-subscribe.
 */
import { create } from 'zustand';
import { useStore } from '../../store';
import { getToolLabel } from '../../domain/agent/cleanAgentContent';
import { onBackendEvent } from '../../infrastructure/chat/chatPanelGateway';

export interface VerifyStatus {
    passed: boolean;
    title: string;
    ts: number;
}

export interface PendingPlan {
    plan: string;
    iteration?: number;
}

export interface InferenceProgress {
    status: 'loading' | 'generating' | 'complete';
    progress: number;
    tokensPerSec: number;
    remainingSecs: number;
}

interface ChatRuntimeState {
    verify: VerifyStatus | null;
    /** Plan mode: the agent stopped on AWAITING_APPROVAL. */
    pendingPlan: PendingPlan | null;
    /** Local model load / generation telemetry (`ollama-progress`). */
    inference: InferenceProgress | null;
}

export const useChatRuntime = create<ChatRuntimeState>(() => ({ verify: null, pendingPlan: null, inference: null }));

export function clearPendingPlan(): void {
    useChatRuntime.setState({ pendingPlan: null });
}

/** Tools whose `path` argument is a file the agent wrote. */
const EDIT_TOOLS = new Set([
    'write_to_file', 'file_write', 'create_file', 'file_edit',
    'search_replace_edit', 'str_replace', 'patch_file_content',
    'replace_file_content', 'multi_replace_file_content',
    'apply_shadow_patch', 'fast_apply',
]);

function argsPreview(args: unknown, max: number): string | undefined {
    if (args == null) return undefined;
    return (typeof args === 'string' ? args : JSON.stringify(args)).slice(0, max);
}

export function isFailedToolResult(raw: unknown): boolean {
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
    if (/^(Error:|Tool execution error:|Tool not found:)/.test(text) || text.includes('"Tool not found:')) return true;
    try {
        const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (j && typeof j === 'object' && ((j as any).status === 'error' || (j as any).status === 'blocked' || (j as any).success === false)) return true;
    } catch {
        if (text.includes('"status":"error"') || text.includes('"status":"blocked"')) return true;
    }
    return false;
}

function onToolCall(p: any): void {
    const name = String(p?.name || 'unknown');
    const st = useStore.getState();
    if (EDIT_TOOLS.has(name)) {
        const args = (p?.args && typeof p.args === 'object') ? p.args : {};
        const path = args.path || args.file_path || args.target || args.filepath || '';
        if (path) {
            st.addPendingAgentEdit({
                path,
                tool: name,
                preview: String(args.content || args.replace || args.new_string || args.patch || '').slice(0, 240),
            });
        }
    }
    st.pushTrajectoryEvent({ kind: 'tool_call', tool: name, title: getToolLabel(name), detail: argsPreview(p?.args, 400) });
    // The AIRI avatar wakes up on tool use.
    window.dispatchEvent(new CustomEvent('airi-bubble-wake'));
}

function onToolResult(p: any): void {
    const name = String(p?.name || 'tool');
    const raw = p?.result ?? '';
    const failed = isFailedToolResult(raw);
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    useStore.getState().pushTrajectoryEvent({
        kind: 'tool_result',
        tool: name,
        title: failed ? `✗ ${name}` : `✓ ${name}`,
        detail: text.slice(0, 800),
        success: !failed,
    });
}

function onVerify(p: any): void {
    const status = p?.status;
    const tool = p?.tool || 'build';
    const passed = status === 'passed';
    const title = passed
        ? `Verified — ${tool} passed`
        : status === 'exhausted'
            ? 'Verify retries exhausted — finishing with warnings'
            : `${tool} failed — self-fixing${p?.attempt ? ` (${p.attempt}/3)` : ''}`;
    useChatRuntime.setState({ verify: { passed, title, ts: Date.now() } });
    useStore.getState().pushTrajectoryEvent({ kind: passed ? 'tool_result' : 'error', tool: 'verify', title, success: passed });
}

function onPlanApproval(p: any): void {
    if (!p) return;
    useChatRuntime.setState({ pendingPlan: { plan: String(p.plan || ''), iteration: p.iteration } });
}

let inferenceTimer: ReturnType<typeof setTimeout> | null = null;
function onInferenceProgress(p: any): void {
    if (!p) return;
    if (inferenceTimer) clearTimeout(inferenceTimer);
    useChatRuntime.setState({
        inference: {
            status: p.status,
            progress: Number(p.progress) || 0,
            tokensPerSec: Number(p.tokens_per_sec) || 0,
            remainingSecs: Number(p.remaining_secs) || 0,
        },
    });
    if (p.status === 'complete') {
        inferenceTimer = setTimeout(() => useChatRuntime.setState({ inference: null }), 2000);
    }
}

let refs = 0;
let generation = 0;
let unsubs: Array<() => void> = [];
let clearVerifyUnsub: (() => void) | null = null;

export function attachChatPanelRuntime(): () => void {
    refs += 1;
    if (refs === 1) {
        const gen = ++generation;
        const pending = [
            onBackendEvent('ai-tool-call', onToolCall),
            onBackendEvent('ai-tool-result', onToolResult),
            onBackendEvent('ai-verify', onVerify),
            onBackendEvent('plan-approval-required', onPlanApproval),
            onBackendEvent('ollama-progress', onInferenceProgress),
        ];
        Promise.all(pending).then((fns) => {
            // Detached (or re-attached) before the listeners resolved: drop these.
            if (gen !== generation || refs === 0) fns.forEach((f) => f());
            else unsubs.push(...fns);
        });
        // Verify status belongs to the run that produced it.
        clearVerifyUnsub = useStore.subscribe((s, prev) => {
            if (s.isAgentThinking && !prev.isAgentThinking) useChatRuntime.setState({ verify: null });
        });
    }
    return () => {
        refs = Math.max(0, refs - 1);
        if (refs === 0) {
            generation += 1;
            unsubs.forEach((f) => f());
            unsubs = [];
            clearVerifyUnsub?.();
            clearVerifyUnsub = null;
        }
    };
}
