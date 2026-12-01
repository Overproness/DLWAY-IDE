/**
 * Voice for the chat panel: dictation (Web Speech recognition) and reading
 * replies aloud (src/voice.ts). Browser APIs only — no backend involved.
 */
import { cleanAgentContent } from '../../domain/agent/cleanAgentContent';

export const VOICE_PRESETS = [
    'airi', 'sage', 'nova', 'kawaii', 'yamato', 'hana', 'ren', 'yuki', 'haru', 'sora', 'zero', 'aria',
] as const;

export type VoicePresetId = (typeof VOICE_PRESETS)[number];

/** Markdown → something a speech engine reads naturally. */
export function toSpeakableText(markdown: string, maxChars = 500): string {
    return cleanAgentContent(markdown)
        .replace(/```[\s\S]*?```/g, ' (code block) ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[#>*_~|-]{1,}/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxChars);
}

export async function speakReply(markdown: string, preset = 'airi', onSpeakingChange?: (speaking: boolean) => void): Promise<void> {
    const text = toSpeakableText(markdown);
    if (!text) return;
    const voice = await import('../../voice');
    onSpeakingChange?.(true);
    await voice.speak(text, preset, () => onSpeakingChange?.(false), () => onSpeakingChange?.(true));
}

export async function stopSpeaking(): Promise<void> {
    const voice = await import('../../voice');
    voice.stop();
}

export function isDictationSupported(): boolean {
    if (typeof window === 'undefined') return false;
    return !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
}

export interface DictationHandle {
    stop: () => void;
}

/**
 * Start one dictation utterance. `onText` receives the running transcript;
 * `onEnd` fires once recognition stops (silence, stop(), or error).
 */
export function startDictation(handlers: {
    onText: (transcript: string) => void;
    onEnd: (finalTranscript: string) => void;
    onError?: (message: string) => void;
}): DictationHandle | null {
    const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Recognition) return null;
    void stopSpeaking();

    const recognition = new Recognition();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = navigator.language || 'en-US';
    let transcript = '';

    recognition.onresult = (event: any) => {
        transcript = Array.from(event.results as ArrayLike<any>).map((r: any) => r[0].transcript).join('');
        handlers.onText(transcript);
    };
    recognition.onerror = (e: any) => handlers.onError?.(String(e?.error || 'Speech recognition error'));
    recognition.onend = () => handlers.onEnd(transcript);
    recognition.start();
    return { stop: () => recognition.stop() };
}
