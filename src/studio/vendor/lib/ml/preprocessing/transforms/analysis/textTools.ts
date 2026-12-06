// Text mining as Transform steps: Text Tokens (split, lower-case, drop punctuation, numbers, short words and stop words of twelve languages, stem), Detect Language, Score Sentiment, Extract Keywords (RAKE, n-grams,
// chi-squared by class), Topic Model (LDA) and Text Similarity (nearest text and groups of near-duplicates). KNIME's Text Processing, Alteryx's Text Mining, Power BI's Text Analytics.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { assertStepFits } from "../../memoryGuard";
import { cleanTokensEach, sentencesEach } from "../../../../text/tokenize";
import { STOP_LANGUAGES, type StopLanguage } from "../../../../text/stopwords";
import { detectLanguage } from "../../../../text/language";
import { scoreSentiment } from "../../../../text/sentiment";
import { chiSquareTerms, rake, rakeCorpus, topNgrams } from "../../../../text/keywords";
import { fitLdaCorpus, inferTopics, LdaCorpusBuilder, topWords, type TopicModel } from "../../../../text/topics";
import { similarity } from "../../../../text/similarity";
import { dictionaryTags, ENTITY_TYPES, findEntities, parseDictionary, tagWords } from "../../../../text/tagging";

type Params = Record<string, unknown>;

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const numberOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
const first = (v: unknown): string => (Array.isArray(v) ? text(v[0]) : text(v));

function find(df: DataFrame, name: string, what: string): Column {
  const c = df.columns.find((x) => x.name === name);
  if (!c) throw new Error(name === "" ? `Pick the ${what} column.` : `There is no column "${name}".`);
  return c;
}

const cellText = (v: CellValue): string | null => (v === null || v === undefined ? null : String(v));

function put(df: DataFrame, additions: Column[]): DataFrame {
  const taken = new Set(additions.map((a) => a.name));
  return { ...df, columns: [...df.columns.filter((c) => !taken.has(c.name)), ...additions] };
}

function stateless(def: { id: string; name: string; description: string; paramsSchema: Transform["paramsSchema"]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): void {
  const tool: Transform<Params, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: "text",
    priority: 8,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams } : {}),
    fit: () => ({}),
    transform: (df, params) => {
      assertStepFits(def.id, df, params);
      return def.transform(df, params);
    },
    fitTransform(df, params) {
      return { result: this.transform(df, params, {}), state: {} };
    },
  };
  registerTransform(tool);
}

const LANGUAGE_OPTIONS = [{ value: "none", label: "No stop words" }, ...STOP_LANGUAGES.map((l) => ({ value: l, label: { en: "English", de: "German", fr: "French", es: "Spanish", it: "Italian", pt: "Portuguese", nl: "Dutch", sv: "Swedish", da: "Danish", no: "Norwegian", fi: "Finnish", ru: "Russian" }[l] }))];
const textColumn = { type: "columns" as const, label: "Text column", columnRole: "input" as const, minColumns: 1, maxColumns: 1, acceptedColumnTypes: ["string" as const] };
const needsText = (p: Params): string | null => (first(p.column) ? null : "Pick the column with the text.");

// ---- Text Tokens -----------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "text-tokens",
  name: "Text Tokens",
  description: "Split text into words (Chinese and Japanese too) and clean them: lower case, no punctuation, no numbers, no words that are too short, no stop words of one of twelve languages, optionally stemmed (English). Adds the cleaned words as one text, how many there are, and how many sentences.",
  paramsSchema: {
    properties: {
      column: textColumn,
      language: { type: "select", label: "Take out the stop words of", enum: ["none", ...STOP_LANGUAGES], default: "none", options: LANGUAGE_OPTIONS },
      customStopwords: { type: "string", label: "Other words to take out (separated by commas)", default: "" },
      lowercase: { type: "boolean", label: "Lower case", default: true },
      removeNumbers: { type: "boolean", label: "Take out numbers", default: false },
      minLength: { type: "number", label: "Take out words shorter than this many letters", minimum: 1, default: 1 },
      stem: { type: "boolean", label: "Cut words back to their stems (English: running → run)", default: false },
      locale: { type: "string", label: "Language of the text for splitting (zh, ja, th… leave empty if unsure)", default: "" },
      outputName: { type: "string", label: "Name of the new column", default: "tokens", allowNewColumn: true },
    },
    required: ["column"],
  },
  validateParams: needsText,
  transform(df, p) {
    const col = find(df, first(p.column), "text");
    const lang = text(p.language, "none");
    const extra = text(p.customStopwords).split(",").map((w) => w.trim()).filter(Boolean);
    const locale = text(p.locale) || undefined;
    const name = text(p.outputName, "tokens") || "tokens";
    const tokens: (string | null)[] = [];
    const counts: (number | null)[] = [];
    const sentenceCounts: (number | null)[] = [];
    // The texts are cut a chunk at a time (lib/text/tokenize.ts: one call a text made the renderer hold gigabytes over a million rows); the two walks go in step with the rows.
    const texts: (string | null)[] = Array.from({ length: df.rowCount }, (_, i) => cellText(col.values[i]));
    const cleaned = cleanTokensEach(texts, { lowercase: p.lowercase !== false, removeNumbers: p.removeNumbers === true, minLength: Math.max(1, Math.trunc(numberOr(p.minLength, 1))), stopwords: lang === "none" ? null : (lang as StopLanguage), extraStopwords: extra, stem: p.stem === true, locale });
    const cut = sentencesEach(texts, locale);
    for (let i = 0; i < df.rowCount; i++) {
      const words = cleaned.next().value as string[];
      const pieces = cut.next().value as string[];
      if (texts[i] === null) {
        tokens.push(null);
        counts.push(null);
        sentenceCounts.push(null);
        continue;
      }
      tokens.push(words.join(" "));
      counts.push(words.length);
      sentenceCounts.push(pieces.length);
    }
    return { df: put(df, [{ name, type: "string", values: tokens }, { name: `${name}_count`, type: "int64", values: counts }, { name: `${name}_sentences`, type: "int64", values: sentenceCounts }]), diagnostics: [`${tokens.filter((t) => t !== null).length} texts, ${counts.reduce((s, c) => (s as number) + (c ?? 0), 0 as number)} words kept`] };
  },
});

// ---- Detect Language -----------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "detect-language",
  name: "Detect Language",
  description: "Which language each text is written in: English, German, French, Spanish, Italian, Portuguese, Dutch, Swedish, Danish, Norwegian, Finnish, Russian, Ukrainian, Chinese, Japanese, Korean, Arabic, Hindi, Greek, Hebrew or Thai, with how sure it is.",
  paramsSchema: { properties: { column: textColumn, outputName: { type: "string", label: "Name of the new column", default: "language", allowNewColumn: true } }, required: ["column"] },
  validateParams: needsText,
  transform(df, p) {
    const col = find(df, first(p.column), "text");
    const name = text(p.outputName, "language") || "language";
    const guesses = col.values.map((v) => {
      const t = cellText(v);
      return t === null ? null : detectLanguage(t);
    });
    const unknown = guesses.filter((g) => g && g.language === "unknown").length;
    return { df: put(df, [{ name, type: "string", values: guesses.map((g) => (g ? g.language : null)) }, { name: `${name}_confidence`, type: "float64", values: guesses.map((g) => (g ? g.confidence : null)) }]), diagnostics: [`${new Set(guesses.filter((g) => g && g.language !== "unknown").map((g) => (g as { language: string }).language)).size} languages found${unknown ? `, ${unknown} texts too short or too mixed to tell` : ""}`] };
  },
});

// ---- Score Sentiment -----------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "score-sentiment",
  name: "Score Sentiment",
  description: "How positive or negative English text is, by a lexicon (as VADER): a score from −1 to +1 and a label. It reads negation (\"not good\"), emphasis (\"very\", capitals, !) and \"but\"; it does not read sarcasm or other languages.",
  paramsSchema: {
    properties: {
      column: textColumn,
      positiveAbove: { type: "number", label: "Positive at or above", default: 0.05 },
      negativeBelow: { type: "number", label: "Negative at or below", default: -0.05 },
      outputName: { type: "string", label: "Name of the score column", default: "sentiment", allowNewColumn: true },
    },
    required: ["column"],
  },
  validateParams: needsText,
  transform(df, p) {
    const col = find(df, first(p.column), "text");
    const name = text(p.outputName, "sentiment") || "sentiment";
    const thresholds = { positive: numberOr(p.positiveAbove, 0.05), negative: numberOr(p.negativeBelow, -0.05) };
    const results = col.values.map((v) => {
      const t = cellText(v);
      return t === null ? null : scoreSentiment(t, thresholds);
    });
    const label = (l: string): number => results.filter((r) => r && r.label === l).length;
    return { df: put(df, [{ name, type: "float64", values: results.map((r) => (r ? r.compound : null)) }, { name: `${name}_label`, type: "string", values: results.map((r) => (r ? r.label : null)) }]), diagnostics: [`${label("positive")} positive, ${label("neutral")} neutral, ${label("negative")} negative`] };
  },
});

// ---- Extract Keywords -------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "extract-keywords",
  name: "Extract Keywords",
  description: "The phrases that say what a text is about (RAKE), the most frequent word pairs and triples, or the words that most go with one class of document (chi-squared). Adds the best phrases to each row, or replaces the table with the list for the whole set.",
  paramsSchema: {
    properties: {
      column: textColumn,
      method: { type: "select", label: "Method", enum: ["rake", "ngrams", "chi2"], default: "rake", options: [{ value: "rake", label: "RAKE key phrases" }, { value: "ngrams", label: "Most frequent word pairs or triples" }, { value: "chi2", label: "Words that go with a class (chi-squared)" }] },
      language: { type: "select", label: "Stop words of", enum: STOP_LANGUAGES, default: "en", options: LANGUAGE_OPTIONS.slice(1) },
      output: { type: "select", label: "Result", enum: ["rows", "corpus"], default: "rows", options: [{ value: "rows", label: "Keywords of each row, added as a column" }, { value: "corpus", label: "A list for the whole set" }], visibleWhen: { field: "method", in: ["rake"] } },
      top: { type: "number", label: "How many to keep (per row, or in the list)", minimum: 1, default: 5 },
      size: { type: "number", label: "Words in a group (2 = pairs, 3 = triples)", minimum: 2, maximum: 4, default: 2, visibleWhen: { field: "method", in: ["ngrams"] } },
      classColumn: { type: "columns", label: "Class of each document", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "method", in: ["chi2"] } },
      outputName: { type: "string", label: "Name of the new column", default: "keywords", allowNewColumn: true, visibleWhen: { field: "method", in: ["rake"] } },
    },
    required: ["column"],
  },
  validateParams: (p) => (first(p.column) ? (text(p.method, "rake") === "chi2" && !first(p.classColumn) ? "Pick the column that says which class each document is in." : null) : "Pick the column with the text."),
  transform(df, p) {
    const col = find(df, first(p.column), "text");
    const method = text(p.method, "rake");
    const language = text(p.language, "en") as StopLanguage;
    const top = Math.max(1, Math.trunc(numberOr(p.top, 5)));
    const texts = col.values.map((v) => cellText(v));
    if (method === "rake") {
      if (text(p.output, "rows") === "rows") {
        const name = text(p.outputName, "keywords") || "keywords";
        const values = texts.map((t) => (t === null ? null : rake(t, { language }).slice(0, top).map((r) => r.phrase).join("; ")));
        return { df: put(df, [{ name, type: "string", values }]), diagnostics: [`${values.filter((v) => v).length} texts with keywords`] };
      }
      const all = rakeCorpus(texts.filter((t): t is string => t !== null), { language }).slice(0, Math.max(top, 1));
      return { df: { rowCount: all.length, columns: [{ name: "phrase", type: "string", values: all.map((r) => r.phrase) }, { name: "score", type: "float64", values: all.map((r) => r.score) }, { name: "count", type: "int64", values: all.map((r) => r.count) }] }, diagnostics: [`${all.length} phrases`] };
    }
    if (method === "ngrams") {
      const list = topNgrams(texts.map((t) => t ?? ""), Math.trunc(numberOr(p.size, 2)), { language: Math.trunc(numberOr(p.size, 2)) === 1 ? language : null, limit: top });
      return { df: { rowCount: list.length, columns: [{ name: "ngram", type: "string", values: list.map((g) => g.ngram) }, { name: "count", type: "int64", values: list.map((g) => g.count) }, { name: "documents", type: "int64", values: list.map((g) => g.documents) }] }, diagnostics: [`${list.length} groups of ${Math.trunc(numberOr(p.size, 2))} words`] };
    }
    const labels = find(df, first(p.classColumn), "class");
    const usable = texts.map((t, i) => [t, cellText(labels.values[i])] as const).filter((x): x is readonly [string, string] => x[0] !== null && x[1] !== null);
    const terms = chiSquareTerms(usable.map((x) => x[0]), usable.map((x) => x[1]), { language, limit: top });
    return { df: { rowCount: terms.length, columns: [{ name: "term", type: "string", values: terms.map((t) => t.term) }, { name: "class", type: "string", values: terms.map((t) => t.class) }, { name: "chi_squared", type: "float64", values: terms.map((t) => t.chiSquare) }, { name: "p_value", type: "float64", values: terms.map((t) => t.p) }, { name: "precision", type: "float64", values: terms.map((t) => t.precision) }] }, diagnostics: [`${terms.length} terms`] };
  },
});

// ---- Topic Model -----------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "topic-model",
  name: "Topic Model (LDA)",
  description: "Find the topics a set of texts is about: groups of words that occur together. Adds the main topic of each text and how much of it is about that topic, or lists the most important words of each topic.",
  paramsSchema: {
    properties: {
      column: textColumn,
      topics: { type: "number", label: "Number of topics", minimum: 2, default: 5 },
      language: { type: "select", label: "Take out the stop words of", enum: ["none", ...STOP_LANGUAGES], default: "en", options: LANGUAGE_OPTIONS },
      minCount: { type: "number", label: "Leave out words used fewer times than this", minimum: 1, default: 2 },
      iterations: { type: "number", label: "Passes over the text", minimum: 10, default: 200 },
      seed: { type: "number", label: "Seed", default: 42 },
      words: { type: "number", label: "Words to show for each topic", minimum: 1, default: 10 },
      output: { type: "select", label: "Result", enum: ["documents", "terms"], default: "documents", options: [{ value: "documents", label: "The topic of each text, added as columns" }, { value: "terms", label: "The words of each topic" }] },
    },
    required: ["column"],
  },
  validateParams: needsText,
  transform(df, p) {
    const col = find(df, first(p.column), "text");
    const lang = text(p.language, "en");
    // Each text's words go straight into one array of numbers (the words themselves are kept once): a list of strings for every text is several times the memory.
    const collected = new LdaCorpusBuilder();
    // A missing text has no words; the texts are cut a chunk at a time (lib/text/tokenize.ts).
    const texts = col.values.map(cellText);
    for (const found of cleanTokensEach(texts, { stopwords: lang === "none" ? null : (lang as StopLanguage), removeNumbers: true, minLength: 2 })) collected.add(found);
    const corpus = collected.build();
    const hasWords = (i: number): boolean => corpus.offsets[i + 1] > corpus.offsets[i];
    const model: TopicModel = fitLdaCorpus(corpus, { topics: Math.trunc(numberOr(p.topics, 5)), iterations: Math.trunc(numberOr(p.iterations, 200)), seed: numberOr(p.seed, 42), minCount: Math.trunc(numberOr(p.minCount, 2)) });
    const shown = topWords(model, Math.trunc(numberOr(p.words, 10)));
    if (text(p.output, "documents") === "terms") {
      const rows = shown.flatMap((list, k) => list.map((w, rank) => ({ topic: k + 1, rank: rank + 1, ...w })));
      return { df: { rowCount: rows.length, columns: [{ name: "topic", type: "int64", values: rows.map((r) => r.topic) }, { name: "rank", type: "int64", values: rows.map((r) => r.rank) }, { name: "word", type: "string", values: rows.map((r) => r.word) }, { name: "probability", type: "float64", values: rows.map((r) => r.probability) }] }, diagnostics: [`${model.topics} topics over ${model.vocabulary.length} words`] };
    }
    const dominant = model.docTopic.map((row) => row.indexOf(Math.max(...row)));
    const label = shown.map((list) => list.slice(0, 3).map((w) => w.word).join(" "));
    return {
      df: put(df, [
        { name: "topic", type: "int64", values: dominant.map((k, i) => (hasWords(i) ? k + 1 : null)) },
        { name: "topic_share", type: "float64", values: model.docTopic.map((row, i) => (hasWords(i) ? Math.max(...row) : null)) },
        { name: "topic_words", type: "string", values: dominant.map((k, i) => (hasWords(i) ? label[k] : null)) },
      ]),
      diagnostics: shown.map((list, k) => `topic ${k + 1}: ${list.slice(0, 6).map((w) => w.word).join(", ")}`),
    };
  },
});

// ---- Text Similarity -------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "text-similarity",
  name: "Text Similarity",
  description: "How alike texts are (cosine similarity of their TF-IDF vectors): for every text, the most similar other text and how similar, and a group number that joins texts in a chain of near-duplicates above a threshold.",
  paramsSchema: {
    properties: {
      column: textColumn,
      threshold: { type: "number", label: "Texts at least this similar are in one group (0 to 1)", minimum: 0, maximum: 1, default: 0.8 },
      language: { type: "select", label: "Ignore the stop words of", enum: ["none", ...STOP_LANGUAGES], default: "none", options: LANGUAGE_OPTIONS },
    },
    required: ["column"],
  },
  validateParams: needsText,
  transform(df, p) {
    const col = find(df, first(p.column), "text");
    if (df.rowCount > 5000) throw new Error("Text similarity compares every pair of texts: use up to 5,000 rows, or work on a sample.");
    const lang = text(p.language, "none");
    const texts = col.values.map((v) => cellText(v) ?? "");
    const s = similarity(texts, numberOr(p.threshold, 0.8), { language: lang === "none" ? null : (lang as StopLanguage) });
    const dups = new Set(s.group.filter((g, i) => s.groupSize[i] > 1)).size;
    return {
      df: put(df, [
        { name: "nearest_row", type: "int64", values: s.nearest.map((n) => (n < 0 ? null : n + 1)) },
        { name: "similarity", type: "float64", values: s.similarity },
        { name: "duplicate_group", type: "int64", values: s.group },
        { name: "duplicate_group_size", type: "int64", values: s.groupSize },
      ]),
      diagnostics: [`${dups} group${dups === 1 ? "" : "s"} of near-duplicates (similarity ≥ ${numberOr(p.threshold, 0.8)})`],
    };
  },
});

// ---- Tag Text ----------------------------------------------------------------------------------------------------------------------------------------

stateless({
  id: "tag-text",
  name: "Tag Text",
  description: "Find the people, organisations, places, dates, amounts and addresses in a text, tag each word with its part of speech (English), or label the phrases of a list you give (a dictionary tagger). One column of tagged text, or one row for each thing found.",
  paramsSchema: {
    properties: {
      column: textColumn,
      operation: {
        type: "select",
        label: "Tag",
        enum: ["entities", "pos", "dictionary"],
        default: "entities",
        options: [
          { value: "entities", label: "Named entities", hint: "People, organisations, places, dates, times, money, percentages, e-mail and web addresses, phone numbers" },
          { value: "pos", label: "Parts of speech (English)", hint: "noun, verb, adjective … for each word (the universal tags)" },
          { value: "dictionary", label: "Phrases from a dictionary", hint: "Label every phrase of a list you write, such as a product list" },
        ],
      },
      entityTypes: { type: "string", label: "Only these kinds (separated by commas; empty for all): PERSON, ORG, PLACE, DATE, TIME, MONEY, PERCENT, EMAIL, URL, PHONE", default: "", visibleWhen: { field: "operation", in: ["entities"] } },
      dictionary: { type: "string", label: "The dictionary: one phrase a line, as 'phrase = LABEL'", default: "", visibleWhen: { field: "operation", in: ["dictionary"] } },
      matchCase: { type: "boolean", label: "Match capital letters", default: false, visibleWhen: { field: "operation", in: ["dictionary"] } },
      layout: {
        type: "select",
        label: "Result",
        enum: ["columns", "rows"],
        default: "columns",
        options: [{ value: "columns", label: "A column of tagged text on each row", hint: "PERSON: Jane Wilson; PLACE: Paris, or word/TAG word/TAG" }, { value: "rows", label: "One row for each thing found", hint: "Row, text, kind and place in the text" }],
      },
      outputName: { type: "string", label: "Name of the new column", default: "", allowNewColumn: true },
    },
    required: ["column", "operation"],
  },
  validateParams: (p) => (!first(p.column) ? "Pick the column with the text." : text(p.operation) === "dictionary" && text(p.dictionary).trim() === "" ? "Write the dictionary: one phrase a line, such as widget = PRODUCT." : null),
  transform(df, p) {
    const col = find(df, first(p.column), "text");
    const op = text(p.operation, "entities");
    const rows = text(p.layout, "columns") === "rows";
    const name = text(p.outputName) || (op === "pos" ? "tagged" : op === "dictionary" ? "labels" : "entities");
    const kinds = text(p.entityTypes).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    for (const k of kinds) if (!ENTITY_TYPES.includes(k as (typeof ENTITY_TYPES)[number])) throw new Error(`"${k}" is not a kind of entity. The kinds are ${ENTITY_TYPES.join(", ")}.`);
    const entries = op === "dictionary" ? parseDictionary(text(p.dictionary)) : [];
    if (op === "dictionary" && entries.length === 0) throw new Error("Write the dictionary: one phrase a line, such as widget = PRODUCT.");
    const found = (value: string): { type: string; text: string; start: number; end: number }[] => {
      if (op === "entities") return findEntities(value, kinds);
      if (op === "dictionary") return dictionaryTags(value, entries, { matchCase: p.matchCase === true });
      return tagWords(value).map((t) => ({ type: t.tag, text: t.word, start: t.start, end: t.end }));
    };
    if (rows) {
      const out = { row: [] as number[], text: [] as string[], kind: [] as string[], start: [] as number[], end: [] as number[] };
      for (let i = 0; i < df.rowCount; i++) {
        const value = cellText(col.values[i]);
        if (value === null) continue;
        for (const e of found(value)) {
          out.row.push(i + 1);
          out.text.push(e.text);
          out.kind.push(e.type);
          out.start.push(e.start);
          out.end.push(e.end);
        }
      }
      const label = op === "pos" ? "word" : op === "dictionary" ? "phrase" : "entity";
      return {
        df: { rowCount: out.row.length, columns: [{ name: "row", type: "int64", values: out.row }, { name: label, type: "string", values: out.text }, { name: op === "pos" ? "tag" : "kind", type: "string", values: out.kind }, { name: "start", type: "int64", values: out.start }, { name: "end", type: "int64", values: out.end }] },
        diagnostics: [`${out.row.length.toLocaleString()} ${op === "pos" ? "words" : "things"} found in ${new Set(out.row).size.toLocaleString()} texts`],
      };
    }
    const tagged: (string | null)[] = [];
    const counts: (number | null)[] = [];
    for (let i = 0; i < df.rowCount; i++) {
      const value = cellText(col.values[i]);
      if (value === null) {
        tagged.push(null);
        counts.push(null);
        continue;
      }
      const list = found(value);
      tagged.push(op === "pos" ? list.map((e) => `${e.text}/${e.type}`).join(" ") : list.map((e) => `${e.type}: ${e.text}`).join("; "));
      counts.push(list.length);
    }
    const additions: Column[] = [{ name, type: "string", values: tagged }];
    if (op !== "pos") additions.push({ name: `${name}_count`, type: "int64", values: counts });
    return { df: put(df, additions), diagnostics: [`${counts.reduce<number>((s, c) => s + (c ?? 0), 0).toLocaleString()} ${op === "pos" ? "words tagged" : "things found"}`] };
  },
});

void inferTopics;
void names;
void registerTransform;
void (null as unknown as ColumnType);
