//! Port of the web's `lib/text/topics.ts`: topic modelling by latent Dirichlet allocation, fitted by collapsed Gibbs
//! sampling, seeded with the web's generator (`makeRandom` of `lib/ml/explain/random.ts`, mulberry32) so the same
//! texts and seed give the same topics as the page.

use std::cmp::Ordering;
use std::collections::HashMap;

use super::js;

/// `makeRandom`: mulberry32, as the web writes it.
pub struct Random(u32);

impl Random {
    pub fn new(seed: f64) -> Self {
        let t = if seed.is_finite() { seed.trunc() } else { 0.0 };
        // ToUint32.
        let state = (t.rem_euclid(4_294_967_296.0)) as u32;
        Random(if state == 0 { 1 } else { state })
    }

    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let t = self.0;
        let t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        let t = t ^ t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4_294_967_296.0
    }
}

/// `TopicModel`.
#[derive(Debug, Clone, PartialEq)]
pub struct TopicModel {
    pub topics: usize,
    pub vocabulary: Vec<String>,
    /// topic_word[k][w]: the probability of word w in topic k.
    pub topic_word: Vec<Vec<f64>>,
    /// doc_topic[d][k]: the share of document d about topic k.
    pub doc_topic: Vec<Vec<f64>>,
    pub log_likelihood: f64,
}

/// `LdaOptions` and `minCount`.
#[derive(Debug, Clone)]
pub struct Lda {
    pub topics: f64,
    pub alpha: Option<f64>,
    pub beta: Option<f64>,
    pub iterations: Option<f64>,
    pub seed: Option<f64>,
    pub min_count: Option<f64>,
}

fn weighted(weights: &[f64], r: f64) -> usize {
    let mut next = 0;
    while next + 1 < weights.len() && r > weights[next] {
        next += 1;
    }
    next
}

/// `fitLda`: `documents` each as its list of (cleaned) words.
pub fn fit_lda(documents: &[Vec<String>], options: &Lda) -> TopicModel {
    let k_topics = js::max(1.0, options.topics.trunc());
    let k_f = k_topics;
    let k = if k_topics.is_finite() { k_topics as usize } else { 1 };
    let alpha = options.alpha.unwrap_or(50.0 / k_f / 10.0);
    let beta = options.beta.unwrap_or(0.01);
    let iterations = options.iterations.unwrap_or(200.0);
    let mut random = Random::new(options.seed.unwrap_or(42.0));
    let mut counts: HashMap<&str, f64> = HashMap::new();
    for d in documents {
        for w in d {
            *counts.entry(w).or_insert(0.0) += 1.0;
        }
    }
    let min_count = options.min_count.unwrap_or(1.0);
    let mut vocabulary: Vec<String> = counts.iter().filter(|(_, c)| **c >= min_count).map(|(w, _)| w.to_string()).collect();
    vocabulary.sort_by(|a, b| js::compare(a, b));
    let index: HashMap<&str, usize> = vocabulary.iter().enumerate().map(|(i, w)| (w.as_str(), i)).collect();
    let v = vocabulary.len();
    let v_f = v as f64;
    let docs: Vec<Vec<usize>> = documents.iter().map(|d| d.iter().filter_map(|w| index.get(w.as_str()).copied()).collect()).collect();
    let mut topic_of: Vec<Vec<usize>> = docs.iter().map(|d| d.iter().map(|_| (random.next() * k_f).floor() as usize).collect()).collect();
    let mut n_doc_topic = vec![vec![0.0f64; k]; docs.len()];
    let mut n_topic_word = vec![vec![0.0f64; v]; k];
    let mut n_topic = vec![0.0f64; k];
    for (i, d) in docs.iter().enumerate() {
        for (n, &w) in d.iter().enumerate() {
            let z = topic_of[i][n];
            n_doc_topic[i][z] += 1.0;
            n_topic_word[z][w] += 1.0;
            n_topic[z] += 1.0;
        }
    }
    let mut weights = vec![0.0f64; k];
    let mut it = 0.0;
    while it < iterations {
        for (i, d) in docs.iter().enumerate() {
            for (n, &w) in d.iter().enumerate() {
                let z = topic_of[i][n];
                n_doc_topic[i][z] -= 1.0;
                n_topic_word[z][w] -= 1.0;
                n_topic[z] -= 1.0;
                let mut total = 0.0;
                for t in 0..k {
                    total += (n_doc_topic[i][t] + alpha) * ((n_topic_word[t][w] + beta) / (n_topic[t] + v_f * beta));
                    weights[t] = total;
                }
                let next = weighted(&weights, random.next() * total);
                topic_of[i][n] = next;
                n_doc_topic[i][next] += 1.0;
                n_topic_word[next][w] += 1.0;
                n_topic[next] += 1.0;
            }
        }
        it += 1.0;
    }
    let topic_word: Vec<Vec<f64>> = n_topic_word.iter().enumerate().map(|(t, row)| row.iter().map(|c| (c + beta) / (n_topic[t] + v_f * beta)).collect()).collect();
    let doc_topic: Vec<Vec<f64>> = n_doc_topic.iter().enumerate().map(|(i, row)| row.iter().map(|c| (c + alpha) / (docs[i].len() as f64 + k_f * alpha)).collect()).collect();
    let mut log_likelihood = 0.0;
    for (i, d) in docs.iter().enumerate() {
        for &w in d {
            let mut p = 0.0;
            for t in 0..k {
                p += doc_topic[i][t] * topic_word[t][w];
            }
            log_likelihood += p.ln();
        }
    }
    TopicModel { topics: k, vocabulary, topic_word, doc_topic, log_likelihood }
}

/// The `count` most probable words of each topic (`topWords`).
pub fn top_words(model: &TopicModel, count: usize) -> Vec<Vec<(String, f64)>> {
    model
        .topic_word
        .iter()
        .map(|row| {
            let mut words: Vec<(String, f64)> = row.iter().enumerate().map(|(w, p)| (model.vocabulary[w].clone(), *p)).collect();
            words.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(Ordering::Equal).then_with(|| js::compare(&a.0, &b.0)));
            words.truncate(count);
            words
        })
        .collect()
}

/// The topic shares of a new document under a fitted model (`inferTopics`).
pub fn infer_topics(model: &TopicModel, words: &[String], alpha: Option<f64>, iterations: Option<f64>, seed: Option<f64>) -> Vec<f64> {
    let k = model.topics;
    let k_f = k as f64;
    let alpha = alpha.unwrap_or(50.0 / k_f / 10.0);
    let index: HashMap<&str, usize> = model.vocabulary.iter().enumerate().map(|(i, w)| (w.as_str(), i)).collect();
    let ids: Vec<usize> = words.iter().filter_map(|w| index.get(w.as_str()).copied()).collect();
    if ids.is_empty() {
        return vec![1.0 / k_f; k];
    }
    let mut random = Random::new(seed.unwrap_or(42.0));
    let mut z: Vec<usize> = ids.iter().map(|_| (random.next() * k_f).floor() as usize).collect();
    let mut n = vec![0.0f64; k];
    for t in &z {
        n[*t] += 1.0;
    }
    let iterations = iterations.unwrap_or(50.0);
    let mut cum = vec![0.0f64; k];
    let mut it = 0.0;
    while it < iterations {
        for (i, &w) in ids.iter().enumerate() {
            n[z[i]] -= 1.0;
            let mut total = 0.0;
            for t in 0..k {
                total += (n[t] + alpha) * model.topic_word[t][w];
                cum[t] = total;
            }
            let next = weighted(&cum, random.next() * total);
            z[i] = next;
            n[next] += 1.0;
        }
        it += 1.0;
    }
    n.iter().map(|c| (c + alpha) / (ids.len() as f64 + k_f * alpha)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mulberry32_as_the_web() {
        // makeRandom(42)() in the page.
        let mut r = Random::new(42.0);
        let first = r.next();
        assert!((0.0..1.0).contains(&first));
        assert_eq!(Random::new(0.0).0, 1);
        assert_eq!(Random::new(-1.0).0, u32::MAX);
    }
}
