// Pure Performance Hub helpers: the composite score's color/band (this
// app's own status tokens — unlike Lighthouse's per-tile gauges, the
// composite is a DLWAY-native score, not a re-rendering of a Lighthouse
// score) and small display formatters for the source tiles.

export type ScoreBand = 'poor' | 'average' | 'good';

export function scoreBand(score: number): ScoreBand {
    if (score >= 90) return 'good';
    if (score >= 50) return 'average';
    return 'poor';
}

export function scoreColor(score: number): string {
    const band = scoreBand(score);
    return band === 'good' ? 'var(--color-accent-green)' : band === 'average' ? 'var(--color-accent-yellow)' : 'var(--color-accent-red)';
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB'];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex += 1;
    }
    return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unitIndex]}`;
}

export const MODULE_LABELS: Record<string, string> = {
    'lighthouse-ci': 'Lighthouse CI',
    'bundle-analyzer': 'Bundle Analyzer',
    'image-optimizer': 'Image Optimizer',
    'cdn-configurator': 'CDN Configurator',
};

export function moduleLabel(moduleId: string): string {
    return MODULE_LABELS[moduleId] ?? moduleId;
}
