//! Port of the web's `lib/text/tokenize.ts`: words (ICU's word rules, with its dictionaries for Chinese, Japanese
//! and Thai, as the page's `Intl.Segmenter`), sentences (ICU's sentence rules, an abbreviation's full stop kept inside
//! its sentence), the cleaning steps text mining starts with, and n-grams.

use std::collections::HashSet;

use icu_segmenter::options::{SentenceBreakInvariantOptions, WordBreakInvariantOptions};
use icu_segmenter::{SentenceSegmenter, WordSegmenter};

use super::{js, porter, stopwords};

const ABBREVIATIONS: [&str; 21] = ["dr", "mr", "mrs", "ms", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "p.m", "a.m", "inc", "ltd", "co", "no", "fig", "approx", "mt"];

/// Words as written, in order, without punctuation (`words`). The page passes the text's language to
/// `Intl.Segmenter`, but ICU's word rules are the same for every language (its dictionaries pick Chinese, Japanese,
/// Thai… by script), so the language changes nothing and is not used here.
///
/// ICU4X follows ICU's rules with two differences from the page's ICU: a word ending in a spacing mark ("अच्छा")
/// is not counted as a word, which ICU does (so a piece with a letter or a number in it is a word here too), and
/// where a dictionary or a model splits the words (Chinese, Japanese, Thai, Lao, Khmer, Burmese) it may split them
/// elsewhere: [`page_only`] tells such texts, which the page then splits itself.
pub fn words(text: &str, _locale: Option<&str>) -> Vec<String> {
    let mut breaks: Vec<(usize, bool)> = Vec::new();
    let mut it = WordSegmenter::new_auto(WordBreakInvariantOptions::default()).segment_str(text);
    while let Some(at) = it.next() {
        breaks.push((at, it.is_word_like()));
    }
    breaks
        .windows(2)
        .filter(|w| w[1].0 > w[0].0)
        .map(|w| &text[w[0].0..w[1].0])
        .zip(breaks.windows(2).filter(|w| w[1].0 > w[0].0).map(|w| w[1].1))
        .filter(|(piece, like)| *like || piece.chars().any(js::is_letter_or_number))
        .map(|(piece, _)| piece.to_string())
        .collect()
}

/// Whether a text is in a script whose words a dictionary or a model splits, where ICU4X and the page's ICU
/// disagree: Chinese and Japanese (6 of 40 Chinese sentences split elsewhere, 6 December 2026), Thai, Lao, Khmer and
/// Burmese.
pub fn page_only(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(c as u32, 0x3040..=0x30FF | 0x31F0..=0x31FF | 0xFF66..=0xFF9F | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x2FA1F | 0x0E00..=0x0EFF | 0x1780..=0x17FF | 0x19E0..=0x19FF | 0x1000..=0x109F | 0xA9E0..=0xA9FF | 0xAA60..=0xAA7F)
    })
}

/// The word before an abbreviation's full stop at the end of a sentence (`/([\p{L}.]+)\.\s*$/u`), lower case.
fn last_word(sentence: &str) -> Option<String> {
    let body = sentence.trim_end_matches(js::is_space);
    let before = body.strip_suffix('.')?;
    let start = before.char_indices().rev().take_while(|(_, c)| *c == '.' || js::is_letter(*c)).last().map(|(i, _)| i)?;
    Some(js::lower(&before[start..]))
}

/// Sentences, with the full stop of an abbreviation (Dr., 5 p.m.) kept inside its sentence (`sentences`).
pub fn sentences(text: &str, _locale: Option<&str>) -> Vec<String> {
    let segmenter = SentenceSegmenter::new(SentenceBreakInvariantOptions::default());
    let points: Vec<usize> = segmenter.segment_str(text).collect();
    let mut out: Vec<String> = Vec::new();
    for w in points.windows(2) {
        let piece = js::trim(&text[w[0]..w[1]]);
        if piece.is_empty() {
            continue;
        }
        let joins = out.last().is_some_and(|previous| {
            last_word(previous).is_some_and(|w| ABBREVIATIONS.contains(&w.as_str())) && !previous.ends_with(['!', '?'])
        });
        if joins {
            let previous = out.last_mut().unwrap();
            previous.push(' ');
            previous.push_str(piece);
        } else {
            out.push(piece.to_string());
        }
    }
    out
}

/// The cleaning steps (`CleanOptions`).
#[derive(Debug, Clone)]
pub struct Clean {
    pub lowercase: bool,
    pub remove_numbers: bool,
    /// Words shorter than this (in characters) are dropped; 0 keeps them all.
    pub min_length: f64,
    pub stopwords: Option<String>,
    pub extra_stopwords: Vec<String>,
    pub stem: bool,
    pub locale: Option<String>,
}

impl Default for Clean {
    fn default() -> Self {
        Clean { lowercase: true, remove_numbers: false, min_length: 0.0, stopwords: None, extra_stopwords: Vec::new(), stem: false, locale: None }
    }
}

/// `/^[\p{N}.,%/:-]+$/u`.
fn numeric(w: &str) -> bool {
    !w.is_empty() && w.chars().all(|c| matches!(c, '.' | ',' | '%' | '/' | ':' | '-') || js::is_number(c))
}

/// A cleaner made once for many texts (the stop words looked up once).
pub struct Cleaner<'a> {
    options: &'a Clean,
    stop: Option<&'static HashSet<String>>,
    extra: HashSet<String>,
}

impl<'a> Cleaner<'a> {
    pub fn new(options: &'a Clean) -> Self {
        Cleaner {
            options,
            stop: options.stopwords.as_deref().and_then(stopwords::set),
            extra: options.extra_stopwords.iter().map(|w| js::lower(w)).collect(),
        }
    }

    /// Words after the cleaning steps asked for (`cleanTokens`). Apostrophes stay inside a word, and are dropped from
    /// its ends.
    pub fn tokens(&self, text: &str) -> Vec<String> {
        let o = self.options;
        let mut out = Vec::new();
        for word in words(text, o.locale.as_deref()) {
            let w = if o.lowercase { js::lower(&word) } else { word };
            let w = w.trim_matches(|c| c == '\'' || c == '\u{2019}');
            if w.is_empty() {
                continue;
            }
            if o.remove_numbers && numeric(w) {
                continue;
            }
            if o.min_length != 0.0 && !o.min_length.is_nan() && (w.chars().count() as f64) < o.min_length {
                continue;
            }
            let key = js::lower(w).replace('\u{2019}', "'");
            if self.stop.is_some_and(|s| s.contains(&key)) || self.extra.contains(&key) {
                continue;
            }
            out.push(if o.stem { porter::stem(w) } else { w.to_string() });
        }
        out
    }
}

/// `cleanTokens`.
pub fn clean_tokens(text: &str, options: &Clean) -> Vec<String> {
    Cleaner::new(options).tokens(text)
}

/// Runs of `n` consecutive tokens, joined by a space (`ngrams`).
pub fn ngrams(tokens: &[String], n: i64) -> Vec<String> {
    let mut out = Vec::new();
    let mut i: i64 = 0;
    while i + n <= tokens.len() as i64 {
        let from = i.max(0) as usize;
        let to = ((i + n).max(0) as usize).min(tokens.len());
        out.push(if from < to { tokens[from..to].join(" ") } else { String::new() });
        i += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_sentences_and_tokens() {
        assert_eq!(words("Don't stop: 3.5 km, e-mail me!", None), ["Don't", "stop", "3.5", "km", "e", "mail", "me"]);
        assert_eq!(sentences("Dr. Smith arrived at 5 p.m. today. It rained! Did it?", None), ["Dr. Smith arrived at 5 p.m. today.", "It rained!", "Did it?"]);
        let options = Clean { stopwords: Some("en".into()), stem: true, ..Clean::default() };
        assert_eq!(clean_tokens("The runners were running quickly", &options), ["runner", "run", "quickli"]);
        assert_eq!(ngrams(&["a".into(), "b".into(), "c".into()], 2), ["a b", "b c"]);
    }
}
