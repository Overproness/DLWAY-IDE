// How OCR behaves on this device. A preference of the person using the browser, like the theme, so it
// lives in localStorage and not in a project (a project can be opened on another machine).

export interface OcrPreferences {
  /** Read scanned pages as soon as a source is added. */
  auto: boolean;
  /** Tesseract language codes. English is bundled with the app; any other is downloaded on first use. */
  languages: string[];
}

export const OCR_PREFERENCES_KEY = "dlway:research:ocr";
export const OCR_PREFERENCES_CHANGED = "dlway:ocrPreferencesChanged";
export const DEFAULT_OCR_PREFERENCES: OcrPreferences = { auto: true, languages: ["eng"] };
/** Languages are read together, and each one is another model in memory, so only a few at a time. */
export const MAX_OCR_LANGUAGES = 4;

/** The languages the Settings screen offers. Any Tesseract code is accepted when stored; these are the ones with a name. */
export const OCR_LANGUAGES: readonly { code: string; label: string }[] = [
  { code: "eng", label: "English" },
  { code: "deu", label: "German" },
  { code: "fra", label: "French" },
  { code: "spa", label: "Spanish" },
  { code: "ita", label: "Italian" },
  { code: "por", label: "Portuguese" },
  { code: "nld", label: "Dutch" },
  { code: "swe", label: "Swedish" },
  { code: "dan", label: "Danish" },
  { code: "nor", label: "Norwegian" },
  { code: "fin", label: "Finnish" },
  { code: "pol", label: "Polish" },
  { code: "ces", label: "Czech" },
  { code: "hun", label: "Hungarian" },
  { code: "ron", label: "Romanian" },
  { code: "tur", label: "Turkish" },
  { code: "ell", label: "Greek" },
  { code: "rus", label: "Russian" },
  { code: "ukr", label: "Ukrainian" },
  { code: "ara", label: "Arabic" },
  { code: "heb", label: "Hebrew" },
  { code: "hin", label: "Hindi" },
  { code: "vie", label: "Vietnamese" },
  { code: "jpn", label: "Japanese" },
  { code: "kor", label: "Korean" },
  { code: "chi_sim", label: "Chinese (Simplified)" },
  { code: "chi_tra", label: "Chinese (Traditional)" },
];

export function ocrLanguageLabel(code: string): string {
  return OCR_LANGUAGES.find((language) => language.code === code)?.label ?? code;
}

const LANGUAGE_CODE = /^[a-z]{3}(?:_[a-z]+)?$/;

/** The valid, distinct codes of `codes` (no more than `MAX_OCR_LANGUAGES`), or English when none is left. */
export function normalizeLanguages(codes: unknown): string[] {
  const valid = Array.isArray(codes) ? codes.filter((code): code is string => typeof code === "string" && LANGUAGE_CODE.test(code)) : [];
  const distinct = [...new Set(valid)].slice(0, MAX_OCR_LANGUAGES);
  return distinct.length ? distinct : DEFAULT_OCR_PREFERENCES.languages;
}

/** The preferences stored as `raw` (what is in localStorage, or null): anything missing or malformed is the default. */
export function parseOcrPreferences(raw: string | null): OcrPreferences {
  try {
    const parsed = raw ? (JSON.parse(raw) as Partial<OcrPreferences>) : {};
    return { auto: typeof parsed.auto === "boolean" ? parsed.auto : DEFAULT_OCR_PREFERENCES.auto, languages: normalizeLanguages(parsed.languages) };
  } catch {
    return DEFAULT_OCR_PREFERENCES;
  }
}

export function storedOcrPreferences(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(OCR_PREFERENCES_KEY);
  } catch {
    return null;
  }
}

export function readOcrPreferences(): OcrPreferences {
  return parseOcrPreferences(storedOcrPreferences());
}

export function writeOcrPreferences(preferences: OcrPreferences): void {
  try {
    localStorage.setItem(OCR_PREFERENCES_KEY, JSON.stringify({ auto: preferences.auto, languages: normalizeLanguages(preferences.languages) }));
  } catch {
    // Storage can be blocked or full; the preference then lasts until the page is closed.
  }
  // The Sources screen and the Settings screen both show the switch; either one changing it updates the other.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(OCR_PREFERENCES_CHANGED));
}

/** `listener` is called when the preferences change in this tab or in another one. */
export function subscribeOcrPreferences(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === OCR_PREFERENCES_KEY || event.key === null) listener();
  };
  window.addEventListener(OCR_PREFERENCES_CHANGED, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(OCR_PREFERENCES_CHANGED, listener);
    window.removeEventListener("storage", onStorage);
  };
}
