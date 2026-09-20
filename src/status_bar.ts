import { invoke } from './tauri_bridge.ts';

export function initStatusBar() {
    const modelSelector = document.getElementById("model-selector");

    if (modelSelector) {
        modelSelector.onclick = () => switchModel();
    }

    // Poll process stats sparingly — each invoke allocates in the webview.
    setInterval(updateStats, 15_000);
}

async function switchModel() {
    const models = ["gpt-4o", "gpt-4-turbo", "claude-3-5-sonnet", "gemini-1.5-pro", "grok-beta"];
    const current = document.getElementById("current-model")?.innerText || "gpt-4o";

    // Simple cycle for now, ideally a context menu
    const nextIndex = (models.indexOf(current.toLowerCase()) + 1) % models.length;
    const nextModel = models[nextIndex];

    const modelSpan = document.getElementById("current-model");
    if (modelSpan) modelSpan.innerText = nextModel.toUpperCase();

    try {
        await invoke("set_ai_model", { model: nextModel });
    } catch (e) {
        console.error("Failed to set model:", e);
    }
}

async function updateStats() {
    try {
        const stats = await invoke<any>("get_process_stats");
        const perfSpan = document.getElementById("perf-stats");
        if (perfSpan && stats) {
            const total = stats.snapshot?.total_working_set_mb ?? stats.memory_mb ?? 0;
            perfSpan.innerText = `RAM: ${Number(total).toFixed(0)}MB (tree) | CPU: ${stats.cpu_usage.toFixed(1)}%`;
        }
    } catch (e) {
        // Silently fail stats if backend not ready
    }
}
