/**
 * The brand typefaces (src/styles/brand.css: Inter, Space Grotesk, JetBrains Mono)
 * are bundled, so they load in milliseconds, but still after the first frame.
 * Monaco measures glyph widths once per font; if the editor opened before
 * JetBrains Mono arrived, its cursor and selections would sit at the fallback
 * font's widths. Load the faces up front, then have Monaco measure again.
 */
const FACES = ['400 13px "Inter"', '600 13px "Inter"', '700 16px "Space Grotesk"', '400 13px "JetBrains Mono"'];

export function loadBrandFonts(): void {
    if (typeof document === 'undefined' || !('fonts' in document)) return;
    void Promise.all(FACES.map((face) => document.fonts.load(face)))
        .then(async () => {
            const { loader } = await import('@monaco-editor/react');
            const monaco = await loader.init();
            monaco.editor.remeasureFonts();
        })
        .catch(() => { /* a missing face falls back to the system font */ });
}
