let ollamaBaseUrl = 'http://127.0.0.1:11434';
let ollamaHeaders: Record<string, string> | null = null;

export function refreshOllamaConfig(baseUrl: string, headers: Record<string, string> | null = null): void {
    ollamaBaseUrl = baseUrl || ollamaBaseUrl;
    ollamaHeaders = headers;
}

export function getOllamaConfig(): { baseUrl: string; headers: Record<string, string> | null } {
    return { baseUrl: ollamaBaseUrl, headers: ollamaHeaders };
}

export function invalidateInstalledModelCache(): void {
    // Compatibility hook for the original AIRI model cache.
}

export async function resolveOllamaModelTag(model: string): Promise<string> {
    const requested = (model || '').trim();
    if (!requested) return requested;
    const [, tag] = requested.includes('|') ? requested.split('|', 2) : ['', requested];
    return tag.trim() || requested;
}
