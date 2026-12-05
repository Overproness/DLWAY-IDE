//! `multiclassMetrics` and `regressionMetrics` from classicalCodeGenerator.ts, summed in the same order.

use serde_json::{json, Value};

use super::num;

pub struct Multiclass {
    pub matrix: Vec<Vec<u64>>,
    pub accuracy: f64,
    pub per_class: Vec<Value>,
    pub macro_precision: f64,
    pub macro_recall: f64,
    pub macro_f1: f64,
}

pub fn multiclass(y_true: &[String], y_pred: &[String], classes: &[String]) -> Multiclass {
    let k = classes.len();
    let index = |c: &str| classes.iter().position(|x| x == c);
    let mut matrix = vec![vec![0u64; k]; k];
    for (t, p) in y_true.iter().zip(y_pred) {
        if let (Some(ti), Some(pi)) = (index(t), index(p)) {
            matrix[ti][pi] += 1;
        }
    }
    let correct: u64 = (0..k).map(|i| matrix[i][i]).sum();
    let accuracy = if y_true.is_empty() { 0.0 } else { correct as f64 / y_true.len() as f64 };
    let mut precisions = Vec::new();
    let mut recalls = Vec::new();
    let mut f1s = Vec::new();
    let per_class = classes
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let tp = matrix[i][i] as f64;
            let fp: f64 = (0..k).filter(|&r| r != i).map(|r| matrix[r][i] as f64).sum();
            let fn_: f64 = (0..k).filter(|&c| c != i).map(|c| matrix[i][c] as f64).sum();
            let support: u64 = matrix[i].iter().sum();
            let precision = if tp + fp > 0.0 { tp / (tp + fp) } else { 0.0 };
            let recall = if tp + fn_ > 0.0 { tp / (tp + fn_) } else { 0.0 };
            let f1 = if precision + recall > 0.0 { (2.0 * precision * recall) / (precision + recall) } else { 0.0 };
            precisions.push(precision);
            recalls.push(recall);
            f1s.push(f1);
            json!({ "class": c, "precision": num(precision), "recall": num(recall), "f1": num(f1), "support": support })
        })
        .collect();
    let mean = |v: &[f64]| v.iter().fold(0.0, |s, x| s + x) / (k.max(1) as f64);
    Multiclass { matrix, accuracy, per_class, macro_precision: mean(&precisions), macro_recall: mean(&recalls), macro_f1: mean(&f1s) }
}

impl Multiclass {
    /// `{ accuracy, macroPrecision, macroRecall, macroF1, perClass }`.
    pub fn metrics_json(&self) -> Value {
        json!({ "accuracy": num(self.accuracy), "macroPrecision": num(self.macro_precision), "macroRecall": num(self.macro_recall), "macroF1": num(self.macro_f1), "perClass": self.per_class })
    }
}

pub struct Regression {
    pub mae: f64,
    pub mse: f64,
    pub rmse: f64,
    pub r2: f64,
}

pub fn regression(y_true: &[f64], y_pred: &[f64]) -> Regression {
    let n = y_true.len() as f64;
    let mean = y_true.iter().fold(0.0, |s, v| s + v) / n;
    let mae = y_true.iter().zip(y_pred).fold(0.0, |s, (v, p)| s + (v - p).abs()) / n;
    let mse = y_true.iter().zip(y_pred).fold(0.0, |s, (v, p)| s + (v - p).powi(2)) / n;
    let rmse = mse.sqrt();
    let ss_res = y_true.iter().zip(y_pred).fold(0.0, |s, (v, p)| s + (v - p).powi(2));
    let ss_tot = y_true.iter().fold(0.0, |s, v| s + (v - mean).powi(2));
    let r2 = if ss_tot > 0.0 { 1.0 - ss_res / ss_tot } else { 0.0 };
    Regression { mae, mse, rmse, r2 }
}

impl Regression {
    pub fn json(&self) -> Value {
        json!({ "mae": num(self.mae), "mse": num(self.mse), "rmse": num(self.rmse), "r2": num(self.r2) })
    }
}
