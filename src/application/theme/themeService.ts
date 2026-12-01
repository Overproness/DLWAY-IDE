/**
 * Color themes: VS Code's built-in themes plus themes from installed
 * extensions, applied to the whole IDE (workbench CSS variables, the code
 * editor and the terminal), as VS Code does.
 *
 * Theme ids: built-ins use their short id ("light-modern"); extension themes
 * use "ext:<absolute path of the theme file>".
 */
import {
    parseJsonc,
    resolveWorkbenchColors,
    themeTypeOf,
    type ColorDefaults,
    type ThemeType,
} from '../../domain/theme/colorRegistry';
import { buildMonacoTheme, type TokenColorRule } from '../../domain/theme/monacoTheme';
import { listExtensionThemes, readThemeFile } from '../../infrastructure/theme/extensionThemes';
import { useStore } from '../../store';

export type ThemeGroup = 'light' | 'dark' | 'hc';

export interface ColorThemeEntry {
    id: string;
    label: string;
    type: ThemeType;
    /** Extension that contributed it; undefined for built-ins. */
    extensionId?: string;
}

/**
 * DLWAY's own themes: the website's palette (dlway.org, and its Studio's "DLWAY Dark" and
 * "DLWAY Light"), built by scripts/build-dlway-themes.mjs. DLWAY Dark is the default look.
 */
export const DEFAULT_COLOR_THEME = 'dlway-dark';

/** DLWAY's themes first, then VS Code's built-in color themes (MIT, © Microsoft) in VS Code's picker order. */
export const BUILTIN_THEMES: readonly ColorThemeEntry[] = [
    { id: 'dlway-dark', label: 'DLWAY Dark', type: 'dark' },
    { id: 'dlway-light', label: 'DLWAY Light', type: 'light' },
    { id: 'dark-2026', label: 'Dark 2026', type: 'dark' },
    { id: 'dark-modern', label: 'Dark Modern', type: 'dark' },
    { id: 'dark-plus', label: 'Dark+', type: 'dark' },
    { id: 'dark-vs', label: 'Dark (Visual Studio)', type: 'dark' },
    { id: 'abyss', label: 'Abyss', type: 'dark' },
    { id: 'kimbie-dark', label: 'Kimbie Dark', type: 'dark' },
    { id: 'monokai', label: 'Monokai', type: 'dark' },
    { id: 'monokai-dimmed', label: 'Monokai Dimmed', type: 'dark' },
    { id: 'solarized-dark', label: 'Solarized Dark', type: 'dark' },
    { id: 'tomorrow-night-blue', label: 'Tomorrow Night Blue', type: 'dark' },
    { id: 'light-2026', label: 'Light 2026', type: 'light' },
    { id: 'light-modern', label: 'Light Modern', type: 'light' },
    { id: 'light-plus', label: 'Light+', type: 'light' },
    { id: 'light-vs', label: 'Light (Visual Studio)', type: 'light' },
    { id: 'quiet-light', label: 'Quiet Light', type: 'light' },
    { id: 'solarized-light', label: 'Solarized Light', type: 'light' },
    { id: 'hc-black', label: 'Dark High Contrast', type: 'hcDark' },
    { id: 'hc-light', label: 'Light High Contrast', type: 'hcLight' },
];

const builtinFiles = import.meta.glob<{ default: any }>('../../assets/themes/*.json');

function builtinLoader(id: string): (() => Promise<any>) | undefined {
    const load = builtinFiles[`../../assets/themes/${id}.json`];
    return load ? async () => (await load()).default : undefined;
}

let colorDefaults: Promise<ColorDefaults> | null = null;
function loadColorDefaults(): Promise<ColorDefaults> {
    colorDefaults ??= builtinLoader('vscode-color-defaults')!();
    return colorDefaults;
}

export function themeGroupOf(type: ThemeType): ThemeGroup {
    return type === 'light' ? 'light' : type === 'dark' ? 'dark' : 'hc';
}

/** Built-in themes plus every color theme contributed by an installed extension. */
export async function listColorThemes(): Promise<ColorThemeEntry[]> {
    const fromExtensions = await listExtensionThemes();
    const extensionEntries: ColorThemeEntry[] = fromExtensions.map((t) => ({
        id: `ext:${t.absolutePath || t.path}`,
        label: t.label || 'Unnamed theme',
        type: themeTypeOf(t.uiTheme),
        extensionId: t.extensionId,
    }));
    return [...BUILTIN_THEMES, ...extensionEntries];
}

// ── Loading ──────────────────────────────────────────────────────────────────

interface LoadedTheme {
    name: string;
    type: ThemeType;
    colors: Record<string, unknown>;
    tokenColors: TokenColorRule[];
}

function dirnameOf(path: string): string {
    const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    return i >= 0 ? path.slice(0, i) : '.';
}

function joinPath(dir: string, relative: string): string {
    const sep = dir.includes('\\') ? '\\' : '/';
    const parts = `${dir}${sep}${relative}`.split(/[\\/]/);
    const out: string[] = [];
    for (const part of parts) {
        if (part === '.' || part === '') {
            if (out.length === 0 && part === '') out.push(''); // keep a leading "/"
            continue;
        }
        if (part === '..') out.pop();
        else out.push(part);
    }
    return out.join(sep);
}

/** An extension theme file, following `include` and a `tokenColors` file path like VS Code. */
async function loadExtensionThemeFile(path: string, depth = 0): Promise<{ colors: Record<string, unknown>; tokenColors: TokenColorRule[]; json: any }> {
    if (depth > 5) throw new Error('Theme include chain is too deep');
    const json = parseJsonc(await readThemeFile(path));
    let colors: Record<string, unknown> = {};
    let tokenColors: TokenColorRule[] = [];
    if (typeof json.include === 'string') {
        const base = await loadExtensionThemeFile(joinPath(dirnameOf(path), json.include), depth + 1);
        colors = base.colors;
        tokenColors = base.tokenColors;
    }
    let own: TokenColorRule[] = [];
    if (Array.isArray(json.tokenColors)) own = json.tokenColors;
    else if (typeof json.tokenColors === 'string' && json.tokenColors.toLowerCase().endsWith('.json')) {
        const file = parseJsonc(await readThemeFile(joinPath(dirnameOf(path), json.tokenColors)));
        own = Array.isArray(file) ? file : Array.isArray(file.tokenColors) ? file.tokenColors : [];
    }
    // TextMate .tmTheme token files are not supported; workbench colors still apply.
    return { colors: { ...colors, ...(json.colors || {}) }, tokenColors: [...tokenColors, ...own], json };
}

async function loadTheme(id: string, uiTheme?: string): Promise<LoadedTheme> {
    const builtin = BUILTIN_THEMES.find((t) => t.id === id);
    if (builtin) {
        const json = await builtinLoader(id)!();
        return { name: builtin.label, type: builtin.type, colors: json.colors || {}, tokenColors: json.tokenColors || [] };
    }
    if (id.startsWith('ext:')) {
        const path = id.slice(4);
        const { colors, tokenColors, json } = await loadExtensionThemeFile(path);
        const type = themeTypeOf(json.type ?? uiTheme, typeof colors['editor.background'] === 'string' ? (colors['editor.background'] as string) : undefined);
        return { name: json.name || path.split(/[\\/]/).pop() || 'Theme', type, colors, tokenColors };
    }
    throw new Error(`Unknown color theme: ${id}`);
}

// ── Applying ─────────────────────────────────────────────────────────────────

const THEME_KEY = 'workbench.colorTheme';
/** Pre-2026 keys: an extension theme path and the Monaco theme name. */
const LEGACY_PATH_KEY = 'active-theme-path';
const LEGACY_MONACO_KEY = 'active-monaco-theme';

/** CSS variables the last applied theme set, so the next one starts clean. */
let appliedVariables: string[] = [];
let currentId: string | null = null;

function cssVar(colorId: string): string {
    return `--vscode-${colorId.replace(/\./g, '-')}`;
}

/** VS Code draws nothing for a null color; for surfaces and borders that is "transparent". */
function isSurfaceOrBorder(colorId: string): boolean {
    return /(background|border|shadow|outline)/i.test(colorId);
}

const KIND_ATTR: Record<ThemeType, string> = {
    dark: 'vscode-dark',
    light: 'vscode-light',
    hcDark: 'vscode-high-contrast',
    hcLight: 'vscode-high-contrast-light',
};

function applyWorkbenchColors(colors: Record<string, string | null>, type: ThemeType): void {
    const root = document.documentElement;
    for (const name of appliedVariables) root.style.removeProperty(name);
    appliedVariables = [];

    const set = (name: string, value: string) => {
        root.style.setProperty(name, value);
        appliedVariables.push(name);
    };

    for (const [id, value] of Object.entries(colors)) {
        if (value) {
            set(cssVar(id), value);
            // "r, g, b" companions for rgba(var(--…-rgb), a) in CSS.
            if (/^#[0-9a-f]{6}/i.test(value)) {
                const n = (i: number) => parseInt(value.slice(i, i + 2), 16);
                set(`${cssVar(id)}-rgb`, `${n(1)}, ${n(3)}, ${n(5)}`);
            }
        } else if (isSurfaceOrBorder(id)) {
            set(cssVar(id), 'transparent');
        } else if (/foreground$/i.test(id) && colors.foreground) {
            // No color of its own: VS Code inherits the general foreground.
            set(cssVar(id), colors.foreground);
        }
    }
    // The terminal has no background of its own unless the theme gives one.
    if (!colors['terminal.background']) {
        const panel = colors['panel.background'] ?? colors['editor.background'];
        if (panel) set(cssVar('terminal.background'), panel);
    }

    const kind = KIND_ATTR[type];
    document.body.setAttribute('data-vscode-theme-kind', kind);
    document.body.classList.remove(...Object.values(KIND_ATTR));
    document.body.classList.add(kind);
    root.style.setProperty('--vscode-is-dark', type === 'dark' || type === 'hcDark' ? 'true' : 'false');
    root.style.colorScheme = type === 'light' || type === 'hcLight' ? 'light' : 'dark';
}

async function applyEditorTheme(themeId: string, data: ReturnType<typeof buildMonacoTheme>): Promise<string> {
    const { loader } = await import('@monaco-editor/react');
    const monaco = await loader.init();
    const name = `dlway-theme-${themeId.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`.slice(0, 120);
    monaco.editor.defineTheme(name, data as any);
    monaco.editor.setTheme(name);
    return name;
}

export interface ApplyOptions {
    /** Remember the choice for the next start (false while previewing in the picker). */
    persist?: boolean;
    /** uiTheme of an extension theme, when its file does not say. */
    uiTheme?: string;
}

/** Apply a color theme to the whole IDE. Returns false (and changes nothing) if it cannot be loaded. */
export async function applyColorTheme(id: string, options: ApplyOptions = {}): Promise<boolean> {
    const persist = options.persist ?? true;
    let theme: LoadedTheme;
    let defaults: ColorDefaults;
    try {
        [theme, defaults] = await Promise.all([loadTheme(id, options.uiTheme), loadColorDefaults()]);
    } catch (error) {
        console.error('[theme] could not load', id, error);
        return false;
    }

    const colors = resolveWorkbenchColors(theme.colors, theme.type, defaults);
    applyWorkbenchColors(colors, theme.type);

    const { applyThemeWallpaper } = await import('./themeWallpaper');
    const hasWallpaper = applyThemeWallpaper(theme.name);

    const editorTheme = buildMonacoTheme(theme.type, theme.tokenColors, colors, theme.colors);
    // Let the wallpaper show through the code editor.
    if (hasWallpaper) editorTheme.colors['editor.background'] = '#00000000';
    const monacoName = await applyEditorTheme(id, editorTheme);
    currentId = id;

    // Editors and terminals re-read the theme from the store.
    useStore.getState().setTheme(monacoName);
    if (persist) {
        try {
            localStorage.setItem(THEME_KEY, id);
            localStorage.removeItem(LEGACY_PATH_KEY);
        } catch { /* storage unavailable */ }
    }
    window.dispatchEvent(new CustomEvent('theme:changed', { detail: { id, type: theme.type } }));
    return true;
}

/** The theme id chosen in settings, or null when none was chosen (DLWAY Dark is used). */
export function getSavedColorThemeId(): string | null {
    try {
        const saved = localStorage.getItem(THEME_KEY);
        if (saved) return saved;
        const legacyPath = localStorage.getItem(LEGACY_PATH_KEY);
        return legacyPath ? `ext:${legacyPath}` : null;
    } catch {
        return null;
    }
}

/** The theme on screen right now. */
export function getCurrentColorThemeId(): string {
    return currentId ?? getSavedColorThemeId() ?? DEFAULT_COLOR_THEME;
}

/** Back to the default theme (DLWAY Dark), forgetting the saved choice unless `persist` is false. */
export function resetColorTheme(options: { persist?: boolean } = {}): void {
    if (options.persist ?? true) {
        try {
            localStorage.removeItem(THEME_KEY);
            localStorage.removeItem(LEGACY_PATH_KEY);
            localStorage.removeItem(LEGACY_MONACO_KEY);
        } catch { /* storage unavailable */ }
    }
    void applyColorTheme(DEFAULT_COLOR_THEME, { persist: false });
}

/** Apply the saved theme at startup, or DLWAY Dark when none was chosen. */
export async function initColorTheme(): Promise<void> {
    const saved = getSavedColorThemeId();
    // Re-saving a saved choice moves a pre-2026 key to the current one.
    const ok = await applyColorTheme(saved ?? DEFAULT_COLOR_THEME, { persist: saved !== null });
    // A theme from an uninstalled extension: fall back to the default look.
    if (!ok && saved) resetColorTheme();
}
