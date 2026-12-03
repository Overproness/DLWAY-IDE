// Language detection for short texts: the script settles Chinese, Japanese, Korean, Arabic, Hindi, Greek, Hebrew, Thai and Russian; among the Latin-script languages (English, German, French, Spanish, Italian, Portuguese, Dutch,
// Swedish, Danish, Norwegian, Finnish) the share of words that are that language's common function words decides, helped by the letters only it uses (ß, ñ, ç, å…). No data download, no service.

import { STOPWORDS, type StopLanguage } from "./stopwords";

export type Language = StopLanguage | "zh" | "ja" | "ko" | "ar" | "hi" | "el" | "he" | "th" | "uk";

export interface LanguageGuess {
  language: Language | "unknown";
  /** 0 to 1: how far ahead of the next-best language the winner is. */
  confidence: number;
}

const SCRIPTS: [Language, RegExp][] = [
  ["ja", /[぀-ヿㇰ-ㇿ]/gu],
  ["ko", /[가-힯ᄀ-ᇿ]/gu],
  ["zh", /[㐀-䶿一-鿿豈-﫿]/gu],
  ["ar", /[؀-ۿݐ-ݿ]/gu],
  ["hi", /[ऀ-ॿ]/gu],
  ["el", /[Ͱ-Ͽἀ-῿]/gu],
  ["he", /[֐-׿]/gu],
  ["th", /[฀-๿]/gu],
  ["ru", /[Ѐ-ӿ]/gu],
];

/** Letters that mostly belong to one or a few languages. */
const MARKERS: Partial<Record<StopLanguage, RegExp>> = {
  de: /[äöüß]/gu,
  fr: /[àâçéèêëîïôûùœ]/gu,
  es: /[ñ¿¡áéíóú]/gu,
  it: /[àèéìòù]/gu,
  pt: /[ãõçáâêéíóôú]/gu,
  nl: /ij/gu,
  sv: /[åäö]/gu,
  da: /[æøå]/gu,
  no: /[æøå]/gu,
  fi: /[äö]/gu,
};

const fold = (word: string): string => word.toLowerCase().replace(/[’']/g, "'");
const LATIN: StopLanguage[] = ["en", "de", "fr", "es", "it", "pt", "nl", "sv", "da", "no", "fi"];
const STOP_SETS = new Map<StopLanguage, Set<string>>(LATIN.map((l) => [l, new Set(STOPWORDS[l].map(fold))]));

export function detectLanguage(text: string): LanguageGuess {
  const sample = text.trim();
  if (sample === "") return { language: "unknown", confidence: 0 };
  // Script first: the script with the most letters wins, kana beating Han (Japanese uses both).
  const letters = Array.from(sample.matchAll(/\p{L}/gu)).length;
  if (letters === 0) return { language: "unknown", confidence: 0 };
  const counts = SCRIPTS.map(([lang, re]) => [lang, (sample.match(re) ?? []).length] as const);
  const kana = counts.find(([l]) => l === "ja")![1];
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (best[1] / letters > 0.3 || kana > 0) {
    if (kana > 0) return { language: "ja", confidence: Math.min(1, kana / letters + 0.5) };
    if (best[0] === "ru" && /[іїєґ]/i.test(sample) && !/[ыэъ]/i.test(sample)) return { language: "uk", confidence: 0.8 };
    return { language: best[0], confidence: Math.min(1, best[1] / letters) };
  }
  // Latin script: stop words and marker letters.
  const tokens = (sample.toLowerCase().match(/[\p{L}']+/gu) ?? []).map(fold);
  if (tokens.length === 0) return { language: "unknown", confidence: 0 };
  const scores = LATIN.map((lang) => {
    const set = STOP_SETS.get(lang) as Set<string>;
    let hits = 0;
    for (const t of tokens) if (set.has(t)) hits++;
    const marker = MARKERS[lang];
    const markers = marker ? (sample.toLowerCase().match(marker) ?? []).length : 0;
    // A word hit counts for a lot; a marker letter breaks ties among the languages that share words (Danish, Norwegian, Swedish) and the ones that share accents.
    return { lang, score: hits / tokens.length + Math.min(0.15, (markers / Math.max(1, letters)) * 0.8) };
  });
  scores.sort((a, b) => b.score - a.score);
  const [top, second] = scores;
  if (top.score < 0.04) return { language: "unknown", confidence: 0 };
  return { language: top.lang, confidence: Math.max(0, Math.min(1, (top.score - second.score) / top.score)) };
}

export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", de: "German", fr: "French", es: "Spanish", it: "Italian", pt: "Portuguese", nl: "Dutch", sv: "Swedish", da: "Danish", no: "Norwegian", fi: "Finnish", ru: "Russian", zh: "Chinese", ja: "Japanese", ko: "Korean", ar: "Arabic", hi: "Hindi", el: "Greek", he: "Hebrew", th: "Thai", uk: "Ukrainian" };
