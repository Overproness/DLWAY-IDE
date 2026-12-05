//! Decision trees (ID3 / C4.5, `TREE_HELPERS`) and random forests (`FOREST_HELPERS`), as classicalCodeGenerator.ts
//! writes them: the same split search, the same tie-breaking, sums in the same order (object keys in JavaScript's
//! order), the same seeded draws.

use serde_json::{json, Map, Value};

use super::data::{classes_of, Feature, Label, MixedData};
use super::js::{js_round, JsMap, Rng};
use super::{metrics, nums, num, Params};

// ── shared ──────────────────────────────────────────────────────────────────────────────────

fn class_counts(labels: &[&str]) -> JsMap<f64> {
    let mut counts = JsMap::new();
    for l in labels {
        *counts.entry_or(l, || 0.0) += 1.0;
    }
    counts
}

fn entropy_of(labels: &[&str]) -> f64 {
    let counts = class_counts(labels);
    let n = labels.len() as f64;
    let mut h = 0.0;
    for c in counts.values() {
        let p = c / n;
        if p > 0.0 {
            h -= p * p.log2();
        }
    }
    h
}

fn gini_of(labels: &[&str]) -> f64 {
    let counts = class_counts(labels);
    let n = labels.len() as f64;
    let mut sum_sq = 0.0;
    for c in counts.values() {
        let p = c / n;
        sum_sq += p * p;
    }
    1.0 - sum_sq
}

fn impurity_of(labels: &[&str], gini: bool) -> f64 {
    if gini { gini_of(labels) } else { entropy_of(labels) }
}

/// `majorityClass`: the first key (in object order) with the highest count; null for no labels.
fn majority_class(labels: &[&str]) -> Option<String> {
    let counts = class_counts(labels);
    let mut best = None;
    let mut best_count = -1.0;
    for (cls, count) in counts.iter() {
        if *count > best_count {
            best = Some(cls.clone());
            best_count = *count;
        }
    }
    best
}

fn counts_json(labels: &[&str]) -> Value {
    let counts = class_counts(labels);
    Value::Object(counts.iter().map(|(k, v)| (k.clone(), num(*v))).collect::<Map<String, Value>>())
}

/// A tree node as the scripts build it (and as `JSON.stringify` writes it).
#[derive(Debug, Clone)]
pub enum Node {
    Leaf { prediction: Value, samples: usize, stats: Value },
    Split { numeric: bool, feature: usize, threshold: f64, gain: f64, samples: usize, majority: Option<Value>, stats: Value, children: JsMap<Node> },
}

impl Node {
    fn samples(&self) -> usize {
        match self {
            Node::Leaf { samples, .. } | Node::Split { samples, .. } => *samples,
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Node::Leaf { prediction, samples, stats } => {
                let mut o = Map::new();
                o.insert("leaf".into(), Value::Bool(true));
                o.insert("prediction".into(), prediction.clone());
                o.insert("samples".into(), json!(samples));
                merge(&mut o, stats);
                Value::Object(o)
            }
            Node::Split { numeric, feature, threshold, gain, samples, majority, stats, children } => {
                let mut o = Map::new();
                o.insert("leaf".into(), Value::Bool(false));
                o.insert("type".into(), Value::String(if *numeric { "numeric" } else { "categorical" }.into()));
                o.insert("featureIdx".into(), json!(feature));
                if *numeric {
                    o.insert("threshold".into(), num(*threshold));
                }
                o.insert("gain".into(), num(*gain));
                o.insert("samples".into(), json!(samples));
                if let Some(m) = majority {
                    o.insert("majority".into(), m.clone());
                }
                merge(&mut o, stats);
                o.insert("children".into(), Value::Object(children.iter().map(|(k, c)| (k.clone(), c.to_json())).collect()));
                Value::Object(o)
            }
        }
    }
}

fn merge(o: &mut Map<String, Value>, stats: &Value) {
    if let Value::Object(s) = stats {
        for (k, v) in s {
            o.insert(k.clone(), v.clone());
        }
    }
}

fn largest_child(children: &JsMap<Node>) -> Option<&Node> {
    let mut best: Option<&Node> = None;
    let mut best_size: i64 = -1;
    for c in children.values() {
        if c.samples() as i64 > best_size {
            best_size = c.samples() as i64;
            best = Some(c);
        }
    }
    best
}

/// `predictTree` / `rfPredictTree`.
pub fn predict(node: &Node, row: &[Feature]) -> Value {
    match node {
        Node::Leaf { prediction, .. } => prediction.clone(),
        Node::Split { numeric, feature, threshold, children, .. } => {
            let v = &row[*feature];
            if v.is_missing() {
                return largest_child(children).map(|c| predict(c, row)).unwrap_or(Value::Null);
            }
            if *numeric {
                let le = v.num().map(|x| x <= *threshold).unwrap_or(false);
                let child = children.get(if le { "le" } else { "gt" });
                return child.map(|c| predict(c, row)).unwrap_or(Value::Null);
            }
            let child = children.get(&v.key()).or_else(|| largest_child(children));
            child.map(|c| predict(c, row)).unwrap_or(Value::Null)
        }
    }
}

fn feature_importance(node: &Node, importance: &mut JsMap<f64>) {
    if let Node::Split { feature, gain, samples, children, .. } = node {
        *importance.entry_or(&feature.to_string(), || 0.0) += gain * *samples as f64;
        for c in children.values() {
            feature_importance(c, importance);
        }
    }
}

fn importance_json(headers: &[String], importance: &JsMap<f64>) -> Value {
    let total = importance.values().into_iter().fold(0.0, |s, v| s + v);
    let total = if total == 0.0 || total.is_nan() { 1.0 } else { total };
    Value::Array(headers.iter().enumerate().map(|(j, h)| json!({ "feature": h, "importance": num(importance.get(&j.to_string()).copied().unwrap_or(0.0) / total) })).collect())
}

fn non_missing(rows: &[&[Feature]], f: usize) -> Vec<usize> {
    (0..rows.len()).filter(|&i| !rows[i][f].is_missing()).collect()
}

/// The rows of each value of a column, in object key order (`groups[v]`).
fn groups_of(rows: &[&[Feature]], f: usize, idxs: &[usize]) -> JsMap<Vec<usize>> {
    let mut groups: JsMap<Vec<usize>> = JsMap::new();
    for &i in idxs {
        groups.entry_or(&rows[i][f].key(), Vec::new).push(i);
    }
    groups
}

fn sorted_by_value(rows: &[&[Feature]], f: usize, idxs: &[usize]) -> Vec<usize> {
    let mut sorted = idxs.to_vec();
    sorted.sort_by(|&a, &b| {
        let d = rows[a][f].num().unwrap_or(0.0) - rows[b][f].num().unwrap_or(0.0);
        d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    sorted
}

// ── decision tree (ID3 / C4.5) ───────────────────────────────────────────────────────────────

struct TreeOpts<'a> {
    c45: bool,
    gini: bool,
    max_depth: usize,
    min_samples_split: usize,
    is_numeric: &'a [bool],
}

struct Candidate {
    score: f64,
    info_gain: f64,
    feature: usize,
    numeric: bool,
    threshold: f64,
    le: Vec<usize>,
    gt: Vec<usize>,
    groups: JsMap<Vec<usize>>,
}

fn eval_categorical(rows: &[&[Feature]], labels: &[&str], f: usize, o: &TreeOpts) -> Option<Candidate> {
    let idxs = non_missing(rows, f);
    if idxs.is_empty() {
        return None;
    }
    let groups = groups_of(rows, f, &idxs);
    if groups.len() < 2 {
        return None;
    }
    let present: Vec<&str> = idxs.iter().map(|&i| labels[i]).collect();
    let parent = impurity_of(&present, o.gini);
    let n = idxs.len() as f64;
    let mut weighted = 0.0;
    let mut split_info = 0.0;
    for g in groups.values() {
        let p = g.len() as f64 / n;
        let gl: Vec<&str> = g.iter().map(|&i| labels[i]).collect();
        weighted += p * impurity_of(&gl, o.gini);
        if p > 0.0 {
            split_info -= p * p.log2();
        }
    }
    let info_gain = parent - weighted;
    let mut score = if o.c45 && split_info > 1e-12 { info_gain / split_info } else { info_gain };
    score *= n / rows.len() as f64;
    Some(Candidate { score, info_gain, feature: f, numeric: false, threshold: 0.0, le: Vec::new(), gt: Vec::new(), groups })
}

fn eval_numeric(rows: &[&[Feature]], labels: &[&str], f: usize, o: &TreeOpts) -> Option<Candidate> {
    let idxs = non_missing(rows, f);
    if idxs.len() < 2 {
        return None;
    }
    let sorted = sorted_by_value(rows, f, &idxs);
    let sl: Vec<&str> = sorted.iter().map(|&i| labels[i]).collect();
    let parent = impurity_of(&sl, o.gini);
    let n = sorted.len() as f64;
    let value = |i: usize| rows[i][f].num().unwrap_or(0.0);
    let mut best: Option<(f64, f64, Vec<usize>, Vec<usize>, f64, f64)> = None;
    for k in 0..sorted.len() - 1 {
        let (a, b) = (value(sorted[k]), value(sorted[k + 1]));
        if a == b {
            continue;
        }
        let threshold = (a + b) / 2.0;
        let le: Vec<usize> = sorted.iter().copied().filter(|&i| value(i) <= threshold).collect();
        let gt: Vec<usize> = sorted.iter().copied().filter(|&i| value(i) > threshold).collect();
        if le.is_empty() || gt.is_empty() {
            continue;
        }
        let (p_le, p_gt) = (le.len() as f64 / n, gt.len() as f64 / n);
        let ll: Vec<&str> = le.iter().map(|&i| labels[i]).collect();
        let gl: Vec<&str> = gt.iter().map(|&i| labels[i]).collect();
        let weighted = p_le * impurity_of(&ll, o.gini) + p_gt * impurity_of(&gl, o.gini);
        let info_gain = parent - weighted;
        if best.as_ref().map(|b| info_gain > b.0).unwrap_or(true) {
            best = Some((info_gain, threshold, le, gt, p_le, p_gt));
        }
    }
    let (info_gain, threshold, le, gt, p_le, p_gt) = best?;
    let mut split_info = 0.0;
    if p_le > 0.0 {
        split_info -= p_le * p_le.log2();
    }
    if p_gt > 0.0 {
        split_info -= p_gt * p_gt.log2();
    }
    let mut score = if o.c45 && split_info > 1e-12 { info_gain / split_info } else { info_gain };
    score *= n / rows.len() as f64;
    Some(Candidate { score, info_gain, feature: f, numeric: true, threshold, le, gt, groups: JsMap::new() })
}

fn opt_class(v: Option<String>) -> Value {
    v.map(Value::String).unwrap_or(Value::Null)
}

fn build_tree(rows: &[&[Feature]], labels: &[&str], pool: &[usize], depth: usize, o: &TreeOpts) -> Node {
    let majority = majority_class(labels);
    let stats = json!({ "classCounts": counts_json(labels) });
    let leaf = |majority: Option<String>| Node::Leaf { prediction: opt_class(majority), samples: labels.len(), stats: stats.clone() };
    if labels.is_empty() || impurity_of(labels, o.gini) == 0.0 || depth >= o.max_depth || labels.len() < o.min_samples_split || pool.is_empty() {
        return leaf(majority);
    }
    let mut candidates: Vec<Candidate> = Vec::new();
    for &f in pool {
        let c = if o.c45 && o.is_numeric[f] { eval_numeric(rows, labels, f, o) } else { eval_categorical(rows, labels, f, o) };
        if let Some(c) = c {
            candidates.push(c);
        }
    }
    let mean_gain = if candidates.is_empty() { 0.0 } else { candidates.iter().fold(0.0, |s, c| s + c.info_gain) / candidates.len() as f64 };
    let mut best: Option<&Candidate> = None;
    for c in candidates.iter().filter(|c| !o.c45 || c.info_gain >= mean_gain - 1e-12) {
        if best.map(|b| c.score > b.score).unwrap_or(true) {
            best = Some(c);
        }
    }
    let Some(best) = best.filter(|b| b.score > 1e-12) else { return leaf(majority) };
    let majority_json = Some(opt_class(majority.clone()));
    let pick = |idx: &[usize]| -> (Vec<&[Feature]>, Vec<&str>) { (idx.iter().map(|&i| rows[i]).collect(), idx.iter().map(|&i| labels[i]).collect()) };
    let mut children = JsMap::new();
    if best.numeric {
        let (lr, ll) = pick(&best.le);
        let (gr, gl) = pick(&best.gt);
        children.insert("le".into(), build_tree(&lr, &ll, pool, depth + 1, o));
        children.insert("gt".into(), build_tree(&gr, &gl, pool, depth + 1, o));
        return Node::Split { numeric: true, feature: best.feature, threshold: best.threshold, gain: best.info_gain, samples: labels.len(), majority: majority_json, stats, children };
    }
    let next: Vec<usize> = pool.iter().copied().filter(|&i| i != best.feature).collect();
    for (value, idx) in best.groups.iter() {
        let (r, l) = pick(idx);
        children.insert(value.clone(), build_tree(&r, &l, &next, depth + 1, o));
    }
    Node::Split { numeric: false, feature: best.feature, threshold: 0.0, gain: best.info_gain, samples: labels.len(), majority: majority_json, stats, children }
}

/// `pruneTree`: reduced-error pruning on held-out training rows.
fn prune(node: Node, rows: &[&[Feature]], labels: &[&str]) -> Node {
    let Node::Split { numeric, feature, threshold, gain, samples, majority, stats, mut children } = node else { return node };
    if rows.is_empty() {
        return Node::Split { numeric, feature, threshold, gain, samples, majority, stats, children };
    }
    if numeric {
        let (mut le, mut gt) = (Vec::new(), Vec::new());
        for (i, r) in rows.iter().enumerate() {
            let goes_le = r[feature].num().map(|v| v <= threshold).unwrap_or(false);
            if goes_le { le.push(i) } else { gt.push(i) }
        }
        for (key, idx) in [("le", le), ("gt", gt)] {
            if let Some(child) = children.get(key).cloned() {
                let r: Vec<&[Feature]> = idx.iter().map(|&i| rows[i]).collect();
                let l: Vec<&str> = idx.iter().map(|&i| labels[i]).collect();
                children.insert(key.into(), prune(child, &r, &l));
            }
        }
    } else {
        let mut by_group: JsMap<Vec<usize>> = JsMap::new();
        for (i, r) in rows.iter().enumerate() {
            by_group.entry_or(&r[feature].key(), Vec::new).push(i);
        }
        for key in children.keys() {
            let idx = by_group.get(&key).cloned().unwrap_or_default();
            let r: Vec<&[Feature]> = idx.iter().map(|&i| rows[i]).collect();
            let l: Vec<&str> = idx.iter().map(|&i| labels[i]).collect();
            let child = children.get(&key).cloned().expect("key from children");
            children.insert(key, prune(child, &r, &l));
        }
    }
    let node = Node::Split { numeric, feature, threshold, gain, samples, majority: majority.clone(), stats: stats.clone(), children };
    let majority_value = majority.clone().unwrap_or(Value::Null);
    let subtree_err = rows.iter().zip(labels).filter(|(r, l)| predict(&node, r) != Value::String((**l).to_string())).count();
    let leaf_err = labels.iter().filter(|l| Value::String((**l).to_string()) != majority_value).count();
    if leaf_err <= subtree_err {
        return Node::Leaf { prediction: majority_value, samples, stats };
    }
    node
}

fn class_list(values: &[Value]) -> Vec<String> {
    values.iter().map(|v| match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }).collect()
}

pub fn decision_tree(data: &MixedData, params: &Params, rng: &mut Rng) -> Value {
    let c45 = params.str("algorithm") == Some("c45");
    let gini = params.str("criterion") == Some("gini");
    let max_depth = params.num_or("maxDepth", 6.0).floor().max(1.0) as usize;
    let min_samples_split = params.num_or("minSamplesSplit", 2.0).floor().max(2.0) as usize;
    let pruning = c45 && params.raw("pruning").and_then(|v| v.as_str()) != Some("off");
    let o = TreeOpts { c45, gini, max_depth, min_samples_split, is_numeric: &data.is_numeric };

    let x_train = data.x(&data.parts.train);
    let y_train = data.y(&data.parts.train);
    let x_test = data.x(&data.parts.test);
    let y_test = data.y(&data.parts.test);
    let classes = classes_of(&y_train);
    let pool: Vec<usize> = (0..data.feature_headers.len()).collect();
    let train_rows: Vec<&[Feature]> = x_train.iter().map(|r| r.as_slice()).collect();
    let train_labels: Vec<&str> = y_train.iter().map(Label::class).collect();

    let tree = if pruning {
        let mut idx: Vec<usize> = (0..x_train.len()).collect();
        for i in (1..idx.len()).rev() {
            let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
            idx.swap(i, j);
        }
        let cut = js_round(idx.len() as f64 * 0.8) as usize;
        let (fit, held) = idx.split_at(cut);
        let fr: Vec<&[Feature]> = fit.iter().map(|&i| train_rows[i]).collect();
        let fl: Vec<&str> = fit.iter().map(|&i| train_labels[i]).collect();
        let pr: Vec<&[Feature]> = held.iter().map(|&i| train_rows[i]).collect();
        let pl: Vec<&str> = held.iter().map(|&i| train_labels[i]).collect();
        let grown = build_tree(&fr, &fl, &pool, 0, &o);
        prune(grown, &pr, &pl)
    } else {
        build_tree(&train_rows, &train_labels, &pool, 0, &o)
    };
    let mut importance = JsMap::new();
    feature_importance(&tree, &mut importance);
    let predicted: Vec<Value> = x_test.iter().map(|r| predict(&tree, r)).collect();
    let y_pred = class_list(&predicted);
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let result = metrics::multiclass(&truth, &y_pred, &classes);
    let tree_json = tree.to_json();
    json!({
        "kind": "classification",
        "algorithm": if c45 { "decision_tree_c45" } else { "decision_tree_id3" },
        "model": { "encoding": { "mode": "mixed", "headers": data.feature_headers, "isNumeric": data.is_numeric }, "classes": classes, "tree": tree_json },
        "testPredictions": predicted,
        "tree": tree_json,
        "featureHeaders": data.feature_headers,
        "classes": classes,
        "featureImportance": importance_json(&data.feature_headers, &importance),
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    })
}

// ── random forest ───────────────────────────────────────────────────────────────────────────

struct ForestOpts<'a> {
    regression: bool,
    gini: bool,
    max_depth: usize,
    min_samples_split: usize,
    max_features: usize,
    is_numeric: &'a [bool],
}

fn variance(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mean = values.iter().fold(0.0, |s, v| s + v) / values.len() as f64;
    values.iter().fold(0.0, |s, v| s + (v - mean).powi(2)) / values.len() as f64
}

fn mean(values: &[f64]) -> f64 {
    if values.is_empty() { 0.0 } else { values.iter().fold(0.0, |s, v| s + v) / values.len() as f64 }
}

fn rf_impurity(labels: &[&Label], o: &ForestOpts) -> f64 {
    if o.regression {
        return variance(&labels.iter().map(|l| l.value()).collect::<Vec<_>>());
    }
    let classes: Vec<&str> = labels.iter().map(|l| l.class()).collect();
    impurity_of(&classes, o.gini)
}

fn rf_sample_features(pool: &[usize], k: usize, rng: &mut Rng) -> Vec<usize> {
    let mut arr = pool.to_vec();
    for i in (1..arr.len()).rev() {
        let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
        arr.swap(i, j);
    }
    arr.truncate(k.min(arr.len()));
    arr
}

fn rf_eval_categorical(rows: &[&[Feature]], labels: &[&Label], f: usize, o: &ForestOpts) -> Option<Candidate> {
    let idxs = non_missing(rows, f);
    if idxs.is_empty() {
        return None;
    }
    let groups = groups_of(rows, f, &idxs);
    if groups.len() < 2 {
        return None;
    }
    let n = idxs.len() as f64;
    let parent = rf_impurity(&idxs.iter().map(|&i| labels[i]).collect::<Vec<_>>(), o);
    let mut weighted = 0.0;
    for g in groups.values() {
        weighted += (g.len() as f64 / n) * rf_impurity(&g.iter().map(|&i| labels[i]).collect::<Vec<_>>(), o);
    }
    let score = (parent - weighted) * (n / rows.len() as f64);
    Some(Candidate { score, info_gain: score, feature: f, numeric: false, threshold: 0.0, le: Vec::new(), gt: Vec::new(), groups })
}

fn rf_eval_numeric(rows: &[&[Feature]], labels: &[&Label], f: usize, o: &ForestOpts) -> Option<Candidate> {
    let idxs = non_missing(rows, f);
    if idxs.len() < 2 {
        return None;
    }
    let sorted = sorted_by_value(rows, f, &idxs);
    let parent = rf_impurity(&sorted.iter().map(|&i| labels[i]).collect::<Vec<_>>(), o);
    let n = sorted.len() as f64;
    let value = |i: usize| rows[i][f].num().unwrap_or(0.0);
    let mut best: Option<(f64, f64, Vec<usize>, Vec<usize>)> = None;
    for k in 0..sorted.len() - 1 {
        let (a, b) = (value(sorted[k]), value(sorted[k + 1]));
        if a == b {
            continue;
        }
        let threshold = (a + b) / 2.0;
        let le: Vec<usize> = sorted.iter().copied().filter(|&i| value(i) <= threshold).collect();
        let gt: Vec<usize> = sorted.iter().copied().filter(|&i| value(i) > threshold).collect();
        if le.is_empty() || gt.is_empty() {
            continue;
        }
        let (p_le, p_gt) = (le.len() as f64 / n, gt.len() as f64 / n);
        let weighted = p_le * rf_impurity(&le.iter().map(|&i| labels[i]).collect::<Vec<_>>(), o) + p_gt * rf_impurity(&gt.iter().map(|&i| labels[i]).collect::<Vec<_>>(), o);
        let gain = parent - weighted;
        if best.as_ref().map(|b| gain > b.0).unwrap_or(true) {
            best = Some((gain, threshold, le, gt));
        }
    }
    let (gain, threshold, le, gt) = best?;
    let score = gain * (n / rows.len() as f64);
    Some(Candidate { score, info_gain: score, feature: f, numeric: true, threshold, le, gt, groups: JsMap::new() })
}

fn rf_leaf_value(labels: &[&Label], regression: bool) -> Value {
    if regression {
        num(mean(&labels.iter().map(|l| l.value()).collect::<Vec<_>>()))
    } else {
        opt_class(majority_class(&labels.iter().map(|l| l.class()).collect::<Vec<_>>()))
    }
}

fn rf_stats(labels: &[&Label], regression: bool) -> Value {
    if regression {
        json!({ "value": num(mean(&labels.iter().map(|l| l.value()).collect::<Vec<_>>())) })
    } else {
        json!({ "classCounts": counts_json(&labels.iter().map(|l| l.class()).collect::<Vec<_>>()) })
    }
}

fn rf_build_tree(rows: &[&[Feature]], labels: &[&Label], pool: &[usize], depth: usize, o: &ForestOpts, rng: &mut Rng) -> Node {
    let leaf_val = rf_leaf_value(labels, o.regression);
    let stats = rf_stats(labels, o.regression);
    if labels.is_empty() || rf_impurity(labels, o) <= 1e-12 || depth >= o.max_depth || labels.len() < o.min_samples_split || pool.is_empty() {
        return Node::Leaf { prediction: leaf_val, samples: labels.len(), stats };
    }
    let candidates = rf_sample_features(pool, o.max_features, rng);
    let mut best: Option<Candidate> = None;
    for f in candidates {
        let c = if o.is_numeric[f] { rf_eval_numeric(rows, labels, f, o) } else { rf_eval_categorical(rows, labels, f, o) };
        if let Some(c) = c {
            if best.as_ref().map(|b| c.score > b.score).unwrap_or(true) {
                best = Some(c);
            }
        }
    }
    let Some(best) = best.filter(|b| b.score > 1e-12) else { return Node::Leaf { prediction: leaf_val, samples: labels.len(), stats } };
    let pick = |idx: &[usize]| -> (Vec<&[Feature]>, Vec<&Label>) { (idx.iter().map(|&i| rows[i]).collect(), idx.iter().map(|&i| labels[i]).collect()) };
    let mut children = JsMap::new();
    if best.numeric {
        let (lr, ll) = pick(&best.le);
        let (gr, gl) = pick(&best.gt);
        let le = rf_build_tree(&lr, &ll, pool, depth + 1, o, rng);
        let gt = rf_build_tree(&gr, &gl, pool, depth + 1, o, rng);
        children.insert("le".into(), le);
        children.insert("gt".into(), gt);
        return Node::Split { numeric: true, feature: best.feature, threshold: best.threshold, gain: best.score, samples: labels.len(), majority: None, stats, children };
    }
    let next: Vec<usize> = pool.iter().copied().filter(|&i| i != best.feature).collect();
    for (value, idx) in best.groups.iter() {
        let (r, l) = pick(idx);
        let child = rf_build_tree(&r, &l, &next, depth + 1, o, rng);
        children.insert(value.clone(), child);
    }
    Node::Split { numeric: false, feature: best.feature, threshold: 0.0, gain: best.score, samples: labels.len(), majority: None, stats, children }
}

pub fn random_forest(data: &MixedData, params: &Params, rng: &mut Rng) -> Value {
    let regression = params.str("taskType") == Some("regression");
    let num_trees = params.num_or("numTrees", 50.0).floor().max(1.0) as usize;
    let max_depth = params.num_or("maxDepth", 8.0).floor().max(1.0) as usize;
    let min_samples_split = params.num_or("minSamplesSplit", 2.0).floor().max(2.0) as usize;
    let mode = match params.str("maxFeatures") {
        Some(m @ ("sqrt" | "log2" | "all")) => m,
        _ => "sqrt",
    };
    let gini = params.str("criterion") == Some("gini");
    let width = data.feature_headers.len();
    let max_features = match mode {
        "sqrt" => (js_round((width as f64).sqrt()) as usize).max(1),
        "log2" => (js_round(((width + 1) as f64).log2()) as usize).max(1),
        _ => width,
    };
    let o = ForestOpts { regression, gini, max_depth, min_samples_split, max_features, is_numeric: &data.is_numeric };

    let x_train = data.x(&data.parts.train);
    let y_train = data.y(&data.parts.train);
    let x_test = data.x(&data.parts.test);
    let y_test = data.y(&data.parts.test);
    let classes = classes_of(&y_train);
    let pool: Vec<usize> = (0..width).collect();
    let n = x_train.len();

    let mut forest: Vec<Node> = Vec::new();
    let mut oob_sum = vec![(0.0f64, 0usize); n];
    let mut oob_votes: Vec<JsMap<f64>> = (0..n).map(|_| JsMap::new()).collect();
    for _ in 0..num_trees {
        let mut bag = Vec::with_capacity(n);
        let mut in_bag = vec![false; n];
        for _ in 0..n {
            let s = (rng.next() * n as f64).floor() as usize;
            bag.push(s);
            in_bag[s] = true;
        }
        let oob: Vec<usize> = (0..n).filter(|&i| !in_bag[i]).collect();
        let rows: Vec<&[Feature]> = bag.iter().map(|&i| x_train[i].as_slice()).collect();
        let labels: Vec<&Label> = bag.iter().map(|&i| &y_train[i]).collect();
        let tree = rf_build_tree(&rows, &labels, &pool, 0, &o, rng);
        for &i in &oob {
            let pred = predict(&tree, &x_train[i]);
            if regression {
                oob_sum[i].0 += pred.as_f64().unwrap_or(f64::NAN);
                oob_sum[i].1 += 1;
            } else {
                *oob_votes[i].entry_or(&value_key(&pred), || 0.0) += 1.0;
            }
        }
        forest.push(tree);
    }

    let vote = |votes: &JsMap<f64>| -> Option<String> {
        let mut best = None;
        let mut best_votes = -1.0;
        for (cls, v) in votes.iter() {
            if *v > best_votes {
                best_votes = *v;
                best = Some(cls.clone());
            }
        }
        best
    };
    let forest_predict = |row: &[Feature]| -> Value {
        if regression {
            let preds: Vec<f64> = forest.iter().map(|t| predict(t, row).as_f64().unwrap_or(f64::NAN)).collect();
            return num(preds.iter().fold(0.0, |s, v| s + v) / preds.len() as f64);
        }
        let mut votes = JsMap::new();
        for t in &forest {
            *votes.entry_or(&value_key(&predict(t, row)), || 0.0) += 1.0;
        }
        opt_class(vote(&votes))
    };

    let eligible: Vec<usize> = (0..n).filter(|&i| if regression { oob_sum[i].1 > 0 } else { !oob_votes[i].is_empty() }).collect();
    let oob_report = if eligible.is_empty() {
        Value::Null
    } else if regression {
        let truth: Vec<f64> = eligible.iter().map(|&i| y_train[i].value()).collect();
        let pred: Vec<f64> = eligible.iter().map(|&i| oob_sum[i].0 / oob_sum[i].1 as f64).collect();
        let m = metrics::regression(&truth, &pred);
        json!({ "metric": "r2", "r2": num(m.r2), "rmse": num(m.rmse), "mae": num(m.mae), "rows": eligible.len(), "trainRows": n })
    } else {
        let correct = eligible.iter().filter(|&&i| vote(&oob_votes[i]).as_deref() == Some(y_train[i].class())).count();
        let acc = correct as f64 / eligible.len() as f64;
        json!({ "metric": "accuracy", "accuracy": num(acc), "errorRate": num(1.0 - acc), "rows": eligible.len(), "trainRows": n })
    };

    let mut importance = JsMap::new();
    for t in &forest {
        feature_importance(t, &mut importance);
    }
    let importance_json = importance_json(&data.feature_headers, &importance);
    let predictions: Vec<Value> = x_test.iter().map(|r| forest_predict(r)).collect();
    let forest_json: Vec<Value> = forest.iter().map(Node::to_json).collect();
    let encoding = json!({ "mode": "mixed", "headers": data.feature_headers, "isNumeric": data.is_numeric });
    if regression {
        let truth: Vec<f64> = y_test.iter().map(Label::value).collect();
        let pred: Vec<f64> = predictions.iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect();
        let m = metrics::regression(&truth, &pred);
        return json!({
            "kind": "regression",
            "algorithm": "random_forest_regressor",
            "model": { "encoding": encoding, "forest": forest_json, "oob": oob_report },
            "numTrees": num_trees,
            "featureHeaders": data.feature_headers,
            "featureImportance": importance_json,
            "metrics": m.json(),
            "actual": nums(&truth),
            "predicted": nums(&pred),
        });
    }
    let y_pred = class_list(&predictions);
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let result = metrics::multiclass(&truth, &y_pred, &classes);
    json!({
        "kind": "classification",
        "algorithm": "random_forest_classifier",
        "model": { "encoding": encoding, "classes": classes, "forest": forest_json, "oob": oob_report },
        "testPredictions": predictions,
        "numTrees": num_trees,
        "featureHeaders": data.feature_headers,
        "classes": classes,
        "featureImportance": importance_json,
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    })
}

/// The object key a prediction becomes (`votes[p]`).
fn value_key(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Number(n) => super::js::number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        other => other.to_string(),
    }
}
