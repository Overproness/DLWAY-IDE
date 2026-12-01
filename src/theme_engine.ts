/**
 * Compatibility entry points for older callers. Color themes live in
 * application/theme/themeService.ts (built-in VS Code themes + extension themes).
 */

export interface VscodeTheme {
    id: string;
    label: string;
    path: string;
    uiTheme: string;
    extensionName: string;
}

/** Apply an extension theme file by absolute path. Returns the Monaco theme name in use. */
export async function applyTheme(themePath: string): Promise<string> {
    const { applyColorTheme } = await import('./application/theme/themeService');
    await applyColorTheme(`ext:${themePath}`);
    return (await import('./store')).useStore.getState().theme;
}

/** Re-apply the saved color theme at startup. */
export async function initTheme(): Promise<void> {
    const { initColorTheme } = await import('./application/theme/themeService');
    await initColorTheme();
}
