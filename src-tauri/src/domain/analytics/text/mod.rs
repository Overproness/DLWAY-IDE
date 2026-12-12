//! Port of the web's `lib/text` (docs/mvs/decisions.md D-27): tokenising (ICU's word and sentence rules, as the page's
//! `Intl.Segmenter`), stop words, the Porter stemmer, language detection, sentiment, keywords (RAKE, n-grams,
//! chi-squared), TF-IDF similarity and LDA topics. Held to the web's outputs by the golden test (`super::golden`);
//! `call` runs one by the web's module and function name on the web's JSON arguments.
//!
//! Not ported: `tagging.ts` (named entities, parts of speech, a dictionary tagger), whose rules lean on regular
//! expressions with look-behind and the gazetteer of `lib/geo`; the Tag Text step stays in the page.

pub mod batch;
pub mod js;
pub mod keywords;
pub mod language;
pub mod porter;
pub mod sentiment;
pub mod similarity;
pub mod stopwords;
pub mod tokenize;
pub mod topics;

use std::collections::HashMap;

use rayon::prelude::*;
use serde_json::{json, Map, Value};

use super::json::{n, nm, nv, Args};
use tokenize::Clean;

fn text(a: Args<'_>, i: usize) -> Result<&str, String> {
    a.get(i).and_then(Value::as_str).ok_or_else(|| format!("argument {} should be a text", i + 1))
}

fn texts_of(value: Option<&Value>, i: usize) -> Result<Vec<String>, String> {
    value.and_then(Value::as_array).ok_or_else(|| format!("argument {} should be a list of texts", i + 1))?.iter().map(|v| v.as_str().map(str::to_string).ok_or_else(|| format!("argument {} should be a list of texts", i + 1))).collect()
}

/// The words the page split itself, by the number of the text: a script whose words ICU's dictionaries and models split (`tokenize::page_only`), or a text
/// with a lone surrogate, which cannot cross as UTF-8. The page sends such a text blank and its words beside, as `pageWords: [[number, [word, …]], …]`.
pub type PageWords = HashMap<usize, Vec<String>>;

/// `pageWords` of a call's options.
fn page_words(o: &Map<String, Value>) -> PageWords {
    let mut out = PageWords::new();
    for entry in o.get("pageWords").and_then(Value::as_array).into_iter().flatten() {
        let Some(pair) = entry.as_array() else { continue };
        let (Some(at), Some(words)) = (pair.first().and_then(Value::as_u64), pair.get(1).and_then(Value::as_array)) else { continue };
        out.insert(at as usize, words.iter().filter_map(|w| w.as_str().map(str::to_string)).collect());
    }
    out
}

/// The cleaned words of each text (`first` is the number of the first), the page's where it split them.
pub fn tokens_of(cleaner: &tokenize::Cleaner, texts: &[String], first: usize, page: &PageWords) -> Vec<Vec<String>> {
    texts
        .par_iter()
        .enumerate()
        .map(|(i, t)| match page.get(&(first + i)) {
            Some(words) => words.clone(),
            None => cleaner.tokens(t),
        })
        .collect()
}

fn options(a: Args, i: usize) -> Map<String, Value> {
    a.get(i).and_then(Value::as_object).cloned().unwrap_or_default()
}

/// A field as JavaScript reads it: a number, or none when missing or null.
fn number(o: &Map<String, Value>, key: &str) -> Option<f64> {
    o.get(key).and_then(super::json::number_of)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(x)) => x.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// A language option: a language name, or none (`null`, missing, or no such language).
fn language(o: &Map<String, Value>, key: &str) -> Option<String> {
    o.get(key).and_then(Value::as_str).map(str::to_string)
}

/// `CleanOptions`.
pub fn clean_options(o: &Map<String, Value>) -> Clean {
    Clean {
        lowercase: o.get("lowercase") != Some(&Value::Bool(false)),
        remove_numbers: truthy(o.get("removeNumbers")),
        min_length: number(o, "minLength").unwrap_or(0.0),
        stopwords: o.get("stopwords").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string),
        extra_stopwords: o.get("extraStopwords").and_then(Value::as_array).map(|l| l.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default(),
        stem: truthy(o.get("stem")),
        locale: o.get("locale").and_then(Value::as_str).map(str::to_string),
    }
}

fn model_of(value: &Value) -> Result<topics::TopicModel, String> {
    let bad = || "the model should be a fitted topic model".to_string();
    let rows = |key: &str| -> Result<Vec<Vec<f64>>, String> { value.get(key).and_then(super::json::matrix_of).ok_or_else(bad) };
    Ok(topics::TopicModel {
        topics: value.get("topics").and_then(Value::as_f64).ok_or_else(bad)? as usize,
        vocabulary: texts_of(value.get("vocabulary"), 0)?,
        topic_word: rows("topicWord")?,
        doc_topic: rows("docTopic")?,
        log_likelihood: value.get("logLikelihood").and_then(super::json::number_of).unwrap_or(f64::NAN),
    })
}

fn model_json(m: &topics::TopicModel) -> Value {
    json!({ "topics": m.topics, "vocabulary": m.vocabulary, "topicWord": nm(&m.topic_word), "docTopic": nm(&m.doc_topic), "logLikelihood": n(m.log_likelihood) })
}

/// Runs a ported function by the web's file under `lib/text/` and its name.
pub fn call(file: &str, name: &str, a: Args) -> Result<Value, String> {
    let locale = |i: usize| a.get(i).and_then(Value::as_str).map(str::to_string);
    match (file, name) {
        ("tokenize", "words") => Ok(json!(tokenize::words(text(a, 0)?, locale(1).as_deref()))),
        ("tokenize", "sentences") => Ok(json!(tokenize::sentences(text(a, 0)?, locale(1).as_deref()))),
        ("tokenize", "cleanTokens") => Ok(json!(tokenize::clean_tokens(text(a, 0)?, &clean_options(&options(a, 1))))),
        ("tokenize", "ngrams") => Ok(json!(tokenize::ngrams(&texts_of(a.first(), 0)?, a.get(1).and_then(Value::as_f64).unwrap_or(0.0) as i64))),
        ("porter", "porterStem") => Ok(json!(porter::stem(text(a, 0)?))),
        ("language", "detectLanguage") => {
            let g = language::detect(text(a, 0)?);
            Ok(json!({ "language": g.language, "confidence": n(g.confidence) }))
        }
        ("sentiment", "scoreSentiment") => {
            let t = options(a, 1);
            let s = sentiment::score(text(a, 0)?, number(&t, "positive").unwrap_or(0.05), number(&t, "negative").unwrap_or(-0.05));
            Ok(json!({ "compound": n(s.compound), "positive": n(s.positive), "negative": n(s.negative), "neutral": n(s.neutral), "label": s.label }))
        }
        ("keywords", "rake") => {
            let o = options(a, 1);
            let list = keywords::rake(text(a, 0)?, &language(&o, "language").unwrap_or_else(|| "en".into()), number(&o, "minLength").unwrap_or(1.0), number(&o, "maxWords").unwrap_or(4.0) as usize);
            Ok(Value::Array(list.iter().map(|r| json!({ "phrase": r.phrase, "score": n(r.score), "count": r.count })).collect()))
        }
        ("keywords", "topNgrams") => {
            let o = options(a, 2);
            let list = keywords::top_ngrams(&texts_of(a.first(), 0)?, a.get(1).and_then(Value::as_f64).unwrap_or(0.0) as i64, language(&o, "language").as_deref(), number(&o, "limit").unwrap_or(50.0) as usize, number(&o, "minCount").unwrap_or(1.0), &page_words(&o));
            Ok(Value::Array(list.iter().map(|g| json!({ "ngram": g.ngram, "count": g.count, "documents": g.documents })).collect()))
        }
        ("keywords", "chiSquareTerms") => {
            let o = options(a, 2);
            let list = keywords::chi_square_terms(&texts_of(a.first(), 0)?, &texts_of(a.get(1), 1)?, language(&o, "language").as_deref(), number(&o, "minDocuments").unwrap_or(2.0), number(&o, "limit").unwrap_or(50.0) as usize, &page_words(&o));
            Ok(Value::Array(list.iter().map(|t| json!({ "term": t.term, "class": t.class, "chiSquare": n(t.chi_square), "p": n(t.p), "precision": n(t.precision) })).collect()))
        }
        ("similarity", "tfidfVectors") => {
            let o = options(a, 1);
            let v = similarity::tfidf_vectors(&texts_of(a.first(), 0)?, language(&o, "language").as_deref(), &page_words(&o));
            Ok(json!({ "vocabulary": v.vocabulary, "rows": v.rows.iter().map(|r| r.iter().map(|(i, w)| json!([i, n(*w)])).collect::<Vec<_>>()).collect::<Vec<_>>() }))
        }
        ("similarity", "similarity") => {
            let o = options(a, 2);
            let s = similarity::similarity(&texts_of(a.first(), 0)?, a.get(1).and_then(super::json::number_of).unwrap_or(f64::NAN), language(&o, "language").as_deref(), &page_words(&o));
            Ok(json!({ "nearest": s.nearest, "similarity": nv(&s.similarity), "group": s.group, "groupSize": s.group_size }))
        }
        ("topics", "fitLda") => {
            let docs: Vec<Vec<String>> = a.first().and_then(Value::as_array).ok_or("argument 1 should be the documents' words")?.iter().enumerate().map(|(i, d)| texts_of(Some(d), i)).collect::<Result<_, _>>()?;
            let o = options(a, 1);
            let lda = topics::Lda { topics: number(&o, "topics").unwrap_or(5.0), alpha: number(&o, "alpha"), beta: number(&o, "beta"), iterations: number(&o, "iterations"), seed: number(&o, "seed"), min_count: number(&o, "minCount") };
            Ok(model_json(&topics::fit_lda(&docs, &lda)))
        }
        // The web's golden cases of a fitted model (scripts/parity/analytics-golden.mjs, `DERIVED`).
        ("topics", "$ldaTopWords") => {
            let model = model_of(&call("topics", "fitLda", &a[..a.len().min(2)])?)?;
            let count = a.get(2).and_then(Value::as_f64).unwrap_or(10.0) as usize;
            Ok(Value::Array(topics::top_words(&model, count).iter().map(|l| Value::Array(l.iter().map(|(w, p)| json!({ "word": w, "probability": n(*p) })).collect())).collect()))
        }
        ("topics", "$ldaInfer") => {
            let model = model_of(&call("topics", "fitLda", &a[..a.len().min(2)])?)?;
            let o = options(a, 3);
            Ok(nv(&topics::infer_topics(&model, &texts_of(a.get(2), 2)?, number(&o, "alpha"), number(&o, "iterations"), number(&o, "seed"))))
        }
        ("topics", "topWords") => {
            let model = model_of(a.first().ok_or("argument 1 should be a topic model")?)?;
            let count = a.get(1).and_then(Value::as_f64).unwrap_or(10.0) as usize;
            Ok(Value::Array(topics::top_words(&model, count).iter().map(|l| Value::Array(l.iter().map(|(w, p)| json!({ "word": w, "probability": n(*p) })).collect())).collect()))
        }
        ("topics", "inferTopics") => {
            let model = model_of(a.first().ok_or("argument 1 should be a topic model")?)?;
            let o = options(a, 2);
            Ok(nv(&topics::infer_topics(&model, &texts_of(a.get(1), 1)?, number(&o, "alpha"), number(&o, "iterations"), number(&o, "seed"))))
        }
        _ => Err(format!("lib/text/{file}.{name} is not ported")),
    }
}
