//! Support vector machines (`buildSVMCode`) and density estimation (`DENSITY_HELPERS`), as classicalCodeGenerator.ts
//! writes them.

use serde_json::{json, Value};

use super::data::{classes_of, NumericData, UnsupervisedData};
use super::{metrics, nums, num, Params};

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).fold(0.0, |s, (x, w)| s + x * w)
}

struct Svm {
    kernel: &'static str,
    lambda: f64,
    lr: f64,
    iterations: usize,
    gamma: f64,
    degree: f64,
}

struct Trained {
    weights: Vec<f64>,
    bias: f64,
    loss: Vec<f64>,
    support: usize,
    vectors: Vec<Vec<f64>>,
    coefs: Vec<f64>,
}

impl Svm {
    fn kernel(&self, a: &[f64], b: &[f64]) -> f64 {
        if self.kernel == "rbf" {
            let mut sq = 0.0;
            for j in 0..a.len() {
                let d = a[j] - b[j];
                sq += d * d;
            }
            return (-self.gamma * sq).exp();
        }
        let mut d = 0.0;
        for j in 0..a.len() {
            d += a[j] * b[j];
        }
        super::js::js_pow(self.gamma * d + 1.0, self.degree)
    }

    fn report_every(&self, iter: usize) -> bool {
        iter % (self.iterations / 10).max(1) == 0 || iter == self.iterations - 1
    }

    fn train_linear(&self, x: &[Vec<f64>], y: &[f64]) -> Trained {
        let dims = x.first().map(|r| r.len()).unwrap_or(0);
        let m = x.len() as f64;
        let mut w = vec![0.0; dims];
        let mut bias = 0.0;
        let mut loss = Vec::new();
        let hinge_loss = |w: &[f64], b: f64| -> f64 {
            let reg = 0.5 * self.lambda * w.iter().fold(0.0, |s, v| s + v * v);
            let hinge = x.iter().enumerate().fold(0.0, |s, (i, row)| s + (1.0 - y[i] * (b + dot(row, w))).max(0.0)) / m;
            reg + hinge
        };
        for iter in 0..self.iterations {
            let violates: Vec<bool> = x.iter().enumerate().map(|(i, row)| y[i] * (bias + dot(row, &w)) < 1.0).collect();
            let grad: Vec<f64> = w
                .iter()
                .enumerate()
                .map(|(j, wj)| {
                    let hinge = x.iter().enumerate().fold(0.0, |s, (i, row)| s + if violates[i] { -y[i] * row[j] } else { 0.0 }) / m;
                    self.lambda * wj + hinge
                })
                .collect();
            let grad_bias = x.iter().enumerate().fold(0.0, |s, (i, _)| s + if violates[i] { -y[i] } else { 0.0 }) / m;
            w = w.iter().zip(&grad).map(|(wj, g)| wj - self.lr * g).collect();
            bias -= self.lr * grad_bias;
            if self.report_every(iter) {
                loss.push(hinge_loss(&w, bias));
            }
        }
        let support = x.iter().enumerate().filter(|(i, row)| y[*i] * (bias + dot(row, &w)) < 1.0 + 1e-6).count();
        Trained { weights: w, bias, loss, support, vectors: Vec::new(), coefs: Vec::new() }
    }

    fn train_kernel(&self, x: &[Vec<f64>], y: &[f64], k: &[Vec<f64>]) -> Trained {
        let m = x.len();
        let c = 1.0 / self.lambda.max(1e-8);
        let mut alpha = vec![0.0; m];
        let mut loss = Vec::new();
        for iter in 0..self.iterations {
            for kk in 0..m {
                let mut sum = 0.0;
                for i in 0..m {
                    sum += alpha[i] * y[i] * k[kk][i];
                }
                let grad = 1.0 - y[kk] * sum;
                alpha[kk] = c.min(0.0f64.max(alpha[kk] + self.lr * grad));
            }
            if self.report_every(iter) {
                let mut dual = alpha.iter().fold(0.0, |s, a| s + a);
                for i in 0..m {
                    for j in 0..m {
                        dual -= 0.5 * alpha[i] * alpha[j] * y[i] * y[j] * k[i][j];
                    }
                }
                loss.push(dual);
            }
        }
        let sv: Vec<usize> = (0..m).filter(|&i| alpha[i] > 1e-6).collect();
        let free: Vec<usize> = sv.iter().copied().filter(|&i| alpha[i] < c - 1e-6).collect();
        let bias_idx = if free.is_empty() { &sv } else { &free };
        let raw = |i: usize| sv.iter().fold(0.0, |s, &j| s + alpha[j] * y[j] * k[i][j]);
        let bias = if bias_idx.is_empty() { 0.0 } else { bias_idx.iter().fold(0.0, |s, &i| s + (y[i] - raw(i))) / bias_idx.len() as f64 };
        Trained { weights: Vec::new(), bias, loss, support: sv.len(), vectors: sv.iter().map(|&j| x[j].clone()).collect(), coefs: sv.iter().map(|&j| alpha[j] * y[j]).collect() }
    }

    fn score(&self, t: &Trained, row: &[f64]) -> f64 {
        if self.kernel == "linear" {
            return t.bias + dot(row, &t.weights);
        }
        let mut s = t.bias;
        for (v, c) in t.vectors.iter().zip(&t.coefs) {
            // alpha[j] * ySigned[j] * kernelFn(X_train[j], row), multiplied in that order.
            s += c * self.kernel(v, row);
        }
        s
    }
}

pub fn svm(data: &NumericData, params: &Params) -> Value {
    let lambda = params.num_or("regStrength", 0.01);
    let lr = params.num_or("learningRate", 0.01);
    let iterations = params.num_or("iterations", 1000.0).floor().max(1.0) as usize;
    let kernel = match params.str("kernel") {
        Some("rbf") => "rbf",
        Some("poly") => "poly",
        _ => "linear",
    };
    let gamma_config = params.num_or("gamma", 0.0);
    let degree = params.num_or("degree", 3.0).floor().max(1.0);
    let width = data.feature_headers.len();
    let gamma = if gamma_config != 0.0 { gamma_config } else { 1.0 / (width.max(1) as f64) };
    let s = Svm { kernel, lambda, lr, iterations, gamma, degree };

    let x_train = data.x(&data.parts.train);
    let y_train = data.y(&data.parts.train);
    let x_test = data.x(&data.parts.test);
    let y_test = data.y(&data.parts.test);
    let classes = classes_of(&y_train);
    let gram: Vec<Vec<f64>> = if kernel == "linear" {
        Vec::new()
    } else {
        let m = x_train.len();
        let mut g = vec![vec![0.0; m]; m];
        for i in 0..m {
            for j in 0..=i {
                let v = s.kernel(&x_train[i], &x_train[j]);
                g[i][j] = v;
                g[j][i] = v;
            }
        }
        g
    };
    let train = |signed: &[f64]| if kernel == "linear" { s.train_linear(&x_train, signed) } else { s.train_kernel(&x_train, signed, &gram) };
    let class_value = |i: usize| classes.get(i).map(|c| Value::String(c.clone())).unwrap_or(Value::Null);
    let truth: Vec<String> = y_test.iter().map(|l| l.class().to_string()).collect();
    let encoding = json!({ "mode": "numeric", "headers": data.feature_headers });

    if classes.len() <= 2 {
        let second = classes.get(1).cloned();
        let signed: Vec<f64> = y_train.iter().map(|l| if second.as_deref() == Some(l.class()) { 1.0 } else { -1.0 }).collect();
        let model = train(&signed);
        let predicted: Vec<Value> = x_test.iter().map(|r| if s.score(&model, r) >= 0.0 { class_value(1) } else { class_value(0) }).collect();
        let y_pred: Vec<String> = predicted.iter().map(|v| v.as_str().unwrap_or("null").to_string()).collect();
        let result = metrics::multiclass(&truth, &y_pred, &classes);
        let model_json = if kernel == "linear" {
            json!({ "encoding": encoding, "classes": classes, "kernel": kernel, "weights": nums(&model.weights), "bias": num(model.bias) })
        } else {
            json!({ "encoding": encoding, "classes": classes, "kernel": kernel, "gamma": num(gamma), "degree": num(degree), "bias": num(model.bias), "vectors": model.vectors.iter().map(|v| nums(v)).collect::<Vec<_>>(), "coefs": nums(&model.coefs) })
        };
        let mut out = json!({
            "kind": "classification",
            "algorithm": if kernel == "linear" { "svm".to_string() } else { format!("svm_{kernel}") },
            "model": model_json,
            "testPredictions": predicted,
            "bias": num(model.bias),
            "featureHeaders": data.feature_headers,
            "classes": classes,
            "supportVectorCount": model.support,
            "confusionMatrix": result.matrix,
            "metrics": result.metrics_json(),
            "lossHistory": nums(&model.loss),
        });
        if kernel == "linear" {
            out["weights"] = nums(&model.weights);
        }
        return out;
    }

    let models: Vec<(String, Trained)> = classes
        .iter()
        .map(|cls| {
            let signed: Vec<f64> = y_train.iter().map(|l| if l.class() == cls { 1.0 } else { -1.0 }).collect();
            (cls.clone(), train(&signed))
        })
        .collect();
    let predicted: Vec<String> = x_test
        .iter()
        .map(|r| {
            let scores: Vec<f64> = models.iter().map(|(_, m)| s.score(m, r)).collect();
            let mut best = 0;
            for i in 1..scores.len() {
                if scores[i] > scores[best] {
                    best = i;
                }
            }
            classes[best].clone()
        })
        .collect();
    let result = metrics::multiclass(&truth, &predicted, &classes);
    let (model_json, by_class) = if kernel == "linear" {
        (
            json!({ "encoding": encoding, "classes": classes, "kernel": kernel, "byClass": models.iter().map(|(c, m)| json!({ "class": c, "weights": nums(&m.weights), "bias": num(m.bias) })).collect::<Vec<_>>() }),
            models.iter().map(|(c, m)| json!({ "class": c, "weights": nums(&m.weights), "bias": num(m.bias), "supportVectorCount": m.support })).collect::<Vec<_>>(),
        )
    } else {
        (
            json!({ "encoding": encoding, "classes": classes, "kernel": kernel, "gamma": num(gamma), "degree": num(degree), "byClass": models.iter().map(|(c, m)| json!({ "class": c, "bias": num(m.bias), "vectors": m.vectors.iter().map(|v| nums(v)).collect::<Vec<_>>(), "coefs": nums(&m.coefs) })).collect::<Vec<_>>() }),
            models.iter().map(|(c, m)| json!({ "class": c, "bias": num(m.bias), "supportVectorCount": m.support })).collect::<Vec<_>>(),
        )
    };
    json!({
        "kind": "classification",
        "algorithm": if kernel == "linear" { "svm_ovr".to_string() } else { format!("svm_{kernel}_ovr") },
        "model": model_json,
        "testPredictions": predicted,
        "classes": classes,
        "modelsByClass": by_class,
        "featureHeaders": data.feature_headers,
        "confusionMatrix": result.matrix,
        "metrics": result.metrics_json(),
    })
}

// ── density estimation ──────────────────────────────────────────────────────────────────────

pub fn density(data: &UnsupervisedData, params: &Params) -> Value {
    let parzen = params.str("method") == Some("parzen");
    let percentile = params.num_or("epsilonPercentile", 5.0).max(0.1).min(50.0);
    let bandwidth = params.num_or("bandwidth", 1.0).max(0.001);
    let x = &data.x;
    let dims = x.first().map(|r| r.len()).unwrap_or(0);
    let ln2pi = (2.0 * std::f64::consts::PI).ln();
    let (means, vars): (Vec<f64>, Vec<f64>) = if parzen {
        (Vec::new(), Vec::new())
    } else {
        (0..dims)
            .map(|j| {
                let vals: Vec<f64> = x.iter().map(|r| r[j]).collect();
                let mean = vals.iter().fold(0.0, |s, v| s + v) / vals.len() as f64;
                let var = vals.iter().fold(0.0, |s, v| s + (v - mean).powi(2)) / vals.len() as f64;
                (mean, var.max(1e-9))
            })
            .unzip()
    };
    let log_density = |row: &[f64]| -> f64 {
        if !parzen {
            let mut lp = 0.0;
            for j in 0..row.len() {
                lp += -0.5 * (2.0 * std::f64::consts::PI * vars[j]).ln() - (row[j] - means[j]).powi(2) / (2.0 * vars[j]);
            }
            return lp;
        }
        let terms: Vec<f64> = x
            .iter()
            .map(|xi| {
                let mut s = 0.0;
                for j in 0..row.len() {
                    let u = (row[j] - xi[j]) / bandwidth;
                    s += -0.5 * ln2pi - 0.5 * u * u;
                }
                s
            })
            .collect();
        let max = terms.iter().fold(f64::NEG_INFINITY, |a, b| a.max(*b));
        let sum = terms.iter().fold(0.0, |s, l| s + (l - max).exp());
        max + sum.ln() - (x.len() as f64).ln() - row.len() as f64 * bandwidth.ln()
    };
    let logs: Vec<f64> = x.iter().map(|r| log_density(r)).collect();
    let mut sorted = logs.clone();
    sorted.sort_by(|a, b| (a - b).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal));
    let idx = 0usize.max((sorted.len() - 1).min(((percentile / 100.0) * sorted.len() as f64).floor() as usize));
    let epsilon = sorted[idx];
    let anomaly: Vec<bool> = logs.iter().map(|l| *l < epsilon).collect();
    let mut out = json!({
        "kind": "density_estimation",
        "algorithm": if parzen { "parzen_window" } else { "gaussian_fit" },
        "featureHeaders": data.feature_headers,
        "logDensities": nums(&logs),
        "isAnomaly": anomaly,
        "anomalyCount": anomaly.iter().filter(|a| **a).count(),
        "logEpsilon": num(epsilon),
    });
    if parzen {
        out["bandwidth"] = num(bandwidth);
    } else {
        out["gaussianParams"] = json!({ "means": nums(&means), "vars": nums(&vars) });
    }
    out
}
