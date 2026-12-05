//! AdaBoost.M1 (`ADABOOST_HELPERS`) and gradient boosting (`GRADIENT_BOOSTING_HELPERS`), as classicalCodeGenerator.ts
//! writes them.

use serde_json::{json, Map, Value};

use super::data::{classes_of, Feature, Label, MixedData};
use super::js::{JsMap, Rng};
use super::{metrics, nums, num, Params};

// ── AdaBoost ────────────────────────────────────────────────────────────────────────────────

#[derive(Clone)]
struct Stump {
    err: f64,
    feature: usize,
    numeric: bool,
    threshold: f64,
    category: String,
    polarity: f64,
}

impl Stump {
    fn predict(&self, row: &[Feature]) -> f64 {
        match &row[self.feature] {
            Feature::Missing => 0.0,
            v if self.numeric => (if v.num().map(|x| x <= self.threshold).unwrap_or(false) { 1.0 } else { -1.0 }) * self.polarity,
            v => (if v.key() == self.category { 1.0 } else { -1.0 }) * self.polarity,
        }
    }

    fn to_json(&self) -> Value {
        if self.numeric {
            json!({ "err": num(self.err), "type": "numeric", "featureIdx": self.feature, "threshold": num(self.threshold), "polarity": num(self.polarity) })
        } else {
            json!({ "err": num(self.err), "type": "categorical", "featureIdx": self.feature, "category": self.category, "polarity": num(self.polarity) })
        }
    }
}

fn fit_stump(rows: &[Vec<Feature>], y: &[f64], weights: &[f64], is_numeric: &[bool]) -> Option<Stump> {
    let mut best: Option<Stump> = None;
    let mut consider = |s: Stump| {
        if best.as_ref().map(|b| s.err < b.err).unwrap_or(true) {
            best = Some(s);
        }
    };
    for f in 0..is_numeric.len() {
        if is_numeric[f] {
            let mut values: Vec<f64> = Vec::new();
            for r in rows {
                if let Some(v) = r[f].num() {
                    if !values.iter().any(|x| *x == v) {
                        values.push(v);
                    }
                }
            }
            values.sort_by(|a, b| (a - b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
            for i in 0..values.len().saturating_sub(1) {
                let threshold = (values[i] + values[i + 1]) / 2.0;
                for polarity in [1.0, -1.0] {
                    let mut err = 0.0;
                    for (r, row) in rows.iter().enumerate() {
                        let Some(v) = row[f].num() else { continue };
                        let pred = (if v <= threshold { 1.0 } else { -1.0 }) * polarity;
                        if pred != y[r] {
                            err += weights[r];
                        }
                    }
                    consider(Stump { err, feature: f, numeric: true, threshold, category: String::new(), polarity });
                }
            }
        } else {
            let mut cats: Vec<String> = Vec::new();
            for r in rows {
                if !r[f].is_missing() && !cats.contains(&r[f].key()) {
                    cats.push(r[f].key());
                }
            }
            for cat in cats {
                for polarity in [1.0, -1.0] {
                    let mut err = 0.0;
                    for (r, row) in rows.iter().enumerate() {
                        if row[f].is_missing() {
                            continue;
                        }
                        let pred = (if row[f].key() == cat { 1.0 } else { -1.0 }) * polarity;
                        if pred != y[r] {
                            err += weights[r];
                        }
                    }
                    consider(Stump { err, feature: f, numeric: false, threshold: 0.0, category: cat.clone(), polarity });
                }
            }
        }
    }
    best
}

fn class_value(classes: &[String], i: usize) -> Value {
    classes.get(i).map(|c| Value::String(c.clone())).unwrap_or(Value::Null)
}

fn value_class(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        _ => "null".into(),
    }
}

fn importance_json(headers: &[String], importance: &JsMap<f64>) -> Value {
    let total = importance.values().into_iter().fold(0.0, |s, v| s + v);
    let total = if total == 0.0 || total.is_nan() { 1.0 } else { total };
    Value::Array(headers.iter().enumerate().map(|(j, h)| json!({ "feature": h, "importance": num(importance.get(&j.to_string()).copied().unwrap_or(0.0) / total) })).collect())
}

pub fn adaboost(data: &MixedData, params: &Params) -> Result<Value, String> {
    let rounds = params.num_or("numEstimators", 50.0).floor().max(1.0) as usize;
    let x_train = data.x(&data.parts.train);
    let y_train = data.y(&data.parts.train);
    let x_test = data.x(&data.parts.test);
    let y_test = data.y(&data.parts.test);
    let classes: Vec<String> = classes_of(&y_train).into_iter().take(2).collect();
    let signed: Vec<f64> = y_train.iter().map(|l| if classes.get(1).map(String::as_str) == Some(l.class()) { 1.0 } else { -1.0 }).collect();
    let n = x_train.len();
    let mut weights = vec![1.0 / n as f64; n];
    let mut stumps: Vec<Stump> = Vec::new();
    let mut alphas: Vec<f64> = Vec::new();
    for _ in 0..rounds {
        let stump = fit_stump(&x_train, &signed, &weights, &data.is_numeric).ok_or("AdaBoost found no column to split on.")?;
        let err = (1.0 - 1e-10f64).min(1e-10f64.max(stump.err));
        let alpha = 0.5 * ((1.0 - err) / err).ln();
        let mut sum = 0.0;
        weights = weights
            .iter()
            .enumerate()
            .map(|(i, w)| {
                let nw = w * (-alpha * signed[i] * stump.predict(&x_train[i])).exp();
                sum += nw;
                nw
            })
            .collect();
        weights = weights.iter().map(|w| w / sum).collect();
        stumps.push(stump);
        alphas.push(alpha);
    }
    let score = |row: &[Feature]| stumps.iter().zip(&alphas).fold(0.0, |s, (st, a)| s + a * st.predict(row));
    let predicted: Vec<Value> = x_test.iter().map(|r| if score(r) >= 0.0 { class_value(&classes, 1) } else { class_value(&classes, 0) }).collect();
    let mut importance = JsMap::new();
    for (st, a) in stumps.iter().zip(&alphas) {
        *importance.entry_or(&st.feature.to_string(), || 0.0) += a.abs();
    }
    let y_pred: Vec<String> = predicted.iter().map(value_class).collect();
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let result = metrics::multiclass(&truth, &y_pred, &classes);
    let stumps_json: Vec<Value> = stumps.iter().map(Stump::to_json).collect();
    Ok(json!({
        "kind": "classification",
        "algorithm": "adaboost",
        "model": { "encoding": { "mode": "mixed", "headers": data.feature_headers, "isNumeric": data.is_numeric }, "classes": classes, "stumps": stumps_json, "alphas": nums(&alphas) },
        "testPredictions": predicted,
        "numEstimators": rounds,
        "featureHeaders": data.feature_headers,
        "classes": classes,
        "featureImportance": importance_json(&data.feature_headers, &importance),
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    }))
}

// ── gradient boosting ───────────────────────────────────────────────────────────────────────

const GB_BINS: usize = 64;

struct Binning {
    binned: Vec<Vec<i32>>,
    edges: Vec<Option<Vec<f64>>>,
    categories: Vec<Option<Vec<String>>>,
}

fn bin_features(rows: &[Vec<Feature>], is_numeric: &[bool]) -> Binning {
    let mut b = Binning { binned: Vec::new(), edges: Vec::new(), categories: Vec::new() };
    for j in 0..is_numeric.len() {
        // Int16Array, as the script keeps a column's bins.
        let mut column = vec![0i32; rows.len()];
        if is_numeric[j] {
            let mut present: Vec<f64> = rows.iter().filter_map(|r| r[j].num()).collect();
            present.sort_by(|a, c| (a - c).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
            let mut cuts: Vec<f64> = Vec::new();
            if !present.is_empty() {
                let mut distinct = vec![present[0]];
                for v in &present[1..] {
                    if *v != *distinct.last().unwrap() {
                        distinct.push(*v);
                    }
                }
                if distinct.len() <= GB_BINS {
                    cuts.extend_from_slice(&distinct[..distinct.len() - 1]);
                } else {
                    for k in 1..GB_BINS {
                        let v = present[(present.len() - 1).min((k * present.len()) / GB_BINS)];
                        if cuts.last().map(|l| v > *l).unwrap_or(true) {
                            cuts.push(v);
                        }
                    }
                }
            }
            for (i, r) in rows.iter().enumerate() {
                let Some(v) = r[j].num() else {
                    column[i] = -1;
                    continue;
                };
                let (mut lo, mut hi) = (0usize, cuts.len());
                while lo < hi {
                    let mid = (lo + hi) >> 1;
                    if v <= cuts[mid] { hi = mid } else { lo = mid + 1 }
                }
                column[i] = i32::from(lo as i16);
            }
            b.edges.push(Some(cuts));
            b.categories.push(None);
        } else {
            let mut names: Vec<String> = Vec::new();
            for (i, r) in rows.iter().enumerate() {
                if r[j].is_missing() {
                    column[i] = -1;
                    continue;
                }
                let key = r[j].key();
                let at = match names.iter().position(|n| *n == key) {
                    Some(p) => p,
                    None => {
                        names.push(key);
                        names.len() - 1
                    }
                };
                column[i] = i32::from(at as i16);
            }
            b.edges.push(None);
            b.categories.push(Some(names));
        }
        b.binned.push(column);
    }
    b
}

struct GbOpts {
    max_depth: usize,
    min_leaf: usize,
    l2: f64,
    min_gain: f64,
}

#[derive(Clone)]
enum GbNode {
    Leaf { value: f64, samples: usize },
    Split { numeric: bool, feature: usize, gain: f64, samples: usize, value: f64, threshold: f64, children: JsMap<GbNode> },
}

impl GbNode {
    fn samples(&self) -> usize {
        match self {
            GbNode::Leaf { samples, .. } | GbNode::Split { samples, .. } => *samples,
        }
    }

    fn to_json(&self) -> Value {
        match self {
            GbNode::Leaf { value, samples } => json!({ "leaf": true, "prediction": num(*value), "value": num(*value), "samples": samples }),
            GbNode::Split { numeric, feature, gain, samples, value, threshold, children } => {
                let mut o = Map::new();
                o.insert("leaf".into(), Value::Bool(false));
                o.insert("type".into(), Value::String(if *numeric { "numeric" } else { "categorical" }.into()));
                o.insert("featureIdx".into(), json!(feature));
                o.insert("gain".into(), num(*gain));
                o.insert("samples".into(), json!(samples));
                o.insert("value".into(), num(*value));
                o.insert("children".into(), Value::Object(children.iter().map(|(k, c)| (k.clone(), c.to_json())).collect()));
                if *numeric {
                    o.insert("threshold".into(), num(*threshold));
                }
                Value::Object(o)
            }
        }
    }
}

fn gb_largest(children: &JsMap<GbNode>) -> Option<&GbNode> {
    let mut best: Option<&GbNode> = None;
    let mut size: i64 = -1;
    for c in children.values() {
        if c.samples() as i64 > size {
            size = c.samples() as i64;
            best = Some(c);
        }
    }
    best
}

fn leaf_value(node: &GbNode, row: &[Feature]) -> f64 {
    let mut at = node;
    loop {
        match at {
            GbNode::Leaf { value, .. } => return *value,
            GbNode::Split { numeric, feature, threshold, children, .. } => {
                let v = &row[*feature];
                let next = if v.is_missing() {
                    gb_largest(children)
                } else if *numeric {
                    children.get(if v.num().map(|x| x <= *threshold).unwrap_or(false) { "le" } else { "gt" })
                } else {
                    children.get(&v.key()).or_else(|| gb_largest(children))
                };
                match next {
                    Some(n) => at = n,
                    None => return f64::NAN,
                }
            }
        }
    }
}

fn grow_tree(b: &Binning, grad: &[f64], hess: &[f64], idx: Vec<usize>, depth: usize, o: &GbOpts) -> GbNode {
    let (mut g, mut h) = (0.0, 0.0);
    for &i in &idx {
        g += grad[i];
        h += hess[i];
    }
    let leaf = |n: usize| GbNode::Leaf { value: -g / (h + o.l2), samples: n };
    if depth >= o.max_depth || idx.len() < 2 * o.min_leaf {
        return leaf(idx.len());
    }
    // (gain, feature, numeric, threshold)
    let mut best: Option<(f64, usize, bool, f64)> = None;
    for j in 0..b.binned.len() {
        let bins = match (&b.edges[j], &b.categories[j]) {
            (Some(e), _) => e.len() + 1,
            (None, Some(c)) => c.len(),
            _ => 0,
        };
        if bins < 2 {
            continue;
        }
        let (mut gs, mut hs, mut cs) = (vec![0.0; bins], vec![0.0; bins], vec![0usize; bins]);
        let (mut gm, mut hm, mut cm) = (0.0, 0.0, 0usize);
        let col = &b.binned[j];
        for &i in &idx {
            let bin = col[i];
            if bin < 0 {
                gm += grad[i];
                hm += hess[i];
                cm += 1;
            } else {
                gs[bin as usize] += grad[i];
                hs[bin as usize] += hess[i];
                cs[bin as usize] += 1;
            }
        }
        let (gn, hn, cn) = (g - gm, h - hm, idx.len() - cm);
        if cn < 2 * o.min_leaf {
            continue;
        }
        let parent = (gn * gn) / (hn + o.l2);
        if let Some(edges) = &b.edges[j] {
            let (mut gl, mut hl, mut cl) = (0.0, 0.0, 0usize);
            for k in 0..bins - 1 {
                gl += gs[k];
                hl += hs[k];
                cl += cs[k];
                if cs[k] == 0 || cl < o.min_leaf || cn - cl < o.min_leaf {
                    continue;
                }
                let gain = (gl * gl) / (hl + o.l2) + ((gn - gl) * (gn - gl)) / (hn - hl + o.l2) - parent;
                if gain > o.min_gain && best.map(|b| gain > b.0).unwrap_or(true) {
                    best = Some((gain, j, true, edges[k]));
                }
            }
        } else {
            let (mut total, mut used) = (0.0, 0usize);
            for k in 0..bins {
                if cs[k] >= o.min_leaf {
                    total += (gs[k] * gs[k]) / (hs[k] + o.l2);
                    used += 1;
                }
            }
            if used < 2 {
                continue;
            }
            let gain = total - parent - o.min_gain * (used - 1) as f64;
            if gain > o.min_gain && best.map(|b| gain > b.0).unwrap_or(true) {
                best = Some((gain, j, false, 0.0));
            }
        }
    }
    let Some((gain, j, numeric, threshold)) = best else { return leaf(idx.len()) };
    let col = &b.binned[j];
    let value = -g / (h + o.l2);
    let samples = idx.len();
    let mut children = JsMap::new();
    if numeric {
        let edges = b.edges[j].as_ref().expect("numeric");
        let cut = edges.iter().position(|e| *e == threshold).map(|p| p as i32).unwrap_or(-1);
        let (mut le, mut gt, mut missing) = (Vec::new(), Vec::new(), Vec::new());
        for &i in &idx {
            let bin = col[i];
            if bin < 0 {
                missing.push(i);
            } else if bin <= cut {
                le.push(i);
            } else {
                gt.push(i);
            }
        }
        if le.len() >= gt.len() { le.extend(missing) } else { gt.extend(missing) }
        children.insert("le".into(), grow_tree(b, grad, hess, le, depth + 1, o));
        children.insert("gt".into(), grow_tree(b, grad, hess, gt, depth + 1, o));
    } else {
        let mut groups: Vec<(i32, Vec<usize>)> = Vec::new();
        let mut missing = Vec::new();
        for &i in &idx {
            let bin = col[i];
            if bin < 0 {
                missing.push(i);
                continue;
            }
            match groups.iter_mut().find(|(b, _)| *b == bin) {
                Some((_, g)) => g.push(i),
                None => groups.push((bin, vec![i])),
            }
        }
        let small: Vec<usize> = groups.iter().filter(|(_, g)| g.len() < o.min_leaf).flat_map(|(_, g)| g.clone()).collect();
        let mut kept: Vec<(i32, Vec<usize>)> = groups.into_iter().filter(|(_, g)| g.len() >= o.min_leaf).collect();
        let mut largest = 0;
        for (k, (_, g)) in kept.iter().enumerate() {
            if g.len() > kept[largest].1.len() {
                largest = k;
            }
        }
        if let Some((_, g)) = kept.get_mut(largest) {
            g.extend(missing);
            g.extend(small);
        }
        let names = b.categories[j].as_ref().expect("categorical");
        for (bin, g) in kept {
            children.insert(names[bin as usize].clone(), grow_tree(b, grad, hess, g, depth + 1, o));
        }
    }
    GbNode::Split { numeric, feature: j, gain, samples, value, threshold, children }
}

fn gb_importance(node: &GbNode, importance: &mut JsMap<f64>) {
    if let GbNode::Split { feature, gain, children, .. } = node {
        *importance.entry_or(&feature.to_string(), || 0.0) += gain;
        for c in children.values() {
            gb_importance(c, importance);
        }
    }
}

fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z).exp())
}

fn softmax(scores: &[f64]) -> Vec<f64> {
    let m = scores.iter().fold(f64::NEG_INFINITY, |a, b| a.max(*b));
    let e: Vec<f64> = scores.iter().map(|s| (s - m).exp()).collect();
    let t = e.iter().fold(0.0, |a, b| a + b);
    e.iter().map(|v| v / t).collect()
}

#[derive(PartialEq, Clone, Copy)]
enum Loss {
    Squared,
    Logistic,
    Softmax,
}

pub fn gradient_boosting(data: &MixedData, params: &Params, rng: &mut Rng) -> Value {
    let regression = params.str("taskType") == Some("regression");
    let num_trees = params.num_or("numTrees", 100.0).floor().max(1.0) as usize;
    let lr = { let v = params.number("learningRate"); if v > 0.0 { v } else { 0.1 } };
    let max_depth = params.num_or("maxDepth", 3.0).floor().max(1.0) as usize;
    let min_leaf = params.num_or("minSamplesLeaf", 5.0).floor().max(1.0) as usize;
    let l2 = {
        let raw = params.raw("l2");
        let v = params.number("l2");
        let blank = matches!(raw, None) || matches!(raw, Some(Value::String(s)) if s.is_empty());
        if v >= 0.0 && !blank { v } else { 1.0 }
    };
    let subsample = { let v = params.number("subsample"); if v > 0.0 && v <= 1.0 { v } else { 1.0 } };
    let early = params.num_or("earlyStopping", 0.0).floor().max(0.0) as usize;
    let o = GbOpts { max_depth, min_leaf, l2, min_gain: 1e-9 };

    let x_train = data.x(&data.parts.train);
    let y_train = data.y(&data.parts.train);
    let x_val = data.x(&data.parts.val);
    let y_val = data.y(&data.parts.val);
    let x_test = data.x(&data.parts.test);
    let y_test = data.y(&data.parts.test);
    let classes = if regression { Vec::new() } else { classes_of(&y_train) };
    let k_count = if regression || classes.len() == 2 { 1 } else { classes.len() };
    let loss_kind = if regression { Loss::Squared } else if k_count == 1 { Loss::Logistic } else { Loss::Softmax };
    let as_targets = |labels: &[Label]| -> Vec<Vec<f64>> {
        labels
            .iter()
            .map(|l| match loss_kind {
                Loss::Squared => vec![l.value()],
                Loss::Logistic => vec![if classes.get(1).map(String::as_str) == Some(l.class()) { 1.0 } else { 0.0 }],
                Loss::Softmax => classes.iter().map(|c| if c == l.class() { 1.0 } else { 0.0 }).collect(),
            })
            .collect()
    };
    let t_train = as_targets(&y_train);
    let n = x_train.len();
    let nf = n as f64;
    let mut initial: Vec<f64> = Vec::new();
    match loss_kind {
        Loss::Squared => initial.push(t_train.iter().fold(0.0, |s, t| s + t[0]) / nf),
        Loss::Logistic => {
            let p = (1.0 - 1e-6f64).min(1e-6f64.max(t_train.iter().fold(0.0, |s, t| s + t[0]) / nf));
            initial.push((p / (1.0 - p)).ln());
        }
        Loss::Softmax => {
            let logs: Vec<f64> = (0..classes.len()).map(|k| 1e-6f64.max(t_train.iter().fold(0.0, |s, t| s + t[k]) / nf).ln()).collect();
            let centre = logs.iter().fold(0.0, |a, b| a + b) / k_count as f64;
            initial.extend(logs.iter().map(|l| l - centre));
        }
    }
    let binning = bin_features(&x_train, &data.is_numeric);
    let loss = |f: &[Vec<f64>], t: &[Vec<f64>]| -> f64 {
        let mut s = 0.0;
        for i in 0..f.len() {
            match loss_kind {
                Loss::Squared => s += (f[i][0] - t[i][0]) * (f[i][0] - t[i][0]),
                Loss::Logistic => {
                    let p = (1.0 - 1e-12f64).min(1e-12f64.max(sigmoid(f[i][0])));
                    s -= t[i][0] * p.ln() + (1.0 - t[i][0]) * (1.0 - p).ln();
                }
                Loss::Softmax => {
                    let p = softmax(&f[i]);
                    let at = t[i].iter().position(|v| *v == 1.0);
                    s -= (match at { None => 1e-12, Some(a) => 1e-12f64.max(p[a]) }).ln();
                }
            }
        }
        s / f.len() as f64
    };

    let mut fit_idx: Vec<usize> = (0..n).collect();
    let mut stop_rows: Vec<Vec<Feature>> = x_val.clone();
    let mut stop_target = as_targets(&y_val);
    if early > 0 && stop_rows.is_empty() {
        let mut order = fit_idx.clone();
        for i in (1..order.len()).rev() {
            let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
            order.swap(i, j);
        }
        let held: Vec<usize> = order[..1usize.max(n / 10).min(order.len())].to_vec();
        stop_rows = held.iter().map(|&i| x_train[i].clone()).collect();
        stop_target = held.iter().map(|&i| t_train[i].clone()).collect();
        fit_idx.retain(|i| !held.contains(i));
    }

    let mut f_train: Vec<Vec<f64>> = (0..n).map(|_| initial.clone()).collect();
    let mut grad = vec![0.0; n];
    let mut hess = vec![0.0; n];
    let mut trees: Vec<Vec<GbNode>> = Vec::new();
    let mut history: Vec<f64> = Vec::new();
    let (mut best_round, mut best_loss) = (0usize, f64::INFINITY);
    let mut stop_f: Vec<Vec<f64>> = stop_rows.iter().map(|_| initial.clone()).collect();
    for round in 0..num_trees {
        let mut rows = fit_idx.clone();
        if subsample < 1.0 {
            rows = fit_idx.iter().copied().filter(|_| rng.next() < subsample).collect();
        }
        if rows.len() < 2 * o.min_leaf {
            rows = fit_idx.clone();
        }
        let mut round_trees = Vec::new();
        for k in 0..k_count {
            for &i in &fit_idx {
                match loss_kind {
                    Loss::Squared => {
                        grad[i] = f_train[i][0] - t_train[i][0];
                        hess[i] = 1.0;
                    }
                    Loss::Logistic => {
                        let p = sigmoid(f_train[i][0]);
                        grad[i] = p - t_train[i][0];
                        hess[i] = (p * (1.0 - p)).max(1e-6);
                    }
                    Loss::Softmax => {
                        let p = softmax(&f_train[i])[k];
                        grad[i] = p - t_train[i][k];
                        hess[i] = ((k_count as f64 / (k_count as f64 - 1.0)) * p * (1.0 - p)).max(1e-6);
                    }
                }
            }
            round_trees.push(grow_tree(&binning, &grad, &hess, rows.clone(), 0, &o));
        }
        trees.push(round_trees);
        let round_trees = trees.last().expect("just pushed");
        for &i in &fit_idx {
            for k in 0..k_count {
                f_train[i][k] += lr * leaf_value(&round_trees[k], &x_train[i]);
            }
        }
        if early > 0 && !stop_rows.is_empty() {
            for (i, row) in stop_rows.iter().enumerate() {
                for k in 0..k_count {
                    stop_f[i][k] += lr * leaf_value(&round_trees[k], row);
                }
            }
            let current = loss(&stop_f, &stop_target);
            history.push(current);
            if current < best_loss - 1e-12 {
                best_loss = current;
                best_round = round + 1;
            } else if round + 1 - best_round >= early {
                // No better validation loss for `early` rounds: stop here.
                break;
            }
        }
    }
    if early > 0 && best_round > 0 && best_round < trees.len() {
        trees.truncate(best_round);
    }
    let mut importance = JsMap::new();
    for round in &trees {
        for t in round {
            gb_importance(t, &mut importance);
        }
    }
    let margins: Vec<Vec<f64>> = x_test
        .iter()
        .map(|row| {
            let mut f = initial.clone();
            for round in &trees {
                for k in 0..k_count {
                    f[k] += lr * leaf_value(&round[k], row);
                }
            }
            f
        })
        .collect();
    let trees_json: Vec<Value> = trees.iter().map(|r| Value::Array(r.iter().map(GbNode::to_json).collect())).collect();
    let loss_name = match loss_kind { Loss::Squared => "squared", Loss::Logistic => "logistic", Loss::Softmax => "softmax" };
    let early_json = if early > 0 { json!({ "patience": early, "bestRound": best_round, "validationLoss": num(best_loss), "history": nums(&history) }) } else { Value::Null };
    let mut model = json!({ "encoding": { "mode": "mixed", "headers": data.feature_headers, "isNumeric": data.is_numeric }, "loss": loss_name, "initial": nums(&initial), "learningRate": num(lr), "trees": trees_json, "rounds": trees.len(), "earlyStopping": early_json });
    let importance_json = importance_json(&data.feature_headers, &importance);
    if regression {
        let pred: Vec<f64> = margins.iter().map(|f| f[0]).collect();
        let truth: Vec<f64> = y_test.iter().map(Label::value).collect();
        let m = metrics::regression(&truth, &pred);
        return json!({
            "kind": "regression",
            "algorithm": "gradient_boosting",
            "model": model,
            "numTrees": trees.len(),
            "featureHeaders": data.feature_headers,
            "featureImportance": importance_json,
            "metrics": m.json(),
            "actual": nums(&truth),
            "predicted": nums(&pred),
        });
    }
    let predicted: Vec<Value> = margins
        .iter()
        .map(|f| {
            if k_count == 1 {
                return if sigmoid(f[0]) >= 0.5 { class_value(&classes, 1) } else { class_value(&classes, 0) };
            }
            let mut b = 0;
            for (k, v) in f.iter().enumerate() {
                if *v > f[b] {
                    b = k;
                }
            }
            class_value(&classes, b)
        })
        .collect();
    let y_pred: Vec<String> = predicted.iter().map(value_class).collect();
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let result = metrics::multiclass(&truth, &y_pred, &classes);
    model["classes"] = json!(classes);
    json!({
        "kind": "classification",
        "algorithm": "gradient_boosting",
        "model": model,
        "testPredictions": predicted,
        "numTrees": trees.len(),
        "featureHeaders": data.feature_headers,
        "classes": classes,
        "featureImportance": importance_json,
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    })
}
