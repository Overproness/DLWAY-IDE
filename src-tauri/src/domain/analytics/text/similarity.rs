//! Port of the web's `lib/text/similarity.ts`: TF-IDF vectors compared by cosine similarity, the nearest other text
//! to each one, and groups of near-duplicates joined by a threshold.

use std::collections::HashMap;

use rayon::prelude::*;

use super::tokenize::{Clean, Cleaner};
use super::{js, tokens_of, PageWords};

/// `Vectors`: sparse rows of [term index, weight], sorted by term, each scaled to length 1.
#[derive(Debug, Clone, PartialEq)]
pub struct Vectors {
    pub vocabulary: Vec<String>,
    pub rows: Vec<Vec<(usize, f64)>>,
}

/// TF-IDF vectors (smooth idf, raw term counts, rows scaled to length 1) (`tfidfVectors`).
pub fn tfidf_vectors(texts: &[String], language: Option<&str>, page: &PageWords) -> Vectors {
    let options = Clean { stopwords: language.map(str::to_string), min_length: 1.0, ..Clean::default() };
    let cleaner = Cleaner::new(&options);
    let docs = tokens_of(&cleaner, texts, 0, page);
    let mut df: HashMap<&str, f64> = HashMap::new();
    for d in &docs {
        let mut seen = std::collections::HashSet::new();
        for w in d {
            if seen.insert(w.as_str()) {
                *df.entry(w).or_insert(0.0) += 1.0;
            }
        }
    }
    let mut vocabulary: Vec<String> = df.keys().map(|w| w.to_string()).collect();
    vocabulary.sort_by(|a, b| js::compare(a, b));
    let index: HashMap<&str, usize> = vocabulary.iter().enumerate().map(|(i, w)| (w.as_str(), i)).collect();
    let n = docs.len() as f64;
    let rows = docs
        .iter()
        .map(|d| {
            let mut tf: Vec<(usize, f64)> = Vec::new();
            let mut at: HashMap<usize, usize> = HashMap::new();
            for w in d {
                let i = index[w.as_str()];
                match at.get(&i) {
                    Some(&k) => tf[k].1 += 1.0,
                    None => {
                        at.insert(i, tf.len());
                        tf.push((i, 1.0));
                    }
                }
            }
            tf.sort_by_key(|e| e.0);
            let entries: Vec<(usize, f64)> = tf.into_iter().map(|(i, c)| (i, c * (((1.0 + n) / (1.0 + df[vocabulary[i].as_str()])).ln() + 1.0))).collect();
            let length = entries.iter().fold(0.0, |s, (_, v)| s + v * v).sqrt();
            if length > 0.0 {
                entries.into_iter().map(|(i, v)| (i, v / length)).collect()
            } else {
                entries
            }
        })
        .collect();
    Vectors { vocabulary, rows }
}

/// `cosine` of two rows scaled to length 1.
pub fn cosine(a: &[(usize, f64)], b: &[(usize, f64)]) -> f64 {
    let (mut i, mut j, mut dot) = (0, 0, 0.0);
    while i < a.len() && j < b.len() {
        if a[i].0 == b[j].0 {
            dot += a[i].1 * b[j].1;
            i += 1;
            j += 1;
        } else if a[i].0 < b[j].0 {
            i += 1;
        } else {
            j += 1;
        }
    }
    dot
}

/// `Similarity`.
#[derive(Debug, Clone, PartialEq)]
pub struct Similarity {
    /// The most similar other text, or −1 when there is none.
    pub nearest: Vec<i64>,
    pub similarity: Vec<f64>,
    /// A group number (from 1) for every text; texts in a chain of similarity above the threshold share one.
    pub group: Vec<usize>,
    pub group_size: Vec<usize>,
}

/// `similarity`.
pub fn similarity(texts: &[String], threshold: f64, language: Option<&str>, page: &PageWords) -> Similarity {
    let rows = tfidf_vectors(texts, language, page).rows;
    let n = rows.len();
    let mut nearest = vec![-1i64; n];
    let mut best = vec![0.0f64; n];
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut x: usize) -> usize {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    }
    for a in 0..n {
        for b in a + 1..n {
            let s = cosine(&rows[a], &rows[b]);
            if s > best[a] || (nearest[a] < 0 && s >= best[a]) {
                best[a] = s;
                nearest[a] = b as i64;
            }
            if s > best[b] || (nearest[b] < 0 && s >= best[b]) {
                best[b] = s;
                nearest[b] = a as i64;
            }
            if s >= threshold {
                let ra = find(&mut parent, a);
                let rb = find(&mut parent, b);
                parent[ra] = rb;
            }
        }
    }
    let mut ids: HashMap<usize, usize> = HashMap::new();
    let group: Vec<usize> = (0..n)
        .map(|i| {
            let root = find(&mut parent, i);
            let next = ids.len() + 1;
            *ids.entry(root).or_insert(next)
        })
        .collect();
    let mut sizes: HashMap<usize, usize> = HashMap::new();
    for g in &group {
        *sizes.entry(*g).or_insert(0) += 1;
    }
    let group_size = group.iter().map(|g| sizes[g]).collect();
    Similarity { nearest, similarity: best, group, group_size }
}

#[cfg(test)]
mod tests {
    #[test]
    fn near_duplicates_share_a_group() {
        let texts: Vec<String> = ["the cat sat", "the cat sat down", "stock prices fell"].iter().map(|s| s.to_string()).collect();
        let s = super::similarity(&texts, 0.5, None, &super::PageWords::new());
        assert_eq!(s.nearest[0], 1);
        assert_eq!(s.group, [1, 1, 2]);
        assert_eq!(s.group_size, [2, 2, 1]);
    }
}
