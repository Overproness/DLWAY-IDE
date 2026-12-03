// Feed the IDE's colour theme into the web Studio's CSS variables (HSL triplets), so Studio screens
// follow the IDE. Only the colours that matter most; the rest keep the web's values.
import type { ThemeKind } from '../bridge';

const MAP: Array<[string, string[]]> = [
    ['--background', ['--vscode-editor-background']],
    ['--foreground', ['--vscode-editor-foreground', '--vscode-foreground']],
    ['--card', ['--vscode-sideBar-background', '--vscode-editor-background']],
    ['--card-foreground', ['--vscode-editor-foreground', '--vscode-foreground']],
    ['--popover', ['--vscode-menu-background', '--vscode-dropdown-background']],
    ['--popover-foreground', ['--vscode-menu-foreground', '--vscode-foreground']],
    ['--border', ['--vscode-panel-border', '--vscode-widget-border']],
    ['--input', ['--vscode-input-border', '--vscode-panel-border']],
    ['--muted', ['--vscode-list-hoverBackground', '--vscode-input-background']],
    ['--muted-foreground', ['--vscode-descriptionForeground']],
    ['--secondary', ['--vscode-button-secondaryBackground', '--vscode-input-background']],
    ['--studio-bg', ['--vscode-editor-background']],
    ['--studio-panel', ['--vscode-sideBar-background']],
    ['--studio-sidebar', ['--vscode-sideBar-background']],
    ['--studio-border', ['--vscode-panel-border']],
];

/** "#1e1e1e" / "rgb(30, 30, 30)" → "0 0% 12%"; null for transparent or unreadable colours. */
export function toHslTriplet(color: string, probe: HTMLElement): string | null {
    probe.style.color = '';
    probe.style.color = color.trim();
    if (!probe.style.color) return null;
    const match = getComputedStyle(probe).color.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?/);
    if (!match) return null;
    if (match[4] !== undefined && Number(match[4]) < 0.5) return null;
    const [r, g, b] = [1, 2, 3].map((i) => Number(match[i]) / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (d !== 0) {
        if (max === r) h = ((g - b) / d) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h = Math.round(h * 60);
        if (h < 0) h += 360;
    }
    return `${h} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

export function applyIdeColours(kind: ThemeKind): void {
    const root = document.documentElement;
    root.classList.remove('light', 'dark');
    root.classList.add(kind);
    root.style.colorScheme = kind;
    let source: CSSStyleDeclaration;
    try {
        if (window.parent === window) return;
        source = window.parent.getComputedStyle(window.parent.document.documentElement);
    } catch {
        return;
    }
    const probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.appendChild(probe);
    for (const [target, candidates] of MAP) {
        const value = candidates.map((name) => source.getPropertyValue(name)).find((v) => v.trim());
        const triplet = value ? toHslTriplet(value, probe) : null;
        if (triplet) root.style.setProperty(target, triplet);
        else root.style.removeProperty(target);
    }
    probe.remove();
}
