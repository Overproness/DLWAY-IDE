//! k-nearest neighbours, k-means and naive Bayes, as classicalCodeGenerator.ts writes them (`KNN_HELPERS`,
//! `KMEANS_HELPERS`, `NAIVE_BAYES_HELPERS`).

use serde_json::{json, Value};

use super::data::{classes_of, Feature, Label, MixedData, UnsupervisedData};
use super::js::{js_pow, JsMap, Rng};
use super::{metrics, nums, num, Params};

// ── k-nearest neighbours ─────────────────────────────────────────────────────────────────────

fn knn_distance(a: &[Feature], b: &[Feature], is_numeric: &[bool], metric: &str, p: f64) -> f64 {
    if metric == "cosine" {
        let (mut dot, mut na, mut nb) = (0.0, 0.0, 0.0);
        for j in 0..a.len() {
            if a[j].is_missing() || b[j].is_missing() {
                continue;
            }
            if is_numeric[j] {
                let (av, bv) = (a[j].num().unwrap_or(0.0), b[j].num().unwrap_or(0.0));
                dot += av * bv;
                na += av * av;
                nb += bv * bv;
            } else {
                na += 1.0;
                nb += 1.0;
                if a[j] == b[j] {
                    dot += 1.0;
                }
            }
        }
        if na == 0.0 || nb == 0.0 {
            return 1.0;
        }
        return 1.0 - dot / (na.sqrt() * nb.sqrt());
    }
    let power = match metric {
        "manhattan" => 1.0,
        "minkowski" => if p == 0.0 || p.is_nan() { 2.0f64 } else { p }.max(1.0),
        _ => 2.0,
    };
    let mut sum = 0.0;
    for j in 0..a.len() {
        if a[j].is_missing() || b[j].is_missing() {
            sum += 1.0;
            continue;
        }
        if is_numeric[j] {
            sum += js_pow((a[j].num().unwrap_or(0.0) - b[j].num().unwrap_or(0.0)).abs(), power);
        } else {
            sum += if a[j] == b[j] { 0.0 } else { 1.0 };
        }
    }
    js_pow(sum, 1.0 / power)
}

pub fn knn(data: &MixedData, params: &Params) -> Value {
    let k = params.num_or("k", 5.0).floor().max(1.0) as usize;
    let metric = match params.str("metric") {
        Some(m @ ("manhattan" | "minkowski" | "cosine")) => m,
        _ => "euclidean",
    };
    let p = params.num_or("p", 3.0).floor().max(1.0);
    let distance_weighted = params.str("weighting") == Some("distance");
    let x_train = data.x(&data.parts.train);
    let y_train = data.y(&data.parts.train);
    let x_test = data.x(&data.parts.test);
    let y_test = data.y(&data.parts.test);
    let classes = classes_of(&y_train);

    let predict = |query: &[Feature]| -> Option<String> {
        let mut dists: Vec<(f64, &str)> = x_train.iter().zip(&y_train).map(|(row, l)| (knn_distance(query, row, &data.is_numeric, metric, p), l.class())).collect();
        // A stable sort on the distance, as Array.prototype.sort is.
        dists.sort_by(|a, b| (a.0 - b.0).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
        let mut votes: JsMap<f64> = JsMap::new();
        for (d, label) in dists.iter().take(k.min(dists.len())) {
            let w = if distance_weighted { 1.0 / (d + 1e-9) } else { 1.0 };
            *votes.entry_or(label, || 0.0) += w;
        }
        let mut best = None;
        let mut best_vote = -1.0;
        for (cls, v) in votes.iter() {
            if *v > best_vote {
                best_vote = *v;
                best = Some(cls.clone());
            }
        }
        best
    };
    let predicted: Vec<Option<String>> = x_test.iter().map(|r| predict(r)).collect();
    let y_pred: Vec<String> = predicted.iter().map(|p| p.clone().unwrap_or_else(|| "null".into())).collect();
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let result = metrics::multiclass(&truth, &y_pred, &classes);
    let rows: Vec<Value> = x_train.iter().map(|r| Value::Array(r.iter().map(Feature::to_json).collect())).collect();
    let labels: Vec<&str> = y_train.iter().map(Label::class).collect();
    json!({
        "kind": "classification",
        "algorithm": "knn",
        "model": { "encoding": { "mode": "mixed", "headers": data.feature_headers, "isNumeric": data.is_numeric }, "classes": classes, "k": k, "metric": metric, "p": num(p), "weighting": if distance_weighted { "distance" } else { "uniform" }, "rows": rows, "labels": labels },
        "testPredictions": predicted,
        "k": k,
        "metric": metric,
        "featureHeaders": data.feature_headers,
        "classes": classes,
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    })
}

// ── k-means ─────────────────────────────────────────────────────────────────────────────────

fn dist2(a: &[f64], b: &[f64]) -> f64 {
    let mut s = 0.0;
    for i in 0..a.len() {
        let d = a[i] - b[i];
        s += d * d;
    }
    s
}

fn pick(rng: &mut Rng, n: usize) -> usize {
    (rng.next() * n as f64).floor() as usize
}

fn init_random(x: &[Vec<f64>], k: usize, rng: &mut Rng) -> Vec<Vec<f64>> {
    let mut idx: Vec<usize> = (0..x.len()).collect();
    for i in (1..idx.len()).rev() {
        let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
        idx.swap(i, j);
    }
    idx.iter().take(k).map(|&i| x[i].clone()).collect()
}

fn init_plus_plus(x: &[Vec<f64>], k: usize, rng: &mut Rng) -> Vec<Vec<f64>> {
    let mut centroids = vec![x[pick(rng, x.len())].clone()];
    while centroids.len() < k {
        let dists: Vec<f64> = x.iter().map(|p| centroids.iter().map(|c| dist2(p, c)).fold(f64::INFINITY, f64::min)).collect();
        let total = dists.iter().fold(0.0, |s, d| s + d);
        if total <= 0.0 {
            centroids.push(x[pick(rng, x.len())].clone());
            continue;
        }
        let mut r = rng.next() * total;
        let mut chosen = dists.len() - 1;
        for (i, d) in dists.iter().enumerate() {
            r -= d;
            if r <= 0.0 {
                chosen = i;
                break;
            }
        }
        centroids.push(x[chosen].clone());
    }
    centroids
}

struct Clustering {
    centroids: Vec<Vec<f64>>,
    assignments: Vec<i64>,
    counts: Vec<u64>,
    inertia: f64,
}

fn run_kmeans(x: &[Vec<f64>], k: usize, random_init: bool, max_iterations: usize, rng: &mut Rng) -> Clustering {
    let mut centroids = if random_init { init_random(x, k, rng) } else { init_plus_plus(x, k, rng) };
    let mut assignments: Vec<i64> = vec![-1; x.len()];
    for _ in 0..max_iterations {
        let new: Vec<i64> = x
            .iter()
            .map(|p| {
                let (mut best, mut best_dist) = (0usize, f64::INFINITY);
                for (c, centroid) in centroids.iter().enumerate() {
                    let d = dist2(p, centroid);
                    if d < best_dist {
                        best_dist = d;
                        best = c;
                    }
                }
                best as i64
            })
            .collect();
        let changed = new.iter().zip(&assignments).any(|(a, b)| a != b);
        assignments = new;
        if !changed {
            break;
        }
        let dims = x[0].len();
        let mut sums = vec![vec![0.0; dims]; k];
        let mut counts = vec![0u64; k];
        for (i, p) in x.iter().enumerate() {
            let a = assignments[i] as usize;
            counts[a] += 1;
            for d in 0..dims {
                sums[a][d] += p[d];
            }
        }
        // centroids.map over the current centroids: a cluster beyond them (fewer points than k) is left out.
        let current = centroids.len();
        centroids = (0..current).map(|c| if counts[c] > 0 { sums[c].iter().map(|s| s / counts[c] as f64).collect() } else { x[pick(rng, x.len())].clone() }).collect();
    }
    let mut counts = vec![0u64; k];
    let mut inertia = 0.0;
    for (i, p) in x.iter().enumerate() {
        let a = assignments[i] as usize;
        counts[a] += 1;
        inertia += dist2(p, &centroids[a]);
    }
    Clustering { centroids, assignments, counts, inertia }
}

pub fn kmeans(data: &UnsupervisedData, params: &Params, rng: &mut Rng) -> Value {
    let k = params.num_or("k", 3.0).floor().max(1.0) as usize;
    let random_init = params.str("initMethod") == Some("random");
    let max_iterations = params.num_or("maxIterations", 100.0).floor().max(1.0) as usize;
    let num_init = params.num_or("numInit", 10.0).floor().max(1.0) as usize;
    let x = &data.x;
    let mut best: Option<Clustering> = None;
    for _ in 0..num_init {
        let result = run_kmeans(x, k, random_init, max_iterations, rng);
        if best.as_ref().map(|b| result.inertia < b.inertia).unwrap_or(true) {
            best = Some(result);
        }
    }
    let best = best.expect("at least one run");
    let elbow_max = 10.min(x.len());
    let elbow: Vec<Value> = (1..=elbow_max).map(|kk| json!({ "k": kk, "inertia": num(run_kmeans(x, kk, random_init, max_iterations, rng).inertia) })).collect();
    json!({
        "kind": "clustering",
        "algorithm": "kmeans",
        "k": k,
        "featureHeaders": data.feature_headers,
        "centroids": best.centroids.iter().map(|c| nums(c)).collect::<Vec<_>>(),
        "clusterSizes": best.counts,
        "assignments": best.assignments,
        "inertia": num(best.inertia),
        "elbowCurve": elbow,
    })
}

// ── naive Bayes ─────────────────────────────────────────────────────────────────────────────

struct ClassParams {
    class: String,
    prior: f64,
    means: Vec<f64>,
    vars: Vec<f64>,
    theta: Vec<f64>,
}

fn rows_for(x: &[Vec<f64>], y: &[Label], cls: &str) -> Vec<Vec<f64>> {
    x.iter().zip(y).filter(|(_, l)| l.class() == cls).map(|(r, _)| r.clone()).collect()
}

pub fn naive_bayes(data: &MixedData, params: &Params) -> Value {
    let variant = match params.str("variant") {
        Some(v @ ("bernoulli" | "multinomial" | "gaussian")) => v,
        _ => "gaussian",
    };
    let alpha_setting = params.number("alpha");
    let alpha = if alpha_setting.is_finite() { alpha_setting } else { 1.0 }.max(0.0);
    let numeric_idx: Vec<usize> = (0..data.feature_headers.len()).filter(|&j| data.is_numeric[j]).collect();
    let nb_headers: Vec<&String> = numeric_idx.iter().map(|&j| &data.feature_headers[j]).collect();
    let narrow = |rows: Vec<Vec<Feature>>| -> Vec<Vec<f64>> { rows.iter().map(|r| numeric_idx.iter().map(|&j| r[j].num().unwrap_or(0.0)).collect()).collect() };
    let x_train = narrow(data.x(&data.parts.train));
    let x_test = narrow(data.x(&data.parts.test));
    let y_train = data.y(&data.parts.train);
    let y_test = data.y(&data.parts.test);
    let classes = classes_of(&y_train);
    let dims = x_train.first().map(|r| r.len()).unwrap_or(0);
    let total_rows = x_train.len() as f64;

    let fitted: Vec<ClassParams> = classes
        .iter()
        .map(|c| {
            let rows = rows_for(&x_train, &y_train, c);
            let prior = rows.len() as f64 / total_rows;
            let mut p = ClassParams { class: c.clone(), prior, means: Vec::new(), vars: Vec::new(), theta: Vec::new() };
            match variant {
                "bernoulli" => {
                    p.theta = (0..dims).map(|j| {
                        let ones = rows.iter().fold(0.0, |s, r| s + if r[j] > 0.0 { 1.0 } else { 0.0 });
                        (ones + alpha) / (rows.len() as f64 + 2.0 * alpha)
                    }).collect();
                }
                "multinomial" => {
                    let mut sums = vec![0.0; dims];
                    let mut total = 0.0;
                    for r in &rows {
                        for j in 0..dims {
                            let v = r[j].max(0.0);
                            sums[j] += v;
                            total += v;
                        }
                    }
                    p.theta = sums.iter().map(|s| (s + alpha) / (total + alpha * dims as f64)).collect();
                }
                _ => {
                    for j in 0..dims {
                        let vals: Vec<f64> = rows.iter().map(|r| r[j]).collect();
                        let mean = vals.iter().fold(0.0, |s, v| s + v) / vals.len() as f64;
                        let var = vals.iter().fold(0.0, |s, v| s + (v - mean).powi(2)) / vals.len() as f64;
                        p.means.push(mean);
                        p.vars.push(var.max(1e-9));
                    }
                }
            }
            p
        })
        .collect();

    let predict = |row: &[f64]| -> Option<String> {
        let mut best = None;
        let mut best_score = f64::NEG_INFINITY;
        for p in &fitted {
            let mut score = p.prior.ln();
            for j in 0..row.len() {
                score += match variant {
                    "bernoulli" => if row[j] > 0.0 { p.theta[j].ln() } else { (1.0 - p.theta[j]).ln() },
                    "multinomial" => row[j].max(0.0) * p.theta[j].ln(),
                    _ => -0.5 * (2.0 * std::f64::consts::PI * p.vars[j]).ln() - (row[j] - p.means[j]).powi(2) / (2.0 * p.vars[j]),
                };
            }
            if score > best_score {
                best_score = score;
                best = Some(p.class.clone());
            }
        }
        best
    };
    let predicted: Vec<Option<String>> = x_test.iter().map(|r| predict(r)).collect();
    let y_pred: Vec<String> = predicted.iter().map(|p| p.clone().unwrap_or_else(|| "null".into())).collect();
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let result = metrics::multiclass(&truth, &y_pred, &classes);
    let params_json: Vec<Value> = fitted
        .iter()
        .map(|p| match variant {
            "gaussian" => json!({ "class": p.class, "prior": num(p.prior), "means": nums(&p.means), "vars": nums(&p.vars) }),
            _ => json!({ "class": p.class, "prior": num(p.prior), "theta": nums(&p.theta) }),
        })
        .collect();
    json!({
        "kind": "classification",
        "algorithm": format!("naive_bayes_{variant}"),
        "model": { "encoding": { "mode": "mixed", "headers": data.feature_headers, "isNumeric": data.is_numeric }, "classes": classes, "variant": variant, "numericIdxs": numeric_idx, "params": params_json },
        "testPredictions": predicted,
        "featureHeaders": nb_headers,
        "classes": classes,
        "classPriors": fitted.iter().map(|p| json!({ "class": p.class, "prior": num(p.prior) })).collect::<Vec<_>>(),
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    })
}
