let config: { model?: string } = {};

export const visionAnalyzer = {
    reconfigure(next: { model?: string }): void {
        config = { ...config, ...next };
    },
    getConfig(): { model?: string } {
        return config;
    },
};
