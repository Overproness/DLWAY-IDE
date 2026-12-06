// The text steps over a large column, run natively (docs/native-port/17 step A3). The page runs Text Tokens, Detect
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
import type { DataFrame } from '@/lib/ml/preprocessing/types';
import { bodyOf, cellText, decodeNumbers, first, sendable, languageOf, numberOr, repliesOf, RowResults, sameClean, sameList, SKIP, splitFields, text, tokenOptions } from './textKernelRows';

export { inferTopics, topWords, type TopicModel } from '@/lib/text/topics';

type Params = Record<string, unknown>;
type CleanOptions = NonNullable<Parameters<typeof tokenizeLib.cleanTokens>[1]>;
type LdaOptions = NonNullable<Parameters<typeof topicsLib.fitLda>[1]>;

/** Columns shorter than this run in the page: under it the page takes about a second or less, and a round trip costs about as much. */
export const NATIVE_FROM_ROWS = 20_000;
/** The topic model's page run is dominated by the model, not the words: Rust is slower than the page at 20,000 rows (2.4 s against 1.6 s) and twice as fast at 100,000 (5.0 s against 9.7 s). */
const TOPIC_MODEL_FROM_ROWS = 50_000;
/** Text Similarity compares every pair (the step allows 5,000 rows), so it pays from fewer rows. */
const SIMILARITY_FROM_ROWS = 500;

/** The steps with work Rust can do. */
const STEPS = new Set(['text-tokens', 'detect-language', 'extract-keywords', 'topic-model', 'text-similarity']);

interface Prepared {
    cleanTokens?: RowResults<string[], CleanOptions | undefined>;
    sentences?: RowResults<string[], string | undefined>;
    detectLanguage?: RowResults<languageLib.LanguageGuess, undefined>;
    topNgrams?: { texts: string[]; n: number; language: string | null; limit: number; result: keywordsLib.NgramCount[] };
    chiSquareTerms?: { texts: string[]; labels: string[]; language: string; limit: number; result: keywordsLib.TermAssociation[] };
    fitLda?: { documents: string[][]; options: LdaOptions; result: topicsLib.TopicModel };
    similarity?: { texts: string[]; threshold: number; language: string | null; result: ReturnType<typeof similarityLib.similarity> };
}

let prepared: Prepared = {};

// ---- the functions the text steps call ------------------------------------------------------------------------------

export function cleanTokens(value: string, options: CleanOptions = {}): string[] {
    return prepared.cleanTokens?.take(value, options) ?? tokenizeLib.cleanTokens(value, options);
}

export function sentences(value: string, locale?: string): string[] {
    return prepared.sentences?.take(value, locale) ?? tokenizeLib.sentences(value, locale);
}

export function detectLanguage(value: string): languageLib.LanguageGuess {
    return prepared.detectLanguage?.take(value, undefined) ?? languageLib.detectLanguage(value);
}

// Score Sentiment and Extract Keywords' RAKE run in the page as they are: over a million reviews the page takes 4.9 and 4.6
// seconds and Rust, once the texts have crossed to it and back, 4.4 and 5.2 (docs/mvs/spikes.md): nothing to gain.
export const scoreSentiment = sentimentLib.scoreSentiment;
export const rake = keywordsLib.rake;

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

export function fitLda(documents: readonly (readonly string[])[], options?: LdaOptions & { minCount?: number }): topicsLib.TopicModel {
    const p = prepared.fitLda;
    const o = options as Record<string, unknown> | undefined;
    const same =
        p &&
        o &&
        documents.length === p.documents.length &&
        (['topics', 'iterations', 'seed', 'minCount', 'alpha', 'beta'] as const).every((k) => o[k] === (p.options as unknown as Record<string, unknown>)[k]) &&
        documents.every((d, i) => d === p.documents[i] || sameList(d, p.documents[i]));
    return same ? p.result : topicsLib.fitLda(documents, options);
}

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

/** A ported function by its web module and name; null when it is one the page must run (its texts need ICU's dictionaries). */
async function callNative<T>(module: string, name: string, texts: readonly string[], args: unknown[]): Promise<T | null> {
    if (!texts.every(sendable)) return null;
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
    if (!STEPS.has(stepId) || typeof window === 'undefined') return null;
    const minimum = stepId === 'text-similarity' ? SIMILARITY_FROM_ROWS : stepId === 'topic-model' ? TOPIC_MODEL_FROM_ROWS : NATIVE_FROM_ROWS;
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
                const result = await callNative<keywordsLib.NgramCount[]>('text/keywords', 'topNgrams', all, [all, size, { language: lang, limit: top }]);
                if (result) next.topNgrams = { texts: all, n: size, language: lang, limit: top, result };
                kernels.push('topNgrams');
            } else {
                const labels = df.columns.find((c) => c.name === first(p.classColumn));
                if (!labels) return null;
                const usable = cells.map((t, i) => [t, cellText(labels.values[i])] as const).filter((x): x is readonly [string, string] => x[0] !== null && x[1] !== null);
                const [ts, ls] = [usable.map((x) => x[0]), usable.map((x) => x[1])];
                const result = await callNative<keywordsLib.TermAssociation[]>('text/keywords', 'chiSquareTerms', [...ts, ...ls], [ts, ls, { language, limit: top }]);
                if (result) next.chiSquareTerms = { texts: ts, labels: ls, language, limit: top, result };
                kernels.push('chiSquareTerms');
            }
            break;
        }
        case 'topic-model': {
            const lang = text(p.language, 'en');
            const options: CleanOptions = { stopwords: lang === 'none' ? null : (lang as CleanOptions['stopwords']), removeNumbers: true, minLength: 2 };
            const raw = await rowsOf('cleanTokens', options, texts);
            next.cleanTokens = new RowResults(texts, raw, splitFields, sameClean(options));
            kernels.push('cleanTokens');
            // The model, when Rust has every text's words (none left to the page).
            if (!raw.includes(SKIP)) {
                let at = 0;
                const documents = cells.map((t) => (t === null ? [] : splitFields(raw[at++])));
                const lda: LdaOptions & { minCount?: number } = { topics: Math.trunc(numberOr(p.topics, 5)), iterations: Math.trunc(numberOr(p.iterations, 200)), seed: numberOr(p.seed, 42), minCount: Math.trunc(numberOr(p.minCount, 2)) };
                const model = await callNative<topicsLib.TopicModel>('text/topics', 'fitLda', [], [documents, lda]);
                if (model) {
                    next.fitLda = { documents, options: lda, result: model };
                    // The step's own calls get these very word lists, so the model is handed over.
                    next.cleanTokens = new RowResults(texts, raw, (() => {
                        let i = 0;
                        const lists = documents.filter((_, row) => cells[row] !== null);
                        return () => lists[i++];
                    })(), sameClean(options));
                    kernels.push('fitLda');
                }
            }
            break;
        }
        case 'text-similarity': {
            if (df.rowCount > 5000) return null;
            const lang = text(p.language, 'none');
            const all = cells.map((t) => t ?? '');
            const threshold = numberOr(p.threshold, 0.8);
            const language = lang === 'none' ? null : lang;
            const result = await callNative<ReturnType<typeof similarityLib.similarity>>('text/similarity', 'similarity', all, [all, threshold, { language }]);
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
