//! Port of the web's `lib/text/language.ts`: the script settles Chinese, Japanese, Korean, Arabic, Hindi, Greek, Hebrew,
//! Thai and Russian (and Ukrainian by its letters); among the Latin-script languages, the share of words that are the
//! language's common function words, helped by the letters only it uses.

use std::collections::HashSet;
use std::sync::OnceLock;

use super::{js, stopwords};

/// `LanguageGuess`.
#[derive(Debug, Clone, PartialEq)]
pub struct Guess {
    pub language: &'static str,
    /// 0 to 1: how far ahead of the next-best language the winner is.
    pub confidence: f64,
}

const SCRIPTS: [(&str, &[(u32, u32)]); 9] = [
    ("ja", &[(0x3040, 0x30FF), (0x31F0, 0x31FF)]),
    ("ko", &[(0xAC00, 0xD7AF), (0x1100, 0x11FF)]),
    ("zh", &[(0x3400, 0x4DBF), (0x4E00, 0x9FFF), (0xF900, 0xFAFF)]),
    ("ar", &[(0x0600, 0x06FF), (0x0750, 0x077F)]),
    ("hi", &[(0x0900, 0x097F)]),
    ("el", &[(0x0370, 0x03FF), (0x1F00, 0x1FFF)]),
    ("he", &[(0x0590, 0x05FF)]),
    ("th", &[(0x0E00, 0x0E7F)]),
    ("ru", &[(0x0400, 0x04FF)]),
];

const LATIN: [&str; 11] = ["en", "de", "fr", "es", "it", "pt", "nl", "sv", "da", "no", "fi"];

/// Letters that mostly belong to one or a few languages (`MARKERS`); Dutch counts "ij".
fn markers(language: &str) -> &'static str {
    match language {
        "de" => "äöüß",
        "fr" => "àâçéèêëîïôûùœ",
        "es" => "ñ¿¡áéíóú",
        "it" => "àèéìòù",
        "pt" => "ãõçáâêéíóôú",
        "sv" => "åäö",
        "da" | "no" => "æøå",
        "fi" => "äö",
        _ => "",
    }
}

fn fold(word: &str) -> String {
    js::lower(word).replace('\u{2019}', "'")
}

fn stop_sets() -> &'static Vec<HashSet<String>> {
    static SETS: OnceLock<Vec<HashSet<String>>> = OnceLock::new();
    SETS.get_or_init(|| LATIN.iter().map(|l| stopwords::words(l).unwrap_or_default().into_iter().map(fold).collect()).collect())
}

/// `detectLanguage`.
pub fn detect(text: &str) -> Guess {
    let unknown = Guess { language: "unknown", confidence: 0.0 };
    let sample = js::trim(text);
    if sample.is_empty() {
        return unknown;
    }
    // Script first: the script with the most letters wins, kana beating Han (Japanese uses both).
    let letters = sample.chars().filter(|c| js::is_letter(*c)).count();
    if letters == 0 {
        return unknown;
    }
    let letters_f = letters as f64;
    let counts: Vec<(&str, usize)> = SCRIPTS.iter().map(|(lang, ranges)| (*lang, sample.chars().filter(|c| ranges.iter().any(|(a, b)| (*a..=*b).contains(&(*c as u32)))).count())).collect();
    let kana = counts[0].1;
    // The first of the most (a stable sort, largest first).
    let best = counts.iter().fold(counts[0], |best, c| if c.1 > best.1 { *c } else { best });
    if best.1 as f64 / letters_f > 0.3 || kana > 0 {
        if kana > 0 {
            return Guess { language: "ja", confidence: js::min(1.0, kana as f64 / letters_f + 0.5) };
        }
        let has = |set: &[char]| sample.chars().any(|c| set.contains(&c));
        if best.0 == "ru" && has(&['і', 'ї', 'є', 'ґ', 'І', 'Ї', 'Є', 'Ґ']) && !has(&['ы', 'э', 'ъ', 'Ы', 'Э', 'Ъ']) {
            return Guess { language: "uk", confidence: 0.8 };
        }
        return Guess { language: best.0, confidence: js::min(1.0, best.1 as f64 / letters_f) };
    }
    // Latin script: stop words and marker letters.
    let lowered = js::lower(sample);
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    for c in lowered.chars() {
        if c == '\'' || js::is_letter(c) {
            current.push(c);
        } else if !current.is_empty() {
            tokens.push(fold(&current));
            current.clear();
        }
    }
    if !current.is_empty() {
        tokens.push(fold(&current));
    }
    if tokens.is_empty() {
        return unknown;
    }
    let sets = stop_sets();
    let mut scores: Vec<(&str, f64)> = LATIN
        .iter()
        .enumerate()
        .map(|(i, lang)| {
            let hits = tokens.iter().filter(|t| sets[i].contains(*t)).count();
            let marker_count = if *lang == "nl" { lowered.matches("ij").count() } else { lowered.chars().filter(|c| markers(lang).contains(*c)).count() };
            // A word hit counts for a lot; a marker letter breaks ties among the languages that share words.
            let score = hits as f64 / tokens.len() as f64 + js::min(0.15, (marker_count as f64 / js::max(1.0, letters_f)) * 0.8);
            (*lang, score)
        })
        .collect();
    scores.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let (top, second) = (scores[0], scores[1]);
    if top.1 < 0.04 {
        return unknown;
    }
    Guess { language: top.0, confidence: js::max(0.0, js::min(1.0, (top.1 - second.1) / top.1)) }
}

#[cfg(test)]
mod tests {
    #[test]
    fn languages() {
        assert_eq!(super::detect("The cat sat on the mat and it was happy").language, "en");
        assert_eq!(super::detect("Der Hund ist nicht in dem Haus, aber die Katze").language, "de");
        assert_eq!(super::detect("これは日本語です").language, "ja");
        assert_eq!(super::detect("  ").language, "unknown");
    }
}
