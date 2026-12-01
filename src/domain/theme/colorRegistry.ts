/**
 * Workbench colors the way VS Code resolves them: a theme's own `colors` win,
 * and every color it leaves out falls back to VS Code's default for the theme
 * type. Defaults are often references ("panel.background" = the theme's
 * "editor.background"), so Monokai gets Monokai panels, not Dark+ ones.
 *
 * The defaults graph is extracted from VS Code's `registerColor` calls
 * (src/assets/themes/vscode-color-defaults.json, MIT, © Microsoft).
 * Pure: no DOM, runs under vitest's node environment.
 */

export type ThemeType = 'dark' | 'light' | 'hcDark' | 'hcLight';

/** A default: a literal color, null (no color), or a computation over other colors. */
export type ColorExpr =
    | string
    | null
    | { r: string }
    | { t: [ColorExpr, number] }
    | { l: [ColorExpr, number] }
    | { d: [ColorExpr, number] }
    | { o: ColorExpr[] }
    | { op: [ColorExpr, ColorExpr] }
    | { lp: [ColorExpr, ColorExpr, number, number] }
    | { if: [ColorExpr, ColorExpr, ColorExpr] };

/** Per color id: one default for every type, or [dark, light, hcDark, hcLight]. */
export type ColorDefaults = Record<string, ColorExpr | [ColorExpr, ColorExpr, ColorExpr, ColorExpr]>;

interface RGBA {
    r: number;
    g: number;
    b: number;
    /** 0–1 */
    a: number;
}

const TYPE_INDEX: Record<ThemeType, number> = { dark: 0, light: 1, hcDark: 2, hcLight: 3 };

export function parseHexColor(value: string): RGBA | null {
    const m = /^#([0-9a-f]{3,8})$/i.exec(value.trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
}

export function formatHexColor(c: RGBA): string {
    const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    const base = `#${h(c.r)}${h(c.g)}${h(c.b)}`;
    return c.a >= 1 ? base : base + h(c.a * 255);
}

/** Perceived brightness 0–1 (same weights VS Code uses for isDarker). */
export function luminance(c: RGBA): number {
    return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
}

function toHsl({ r, g, b }: RGBA): [number, number, number] {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
    h /= 6;
    return [h, s, l];
}

function fromHsl(h: number, s: number, l: number, a: number): RGBA {
    if (s === 0) return { r: l * 255, g: l * 255, b: l * 255, a };
    const hue = (p: number, q: number, t: number) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return { r: hue(p, q, h + 1 / 3) * 255, g: hue(p, q, h) * 255, b: hue(p, q, h - 1 / 3) * 255, a };
}

function adjustLightness(c: RGBA, factor: number): RGBA {
    const [h, s, l] = toHsl(c);
    return fromHsl(h, s, Math.max(0, Math.min(1, l + l * factor)), c.a);
}

function blendOver(c: RGBA, bg: RGBA): RGBA {
    return { r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a), a: 1 };
}

/**
 * Every color in `defaults`, resolved for a theme. Colors the theme defines are
 * used as given; null means VS Code draws nothing for that color.
 */
export function resolveWorkbenchColors(
    themeColors: Record<string, unknown>,
    type: ThemeType,
    defaults: ColorDefaults,
): Record<string, string | null> {
    const memo = new Map<string, RGBA | null>();
    const visiting = new Set<string>();

    const themeColor = (id: string): RGBA | null => {
        const v = themeColors[id];
        return typeof v === 'string' ? parseHexColor(v) : null;
    };

    const colorOf = (id: string): RGBA | null => {
        if (memo.has(id)) return memo.get(id)!;
        const own = themeColor(id);
        if (own) {
            memo.set(id, own);
            return own;
        }
        if (visiting.has(id)) return null; // reference cycle
        visiting.add(id);
        const entry = defaults[id];
        const expr = Array.isArray(entry) ? entry[TYPE_INDEX[type]] : entry;
        const value = entry === undefined ? null : evaluate(expr ?? null);
        visiting.delete(id);
        memo.set(id, value);
        return value;
    };

    const evaluate = (expr: ColorExpr): RGBA | null => {
        if (expr === null) return null;
        if (typeof expr === 'string') return parseHexColor(expr);
        if ('r' in expr) return colorOf(expr.r);
        if ('t' in expr) {
            const c = evaluate(expr.t[0]);
            return c ? { ...c, a: c.a * expr.t[1] } : null;
        }
        if ('l' in expr) {
            const c = evaluate(expr.l[0]);
            return c ? adjustLightness(c, expr.l[1]) : null;
        }
        if ('d' in expr) {
            const c = evaluate(expr.d[0]);
            return c ? adjustLightness(c, -expr.d[1]) : null;
        }
        if ('o' in expr) {
            for (const option of expr.o) {
                const c = evaluate(option);
                if (c) return c;
            }
            return null;
        }
        if ('op' in expr) {
            const c = evaluate(expr.op[0]);
            if (!c || c.a >= 1) return c;
            const bg = (expr.op[1] !== null ? evaluate(expr.op[1]) : null) ?? colorOf('editor.background');
            return bg ? blendOver(c, bg) : c;
        }
        if ('lp' in expr) {
            const c = evaluate(expr.lp[0]);
            return c ? { ...c, a: c.a * expr.lp[3] } : null;
        }
        if ('if' in expr) {
            const [cond, then, otherwise] = expr.if;
            const defined = cond !== null && typeof cond === 'object' && 'r' in cond && themeColor(cond.r) !== null;
            return evaluate(defined ? then : otherwise);
        }
        return null;
    };

    const result: Record<string, string | null> = {};
    const ids = new Set([...Object.keys(defaults), ...Object.keys(themeColors)]);
    for (const id of ids) {
        const c = colorOf(id);
        result[id] = c ? formatHexColor(c) : null;
    }
    return result;
}

/** Theme type from a theme file's `type` field or a contribution's `uiTheme`. */
export function themeTypeOf(typeOrUiTheme: string | undefined, editorBackground?: string): ThemeType {
    switch ((typeOrUiTheme || '').toLowerCase()) {
        case 'light':
        case 'vs':
            return 'light';
        case 'hcdark':
        case 'hc-black':
        case 'hc':
            return 'hcDark';
        case 'hclight':
        case 'hc-light':
            return 'hcLight';
        case 'dark':
        case 'vs-dark':
            return 'dark';
        default: {
            const bg = editorBackground ? parseHexColor(editorBackground) : null;
            return bg && luminance(bg) > 0.5 ? 'light' : 'dark';
        }
    }
}

/**
 * Parse a theme file the way VS Code reads them: JSON with comments and
 * trailing commas allowed.
 */
export function parseJsonc(text: string): any {
    let out = '';
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        const next = text[i + 1];
        if (inString) {
            out += c;
            if (c === '\\') {
                out += next ?? '';
                i++;
            } else if (c === '"') {
                inString = false;
            }
            continue;
        }
        if (c === '"') {
            inString = true;
            out += c;
        } else if (c === '/' && next === '/') {
            while (i < text.length && text[i] !== '\n') i++;
            out += '\n';
        } else if (c === '/' && next === '*') {
            i += 2;
            while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
            i++;
        } else {
            out += c;
        }
    }
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}
