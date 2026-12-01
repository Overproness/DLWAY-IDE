/**
 * Color themes contributed by installed extensions (backend adapter).
 */
import { invoke } from '../../tauri_bridge';

export interface ExtensionThemeContribution {
    /** "<extensionId>.<label>" */
    id: string;
    label: string;
    /** "vs" | "vs-dark" | "hc-black" | "hc-light" */
    uiTheme?: string;
    extensionId?: string;
    /** Absolute path of the theme file. */
    absolutePath?: string;
    path?: string;
}

export async function listExtensionThemes(): Promise<ExtensionThemeContribution[]> {
    try {
        const themes = await invoke<ExtensionThemeContribution[]>('get_installed_themes');
        return Array.isArray(themes) ? themes.filter((t) => t && (t.absolutePath || t.path)) : [];
    } catch {
        return []; // extension host not ready / web preview
    }
}

/** Raw text of a theme file (JSON with comments). */
export async function readThemeFile(path: string): Promise<string> {
    return invoke<string>('load_extension_theme', { path });
}
