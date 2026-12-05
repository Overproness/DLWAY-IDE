//! The Model Builder's classical algorithms, natively (docs/native-port/02 section C, decision N-2). The website trains
//! them with scripts written by `components/studio/builder/classicalCodeGenerator.ts`; this is a port of those scripts,
//! with their seeded random generator and JavaScript's arithmetic and key order, so the same rows and settings give the
//! same model and the same report (`dlway.reportMetrics`) on the desktop as on the website.

pub mod boost;
pub mod data;
pub mod js;
pub mod linear;
pub mod metrics;
pub mod other;
pub mod svm;
pub mod tree;

use serde_json::{Map, Value};

use data::{MixedData, NumericData, Records, Target, UnsupervisedData};
use js::{seed_of, Cell, Rng};

/// The scripts' default seed (`DEFAULT_CLASSICAL_SEED`).
pub const DEFAULT_SEED: f64 = 42.0;

/// A number as `JSON.stringify` writes it: NaN and infinities become null.
pub fn num(x: f64) -> Value {
    serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
}

pub fn nums(xs: &[f64]) -> Value {
    Value::Array(xs.iter().map(|x| num(*x)).collect())
}

/// A node's settings (`node.config`), read the way the code generator reads them.
#[derive(Debug, Clone, Default)]
pub struct Params(pub Map<String, Value>);

impl Params {
    pub fn raw(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }

    /// The setting when it is a string.
    pub fn str(&self, key: &str) -> Option<&str> {
        self.0.get(key).and_then(Value::as_str)
    }

    /// `Number(config[key])`.
    pub fn number(&self, key: &str) -> f64 {
        self.0.get(key).map(|v| Cell::from_json(v).to_number()).unwrap_or(f64::NAN)
    }

    /// `Number(config[key]) || fallback`.
    pub fn num_or(&self, key: &str, fallback: f64) -> f64 {
        let n = self.number(key);
        if n.is_nan() || n == 0.0 { fallback } else { n }
    }
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassicalConfig {
    /// The node type: `linear_regression`, `decision_tree`, `random_forest`, `knn`…
    pub algorithm: String,
    #[serde(default)]
    pub params: Map<String, Value>,
    /// The target column the code generator resolved (Output node, then the Schema Editor's role); None: the last column.
    #[serde(default)]
    pub target_column: Option<String>,
    /// Columns the Schema Editor marked as not features.
    #[serde(default)]
    pub excluded: Vec<String>,
    #[serde(default)]
    pub seed: Option<f64>,
}

pub const ALGORITHMS: [&str; 11] = ["linear_regression", "logistic_regression", "decision_tree", "random_forest", "adaboost", "gradient_boosting", "knn", "kmeans", "naive_bayes", "svm", "density_estimation"];

/// Trains as the website's script would and returns what it reports through `dlway.reportMetrics`.
pub fn train(records: &Records, config: &ClassicalConfig) -> Result<Value, String> {
    if records.rows.is_empty() {
        return Err("The dataset has no rows.".into());
    }
    let seed = seed_of(config.seed.unwrap_or(DEFAULT_SEED));
    let mut rng = Rng::new(seed);
    let params = Params(config.params.clone());
    let target = Target { column: config.target_column.clone(), excluded: config.excluded.clone() };
    let supervised = |report: Value, parts: &data::Partitions, target_header: &str| -> Value { with_header(seed, Some((parts, target_header)), report) };
    let need_train = |n: usize| if n == 0 { Err("The training split has no rows.".to_string()) } else { Ok(()) };
    let report = match config.algorithm.as_str() {
        "linear_regression" | "logistic_regression" | "svm" => {
            let data = NumericData::new(records, &target, config.algorithm == "linear_regression", &mut rng);
            need_train(data.parts.train.len())?;
            let report = match config.algorithm.as_str() {
                "linear_regression" => linear::linear_regression(&data, &params),
                "logistic_regression" => linear::logistic_regression(&data, &params),
                _ => svm::svm(&data, &params),
            };
            supervised(report, &data.parts, &data.target_header)
        }
        "decision_tree" | "random_forest" | "knn" | "naive_bayes" | "adaboost" | "gradient_boosting" => {
            let regression = matches!(config.algorithm.as_str(), "random_forest" | "gradient_boosting") && params.str("taskType") == Some("regression");
            let data = MixedData::new(records, &target, regression, &mut rng);
            need_train(data.parts.train.len())?;
            let report = match config.algorithm.as_str() {
                "decision_tree" => tree::decision_tree(&data, &params, &mut rng),
                "random_forest" => tree::random_forest(&data, &params, &mut rng),
                "knn" => other::knn(&data, &params),
                "adaboost" => boost::adaboost(&data, &params)?,
                "gradient_boosting" => boost::gradient_boosting(&data, &params, &mut rng),
                _ => other::naive_bayes(&data, &params),
            };
            supervised(report, &data.parts, &data.target_header)
        }
        "kmeans" | "density_estimation" => {
            let data = UnsupervisedData::new(records, &target);
            if data.feature_headers.is_empty() {
                return Err("This algorithm needs at least one numeric column.".into());
            }
            let report = if config.algorithm == "kmeans" { other::kmeans(&data, &params, &mut rng) } else { svm::density(&data, &params) };
            with_header(seed, None, report)
        }
        other => return Err(format!("There is no classical algorithm called {other}.")),
    };
    Ok(report)
}

/// The fields `generateClassicalCode` puts first in every report: the seed, the rows of each part, the target column.
fn with_header(seed: u32, supervised: Option<(&data::Partitions, &str)>, report: Value) -> Value {
    let mut out = Map::new();
    out.insert("seed".into(), Value::from(seed));
    if let Some((parts, target)) = supervised {
        out.insert("partitions".into(), serde_json::to_value(parts).unwrap_or(Value::Null));
        out.insert("targetColumn".into(), Value::String(target.to_string()));
    }
    if let Value::Object(fields) = report {
        for (k, v) in fields {
            out.insert(k, v);
        }
    }
    Value::Object(out)
}

/// Records from JSON: the headers, and each row as an object keyed by header (what the Studio's page holds).
pub fn records_from_json(headers: Vec<String>, rows: &[Value]) -> Records {
    let rows = rows
        .iter()
        .map(|row| headers.iter().map(|h| row.get(h).map(Cell::from_json).unwrap_or(Cell::Undefined)).collect())
        .collect();
    Records { headers, rows }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn iris() -> Records {
        let text = include_str!("../../../../../src/public/samples/iris.csv");
        let mut lines = text.lines();
        let headers: Vec<String> = lines.next().unwrap().split(',').map(str::to_string).collect();
        let rows = lines
            .filter(|l| !l.trim().is_empty())
            .map(|l| l.split(',').enumerate().map(|(j, v)| if j < 4 { Cell::Num(v.parse().unwrap()) } else { Cell::Str(v.to_string()) }).collect())
            .collect();
        Records { headers, rows }
    }

    fn config(algorithm: &str, params: serde_json::Value, target: Option<&str>) -> ClassicalConfig {
        ClassicalConfig { algorithm: algorithm.into(), params: params.as_object().cloned().unwrap_or_default(), target_column: target.map(str::to_string), excluded: Vec::new(), seed: Some(42.0) }
    }

    /// Every algorithm trains on iris and reports what the Studio records. Exact equality with the website's scripts
    /// is checked by scripts/parity/classical.mjs in the real window.
    #[test]
    fn every_algorithm_trains_and_reports() {
        let data = iris();
        let cases = [
            ("linear_regression", serde_json::json!({}), Some("petal_width")),
            ("logistic_regression", serde_json::json!({ "iterations": 50 }), None),
            ("decision_tree", serde_json::json!({ "algorithm": "c45" }), None),
            ("random_forest", serde_json::json!({ "numTrees": 5 }), None),
            ("adaboost", serde_json::json!({ "numEstimators": 5 }), None),
            ("gradient_boosting", serde_json::json!({ "numTrees": 5 }), None),
            ("knn", serde_json::json!({ "k": 3 }), None),
            ("kmeans", serde_json::json!({ "k": 3, "numInit": 2 }), None),
            ("naive_bayes", serde_json::json!({}), None),
            ("svm", serde_json::json!({ "iterations": 50 }), None),
            ("density_estimation", serde_json::json!({}), None),
        ];
        for (algorithm, params, target) in cases {
            let report = train(&data, &config(algorithm, params, target)).unwrap_or_else(|e| panic!("{algorithm}: {e}"));
            assert_eq!(report["seed"], 42, "{algorithm}");
            assert!(report["kind"].is_string(), "{algorithm}");
            if !matches!(algorithm, "kmeans" | "density_estimation") {
                assert_eq!(report["partitions"]["train"].as_array().unwrap().len(), 120, "{algorithm}");
                assert!(report["model"].is_object(), "{algorithm}");
            }
        }
        // The same seed gives the same model.
        let a = train(&data, &config("random_forest", serde_json::json!({ "numTrees": 3 }), None)).unwrap();
        let b = train(&data, &config("random_forest", serde_json::json!({ "numTrees": 3 }), None)).unwrap();
        assert_eq!(a, b);
        assert!(train(&Records { headers: vec!["a".into()], rows: vec![] }, &config("knn", serde_json::json!({}), None)).is_err());
        assert!(train(&data, &config("nope", serde_json::json!({}), None)).is_err());
    }
}
