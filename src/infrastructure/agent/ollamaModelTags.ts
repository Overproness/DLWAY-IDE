// Turns a toolbar model id ("Ollama|qwen3:8b") into the tag Ollama expects ("qwen3:8b").

export async function resolveOllamaModelTag(model: string): Promise<string> {
    const requested = (model || '').trim();
    if (!requested) return requested;
    const [, tag] = requested.includes('|') ? requested.split('|', 2) : ['', requested];
    return tag.trim() || requested;
}
