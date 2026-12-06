// The plain parts of textKernels.ts (docs/native-port/17 step A3), apart so the IDE's tests can load them: how the
// texts go to Rust and the results come back, and how a step's call is matched to the result Rust worked out.

/** "The page does this one", in both directions. */
export const SKIP = '\u0001';
export const FIELD = '\u001f';
export const RECORD = '\u001e';
const MARKS = /[\u0000\u0001\u001e\u001f]/;
/** A lone surrogate: UTF-8 cannot carry it, so Rust would be given another text. */
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

// ---- a text step's reading of its settings (lib/ml/preprocessing/transforms/analysis/textTools.ts) -------------------
export const text = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : v === undefined || v === null ? fallback : String(v));
export const numberOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);
export const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));
export const cellText = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** lib/text/tokenize's `CleanOptions`. */
export interface CleanLike {
    lowercase?: boolean;
    removeNumbers?: boolean;
    minLength?: number;
    stopwords?: string | null;
    extraStopwords?: readonly string[];
    stem?: boolean;
    locale?: string;
}

/** Text Tokens' cleaning options, as the step builds them (null when it names a locale, which Rust does not take). */
export function tokenOptions(p: Record<string, unknown>): CleanLike | null {
    if (text(p.locale)) return null;
    const lang = text(p.language, 'none');
    return {
        lowercase: p.lowercase !== false,
        removeNumbers: p.removeNumbers === true,
        minLength: Math.max(1, Math.trunc(numberOr(p.minLength, 1))),
        stopwords: lang === 'none' ? null : lang,
        extraStopwords: text(p.customStopwords).split(',').map((w) => w.trim()).filter(Boolean),
        stem: p.stem === true,
    };
}

// ---- to Rust and back -----------------------------------------------------------------------------------------------

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Whether Rust can be given the text as it is: UTF-8 (and JSON) cannot carry a lone surrogate. */
export const sendable = (t: string): boolean => !LONE.test(t);

/** The texts as one body, NUL between them; a text that cannot go as it is goes as SKIP (Rust answers SKIP). */
export function bodyOf(texts: readonly string[]): Uint8Array {
    return encoder.encode(texts.map((t) => (MARKS.test(t) || !sendable(t) ? SKIP : t)).join('\u0000'));
}

/** Rust's answer: one result per text. */
export function repliesOf(reply: ArrayBuffer | Uint8Array, count: number): string[] {
    const out = count === 0 ? [] : decoder.decode(reply).split('\u0000');
    if (out.length !== count) throw new Error(`${out.length} results came back for ${count} texts.`);
    return out;
}

export const splitFields = (raw: string): string[] => (raw === '' ? [] : raw.split(FIELD));

export const languageOf = (raw: string): { language: string; confidence: number } => {
    const [language, confidence] = raw.split(FIELD);
    return { language, confidence: parseFloat(confidence) };
};

/** Numbers JSON cannot hold come back as {"$f": …}. */
export function decodeNumbers(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(decodeNumbers);
    if (value && typeof value === 'object') {
        const o = value as Record<string, unknown>;
        const keys = Object.keys(o);
        if (keys.length === 1 && keys[0] === '$f') return o.$f === 'NaN' ? NaN : o.$f === 'Infinity' ? Infinity : -Infinity;
        return Object.fromEntries(keys.map((k) => [k, decodeNumbers(o[k])]));
    }
    return value;
}

// ---- matching a step's calls to the results -------------------------------------------------------------------------

export const sameList = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean => {
    const x = a ?? [];
    const y = b ?? [];
    return x.length === y.length && x.every((v, i) => v === y[i]);
};

/** Cleaning options that clean as `want` does (lib/text/tokenize reads them by truthiness). */
export const sameClean =
    (want: CleanLike) =>
    (o: CleanLike | undefined): boolean =>
        !!o &&
        (o.lowercase !== false) === (want.lowercase !== false) &&
        !!o.removeNumbers === !!want.removeNumbers &&
        (o.minLength || 0) === (want.minLength || 0) &&
        (o.stopwords || null) === (want.stopwords || null) &&
        sameList(o.extraStopwords, want.extraStopwords) &&
        !!o.stem === !!want.stem &&
        !o.locale &&
        !want.locale;

/** One function's results for a column's texts, in order. A call for another text, or with other options, ends it. */
export class RowResults<T, O> {
    private cursor = 0;
    private broken = false;
    /** Calls answered from Rust's results. */
    native = 0;

    constructor(
        private readonly texts: readonly string[],
        private readonly raw: readonly string[],
        private readonly decode: (raw: string) => T,
        private readonly same: (options: O) => boolean,
    ) {}

    /** Rust's result for this call, or undefined: the page works it out. */
    take(value: string, options: O): T | undefined {
        if (this.broken) return undefined;
        if (this.cursor >= this.texts.length || this.texts[this.cursor] !== value || !this.same(options)) {
            this.broken = true;
            return undefined;
        }
        const raw = this.raw[this.cursor++];
        if (raw === SKIP) return undefined;
        this.native++;
        return this.decode(raw);
    }
}
