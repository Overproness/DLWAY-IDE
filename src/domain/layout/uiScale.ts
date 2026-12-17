// How large the whole interface is drawn: text, icons, spacing and the editor together, as a browser's page zoom does. Kept as a
// factor (1 = 100%) in this machine's settings and applied to the window before anything else is drawn.

export const UI_SCALE_KEY = 'dlway.ui.scale';

/** The sizes offered in Settings and stepped through with Ctrl+= and Ctrl+-. */
export const UI_SCALE_PRESETS = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75] as const;

export const MIN_UI_SCALE = 0.7;
export const MAX_UI_SCALE = 2;

/** A stored or typed value as a usable factor: within bounds and rounded to whole percents; anything else is 100%. */
export function parseUiScale(raw: unknown): number {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isFinite(n) || n <= 0) return 1;
    return Math.round(Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, n)) * 100) / 100;
}

/** The next preset larger (`+1`) or smaller (`-1`) than `current`, or `current` at either end. */
export function stepUiScale(current: number, direction: 1 | -1): number {
    const presets = [...UI_SCALE_PRESETS];
    if (direction > 0) return presets.find(p => p > current + 0.001) ?? current;
    return [...presets].reverse().find(p => p < current - 0.001) ?? current;
}

export const percentOf = (scale: number): string => `${Math.round(scale * 100)}%`;
