// The plain parts of textKernels.ts (docs/mvs/decisions.md D-27), apart so the IDE's tests can load them: how the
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

/** A script whose words ICU's dictionaries or models split, where Rust's segmenter splits otherwise (`tokenize::page_only` in Rust, the same ranges). */
const PAGE_ONLY = /[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\u0e00-\u0eff\u1780-\u17ff\u19e0-\u19ff\u1000-\u109f\ua9e0-\ua9ff\uaa60-\uaa7f]/u;

/** Whether the page must split this text into words itself: it is in such a script, or Rust cannot be given it. */
export const pageSplits = (t: string): boolean => PAGE_ONLY.test(t) || !sendable(t);

/**
 * The texts of a corpus call as Rust can take them: each text the page must split goes blank, with its words, split by the page's own function, beside it
 * (`pageWords: [[number, words], …]`). The rest of the column is then still Rust's, whatever else is in it.
 */
export function withPageWords(texts: readonly string[], wordsOf: (text: string) => string[]): { texts: string[]; pageWords: [number, string[]][] } {
    const pageWords: [number, string[]][] = [];
    const sent = texts.map((t, i) => {
        if (!pageSplits(t)) return t;
        pageWords.push([i, wordsOf(t)]);
        return '';
    });
    return { texts: sent, pageWords };
}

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

    /**
     * `decode` reads one result (and is told the text's number); `pageResults` are the page's own results for the texts Rust answered SKIP (by number), where
     * the step has worked them out already.
     */
    constructor(
        private readonly texts: readonly string[],
        private readonly raw: readonly string[],
        private readonly decode: (raw: string, at: number) => T,
        private readonly same: (options: O) => boolean,
        private readonly pageResults: ReadonlyMap<number, T> = new Map(),
    ) {}

    /** Rust's result for this call, or undefined: the page works it out. */
    take(value: string, options: O): T | undefined {
        if (this.broken) return undefined;
        if (this.cursor >= this.texts.length || this.texts[this.cursor] !== value || !this.same(options)) {
            this.broken = true;
            return undefined;
        }
        const at = this.cursor++;
        const raw = this.raw[at];
        if (raw === SKIP) return this.pageResults.get(at);
        this.native++;
        return this.decode(raw, at);
    }
}
