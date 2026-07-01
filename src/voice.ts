let activeUtterance: SpeechSynthesisUtterance | null = null;

export type VoicePreset = 'default' | 'airi' | string;

export function isSpeaking(): boolean {
    return activeUtterance !== null;
}

export function getProvider(): string {
    return 'browser';
}

export async function initTTS(): Promise<boolean> {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

export function stop(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    activeUtterance = null;
}

export async function speak(
    text: string,
    _preset: VoicePreset = 'default',
    onEnd?: () => void,
    onStart?: () => void,
): Promise<void> {
    if (!(await initTTS())) {
        onEnd?.();
        return;
    }

    stop();
    const utterance = new SpeechSynthesisUtterance(text);
    activeUtterance = utterance;
    utterance.rate = 1;
    utterance.pitch = _preset === 'airi' ? 1.08 : 1;
    utterance.onstart = () => onStart?.();
    utterance.onend = () => {
        if (activeUtterance === utterance) activeUtterance = null;
        onEnd?.();
    };
    utterance.onerror = () => {
        if (activeUtterance === utterance) activeUtterance = null;
        onEnd?.();
    };
    window.speechSynthesis.speak(utterance);
}
