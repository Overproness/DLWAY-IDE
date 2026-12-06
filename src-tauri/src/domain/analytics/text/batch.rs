//! The text steps' work over a whole column at once (docs/mvs/decisions.md D-27). The page runs a text step row by
//! row (Text Tokens took 35 seconds over a million short reviews, 6 December 2026); here the rows run in parallel,
//! with the ported functions, so the step gets the very results the page's functions would give
//! (`src/studio/desktop/overrides/lib/desktop/textKernels.ts` hands them to the web's own step).
//!
//! The texts come as one UTF-8 body, separated by NUL; each result goes back the same way, its fields separated by
//! U+001F. A text the page must do itself is answered with U+0001: one sent as U+0001 (the page sends that for a text
//! holding one of these marks), and a text whose words the page's ICU splits by dictionary or model
//! (`tokenize::page_only`) where words are split. Score Sentiment and RAKE over rows are not here: over a million
//! reviews the page takes about as long as the texts take to cross to Rust and back (docs/mvs/spikes.md).

use rayon::prelude::*;
use serde_json::{Map, Value};

use super::tokenize::{self, Cleaner};
use super::{clean_options, language};

/// "The page does this one."
pub const SKIP: &str = "\u{1}";
const FIELD: &str = "\u{1F}";

/// A number as the page's `parseFloat` reads it back exactly.
fn num(x: f64) -> String {
    if x.is_nan() {
        "NaN".into()
    } else if x == f64::INFINITY {
        "Infinity".into()
    } else if x == f64::NEG_INFINITY {
        "-Infinity".into()
    } else {
        format!("{x}")
    }
}

/// One kernel over many texts: `kernel` is the web function (`cleanTokens`, `sentences`, `detectLanguage`), `options`
/// its options as the step passes them, `count` the number of texts in `body`.
pub fn rows(kernel: &str, options: &Map<String, Value>, count: usize, body: &[u8]) -> Result<Vec<u8>, String> {
    let text = std::str::from_utf8(body).map_err(|_| "The texts are not UTF-8.".to_string())?;
    let texts: Vec<&str> = if count == 0 { Vec::new() } else { text.split('\0').collect() };
    if texts.len() != count {
        return Err(format!("{count} texts were announced and {} came.", texts.len()));
    }
    let skip = |t: &str| t == SKIP;
    let out: Vec<String> = match kernel {
        "cleanTokens" => {
            let clean = clean_options(options);
            let cleaner = Cleaner::new(&clean);
            texts
                .par_iter()
                .map(|t| {
                    if skip(t) || tokenize::page_only(t) {
                        return SKIP.to_string();
                    }
                    let tokens = cleaner.tokens(t);
                    // An empty word would read back as no word: the page does that text.
                    if tokens.iter().any(String::is_empty) {
                        SKIP.to_string()
                    } else {
                        tokens.join(FIELD)
                    }
                })
                .collect()
        }
        "sentences" => texts.par_iter().map(|t| if skip(t) { SKIP.to_string() } else { tokenize::sentences(t, None).join(FIELD) }).collect(),
        "detectLanguage" => texts
            .par_iter()
            .map(|t| {
                if skip(t) {
                    return SKIP.to_string();
                }
                let g = language::detect(t);
                format!("{}{FIELD}{}", g.language, num(g.confidence))
            })
            .collect(),
        _ => return Err(format!("There is no text kernel \"{kernel}\".")),
    };
    Ok(out.join("\0").into_bytes())
}

/// Whether a call of a ported function would split words of a text the page must split itself
/// (`tokenize::page_only`): the call is then left to the page. Only the texts to split are looked at (the first argument:
/// not the labels of chi-squared, nor `pageWords`, the words the page split itself and sends with a call, so that a
/// column with a few such texts is not left to the page whole: the page sends those texts blank).
pub fn needs_page(module: &str, name: &str, args: &[Value]) -> bool {
    fn any_text(v: &Value) -> bool {
        match v {
            Value::String(s) => tokenize::page_only(s),
            Value::Array(items) => items.iter().any(any_text),
            Value::Object(o) => o.values().any(any_text),
            _ => false,
        }
    }
    let splits = matches!((module, name), ("text/tokenize", "words" | "cleanTokens") | ("text/keywords", "topNgrams" | "chiSquareTerms") | ("text/similarity", _));
    splits && args.first().is_some_and(any_text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_column_at_once() {
        let body = ["The runners were running", "", SKIP, "東京で", "Great!"].join("\0");
        let tokens = rows("cleanTokens", &serde_json::json!({ "stopwords": "en", "stem": true }).as_object().unwrap().clone(), 5, body.as_bytes()).unwrap();
        let tokens = String::from_utf8(tokens).unwrap();
        assert_eq!(tokens.split('\0').collect::<Vec<_>>(), ["runner\u{1F}run", "", SKIP, SKIP, "great"]);
        let language = String::from_utf8(rows("detectLanguage", &Map::new(), 1, b"The weather is nice and the people are very kind today").unwrap()).unwrap();
        assert!(language.starts_with("en\u{1F}"));
        assert!(rows("detectLanguage", &Map::new(), 2, b"one").is_err());
        assert_eq!(rows("sentences", &Map::new(), 0, b"").unwrap(), b"");
        assert_eq!(rows("sentences", &Map::new(), 1, b"").unwrap(), b"");
    }

    #[test]
    fn only_the_texts_decide_what_the_page_does() {
        use serde_json::json;
        // A page-only text in the texts: the page. In the labels, or in the words the page sends: not.
        assert!(needs_page("text/keywords", "chiSquareTerms", &[json!(["good", "東京の天気"]), json!(["a", "b"]), json!({})]));
        assert!(!needs_page("text/keywords", "chiSquareTerms", &[json!(["good", ""]), json!(["東京", "b"]), json!({ "pageWords": [[1, ["東京", "天気"]]] })]));
        assert!(!needs_page("text/keywords", "rake", &[json!("東京")]));
    }

    /// The time of Text Tokens over a million reviews: `cargo test --lib a_million_reviews -- --ignored --nocapture` (the dev profile against release, plan 18 X11).
    #[test]
    #[ignore]
    fn a_million_reviews() {
        let words = ["the", "quick", "brown", "fox", "great", "product", "terrible", "service", "would", "buy", "again", "not", "happy", "delivery", "was", "late", "love", "it"];
        let mut state = 7u64;
        let mut next = move || {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (state >> 33) as usize
        };
        let texts: Vec<String> = (0..1_000_000).map(|_| (0..4 + next() % 10).map(|_| words[next() % words.len()]).collect::<Vec<_>>().join(" ") + ".").collect();
        let body = texts.join("\0");
        let started = std::time::Instant::now();
        let out = rows("cleanTokens", &serde_json::json!({ "stopwords": "en" }).as_object().unwrap().clone(), texts.len(), body.as_bytes()).unwrap();
        println!("text tokens over {} reviews: {} ms ({} bytes back)", texts.len(), started.elapsed().as_millis(), out.len());
    }
}
