import { useStore } from '../../store';
import { mapBackendChatMessages } from '../../store/agentSlice';
import { attachAgentStreamSubscriber, registerAgentKeyboardShortcuts } from '../../infrastructure/agent/AgentStreamSubscriber';
import { attachAgentToolStream } from '../../infrastructure/agent/attachAgentToolStream';
import { scheduleDeferredHeavyStacks } from './bootstrapDeferredStacks';
import { invoke } from '../../tauri_bridge';
import { scheduleDeferredInit } from '../../memory_budget';

/**
 * Use-case: boot the agent event spine once per app session.
 *
 * Chat listeners are lightweight; the tool registry loads only when the user
 * sends a message.
 */
export async function bootstrapAgentRuntime(): Promise<void> {
    // The person's AI choice first: nothing below may pick or probe a model it does not allow.
    try {
        const { initAiAccess } = await import('../ai/aiAccessService');
        await initAiAccess();
    } catch (e) {
        console.warn('[bootstrapAgentRuntime] AI access not loaded:', e);
    }
    scheduleDeferredHeavyStacks();
    console.log('[bootstrapAgentRuntime] attaching stream subscriber');
    registerAgentKeyboardShortcuts();
    await attachAgentStreamSubscriber();
    attachAgentToolStream();

    scheduleDeferredInit(async () => {
        const { validateStartupModel } = await import('./validateStartupModel');
        await validateStartupModel();
        const root = useStore.getState().activeRoot;
        if (root) {
            import('../../infrastructure/workspace/workspaceProject').then(m => m.syncWorkspaceCompat(root));
        }
        try {
            const raw = await invoke<unknown>('get_agent_messages');
            const messages = mapBackendChatMessages(raw);
            useStore.getState().setAgentMessages(messages.length > 0 ? messages : []);
        } catch {
            useStore.getState().setAgentMessages([]);
        }
    }, 2_500);

    // Local defaults only — zero network/Rust heavy work on critical path.
    const { applyOfflineAgentDefaults } = await import('./bootstrapOfflineAgentStack');
    applyOfflineAgentDefaults();
}
