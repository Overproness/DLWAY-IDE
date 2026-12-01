/**
 * Small display helpers for the chat panel (labels, time, counts).
 */

export interface MessageLike {
    role: string;
    content?: unknown;
}

/** Messages the transcript renders: user/assistant, minus raw tool JSON rows. */
export function isTranscriptMessage(m: MessageLike): boolean {
    if (m.role !== 'user' && m.role !== 'assistant') return false;
    if (typeof m.content === 'string') {
        const t = m.content.trim();
        if (t.startsWith('{') || t.startsWith('[')) return false;
    }
    return true;
}

/** `"Ollama|qwen3:35b"` → `{ provider: 'Ollama', id: 'qwen3:35b' }`. */
export function splitModelId(model: string | null | undefined): { provider: string; id: string } {
    const raw = (model || '').trim();
    if (!raw) return { provider: '', id: '' };
    const bar = raw.indexOf('|');
    if (bar < 0) return { provider: '', id: raw };
    return { provider: raw.slice(0, bar), id: raw.slice(bar + 1) };
}

/** Short label for a model pill: drops provider and org prefixes. */
export function shortModelLabel(model: string | null | undefined): string {
    const { id } = splitModelId(model);
    if (!id) return '';
    const last = id.split('/').pop() || id;
    return last.replace(/:latest$/, '');
}

/** Store value for a model entry from `availableModels`. */
export function modelValue(m: { provider: string; id: string }): string {
    const p = m.provider || '';
    return `${p.charAt(0).toUpperCase()}${p.slice(1)}|${m.id}`;
}

export function isActiveModel(current: string, m: { provider: string; id: string }): boolean {
    if (!current) return false;
    return current === modelValue(m) || current.toLowerCase() === modelValue(m).toLowerCase() || current.endsWith(`|${m.id}`) || current === m.id;
}

/** Archived sessions store `updated_at` in seconds or ms depending on writer. */
export function toEpochMs(ts: number | null | undefined): number {
    if (!ts || !Number.isFinite(ts)) return 0;
    return ts < 1e12 ? ts * 1000 : ts;
}

export function formatRelativeTime(ts: number, now: number = Date.now()): string {
    const ms = toEpochMs(ts);
    if (!ms) return '';
    const diff = Math.max(0, now - ms);
    const min = Math.floor(diff / 60_000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day < 7) return `${day}d ago`;
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** `65_000` → `1:05`; `3_725_000` → `1:02:05`. */
export function formatClock(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** `8_400` → `8s`; `95_000` → `1m 35s`. */
export function formatDuration(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${s % 60}s`;
}

export function formatTokens(n: number): string {
    if (!n || n < 0) return '0';
    if (n < 1000) return String(Math.round(n));
    if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function basename(path: string): string {
    return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() || path;
}

/** Conversation title from its first user message. */
export function deriveTitle(messages: MessageLike[], fallback: string): string {
    const first = messages.find((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim());
    if (!first) return fallback;
    const line = String(first.content).replace(/\s+/g, ' ').trim();
    return line.length > 48 ? line.slice(0, 47) + '…' : line;
}
