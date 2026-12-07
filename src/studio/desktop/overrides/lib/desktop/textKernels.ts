// The text steps over a large column, run natively (docs/mvs/decisions.md D-27). The page runs Text Tokens, Detect
// Language, Score Sentiment, Extract Keywords, Topic Model and Text Similarity text by text, with lib/text; over a
// million short reviews Text Tokens took 35 seconds there. Rust has the same functions (src-tauri
// domain/analytics/text, held to the web's outputs by the golden test) and runs a column in parallel.
//
// The web's step itself still runs, unchanged: a build patch (scripts/vite-studio.mjs) has its lib/text imports come
// from here, and has the step runners await `runPrepared` before they call a step. For a large column, `runPrepared`
// asks Rust for every row's result first; each function below then hands the step the result for the text and
// options it is called with, and only when they are the very text and options Rust was given (otherwise, and for a
// text Rust leaves to the page, it runs the web's function). So the step's columns, counts and messages are the
// page's by construction; a step the web changes falls back to the page's functions, never to other results.
import { invoke } from '@tauri-apps/api/core';
import * as keywordsLib from '@/lib/text/keywords';
import * as languageLib from '@/lib/text/language';
import * as sentimentLib from '@/lib/text/sentiment';
import * as similarityLib from '@/lib/text/similarity';
import * as tokenizeLib from '@/lib/text/tokenize';
import * as topicsLib from '@/lib/text/topics';
import { memoryGuard } from '@/lib/ml/preprocessing/memoryGuard';
import type { DataFrame } from '@/lib/ml/preprocessing/types';
import type { StopLanguage } from '@/lib/text/stopwords';
import { nativeOff } from './nativeSwitch';
import { bodyOf, cellText, decodeNumbers, first, languageOf, numberOr, repliesOf, RowResults, sameClean, sameList, SKIP, splitFields, text, tokenOptions, withPageWords } from './textKernelRows';

export { inferTopics, LdaCorpusBuilder, topWords, type TopicModel } from '@/lib/text/topics';

type Params = Record<string, unknown>;
type CleanOptions = NonNullable<Parameters<typeof tokenizeLib.cleanTokens>[1]>;

/** Columns shorter than this run in the page: under it the page takes about a second or less, and a round trip costs about as much. */
export const NATIVE_FROM_ROWS = 20_000;
/** Text Similarity compares every pair (the step allows 5,000 rows), so it pays from fewer rows. */
const SIMILARITY_FROM_ROWS = 500;

/** The steps with work Rust can do. */
const STEPS = new Set(['text-tokens', 'detect-language', 'extract-keywords', 'text-similarity']);

interface Prepared {
    cleanTokens?: RowResults<string[], CleanOptions | undefined>;
    sentences?: RowResults<string[], string | undefined>;
    detectLanguage?: RowResults<languageLib.LanguageGuess, undefined>;
    topNgrams?: { texts: string[]; n: number; language: string | null; limit: number; result: keywordsLib.NgramCount[] };
    chiSquareTerms?: { texts: string[]; labels: string[]; language: string; limit: number; result: keywordsLib.TermAssociation[] };
    similarity?: { texts: string[]; threshold: number; language: string | null; result: ReturnType<typeof similarityLib.similarity> };
}

let prepared: Prepared = {};

// While Rust holds a step's answers the page holds little of it: the web's memory guard (lib/ml/preprocessing/memoryGuard.ts, docs/mvs/decisions.md D-32) leaves such a step alone.
memoryGuard.skip = () => Object.keys(prepared).length > 0;

// ---- the functions the text steps call ------------------------------------------------------------------------------

/** The tokens of each text of a column, in order: Rust's for each text when they are the very texts and options it was given, else the page's, cut a chunk of texts at a time. */
export function* cleanTokensEach(texts: tokenizeLib.TextColumn, options: CleanOptions = {}): Generator<string[]> {
    const ready = prepared.cleanTokens;
    if (!ready) {
        yield* tokenizeLib.cleanTokensEach(texts, options);
        return;
    }
    for (let i = 0; i < texts.length; i++) {
        const value = texts[i];
        yield value == null ? [] : (ready.take(value, options) ?? tokenizeLib.cleanTokens(value, options));
    }
}

/** The sentences of each text of a column, in order: Rust's for each text when they are the very texts and locale it was given, else the page's, cut a chunk of texts at a time. */
export function* sentencesEach(texts: tokenizeLib.TextColumn, locale?: string): Generator<string[]> {
    const ready = prepared.sentences;
    if (!ready) {
        yield* tokenizeLib.sentencesEach(texts, locale);
        return;
    }
    for (let i = 0; i < texts.length; i++) {
        const value = texts[i];
        yield value == null ? [] : (ready.take(value, locale) ?? tokenizeLib.sentences(value, locale));
    }
}

export function detectLanguage(value: string): languageLib.LanguageGuess {
    return prepared.detectLanguage?.take(value, undefined) ?? languageLib.detectLanguage(value);
}

// Score Sentiment and Extract Keywords' RAKE run in the page as they are: over a million reviews the page takes 4.9 and 4.6
// seconds and Rust, once the texts have crossed to it and back, 4.4 and 5.2 (docs/mvs/spikes.md): nothing to gain.
export const scoreSentiment = sentimentLib.scoreSentiment;
export const rake = keywordsLib.rake;
export const rakeCorpus = keywordsLib.rakeCorpus;

export function topNgrams(texts: readonly string[], n: number, options: Parameters<typeof keywordsLib.topNgrams>[2] = {}): keywordsLib.NgramCount[] {
    const p = prepared.topNgrams;
    if (p && n === p.n && (options.language ?? null) === p.language && (options.limit ?? 50) === p.limit && options.minCount === undefined && sameList(texts, p.texts)) return p.result;
    return keywordsLib.topNgrams(texts, n, options);
}

export function chiSquareTerms(texts: readonly string[], labels: readonly string[], options: Parameters<typeof keywordsLib.chiSquareTerms>[2] = {}): keywordsLib.TermAssociation[] {
    const p = prepared.chiSquareTerms;
    if (p && (options.language ?? null) === p.language && (options.limit ?? 50) === p.limit && options.minDocuments === undefined && sameList(texts, p.texts) && sameList(labels, p.labels)) return p.result;
    return keywordsLib.chiSquareTerms(texts, labels, options);
}

// The Topic Model runs in the page: its model fits over typed arrays since plan 18 M2, and at every size measured that is faster than Rust with the words sent
// across (100,000 reviews: 1.4 to 1.9 s against 2.3 to 3.0 s; 1,000,000: 18 s against 24 to 26 s; docs/mvs/spikes.md, "Where the page's memory goes").
export const fitLdaCorpus = topicsLib.fitLdaCorpus;

export function similarity(texts: readonly string[], threshold: number, options: { language?: string | null } = {}): ReturnType<typeof similarityLib.similarity> {
    const p = prepared.similarity;
    if (p && threshold === p.threshold && (options.language ?? null) === p.language && sameList(texts, p.texts)) return p.result;
    return similarityLib.similarity(texts, threshold, options as never);
}

// ---- asking Rust ----------------------------------------------------------------------------------------------------

/** One function over many texts: Rust's results, one per text (SKIP where the page does it). */
async function rowsOf(kernel: string, options: object, texts: readonly string[]): Promise<string[]> {
    const reply = await invoke<ArrayBuffer>('analytics_text_rows', bodyOf(texts), { headers: { 'x-request': encodeURIComponent(JSON.stringify({ kernel, options, count: texts.length })) } });
    return repliesOf(reply, texts.length);
}

/** A ported function by its web module and name; null when the page must run it (Rust refuses a call whose texts it would have to split by ICU's dictionaries: `withPageWords` keeps those out). */
async function callNative<T>(module: string, name: string, args: unknown[]): Promise<T | null> {
    try {
        return decodeNumbers(await invoke('analytics_call', { module, name, args })) as T;
    } catch (error) {
        if (String(error) === 'page') return null;
        throw error;
    }
}

async function tokensOf(texts: string[], options: CleanOptions): Promise<RowResults<string[], CleanOptions | undefined>> {
    return new RowResults(texts, await rowsOf('cleanTokens', options, texts), splitFields, sameClean(options));
}

/** The diagnostics of the last native preparation (real-window checks). */
interface Note {
    step: string;
    rows: number;
    ms: number;
    kernels: string[];
}
const note = (n: Note): void => {
    (globalThis as unknown as { __dlwayTextKernels?: Note[] }).__dlwayTextKernels ??= [];
    const log = (globalThis as unknown as { __dlwayTextKernels: Note[] }).__dlwayTextKernels;
    log.push(n);
    if (log.length > 20) log.shift();
};

/** Asks Rust for what a text step will need over this table. Null when the step runs in the page as it is. */
async function prepare(stepId: string, df: DataFrame, p: Params): Promise<Prepared | null> {
    // Not in a worker: the IDE's bridge to Rust is in the window.
    if (!STEPS.has(stepId) || typeof window === 'undefined' || nativeOff('text')) return null;
    const minimum = stepId === 'text-similarity' ? SIMILARITY_FROM_ROWS : NATIVE_FROM_ROWS;
    if (df.rowCount < minimum) return null;
    const column = df.columns.find((c) => c.name === first(p.column));
    if (!column) return null;
    const cells = column.values.map(cellText);
    const texts = cells.filter((t): t is string => t !== null);
    const started = performance.now();
    const next: Prepared = {};
    const kernels: string[] = [];
    switch (stepId) {
        case 'text-tokens': {
            const options = tokenOptions(p) as CleanOptions | null;
            if (!options) return null;
            const [tokens, split] = await Promise.all([tokensOf(texts, options), rowsOf('sentences', {}, texts)]);
            next.cleanTokens = tokens;
            next.sentences = new RowResults(texts, split, splitFields, (locale) => !locale);
            kernels.push('cleanTokens', 'sentences');
            break;
        }
        case 'detect-language':
            next.detectLanguage = new RowResults(texts, await rowsOf('detectLanguage', {}, texts), (raw) => languageOf(raw) as languageLib.LanguageGuess, () => true);
            kernels.push('detectLanguage');
            break;
        case 'extract-keywords': {
            const method = text(p.method, 'rake');
            const language = text(p.language, 'en');
            const top = Math.max(1, Math.trunc(numberOr(p.top, 5)));
            if (method === 'rake') {
                // In the page: see `rake` above (rows) and the one phrase list over the whole column (the page reads it in
                // 3.9 seconds at a million reviews, Rust takes 7.4 with the texts sent as one 90 MB string).
                return null;
            } else if (method === 'ngrams') {
                const size = Math.trunc(numberOr(p.size, 2));
                const all = cells.map((t) => t ?? '');
                const lang = size === 1 ? language : null;
                const clean = keywordsLib.ngramCleaning(size, lang as StopLanguage | null);
                const split = withPageWords(all, (t) => tokenizeLib.cleanTokens(t, clean));
                const result = await callNative<keywordsLib.NgramCount[]>('text/keywords', 'topNgrams', [split.texts, size, { language: lang, limit: top, pageWords: split.pageWords }]);
                if (result) next.topNgrams = { texts: all, n: size, language: lang, limit: top, result };
                kernels.push('topNgrams');
            } else {
                const labels = df.columns.find((c) => c.name === first(p.classColumn));
                if (!labels) return null;
                const usable = cells.map((t, i) => [t, cellText(labels.values[i])] as const).filter((x): x is readonly [string, string] => x[0] !== null && x[1] !== null);
                const [ts, ls] = [usable.map((x) => x[0]), usable.map((x) => x[1])];
                // The classes cross as numbers (a label may be any text, one Rust cannot be given included) and come back as the labels.
                const codes = new Map<string, number>();
                const coded = ls.map((l) => {
                    let code = codes.get(l);
                    if (code === undefined) {
                        code = codes.size;
                        codes.set(l, code);
                    }
                    return String(code);
                });
                const names = [...codes.keys()];
                const clean = keywordsLib.chiSquareCleaning(language as StopLanguage);
                const split = withPageWords(ts, (t) => tokenizeLib.cleanTokens(t, clean));
                const found = await callNative<keywordsLib.TermAssociation[]>('text/keywords', 'chiSquareTerms', [split.texts, coded, { language, limit: top, pageWords: split.pageWords }]);
                const result = found && found.map((r) => ({ ...r, class: names[Number(r.class)] }));
                if (result) next.chiSquareTerms = { texts: ts, labels: ls, language, limit: top, result };
                kernels.push('chiSquareTerms');
            }
            break;
        }
        case 'text-similarity': {
            if (df.rowCount > 5000) return null;
            const lang = text(p.language, 'none');
            const all = cells.map((t) => t ?? '');
            const threshold = numberOr(p.threshold, 0.8);
            const language = lang === 'none' ? null : lang;
            const clean = similarityLib.similarityCleaning(language as StopLanguage | null);
            const split = withPageWords(all, (t) => tokenizeLib.cleanTokens(t, clean));
            const result = await callNative<ReturnType<typeof similarityLib.similarity>>('text/similarity', 'similarity', [split.texts, threshold, { language, pageWords: split.pageWords }]);
            if (result) next.similarity = { texts: all, threshold, language, result };
            kernels.push('similarity');
            break;
        }
        default:
            return null;
    }
    note({ step: stepId, rows: df.rowCount, ms: Math.round(performance.now() - started), kernels });
    return next;
}

/** Runs a step, with Rust's results ready for it when it is a text step over a large column. */
export async function runPrepared<T>(stepId: string, df: DataFrame, params: unknown, run: () => T): Promise<T> {
    let ready: Prepared | null = null;
    try {
        ready = await prepare(stepId, df, (params ?? {}) as Params);
    } catch (error) {
        console.warn(`[DLWAY] the text step ${stepId} runs in the page: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!ready) return run();
    // Set just before the step runs, which it does in one go: no other step's preparation can come between.
    prepared = ready;
    try {
        return run();
    } finally {
        prepared = {};
    }
}
