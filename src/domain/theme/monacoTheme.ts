/**
 * Monaco theme data from a VS Code color theme.
 *
 * VS Code themes color TextMate scopes ("keyword.control", "entity.name.type");
 * Monaco's built-in tokenizers emit their own short names ("keyword", "type",
 * "number"). Each Monaco token gets the color of the theme rule that best
 * matches the TextMate scope VS Code would give the same text.
 * Pure: no DOM, runs under vitest's node environment.
 */
import { parseHexColor, type ThemeType } from './colorRegistry';

export interface TokenColorRule {
    scope?: string | string[];
    settings?: { foreground?: string; fontStyle?: string };
}

export interface MonacoTokenRule {
    token: string;
    foreground?: string;
    fontStyle?: string;
}

export interface MonacoThemeData {
    base: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';
    inherit: boolean;
    rules: MonacoTokenRule[];
    colors: Record<string, string>;
}

/** Monaco token → the TextMate scopes VS Code assigns to the same text, best first. */
const MONACO_TO_TEXTMATE: Record<string, string[]> = {
    comment: ['comment'],
    'comment.doc': ['comment.block.documentation', 'comment'],
    string: ['string'],
    'string.escape': ['constant.character.escape'],
    'string.key.json': ['support.type.property-name.json', 'support.type.property-name'],
    'string.value.json': ['string.quoted.double.json', 'string'],
    'string.link': ['markup.underline.link'],
    regexp: ['string.regexp'],
    keyword: ['keyword', 'storage.type', 'keyword.control'],
    'keyword.flow': ['keyword.control.flow', 'keyword.control'],
    'keyword.json': ['constant.language.json', 'constant.language'],
    number: ['constant.numeric'],
    'number.hex': ['constant.numeric.hex', 'constant.numeric'],
    'number.float': ['constant.numeric.float', 'constant.numeric'],
    constant: ['constant.language', 'variable.other.constant'],
    type: ['entity.name.type', 'support.type', 'storage.type'],
    'type.identifier': ['entity.name.type.class', 'entity.name.type'],
    class: ['entity.name.type.class', 'entity.name.type'],
    interface: ['entity.name.type.interface', 'entity.name.type'],
    function: ['entity.name.function', 'support.function'],
    predefined: ['support.function', 'entity.name.function'],
    variable: ['variable', 'variable.other'],
    'variable.predefined': ['variable.language', 'variable'],
    parameter: ['variable.parameter', 'variable'],
    identifier: ['variable', 'variable.other'],
    namespace: ['entity.name.namespace', 'entity.name.type'],
    operator: ['keyword.operator'],
    delimiter: ['punctuation'],
    tag: ['entity.name.tag'],
    'tag.id': ['entity.other.attribute-name.id'],
    'tag.class': ['entity.other.attribute-name.class'],
    metatag: ['meta.tag', 'entity.name.tag'],
    'attribute.name': ['entity.other.attribute-name'],
    'attribute.value': ['string.quoted', 'string'],
    'attribute.value.number': ['constant.numeric'],
    annotation: ['meta.decorator', 'entity.name.function.decorator', 'storage.type.annotation'],
    emphasis: ['markup.italic'],
    strong: ['markup.bold'],
    header: ['markup.heading'],
    invalid: ['invalid'],
};

function scopesOf(rule: TokenColorRule): string[] {
    const s = rule.scope;
    if (!s) return [];
    return (Array.isArray(s) ? s : s.split(',')).map((x) => x.trim()).filter(Boolean);
}

function color(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const c = parseHexColor(value);
    return c ? value.replace('#', '').toLowerCase() : undefined;
}

function fontStyle(value: string | undefined): string | undefined {
    if (value === undefined) return undefined;
    const parts = value.split(/\s+/).filter((p) => ['italic', 'bold', 'underline', 'strikethrough'].includes(p));
    return parts.join(' '); // "" resets an inherited style
}

/**
 * The settings for one TextMate scope: like VS Code, the longest selector that
 * is a prefix of the scope wins, later rules winning ties. Descendant
 * selectors ("meta.tag string") are ignored.
 */
export function settingsForScope(rules: TokenColorRule[], scope: string): TokenColorRule['settings'] | undefined {
    let best: { len: number; settings: NonNullable<TokenColorRule['settings']> } | undefined;
    for (const rule of rules) {
        if (!rule.settings) continue;
        for (const selector of scopesOf(rule)) {
            if (selector.includes(' ')) continue;
            if (scope === selector || scope.startsWith(`${selector}.`)) {
                if (!best || selector.length >= best.len) best = { len: selector.length, settings: rule.settings };
            }
        }
    }
    return best?.settings;
}

const BASE: Record<ThemeType, MonacoThemeData['base']> = {
    dark: 'vs-dark',
    light: 'vs',
    hcDark: 'hc-black',
    hcLight: 'hc-light',
};

export function buildMonacoTheme(
    type: ThemeType,
    tokenColors: TokenColorRule[],
    workbenchColors: Record<string, string | null>,
    themeColors: Record<string, unknown>,
): MonacoThemeData {
    const rules: MonacoTokenRule[] = [];

    // The theme's own scopes, for grammars that emit TextMate names.
    for (const rule of tokenColors) {
        if (!rule.settings) continue;
        for (const scope of scopesOf(rule)) {
            if (scope.includes(' ')) continue;
            const r: MonacoTokenRule = { token: scope };
            const fg = color(rule.settings.foreground);
            const fs = fontStyle(rule.settings.fontStyle);
            if (fg) r.foreground = fg;
            if (fs !== undefined) r.fontStyle = fs;
            if (r.foreground || r.fontStyle !== undefined) rules.push(r);
        }
    }

    // Monaco's own token names, mapped from the closest TextMate scope.
    for (const [token, scopes] of Object.entries(MONACO_TO_TEXTMATE)) {
        for (const scope of scopes) {
            const settings = settingsForScope(tokenColors, scope);
            const fg = color(settings?.foreground);
            if (!settings || (!fg && settings.fontStyle === undefined)) continue;
            const r: MonacoTokenRule = { token };
            if (fg) r.foreground = fg;
            const fs = fontStyle(settings.fontStyle);
            if (fs !== undefined) r.fontStyle = fs;
            rules.push(r);
            break;
        }
    }

    // Default text color for anything unmatched.
    const globalFg = tokenColors.find((r) => scopesOf(r).length === 0 && r.settings?.foreground)?.settings?.foreground;
    const editorFg = color(globalFg) ?? color(workbenchColors['editor.foreground'] ?? undefined);
    if (editorFg) rules.unshift({ token: '', foreground: editorFg });

    // Monaco only accepts valid colors; keep the theme's plus the resolved editor surface.
    const colors: Record<string, string> = {};
    for (const [key, value] of Object.entries(themeColors)) {
        if (typeof value === 'string' && parseHexColor(value)) colors[key] = value;
    }
    for (const key of ['editor.background', 'editor.foreground']) {
        const v = workbenchColors[key];
        if (v) colors[key] = v;
    }

    return { base: BASE[type], inherit: true, rules, colors };
}
