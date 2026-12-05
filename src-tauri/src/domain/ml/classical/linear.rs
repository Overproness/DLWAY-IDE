//! Linear and logistic regression, as `buildLinearRegressionCode` and `buildLogisticRegressionCode` write them.

use serde_json::{json, Value};

use super::data::{classes_of, NumericData};
use super::js::js_sign;
use super::{metrics, nums, num, Params};

fn mat_transpose(a: &[Vec<f64>]) -> Vec<Vec<f64>> {
    if a.is_empty() {
        return Vec::new();
    }
    (0..a[0].len()).map(|j| a.iter().map(|row| row[j]).collect()).collect()
}

fn dot(row: &[f64], v: &[f64]) -> f64 {
    row.iter().zip(v).fold(0.0, |s, (x, w)| s + x * w)
}

fn mat_mul(a: &[Vec<f64>], b: &[Vec<f64>]) -> Vec<Vec<f64>> {
    let bt = mat_transpose(b);
    a.iter().map(|row| bt.iter().map(|col| dot(row, col)).collect()).collect()
}

fn mat_vec(a: &[Vec<f64>], v: &[f64]) -> Vec<f64> {
    a.iter().map(|row| dot(row, v)).collect()
}

/// Gauss-Jordan with partial pivoting; a column with no pivot keeps its coefficient (0 elimination skipped).
fn solve(a: &[Vec<f64>], b: &[f64]) -> Vec<f64> {
    let n = a.len();
    let mut m: Vec<Vec<f64>> = a.iter().zip(b).map(|(row, bi)| row.iter().copied().chain(std::iter::once(*bi)).collect()).collect();
    for col in 0..n {
        let mut pivot = col;
        for r in col + 1..n {
            if m[r][col].abs() > m[pivot][col].abs() {
                pivot = r;
            }
        }
        m.swap(col, pivot);
        let pv = m[col][col];
        if pv.abs() < 1e-12 {
            continue;
        }
        for k in col..=n {
            m[col][k] /= pv;
        }
        for r in 0..n {
            if r == col {
                continue;
            }
            let factor = m[r][col];
            for k in col..=n {
                m[r][k] -= factor * m[col][k];
            }
        }
    }
    m.iter().map(|row| row[n]).collect()
}

pub fn linear_regression(data: &NumericData, params: &Params) -> Value {
    let gradient = params.str("method") == Some("gradient_descent");
    let lr = params.num_or("learningRate", 0.05);
    let iterations = params.num_or("iterations", 500.0).floor().max(1.0) as usize;
    let x_train = data.x(&data.parts.train);
    let y_train: Vec<f64> = data.y(&data.parts.train).iter().map(|l| l.value()).collect();
    let x_test = data.x(&data.parts.test);
    let y_test: Vec<f64> = data.y(&data.parts.test).iter().map(|l| l.value()).collect();
    let width = data.feature_headers.len();

    let (intercept, coefficients, loss_history) = if !gradient {
        let xb: Vec<Vec<f64>> = x_train.iter().map(|row| std::iter::once(1.0).chain(row.iter().copied()).collect()).collect();
        let xbt = mat_transpose(&xb);
        let xtx = mat_mul(&xbt, &xb);
        let xty = mat_vec(&xbt, &y_train);
        let beta = solve(&xtx, &xty);
        (beta.first().copied().unwrap_or(0.0), beta.get(1..).map(|b| b.to_vec()).unwrap_or_default(), None)
    } else {
        let mut intercept = 0.0;
        let mut coefficients = vec![0.0; width];
        let mut history = Vec::new();
        let m = x_train.len() as f64;
        for _ in 0..iterations {
            let preds: Vec<f64> = x_train.iter().map(|row| intercept + dot(row, &coefficients)).collect();
            let errors: Vec<f64> = preds.iter().zip(&y_train).map(|(p, y)| p - y).collect();
            let loss = errors.iter().fold(0.0, |s, e| s + e * e) / (2.0 * m);
            history.push(loss);
            let grad_intercept = errors.iter().fold(0.0, |s, e| s + e) / m;
            let grad: Vec<f64> = (0..width).map(|j| errors.iter().enumerate().fold(0.0, |s, (i, e)| s + e * x_train[i][j]) / m).collect();
            intercept -= lr * grad_intercept;
            coefficients = coefficients.iter().zip(&grad).map(|(c, g)| c - lr * g).collect();
        }
        (intercept, coefficients, Some(history))
    };
    let y_pred: Vec<f64> = x_test.iter().map(|row| intercept + dot(row, &coefficients)).collect();
    let m = metrics::regression(&y_test, &y_pred);
    json!({
        "kind": "regression",
        "algorithm": "linear_regression",
        "model": { "encoding": { "mode": "numeric", "headers": data.feature_headers }, "intercept": num(intercept), "coefficients": nums(&coefficients) },
        "intercept": num(intercept),
        "coefficients": nums(&coefficients),
        "featureHeaders": data.feature_headers,
        "metrics": m.json(),
        "actual": nums(&y_test),
        "predicted": nums(&y_pred),
        "lossHistory": loss_history.map(|h| nums(&h)).unwrap_or(Value::Null),
    })
}

fn sigmoid(z: f64) -> f64 {
    1.0 / (1.0 + (-z).exp())
}

struct LogReg {
    regularization: String,
    lambda: f64,
    l1_ratio: f64,
    lr: f64,
    iterations: usize,
}

impl LogReg {
    fn cost(&self, x: &[Vec<f64>], y: &[f64], intercept: f64, weights: &[f64]) -> f64 {
        let m = x.len() as f64;
        let mut cost = 0.0;
        for (row, yi) in x.iter().zip(y) {
            let h = sigmoid(intercept + dot(row, weights));
            let hc = (1.0 - 1e-12f64).min(1e-12f64.max(h));
            cost += -(yi * hc.ln() + (1.0 - yi) * (1.0 - hc).ln());
        }
        cost /= m;
        let l2 = || weights.iter().fold(0.0, |s, w| s + w * w);
        let l1 = || weights.iter().fold(0.0, |s, w| s + w.abs());
        match self.regularization.as_str() {
            "l2" => cost += (self.lambda / (2.0 * m)) * l2(),
            "l1" => cost += (self.lambda / m) * l1(),
            "elasticnet" => cost += (self.lambda / m) * (self.l1_ratio * l1() + ((1.0 - self.l1_ratio) / 2.0) * l2()),
            _ => {}
        }
        cost
    }

    /// `trainBinaryLogReg`.
    fn train(&self, x_train: &[Vec<f64>], x_test: &[Vec<f64>], y_train: &[f64], y_test: &[f64], width: usize) -> (f64, Vec<f64>, Vec<f64>, Vec<f64>) {
        let mut intercept = 0.0;
        let mut weights = vec![0.0; width];
        let mut train_loss = Vec::new();
        let mut val_loss = Vec::new();
        let m = x_train.len() as f64;
        for _ in 0..self.iterations {
            let preds: Vec<f64> = x_train.iter().map(|row| sigmoid(intercept + dot(row, &weights))).collect();
            let errors: Vec<f64> = preds.iter().zip(y_train).map(|(p, y)| p - y).collect();
            let grad_intercept = errors.iter().fold(0.0, |s, e| s + e) / m;
            let grad: Vec<f64> = weights
                .iter()
                .enumerate()
                .map(|(j, w)| {
                    let mut g = errors.iter().enumerate().fold(0.0, |s, (i, e)| s + e * x_train[i][j]) / m;
                    match self.regularization.as_str() {
                        "l2" => g += (self.lambda / m) * w,
                        "l1" => g += (self.lambda / m) * js_sign(*w),
                        "elasticnet" => g += (self.lambda / m) * (self.l1_ratio * js_sign(*w) + (1.0 - self.l1_ratio) * w),
                        _ => {}
                    }
                    g
                })
                .collect();
            intercept -= self.lr * grad_intercept;
            weights = weights.iter().zip(&grad).map(|(w, g)| w - self.lr * g).collect();
            let train_cost = self.cost(x_train, y_train, intercept, &weights);
            let val_cost = if x_test.is_empty() { train_cost } else { self.cost(x_test, y_test, intercept, &weights) };
            train_loss.push(train_cost);
            val_loss.push(val_cost);
        }
        (intercept, weights, train_loss, val_loss)
    }
}

pub fn logistic_regression(data: &NumericData, params: &Params) -> Value {
    let regularization = match params.str("regularization") {
        Some(r @ ("l1" | "l2" | "elasticnet")) => r.to_string(),
        _ => "none".to_string(),
    };
    let lambda = params.num_or("regStrength", 0.0);
    let l1_ratio = params.num_or("l1Ratio", 0.5).max(0.0).min(1.0);
    let lr = params.num_or("learningRate", 0.1);
    let iterations = params.num_or("iterations", 1000.0).floor().max(1.0) as usize;
    let threshold = params.num_or("threshold", 0.5).max(0.01).min(0.99);
    let model = LogReg { regularization, lambda, l1_ratio, lr, iterations };

    let x_train = data.x(&data.parts.train);
    let x_test = data.x(&data.parts.test);
    let y_train = data.y(&data.parts.train);
    let y_test = data.y(&data.parts.test);
    let classes = classes_of(&y_train);
    let width = data.feature_headers.len();
    let headers = &data.feature_headers;

    if classes.len() <= 2 {
        let second = classes.get(1).cloned();
        let is_one = |l: &super::data::Label| second.as_deref() == Some(l.class());
        let yb_train: Vec<f64> = y_train.iter().map(|l| if is_one(l) { 1.0 } else { 0.0 }).collect();
        let yb_test: Vec<f64> = y_test.iter().map(|l| if is_one(l) { 1.0 } else { 0.0 }).collect();
        let (intercept, weights, train_loss, val_loss) = model.train(&x_train, &x_test, &yb_train, &yb_test, width);
        let proba: Vec<f64> = x_test.iter().map(|row| sigmoid(intercept + dot(row, &weights))).collect();
        let pred: Vec<u8> = proba.iter().map(|p| u8::from(*p >= threshold)).collect();
        let (mut tp, mut tn, mut fp, mut fn_) = (0u64, 0u64, 0u64, 0u64);
        for (t, p) in yb_test.iter().zip(&pred) {
            match (*t == 1.0, *p == 1) {
                (true, true) => tp += 1,
                (false, false) => tn += 1,
                (false, true) => fp += 1,
                (true, false) => fn_ += 1,
            }
        }
        let (tpf, tnf, fpf, fnf) = (tp as f64, tn as f64, fp as f64, fn_ as f64);
        let accuracy = (tpf + tnf) / (yb_test.len().max(1) as f64);
        let precision = if tpf + fpf > 0.0 { tpf / (tpf + fpf) } else { 0.0 };
        let recall = if tpf + fnf > 0.0 { tpf / (tpf + fnf) } else { 0.0 };
        let f1 = if precision + recall > 0.0 { (2.0 * precision * recall) / (precision + recall) } else { 0.0 };
        let class_json = |i: usize| classes.get(i).map(|c| Value::String(c.clone())).unwrap_or(Value::Null);
        return json!({
            "kind": "classification",
            "algorithm": "logistic_regression",
            "model": { "encoding": { "mode": "numeric", "headers": headers }, "classes": classes, "intercept": num(intercept), "weights": nums(&weights), "threshold": num(threshold) },
            "testPredictions": pred.iter().map(|p| class_json(*p as usize)).collect::<Vec<_>>(),
            "intercept": num(intercept),
            "weights": nums(&weights),
            "featureHeaders": headers,
            "classes": classes,
            "confusionMatrix": { "tp": tp, "tn": tn, "fp": fp, "fn": fn_ },
            "metrics": { "accuracy": num(accuracy), "precision": num(precision), "recall": num(recall), "f1": num(f1) },
            "trainLossHistory": nums(&train_loss),
            "valLossHistory": nums(&val_loss),
        });
    }

    let by_class: Vec<(String, f64, Vec<f64>)> = classes
        .iter()
        .map(|cls| {
            let yb_train: Vec<f64> = y_train.iter().map(|l| if l.class() == cls { 1.0 } else { 0.0 }).collect();
            let yb_test: Vec<f64> = y_test.iter().map(|l| if l.class() == cls { 1.0 } else { 0.0 }).collect();
            let (intercept, weights, _, _) = model.train(&x_train, &x_test, &yb_train, &yb_test, width);
            (cls.clone(), intercept, weights)
        })
        .collect();
    let predict = |row: &Vec<f64>| -> String {
        let probs: Vec<f64> = by_class.iter().map(|(_, b, w)| sigmoid(b + dot(row, w))).collect();
        let mut best = 0;
        for i in 1..probs.len() {
            if probs[i] > probs[best] {
                best = i;
            }
        }
        classes[best].clone()
    };
    let y_pred: Vec<String> = x_test.iter().map(predict).collect();
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let result = metrics::multiclass(&truth, &y_pred, &classes);
    let weights_by_class: Vec<Value> = by_class.iter().map(|(c, b, w)| json!({ "class": c, "intercept": num(*b), "weights": nums(w) })).collect();
    json!({
        "kind": "classification",
        "algorithm": "logistic_regression_ovr",
        "model": { "encoding": { "mode": "numeric", "headers": headers }, "classes": classes, "byClass": weights_by_class },
        "testPredictions": y_pred,
        "classes": classes,
        "weightsByClass": weights_by_class,
        "featureHeaders": headers,
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    })
}
