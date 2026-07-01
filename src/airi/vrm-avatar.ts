type Emotion = 'neutral' | 'happy' | 'thinking' | 'excited' | 'concerned' | 'focused' | string;

export const airiVRMAvatar = {
    async initialize(_container: HTMLElement, _modelUrl?: string): Promise<void> {
        return;
    },
    dispose(): void {
        return;
    },
    onResize(): void {
        return;
    },
    setSpeaking(_speaking: boolean): void {
        return;
    },
    setThinking(_thinking: boolean): void {
        return;
    },
    setListening(_listening: boolean): void {
        return;
    },
    setEmotion(_emotion: Emotion): void {
        return;
    },
};
