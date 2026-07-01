let listening = false;

export const airiVoiceActivation = {
    async startConversation(): Promise<void> {
        listening = true;
    },
    stopListening(): void {
        listening = false;
    },
    isListening(): boolean {
        return listening;
    },
};
