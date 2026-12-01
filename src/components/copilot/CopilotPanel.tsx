// Secondary side bar: the AIRI agent panel.
//
//   top bar   conversation switcher · Chat / Studio / Memory · new · options
//   body      transcript (or empty state) | Agent Studio | memory browser
//   dock      activity strip · notices · composer
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../store';
import type { AgentStudioSubView } from '../../domain/agentStudio/AgentStudioSubView';
import type { Starter } from '../../domain/chat/starters';
import { cleanAgentContent } from '../../domain/agent/cleanAgentContent';
import { attachChatPanelRuntime } from '../../application/chat/chatPanelRuntime';
import { startAiriCompanionOnce } from '../../application/chat/airiCompanion';
import { resendFrom, sendChatTurn, type SendOutcome } from '../../application/chat/sendChatTurn';
import { stopSpeaking } from '../../application/chat/chatVoice';
import {
    FOCUS_COMPOSER_EVENT, OPEN_STUDIO_EVENT, SET_VIEW_EVENT, normalizeSurface, openStudioView, type ChatSurface,
} from '../../application/chat/chatNavigation';
import { showToast } from '../ToastManager';
import TopBar from './TopBar';
import Transcript from './Transcript';
import EmptyState from './EmptyState';
import ActivityStrip, { useActivityLabel } from './ActivityStrip';
import Notices from './Notices';
import Composer, { type ComposerHandle } from './Composer';
import { IconButton, useStoredFlag, useStoredString } from './primitives';
import './copilot.css';

const AgentStudioPanel = lazy(() => import('../agentStudio/AgentStudioPanel'));
const MemoryView = lazy(() => import('./MemoryView'));
const AiriPanel = lazy(() => import('../AiriPanel').then((m) => ({ default: m.AiriPanel })));

const Loading: React.FC = () => <div className="cx-center-note">Loading…</div>;

const AiriStage: React.FC<{ speaking: boolean }> = ({ speaking }) => {
    const character = useStore((s) => s.avatarCharacter);
    const messages = useStore((s) => s.agentMessages);
    const [collapsed, setCollapsed] = useStoredFlag('copilot.avatarCollapsed', false);
    const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.content);
    const caption = speaking && last ? cleanAgentContent(last.content).slice(0, 220) : '';
    return (
        <div className={`cx-stage${collapsed ? ' is-collapsed' : ''}`}>
            {!collapsed && (
                <Suspense fallback={null}>
                    <AiriPanel character={character || 'airi'} transparent style={{ width: '100%', height: '100%' }} />
                </Suspense>
            )}
            {!collapsed && caption && <div className="cx-stage-caption">{caption}</div>}
            {!collapsed && (
                <span className="cx-stage-toggle">
                    <IconButton icon="chevron-up" label="Hide avatar" onClick={() => setCollapsed(true)} />
                </span>
            )}
        </div>
    );
};

const CopilotPanel: React.FC = () => {
    const [surface, setSurface] = useState<ChatSurface>('chat');
    const [studioView, setStudioView] = useState<AgentStudioSubView>('research');
    const [helpOpen, setHelpOpen] = useState(false);
    const [speaking, setSpeaking] = useState(false);
    const [readAloud, setReadAloud] = useStoredFlag('copilot.readAloud', false);
    const [voicePreset, setVoicePreset] = useStoredString('copilot.voicePreset', 'airi');
    const composerRef = useRef<ComposerHandle>(null);

    const hasMessages = useStore((s) => s.agentMessages.length > 0);
    const isThinking = useStore((s) => s.isAgentThinking);
    const uiMode = useStore((s) => s.agentUiMode);
    const activity = useActivityLabel();

    // Headless wiring that must live as long as the panel.
    useEffect(() => attachChatPanelRuntime(), []);
    useEffect(() => { startAiriCompanionOnce(); }, []);
    useEffect(() => {
        if (Object.keys(useStore.getState().agentThreads || {}).length === 0) {
            useStore.getState().createAgentThread('Chat 1');
        }
    }, []);

    const sendOptions = { readAloud, voicePreset, onSpeakingChange: setSpeaking };
    const optsRef = useRef(sendOptions);
    optsRef.current = sendOptions;

    const handleOutcome = useCallback((outcome: SendOutcome) => {
        switch (outcome) {
            case 'panel:help': setHelpOpen(true); break;
            case 'routed-to-specs': setSurface('studio'); setStudioView('specs'); break;
            case 'background': showToast('Started a background agent', 'info'); break;
            case 'continuous-stopped': showToast('Looping run will stop after this step', 'info'); break;
            case 'busy': showToast('AIRI is still working — stop the run or wait for it to finish', 'warning'); break;
            default: break;
        }
    }, []);

    const send = useCallback(async (text: string) => {
        setSurface('chat');
        handleOutcome(await sendChatTurn(text, optsRef.current));
    }, [handleOutcome]);

    const resend = useCallback((index: number, text: string) => {
        void resendFrom(index, text, optsRef.current).then(handleOutcome);
    }, [handleOutcome]);

    const onStarter = useCallback((s: Starter) => {
        if (s.kind === 'studio') openStudioView(s.view);
        else void send(s.prompt);
    }, [send]);

    // External steering: other parts of the IDE switch views or start missions.
    useEffect(() => {
        const onSetView = (e: Event) => {
            const n = normalizeSurface((e as CustomEvent).detail?.view);
            if (!n) return;
            setSurface(n.surface);
            if (n.studio) setStudioView(n.studio);
        };
        const onOpenStudio = (e: Event) => {
            const d = (e as CustomEvent<{ tab?: AgentStudioSubView; query?: string; url?: string }>).detail;
            if (!d?.tab) return;
            setStudioView(d.tab);
            setSurface('studio');
            if (d.query || d.url) {
                // Give the lazily loaded mission view a moment to subscribe.
                setTimeout(() => window.dispatchEvent(new CustomEvent('manus:prefill', { detail: { query: d.query, url: d.url } })), 250);
            }
        };
        const onVoiceMission = (e: Event) => {
            const text = (e as CustomEvent).detail?.text;
            if (text) void send(text);
        };
        window.addEventListener(SET_VIEW_EVENT, onSetView);
        window.addEventListener(OPEN_STUDIO_EVENT, onOpenStudio);
        window.addEventListener('airi-voice-mission', onVoiceMission);
        return () => {
            window.removeEventListener(SET_VIEW_EVENT, onSetView);
            window.removeEventListener(OPEN_STUDIO_EVENT, onOpenStudio);
            window.removeEventListener('airi-voice-mission', onVoiceMission);
        };
    }, [send]);

    // Focus the composer when returning to the chat surface.
    useEffect(() => {
        if (surface === 'chat') composerRef.current?.focus();
    }, [surface]);

    // Ctrl+L (agent.action.focusChat) while the chat is already showing.
    useEffect(() => {
        const onFocusComposer = () => {
            setSurface('chat');
            setTimeout(() => composerRef.current?.focus(), 0);
        };
        window.addEventListener(FOCUS_COMPOSER_EVENT, onFocusComposer);
        return () => window.removeEventListener(FOCUS_COMPOSER_EVENT, onFocusComposer);
    }, []);

    return (
        <div className="cx-scope cx-root" aria-label="AIRI agent">
            <TopBar surface={surface} onSurface={setSurface} helpOpen={helpOpen} setHelpOpen={setHelpOpen} />

            {surface === 'chat' && (
                <>
                    {uiMode === 'airi' && <AiriStage speaking={speaking || isThinking} />}
                    <div className="cx-body">
                        {hasMessages
                            ? <Transcript onResend={resend} activity={activity} readAloudPreset={voicePreset} />
                            : <div className="cx-scroll"><EmptyState onStarter={onStarter} /></div>}
                    </div>
                    <div className="cx-dock">
                        <ActivityStrip showStop={false} />
                        <Notices />
                        <Composer
                            ref={composerRef}
                            onSend={send}
                            readAloud={readAloud}
                            setReadAloud={setReadAloud}
                            voicePreset={voicePreset}
                            setVoicePreset={setVoicePreset}
                            speaking={speaking}
                            onStopSpeaking={() => { void stopSpeaking(); setSpeaking(false); }}
                        />
                    </div>
                </>
            )}

            {surface === 'studio' && (
                <>
                    <div className="cx-body">
                        <Suspense fallback={<Loading />}>
                            <AgentStudioPanel activeSubView={studioView} onSubViewChange={setStudioView} />
                        </Suspense>
                    </div>
                    <div className="cx-dock" style={{ paddingTop: isThinking ? 6 : 0 }}><ActivityStrip /></div>
                </>
            )}

            {surface === 'memory' && (
                <>
                    <Suspense fallback={<Loading />}><MemoryView /></Suspense>
                    <div className="cx-dock" style={{ paddingTop: isThinking ? 6 : 0 }}><ActivityStrip /></div>
                </>
            )}
        </div>
    );
};

export default CopilotPanel;
