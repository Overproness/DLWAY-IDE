//! Port of the web's `lib/text/keywords.ts`: RAKE key phrases, the most frequent n-grams, and the chi-squared score
//! of how much a term goes with one class of document.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use rayon::prelude::*;

use super::tokenize::{ngrams, Clean, Cleaner};
use super::{js, stopwords, tokens_of, PageWords};
use crate::domain::analytics::stats::tests::chi_square_independence;

/// `RakePhrase`.
#[derive(Debug, Clone, PartialEq)]
pub struct RakePhrase {
    pub phrase: String,
    pub score: f64,
    /// How many times the phrase occurs in the text.
    pub count: usize,
}

const BREAKS: [char; 13] = ['.', '!', '?', ',', ';', ':', '\n', '\r', '(', ')', '"', '\u{201C}', '\u{201D}'];

/// `text.split(/[.!?,;:\n\r()"“”]+|\s[-–—]\s/)`.
fn clauses(text: &str) -> Vec<&str> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut out = Vec::new();
    let (mut start, mut i) = (0usize, 0usize);
    while i < chars.len() {
        let (at, c) = chars[i];
        if BREAKS.contains(&c) {
            out.push(&text[start..at]);
            while i < chars.len() && BREAKS.contains(&chars[i].1) {
                i += 1;
            }
            start = chars.get(i).map_or(text.len(), |(p, _)| *p);
            continue;
        }
        if js::is_space(c) && i + 2 < chars.len() && matches!(chars[i + 1].1, '-' | '\u{2013}' | '\u{2014}') && js::is_space(chars[i + 2].1) {
            out.push(&text[start..at]);
            i += 3;
            start = chars.get(i).map_or(text.len(), |(p, _)| *p);
            continue;
        }
        i += 1;
    }
    out.push(&text[start..]);
    out
}

/// `/^\p{N}+([.,]\p{N}+)?$/u`.
fn is_number_word(w: &str) -> bool {
    let chars: Vec<char> = w.chars().collect();
    let digits = chars.iter().take_while(|c| js::is_number(**c)).count();
    if digits == 0 {
        return false;
    }
    if digits == chars.len() {
        return true;
    }
    matches!(chars[digits], '.' | ',') && chars.len() > digits + 1 && chars[digits + 1..].iter().all(|c| js::is_number(*c))
}

/// RAKE phrases of one text or a whole corpus (join the texts), best score first (`rake`).
pub fn rake(text: &str, language: &str, min_length: f64, max_words: usize) -> Vec<RakePhrase> {
    let empty = HashSet::new();
    let stop = stopwords::set(language).unwrap_or(&empty);
    let mut phrases: Vec<Vec<String>> = Vec::new();
    // Sentence and clause breaks split a phrase, as do stop words.
    let lowered = js::lower(text);
    for part in clauses(&lowered) {
        let mut current: Vec<String> = Vec::new();
        for raw in js::split_space(part) {
            let w = raw.trim_matches(|c: char| !js::is_letter_or_number(c));
            if w.is_empty() || stop.contains(w) || is_number_word(w) || (js::length(w) as f64) < min_length {
                if !current.is_empty() {
                    phrases.push(std::mem::take(&mut current));
                }
            } else {
                current.push(w.to_string());
            }
        }
        if !current.is_empty() {
            phrases.push(current);
        }
    }
    let mut frequency: HashMap<&str, f64> = HashMap::new();
    let mut degree: HashMap<&str, f64> = HashMap::new();
    for phrase in &phrases {
        for w in phrase {
            *frequency.entry(w).or_insert(0.0) += 1.0;
            *degree.entry(w).or_insert(0.0) += phrase.len() as f64 - 1.0;
        }
    }
    // The degree of a word counts itself too: deg(w) = (the words it sits with) + freq(w).
    let word_score = |w: &str| (degree.get(w).copied().unwrap_or(0.0) + frequency.get(w).copied().unwrap_or(0.0)) / frequency.get(w).copied().unwrap_or(1.0);
    let mut scored: Vec<RakePhrase> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for phrase in &phrases {
        if phrase.len() > max_words {
            continue;
        }
        let key = phrase.join(" ");
        if let Some(&i) = at.get(&key) {
            scored[i].count += 1;
        } else {
            let score = phrase.iter().fold(0.0, |s, w| s + word_score(w));
            at.insert(key.clone(), scored.len());
            scored.push(RakePhrase { phrase: key, score, count: 1 });
        }
    }
    // Best score first, then the most frequent, then by the phrase (`b.score - a.score || b.count - a.count || …`).
    scored.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(Ordering::Equal).then_with(|| b.count.cmp(&a.count)).then_with(|| js::compare(&a.phrase, &b.phrase)));
    scored
}

/// `NgramCount`.
#[derive(Debug, Clone, PartialEq)]
pub struct NgramCount {
    pub ngram: String,
    pub count: usize,
    /// Documents it occurs in.
    pub documents: usize,
}

/// The most frequent n-grams of a set of texts (`topNgrams`).
pub fn top_ngrams(texts: &[String], n: i64, language: Option<&str>, limit: usize, min_count: f64, page: &PageWords) -> Vec<NgramCount> {
    let options = Clean { stopwords: if n == 1 { language.map(str::to_string) } else { None }, remove_numbers: true, min_length: 2.0, ..Clean::default() };
    let cleaner = Cleaner::new(&options);
    let mut order: Vec<String> = Vec::new();
    let mut counts: HashMap<String, (usize, usize, usize)> = HashMap::new(); // count, documents, last document
    let tokens = tokens_of(&cleaner, texts, 0, page);
    for (d, words) in tokens.iter().enumerate() {
        for g in ngrams(words, n) {
            match counts.get_mut(&g) {
                Some(c) => {
                    c.0 += 1;
                    if c.2 != d {
                        c.1 += 1;
                        c.2 = d;
                    }
                }
                None => {
                    counts.insert(g.clone(), (1, 1, d));
                    order.push(g);
                }
            }
        }
    }
    let mut list: Vec<NgramCount> = order
        .into_iter()
        .map(|g| {
            let c = counts[&g];
            NgramCount { ngram: g, count: c.0, documents: c.1 }
        })
        .filter(|c| c.count as f64 >= min_count)
        .collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| js::compare(&a.ngram, &b.ngram)));
    list.truncate(limit);
    list
}

/// `TermAssociation`.
#[derive(Debug, Clone, PartialEq)]
pub struct TermAssociation {
    pub term: String,
    pub class: String,
    pub chi_square: f64,
    pub p: f64,
    /// Documents of that class with the term / documents with the term.
    pub precision: f64,
}

/// Up to this many classes `chi_square_terms` counts a term's documents in a table of counts; with more it keeps each term's list of documents.
const DENSE_CLASSES: usize = 64;
/// Texts cleaned at a time: the words of a million texts are not all held at once.
const CHI_CHUNK: usize = 50_000;

/// Terms ranked by the chi-squared statistic of "the document has the term" against "the document is in this class"
/// (`chiSquareTerms`).
pub fn chi_square_terms(texts: &[String], labels: &[String], language: Option<&str>, min_documents: f64, limit: usize, page: &PageWords) -> Vec<TermAssociation> {
    chi_square_terms_with(texts, labels, language, min_documents, limit, page, DENSE_CLASSES)
}

/// `chi_square_terms` with the number of classes up to which it keeps a table of counts (a test sets it to compare the two ways).
fn chi_square_terms_with(texts: &[String], labels: &[String], language: Option<&str>, min_documents: f64, limit: usize, page: &PageWords, dense_classes: usize) -> Vec<TermAssociation> {
    let mut classes: Vec<&str> = Vec::new();
    let mut class_index: HashMap<&str, usize> = HashMap::new();
    for l in labels {
        if !class_index.contains_key(l.as_str()) {
            class_index.insert(l.as_str(), classes.len());
            classes.push(l);
        }
    }
    let k = classes.len();
    let dense = k <= dense_classes;
    let options = Clean { stopwords: language.map(str::to_string), remove_numbers: true, min_length: 2.0, ..Clean::default() };
    let cleaner = Cleaner::new(&options);
    // Per term (numbered in the order each is first met): its number of documents and its documents in each class (a table of `k` counts a term), or, with
    // many classes, the list of its documents.
    let mut ids: HashMap<String, usize> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut documents: Vec<u32> = Vec::new();
    let mut by_class: Vec<u32> = Vec::new();
    let mut lists: Vec<Vec<u32>> = Vec::new();
    for (chunk_number, chunk) in texts.chunks(CHI_CHUNK).enumerate() {
        let tokens = tokens_of(&cleaner, chunk, chunk_number * CHI_CHUNK, page);
        for (i, words) in tokens.iter().enumerate() {
            let d = chunk_number * CHI_CHUNK + i;
            let class = labels.get(d).map(|l| class_index[l.as_str()]);
            let mut seen: HashSet<&str> = HashSet::new();
            for t in words {
                if !seen.insert(t.as_str()) {
                    continue;
                }
                let id = match ids.get(t.as_str()) {
                    Some(id) => *id,
                    None => {
                        let id = order.len();
                        ids.insert(t.clone(), id);
                        order.push(t.clone());
                        if dense {
                            documents.push(0);
                            by_class.resize(by_class.len() + k, 0);
                        } else {
                            lists.push(Vec::new());
                        }
                        id
                    }
                };
                if dense {
                    documents[id] += 1;
                    if let Some(c) = class {
                        by_class[id * k + c] += 1;
                    }
                } else {
                    lists[id].push(d as u32);
                }
            }
        }
    }
    let n = texts.len() as f64;
    let mut class_size = vec![0f64; k];
    let mut class_of: Vec<i32> = if dense { Vec::new() } else { vec![-1; texts.len()] };
    for (d, l) in labels.iter().enumerate() {
        let c = class_index[l.as_str()];
        class_size[c] += 1.0;
        if !dense && d < class_of.len() {
            class_of[d] = c as i32;
        }
    }
    let mut counts: Vec<u32> = if dense { Vec::new() } else { vec![0; k] };
    let mut out: Vec<TermAssociation> = Vec::new();
    for (id, term) in order.iter().enumerate() {
        let size = if dense { documents[id] as f64 } else { lists[id].len() as f64 };
        if size < min_documents {
            continue;
        }
        if !dense {
            for d in &lists[id] {
                let c = class_of[*d as usize];
                if c >= 0 {
                    counts[c as usize] += 1;
                }
            }
        }
        let mut best: Option<TermAssociation> = None;
        for (c, class) in classes.iter().enumerate() {
            let a = if dense { by_class[id * k + c] } else { counts[c] } as f64;
            let b = size - a;
            let cc = class_size[c] - a;
            let dd = n - size - cc;
            if a + b == 0.0 || cc + dd == 0.0 || a + cc == 0.0 || b + dd == 0.0 {
                continue;
            }
            let r = chi_square_independence(&[vec![a, b], vec![cc, dd]], false);
            // Only a term that goes with the class more than chance (not one that avoids it).
            if a / (a + b) <= class_size[c] / n {
                continue;
            }
            if best.as_ref().map_or(true, |x| r.chi_square > x.chi_square) {
                best = Some(TermAssociation { term: term.clone(), class: class.to_string(), chi_square: r.chi_square, p: r.p, precision: a / size });
            }
        }
        if !dense {
            for d in &lists[id] {
                let c = class_of[*d as usize];
                if c >= 0 {
                    counts[c as usize] = 0;
                }
            }
        }
        if let Some(best) = best {
            out.push(best);
        }
    }
    out.sort_by(|x, y| y.chi_square.partial_cmp(&x.chi_square).unwrap_or(Ordering::Equal).then_with(|| js::compare(&x.term, &y.term)));
    out.truncate(limit);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rake_and_ngrams() {
        let phrases = rake("Compatibility of systems of linear constraints over the set of natural numbers.", "en", 1.0, 4);
        assert_eq!(phrases[0].phrase, "linear constraints");
        assert_eq!(clauses("a, b - c"), ["a", " b", "c"]);
        let texts: Vec<String> = ["good product fast delivery", "fast delivery again", "slow delivery"].iter().map(|s| s.to_string()).collect();
        assert_eq!(top_ngrams(&texts, 2, None, 50, 1.0, &PageWords::new())[0], NgramCount { ngram: "fast delivery".into(), count: 2, documents: 2 });
    }

    #[test]
    fn chi_square_terms_the_same_with_a_table_or_lists() {
        let vocabulary = ["great", "poor", "delivery", "late", "quick", "refund", "price", "quality", "support", "service", "never", "bad", "good"];
        let texts: Vec<String> = (0..400usize).map(|i| (0..6).map(|j| vocabulary[(i * 7 + j * (i % 5 + 1)) % vocabulary.len()]).collect::<Vec<_>>().join(" ")).collect();
        for classes in [2usize, 5, 70] {
            let labels: Vec<String> = (0..400usize).map(|i| format!("c{}", (i * 3) % classes)).collect();
            for fewer in [400usize, 300] {
                let a = chi_square_terms_with(&texts, &labels[..fewer], None, 1.0, 1000, &PageWords::new(), 1000);
                let b = chi_square_terms_with(&texts, &labels[..fewer], None, 1.0, 1000, &PageWords::new(), 0);
                assert!(!a.is_empty());
                assert_eq!(a.len(), b.len());
                for (x, y) in a.iter().zip(&b) {
                    assert_eq!((&x.term, &x.class, x.chi_square, x.precision), (&y.term, &y.class, y.chi_square, y.precision));
                }
            }
        }
    }

    #[test]
    fn words_the_page_split_stand_in_for_their_texts() {
        let texts: Vec<String> = vec!["good product".into(), String::new(), "good alpha".into(), "bad alpha".into()];
        let mut page = PageWords::new();
        page.insert(1, vec!["alpha".into(), "good".into()]);
        let grams = top_ngrams(&texts, 1, None, 50, 1.0, &page);
        assert_eq!(grams[0], NgramCount { ngram: "alpha".into(), count: 3, documents: 3 });
        assert_eq!(grams[1], NgramCount { ngram: "good".into(), count: 3, documents: 3 });
        let labels: Vec<String> = ["a", "b", "a", "b"].iter().map(|s| s.to_string()).collect();
        let terms = chi_square_terms(&texts, &labels, None, 1.0, 50, &page);
        let same: Vec<String> = vec!["good product".into(), "alpha good".into(), "good alpha".into(), "bad alpha".into()];
        let direct = chi_square_terms(&same, &labels, None, 1.0, 50, &PageWords::new());
        assert_eq!(terms.len(), direct.len());
        assert!(terms.iter().zip(&direct).all(|(x, y)| x == y));
    }
}
