import { describe, expect, it } from 'vitest';
import defaults from '../../../assets/themes/vscode-color-defaults.json';
import darkPlus from '../../../assets/themes/dark-plus.json';
import lightModern from '../../../assets/themes/light-modern.json';
import dlwayDark from '../../../assets/themes/dlway-dark.json';
import dlwayLight from '../../../assets/themes/dlway-light.json';
import {
    formatHexColor,
    parseHexColor,
    parseJsonc,
    resolveWorkbenchColors,
    themeTypeOf,
    type ColorDefaults,
} from '../colorRegistry';
import { buildMonacoTheme, settingsForScope } from '../monacoTheme';

const registry = defaults as unknown as ColorDefaults;

describe('resolveWorkbenchColors', () => {
    it('fills colors a theme leaves out with the default for its type', () => {
        const light = resolveWorkbenchColors({}, 'light', registry);
        const dark = resolveWorkbenchColors({}, 'dark', registry);
        expect(light['sideBar.background']).toBe('#f3f3f3');
        expect(dark['sideBar.background']).toBe('#252526');
        expect(light['editor.background']).toBe('#ffffff');
    });

    it('follows references to the theme’s own colors, as VS Code does', () => {
        const monokaiLike = resolveWorkbenchColors({ 'editor.background': '#272822' }, 'dark', registry);
        // panel.background defaults to editor.background
        expect(monokaiLike['panel.background']).toBe('#272822');
    });

    it('applies transparency in defaults', () => {
        const dark = resolveWorkbenchColors({}, 'dark', registry);
        // #808080 at 35%
        expect(dark['panel.border']).toBe('#80808059');
    });

    it('lets the theme override any default and keeps unknown theme keys', () => {
        const c = resolveWorkbenchColors({ 'sideBar.background': '#123456', 'custom.thing': '#abc' }, 'dark', registry);
        expect(c['sideBar.background']).toBe('#123456');
        expect(c['custom.thing']).toBe('#aabbcc');
    });

    it('treats invalid theme values as missing', () => {
        const c = resolveWorkbenchColors({ 'sideBar.background': 'not-a-color' }, 'light', registry);
        expect(c['sideBar.background']).toBe('#f3f3f3');
    });

    it('resolves the bundled Light Modern theme to light surfaces', () => {
        const c = resolveWorkbenchColors(lightModern.colors, 'light', registry);
        for (const key of ['editor.background', 'sideBar.background', 'panel.background', 'activityBar.background']) {
            const rgb = parseHexColor(c[key]!)!;
            expect((rgb.r + rgb.g + rgb.b) / 3).toBeGreaterThan(200);
        }
    });
});

describe('color parsing', () => {
    it('round-trips short, long and alpha hex', () => {
        expect(formatHexColor(parseHexColor('#fff')!)).toBe('#ffffff');
        expect(formatHexColor(parseHexColor('#11223380')!)).toBe('#11223380');
        expect(parseHexColor('rgb(1,2,3)')).toBeNull();
    });
});

describe('parseJsonc', () => {
    it('accepts comments and trailing commas, like VS Code theme files', () => {
        const text = `{
            // a comment
            "name": "x", /* block */
            "colors": { "a": "#fff", },
            "url": "http://example.com/path",
        }`;
        expect(parseJsonc(text)).toEqual({ name: 'x', colors: { a: '#fff' }, url: 'http://example.com/path' });
    });
});

describe('themeTypeOf', () => {
    it('reads uiTheme / type and falls back to the background brightness', () => {
        expect(themeTypeOf('vs')).toBe('light');
        expect(themeTypeOf('hc-black')).toBe('hcDark');
        expect(themeTypeOf('hcLight')).toBe('hcLight');
        expect(themeTypeOf(undefined, '#fafafa')).toBe('light');
        expect(themeTypeOf(undefined, '#101010')).toBe('dark');
    });
});

describe('buildMonacoTheme', () => {
    it('picks the most specific TextMate rule for a scope', () => {
        expect(settingsForScope(darkPlus.tokenColors as any, 'keyword.control.flow')?.foreground?.toLowerCase()).toBe('#c586c0');
        expect(settingsForScope(darkPlus.tokenColors as any, 'comment.line')?.foreground?.toLowerCase()).toBe('#6a9955');
    });

    it('colors Monaco’s own token names from the theme', () => {
        const colors = resolveWorkbenchColors(darkPlus.colors, 'dark', registry);
        const theme = buildMonacoTheme('dark', darkPlus.tokenColors as any, colors, darkPlus.colors);
        const rule = (token: string) => theme.rules.find((r) => r.token === token);
        expect(theme.base).toBe('vs-dark');
        expect(rule('comment')?.foreground).toBe('6a9955');
        expect(rule('string')?.foreground).toBe('ce9178');
        expect(rule('number')?.foreground).toBe('b5cea8');
        expect(theme.colors['editor.background']).toBe('#1e1e1e');
    });

    it('uses the light base for light themes', () => {
        const colors = resolveWorkbenchColors(lightModern.colors, 'light', registry);
        expect(buildMonacoTheme('light', lightModern.tokenColors as any, colors, lightModern.colors).base).toBe('vs');
    });
});

describe('DLWAY themes', () => {
    // The website's palette (dlway.org, its Studio's "DLWAY Dark" / "DLWAY Light"); see scripts/build-dlway-themes.mjs.
    it('paints the dark workbench in the site’s near-black with the iris primary', () => {
        const c = resolveWorkbenchColors(dlwayDark.colors, 'dark', registry);
        expect(c['editor.background']).toBe('#0b0b0f');
        expect(c['button.background']).toBe('#886cf9');
        expect(c['activityBar.activeBorder']).toBe('#886cf9');
        // Its own gradient keys reach the workbench as --vscode-dlway-primary / --vscode-dlway-accent.
        expect(c['dlway.primary']).toBe('#886cf9');
        expect(c['dlway.accent']).toBe('#e272f3');
    });

    it('colors code like the site’s editor', () => {
        const dark = buildMonacoTheme('dark', dlwayDark.tokenColors as any, resolveWorkbenchColors(dlwayDark.colors, 'dark', registry), dlwayDark.colors);
        const rule = (token: string) => dark.rules.find((r) => r.token === token);
        expect(rule('keyword')?.foreground).toBe('a897fc');
        expect(rule('string')?.foreground).toBe('7dd3ae');
        expect(rule('number')?.foreground).toBe('f2be63');
        expect(rule('comment')).toMatchObject({ foreground: '6e6e7c', fontStyle: 'italic' });

        const light = buildMonacoTheme('light', dlwayLight.tokenColors as any, resolveWorkbenchColors(dlwayLight.colors, 'light', registry), dlwayLight.colors);
        expect(light.base).toBe('vs');
        expect(light.rules.find((r) => r.token === 'keyword')?.foreground).toBe('5a37e6');
    });
});
