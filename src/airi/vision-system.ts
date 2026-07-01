let running = false;

export const airiVision = {
    async start(): Promise<void> {
        running = true;
    },
    stop(): void {
        running = false;
    },
    isRunning(): boolean {
        return running;
    },
};
