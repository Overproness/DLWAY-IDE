/**
 * Use-case: the chat panel's "send" button.
 *
 * Expands slash commands, routes to Studio when spec mode is on, records the
 * turn (checkpoint snapshot, trajectory, transcript rows) and hands the prompt
 * to the agent engine. Optionally reads the reply aloud when it finishes.
 */
import { useStore } from '../../store';
import { expandSlashCommand } from '../../domain/chat/slashCommands';
import { openStudioView } from './chatNavigation';
import { speakReply } from './chatVoice';

export type SendOutcome =
    | 'sent'
    | 'empty'
    | 'busy'
    | 'routed-to-specs'
    | 'continuous-stopped'
    | 'background'
    | 'panel:new'
    | 'panel:clear'
    | 'panel:help';

export interface SendOptions {
    /** Read the assistant reply aloud when the turn completes. */
    readAloud?: boolean;
    voicePreset?: string;
    onSpeakingChange?: (speaking: boolean) => void;
}

export async function sendChatTurn(raw: string, opts: SendOptions = {}): Promise<SendOutcome> {
    const st = useStore.getState();
    const text = raw.trim();

    if (st.isSpecModeActive && text) {
        st.setSpecsPrompt(text);
        openStudioView('specs');
        return 'routed-to-specs';
    }

    const activeTab = st.tabs.find((t) => t.id === st.activeTabId);
    const expanded = expandSlashCommand(text, activeTab?.language);

    if (expanded.kind === 'panel') {
        if (expanded.command === 'new') await st.createNewSession();
        if (expanded.command === 'clear') st.clearAgentMessages();
        return `panel:${expanded.command}` as SendOutcome;
    }
    if (expanded.kind === 'background') {
        void st.runBackgroundAgent(expanded.prompt);
        return 'background';
    }

    const prompt = expanded.prompt;

    // "stop" ends continuous mode without spending a model turn.
    if (/^stop\b/i.test(prompt) && st.isContinuousMode) {
        st.setContinuousMode(false);
        return 'continuous-stopped';
    }

    const context = [...st.attachedFiles];
    if (!prompt && context.length === 0) return 'empty';
    if (st.isAgentThinking) return 'busy';

    const openPaths = st.tabs.map((t) => t.path).filter(Boolean);
    void st.snapshotCheckpoint(openPaths);

    // "Keep going" armed: hand the prompt to the continuous loop, which runs
    // turn after turn until the work is done, the cap is hit, or the user stops it.
    if (st.isContinuousMode && context.length === 0 && prompt) {
        st.clearPendingAgentEdits();
        st.pushTrajectoryEvent({ kind: 'phase', title: 'Continuous run', detail: text.slice(0, 600) });
        const { runContinuousLoop } = await import('../../agent');
        await runContinuousLoop(prompt);
        return 'sent';
    }
    // Per-turn edit tracking: the review list shows only this turn's files.
    st.clearPendingAgentEdits();
    st.beginNewTurn();
    st.pushTrajectoryEvent({ kind: 'phase', title: 'User turn', detail: text.slice(0, 600) });
    st.setIsAgentThinking(true);
    st.addAgentMessage('user', prompt, context as any);
    st.clearAttachedFiles();
    st.addAgentMessage('assistant', '');
    import('../agent/syncAgentMessages').then((m) => m.scheduleChatHistorySync()).catch(() => { });

    try {
        const { ensureAgentRuntime } = await import('../performance/ensureAgentRuntime');
        await ensureAgentRuntime();
        const { sendAgentTurn } = await import('../agent/sendAgentTurn');
        await sendAgentTurn({ prompt, context: context as any });
    } catch (err: any) {
        console.error('[chat] agent turn failed:', err);
        useStore.getState().updateLastAgentMessage(`Error: ${err?.message || JSON.stringify(err)}`);
    } finally {
        useStore.getState().setIsAgentThinking(false);
        if (opts.readAloud) {
            const msgs = useStore.getState().agentMessages;
            const last = msgs[msgs.length - 1];
            if (last?.role === 'assistant' && last.content) {
                void speakReply(last.content, opts.voicePreset, opts.onSpeakingChange);
            }
        }
    }
    return 'sent';
}

/** Re-run an earlier user prompt: drop it and everything after, then send `text`. */
export async function resendFrom(messageIndex: number, text: string, opts: SendOptions = {}): Promise<SendOutcome> {
    const st = useStore.getState();
    if (st.isAgentThinking) return 'busy';
    st.truncateAgentMessages(messageIndex);
    return sendChatTurn(text, opts);
}
