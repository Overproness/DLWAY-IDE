let installed = false;

export function installOllamaGuard(): void {
    if (installed || typeof window === 'undefined') return;
    installed = true;

    // The full AIRI package used this hook to normalize Ollama requests before
    // subsystems booted. Native/browser Ollama routing now lives in service
    // wrappers, so the guard remains as a safe no-op compatibility layer.
}
