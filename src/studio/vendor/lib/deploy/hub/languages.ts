// The languages a page offers for a model that translates between many of them, or hears many. Each family of models writes the same language
// its own way (M2M100 "fr", NLLB "fra_Latn", mBART-50 "fr_XX", Whisper "french"), so a language is one row and the family picks its column.
// The list is the common ones, not every language a model knows; the field is free text when a model's code is not here.
//
// Part of the code that ships in a bundle: no imports.

export type TranslationFamily = "m2m100" | "nllb" | "mbart50";

interface Language {
  name: string;
  /** M2M100's code, which is also the ISO 639-1 code. */
  iso: string;
  /** NLLB's code: ISO 639-3 and the script. */
  nllb: string;
  /** mBART-50's code, or "" where it has none. */
  mbart: string;
  /** What Whisper calls it. */
  whisper: string;
}

export const LANGUAGES: Language[] = [
  { name: "Arabic", iso: "ar", nllb: "arb_Arab", mbart: "ar_AR", whisper: "arabic" },
  { name: "Bengali", iso: "bn", nllb: "ben_Beng", mbart: "bn_IN", whisper: "bengali" },
  { name: "Bulgarian", iso: "bg", nllb: "bul_Cyrl", mbart: "", whisper: "bulgarian" },
  { name: "Catalan", iso: "ca", nllb: "cat_Latn", mbart: "", whisper: "catalan" },
  { name: "Chinese", iso: "zh", nllb: "zho_Hans", mbart: "zh_CN", whisper: "chinese" },
  { name: "Czech", iso: "cs", nllb: "ces_Latn", mbart: "cs_CZ", whisper: "czech" },
  { name: "Danish", iso: "da", nllb: "dan_Latn", mbart: "", whisper: "danish" },
  { name: "Dutch", iso: "nl", nllb: "nld_Latn", mbart: "nl_XX", whisper: "dutch" },
  { name: "English", iso: "en", nllb: "eng_Latn", mbart: "en_XX", whisper: "english" },
  { name: "Estonian", iso: "et", nllb: "est_Latn", mbart: "et_EE", whisper: "estonian" },
  { name: "Finnish", iso: "fi", nllb: "fin_Latn", mbart: "fi_FI", whisper: "finnish" },
  { name: "French", iso: "fr", nllb: "fra_Latn", mbart: "fr_XX", whisper: "french" },
  { name: "German", iso: "de", nllb: "deu_Latn", mbart: "de_DE", whisper: "german" },
  { name: "Greek", iso: "el", nllb: "ell_Grek", mbart: "", whisper: "greek" },
  { name: "Gujarati", iso: "gu", nllb: "guj_Gujr", mbart: "gu_IN", whisper: "gujarati" },
  { name: "Hebrew", iso: "he", nllb: "heb_Hebr", mbart: "he_IL", whisper: "hebrew" },
  { name: "Hindi", iso: "hi", nllb: "hin_Deva", mbart: "hi_IN", whisper: "hindi" },
  { name: "Hungarian", iso: "hu", nllb: "hun_Latn", mbart: "", whisper: "hungarian" },
  { name: "Indonesian", iso: "id", nllb: "ind_Latn", mbart: "id_ID", whisper: "indonesian" },
  { name: "Italian", iso: "it", nllb: "ita_Latn", mbart: "it_IT", whisper: "italian" },
  { name: "Japanese", iso: "ja", nllb: "jpn_Jpan", mbart: "ja_XX", whisper: "japanese" },
  { name: "Korean", iso: "ko", nllb: "kor_Hang", mbart: "ko_KR", whisper: "korean" },
  { name: "Latvian", iso: "lv", nllb: "lvs_Latn", mbart: "lv_LV", whisper: "latvian" },
  { name: "Lithuanian", iso: "lt", nllb: "lit_Latn", mbart: "lt_LT", whisper: "lithuanian" },
  { name: "Malay", iso: "ms", nllb: "zsm_Latn", mbart: "", whisper: "malay" },
  { name: "Marathi", iso: "mr", nllb: "mar_Deva", mbart: "mr_IN", whisper: "marathi" },
  { name: "Norwegian", iso: "no", nllb: "nob_Latn", mbart: "", whisper: "norwegian" },
  { name: "Persian", iso: "fa", nllb: "pes_Arab", mbart: "fa_IR", whisper: "persian" },
  { name: "Polish", iso: "pl", nllb: "pol_Latn", mbart: "pl_PL", whisper: "polish" },
  { name: "Portuguese", iso: "pt", nllb: "por_Latn", mbart: "pt_XX", whisper: "portuguese" },
  { name: "Romanian", iso: "ro", nllb: "ron_Latn", mbart: "ro_RO", whisper: "romanian" },
  { name: "Russian", iso: "ru", nllb: "rus_Cyrl", mbart: "ru_RU", whisper: "russian" },
  { name: "Slovak", iso: "sk", nllb: "slk_Latn", mbart: "", whisper: "slovak" },
  { name: "Spanish", iso: "es", nllb: "spa_Latn", mbart: "es_XX", whisper: "spanish" },
  { name: "Swahili", iso: "sw", nllb: "swh_Latn", mbart: "sw_KE", whisper: "swahili" },
  { name: "Swedish", iso: "sv", nllb: "swe_Latn", mbart: "sv_SE", whisper: "swedish" },
  { name: "Tamil", iso: "ta", nllb: "tam_Taml", mbart: "ta_IN", whisper: "tamil" },
  { name: "Telugu", iso: "te", nllb: "tel_Telu", mbart: "te_IN", whisper: "telugu" },
  { name: "Thai", iso: "th", nllb: "tha_Thai", mbart: "th_TH", whisper: "thai" },
  { name: "Turkish", iso: "tr", nllb: "tur_Latn", mbart: "tr_TR", whisper: "turkish" },
  { name: "Ukrainian", iso: "uk", nllb: "ukr_Cyrl", mbart: "uk_UA", whisper: "ukrainian" },
  { name: "Urdu", iso: "ur", nllb: "urd_Arab", mbart: "ur_PK", whisper: "urdu" },
  { name: "Vietnamese", iso: "vi", nllb: "vie_Latn", mbart: "vi_VN", whisper: "vietnamese" },
];

/** The family of a model that translates between many languages, from its Hub id and its architecture; null for one that does a single pair (or that this page cannot tell). */
export function translationFamily(modelId: string, modelType: string | null | undefined): TranslationFamily | null {
  const id = modelId.toLowerCase();
  if (id.includes("nllb")) return "nllb";
  if (id.includes("m2m100") || id.includes("m2m_100")) return "m2m100";
  if (id.includes("mbart-large-50") || id.includes("mbart50")) return "mbart50";
  if (modelType === "m2m_100") return "m2m100";
  return null;
}

/** The languages a family offers, each with the code the model is called with. */
export function translationLanguages(family: TranslationFamily): { code: string; name: string }[] {
  return LANGUAGES.flatMap((language) => {
    const code = family === "nllb" ? language.nllb : family === "mbart50" ? language.mbart : language.iso;
    return code ? [{ code, name: language.name }] : [];
  });
}

/** Whether a speech model hears many languages: Whisper without the ".en" of its English-only models. */
export function hearsManyLanguages(modelId: string, modelType: string | null | undefined): boolean {
  const id = modelId.toLowerCase();
  return (modelType === "whisper" || id.includes("whisper")) && !/[.-]en(\b|$|[-_])/.test(id.split("/").pop() ?? id);
}

/** The languages a speech model is told, as the names Whisper takes. */
export function spokenLanguages(): { code: string; name: string }[] {
  return LANGUAGES.map((language) => ({ code: language.whisper, name: language.name }));
}
