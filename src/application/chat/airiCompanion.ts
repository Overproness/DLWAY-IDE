/**
 * Opt-in AIRI companion stack (localStorage `airi.companion = '1'`).
 *
 * Voice, cognitive core, digital life (with a spoken greeting), consciousness
 * and biology are heavy and unrelated to coding, so they stay off unless the
 * user enables companion mode. When on, the chat state is broadcast as
 * `dlway-sync` so external AIRI surfaces can mirror the conversation.
 */
import { useStore } from '../../store';
import { emitBackendEvent } from '../../infrastructure/chat/chatPanelGateway';

export function isCompanionEnabled(): boolean {
    try { return localStorage.getItem('airi.companion') === '1'; } catch { return false; }
}

let started = false;

export function startAiriCompanionOnce(): void {
    if (started || !isCompanionEnabled()) return;
    started = true;

    void (async () => {
        const voice = await import('../../voice');
        if (!(await voice.initTTS())) {
            console.warn('[AIRI] voice system unavailable — companion stack not started');
            return;
        }
        import('../../cognitive-core').then(({ cognitiveCore }) => cognitiveCore.initialize()).catch(console.error);
        import('../../digital-life').then(({ digitalLife }) => {
            digitalLife.activate();
            setTimeout(() => {
                const greetings = ["Hey! I'm AIRI! I live here now!", 'Hi there! Ready to work together?', "Hello! I'm your AI companion!"];
                void voice.speak(greetings[Math.floor(Math.random() * greetings.length)], 'airi');
            }, 2000);
        }).catch(console.error);
        import('../../consciousness').then(({ consciousness }) => consciousness.awaken()).catch(console.error);
        import('../../biology').then(({ biology }) => biology.awaken()).catch(console.error);
        if (localStorage.getItem('airi.autonomous24x7') === '1') {
            import('../../autonomous-agent').then(({ autonomousAgent }) => autonomousAgent.startAutonomousLoop()).catch(console.error);
        }
    })().catch((e) => console.error('[AIRI] companion start failed:', e));

    startNeuralSync();
}

/** Broadcast chat + vitals to AIRI surfaces whenever the conversation changes. */
function startNeuralSync(): void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const broadcast = async () => {
        const [{ airiBiology }, { airiConsciousness }] = await Promise.all([
            import('../../airi/biology'),
            import('../../airi/consciousness'),
        ]);
        const s = useStore.getState();
        const bio: any = airiBiology.getState();
        const mind: any = airiConsciousness.getState();
        await emitBackendEvent('dlway-sync', {
            messages: s.agentMessages,
            agentInfo: {
                name: 'AIRI',
                status: s.isAgentThinking ? 'thinking' : (s.aiStatus === 'dead' ? 'error' : 'idle'),
                context: 'dlway-ide',
            },
            biology: { energy: bio.energy, mood: bio.mood, hunger: bio.hunger || 0 },
            consciousness: { selfAwareness: mind.selfAwareness, lastThought: mind.thoughts?.slice(-1)[0]?.content },
        });
    };
    useStore.subscribe((s, prev) => {
        if (s.agentMessages === prev.agentMessages && s.isAgentThinking === prev.isAgentThinking && s.aiStatus === prev.aiStatus) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { void broadcast().catch(() => { }); }, 250);
    });
    void broadcast().catch(() => { });
}
