//! The scripts' preludes (`datasetPrelude`, `mixedFeaturePrelude`, `unsupervisedPrelude`, `naiveBayesPrelude` in
//! classicalCodeGenerator.ts): which columns are features, how cells are read, and the train / validation / test rows.

use super::js::{Cell, Rng};

/// The rows a script is given: `dataHeaders` and `hubData` (records keyed by header).
#[derive(Debug, Clone)]
pub struct Records {
    pub headers: Vec<String>,
    /// One row per record, cells in `headers` order (`Cell::Undefined` where a record has no such key).
    pub rows: Vec<Vec<Cell>>,
}

impl Records {
    pub fn column(&self, name: &str) -> Option<usize> {
        self.headers.iter().position(|h| h == name)
    }

    fn cell(&self, row: usize, name: &str) -> Cell {
        self.column(name).map(|j| self.rows[row][j].clone()).unwrap_or(Cell::Undefined)
    }
}

/// What the scripts are told about the target and the columns that are not features.
#[derive(Debug, Clone, Default)]
pub struct Target {
    /// The configured target column; None keeps the "last column" convention.
    pub column: Option<String>,
    /// Columns the Schema Editor marked as not features.
    pub excluded: Vec<String>,
}

/// Train, validation and test row indexes into the records.
#[derive(Debug, Clone, serde::Serialize)]
pub struct Partitions {
    pub train: Vec<usize>,
    pub val: Vec<usize>,
    pub test: Vec<usize>,
}

fn resolved_target(records: &Records, target: &Target) -> String {
    target.column.clone().unwrap_or_else(|| records.headers.last().cloned().unwrap_or_default())
}

fn feature_headers(records: &Records, target_header: &str, target: &Target) -> Vec<String> {
    records.headers.iter().filter(|h| h.as_str() != target_header && h.as_str() != "split" && !target.excluded.contains(h)).cloned().collect()
}

/// The split: the dataset's own "split" column when it has one, else a seeded 80/20 shuffle.
fn partitions(records: &Records, rng: &mut Rng) -> Partitions {
    let n = records.rows.len();
    if records.column("split").is_some() {
        let split = |i: usize| records.cell(i, "split").to_js_string();
        let train = (0..n).filter(|&i| split(i) == "train").collect();
        let val = (0..n).filter(|&i| split(i) == "val").collect();
        let has_test = (0..n).any(|i| split(i) == "test");
        let test = (0..n).filter(|&i| if has_test { split(i) == "test" } else { split(i) != "train" }).collect();
        return Partitions { train, val, test };
    }
    let mut idx: Vec<usize> = (0..n).collect();
    for i in (1..idx.len()).rev() {
        let j = (rng.next() * (i as f64 + 1.0)).floor() as usize;
        idx.swap(i, j);
    }
    let cut = super::js::js_round(idx.len() as f64 * 0.8) as usize;
    Partitions { train: idx[..cut].to_vec(), val: Vec::new(), test: idx[cut..].to_vec() }
}

/// A target value: `String(v)` for a class, `Number(v) || 0` for a number.
#[derive(Debug, Clone, PartialEq)]
pub enum Label {
    Class(String),
    Value(f64),
}

impl Label {
    pub fn class(&self) -> &str {
        match self {
            Label::Class(c) => c,
            Label::Value(_) => "",
        }
    }
    pub fn value(&self) -> f64 {
        match self {
            Label::Value(v) => *v,
            Label::Class(_) => 0.0,
        }
    }
}

/// `datasetPrelude`: every feature read as `Number(v) || 0`.
pub struct NumericData {
    pub target_header: String,
    pub feature_headers: Vec<String>,
    pub x_all: Vec<Vec<f64>>,
    pub y_all: Vec<Label>,
    pub parts: Partitions,
}

impl NumericData {
    pub fn new(records: &Records, target: &Target, numeric_target: bool, rng: &mut Rng) -> NumericData {
        let target_header = resolved_target(records, target);
        let feature_headers = feature_headers(records, &target_header, target);
        let x_all = (0..records.rows.len()).map(|i| feature_headers.iter().map(|h| records.cell(i, h).to_number_or_zero()).collect()).collect();
        let y_all = (0..records.rows.len()).map(|i| label_of(&records.cell(i, &target_header), numeric_target)).collect();
        let parts = partitions(records, rng);
        NumericData { target_header, feature_headers, x_all, y_all, parts }
    }

    pub fn x(&self, idx: &[usize]) -> Vec<Vec<f64>> {
        idx.iter().map(|&i| self.x_all[i].clone()).collect()
    }

    pub fn y(&self, idx: &[usize]) -> Vec<Label> {
        idx.iter().map(|&i| self.y_all[i].clone()).collect()
    }
}

fn label_of(cell: &Cell, numeric: bool) -> Label {
    if numeric { Label::Value(cell.to_number_or_zero()) } else { Label::Class(cell.to_js_string()) }
}

/// A feature cell as `mixedFeaturePrelude` reads it: null when blank, a number in a numeric column, else text.
#[derive(Debug, Clone, PartialEq)]
pub enum Feature {
    Missing,
    Num(f64),
    Text(String),
}

impl Feature {
    pub fn num(&self) -> Option<f64> {
        match self {
            Feature::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub fn is_missing(&self) -> bool {
        matches!(self, Feature::Missing)
    }
    /// The object key the value becomes (`groups[v]`, `node.children[v]`).
    pub fn key(&self) -> String {
        match self {
            Feature::Missing => "null".into(),
            Feature::Num(n) => super::js::number_to_string(*n),
            Feature::Text(t) => t.clone(),
        }
    }
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            Feature::Missing => serde_json::Value::Null,
            Feature::Num(n) => super::num(*n),
            Feature::Text(t) => serde_json::Value::String(t.clone()),
        }
    }
}

/// `mixedFeaturePrelude`.
pub struct MixedData {
    pub target_header: String,
    pub feature_headers: Vec<String>,
    pub is_numeric: Vec<bool>,
    pub x_all: Vec<Vec<Feature>>,
    pub y_all: Vec<Label>,
    pub parts: Partitions,
}

impl MixedData {
    pub fn new(records: &Records, target: &Target, numeric_target: bool, rng: &mut Rng) -> MixedData {
        let target_header = resolved_target(records, target);
        let feature_headers = feature_headers(records, &target_header, target);
        let raw: Vec<Vec<Option<Cell>>> = (0..records.rows.len())
            .map(|i| feature_headers.iter().map(|h| { let c = records.cell(i, h); if c.is_blank() { None } else { Some(c) } }).collect())
            .collect();
        let is_numeric: Vec<bool> = (0..feature_headers.len()).map(|j| raw.iter().all(|row| row[j].as_ref().map(|c| c.to_number().is_finite()).unwrap_or(true))).collect();
        let x_all = raw
            .iter()
            .map(|row| row.iter().enumerate().map(|(j, c)| match c {
                None => Feature::Missing,
                Some(c) if is_numeric[j] => Feature::Num(c.to_number()),
                Some(c) => Feature::Text(c.to_js_string()),
            }).collect())
            .collect();
        let y_all = (0..records.rows.len()).map(|i| label_of(&records.cell(i, &target_header), numeric_target)).collect();
        let parts = partitions(records, rng);
        MixedData { target_header, feature_headers, is_numeric, x_all, y_all, parts }
    }

    pub fn x(&self, idx: &[usize]) -> Vec<Vec<Feature>> {
        idx.iter().map(|&i| self.x_all[i].clone()).collect()
    }

    pub fn y(&self, idx: &[usize]) -> Vec<Label> {
        idx.iter().map(|&i| self.y_all[i].clone()).collect()
    }
}

/// `unsupervisedPrelude`: every numeric column but a text last column (kept aside as labels), blanks as 0.
pub struct UnsupervisedData {
    pub feature_headers: Vec<String>,
    pub x: Vec<Vec<f64>>,
    pub true_labels: Option<Vec<String>>,
    pub label_header: Option<String>,
}

impl UnsupervisedData {
    pub fn new(records: &Records, target: &Target) -> UnsupervisedData {
        let headers = &records.headers;
        let raw: Vec<Vec<Option<Cell>>> = records.rows.iter().map(|row| row.iter().map(|c| if c.is_blank() { None } else { Some(c.clone()) }).collect()).collect();
        let column_numeric: Vec<bool> = (0..headers.len()).map(|j| raw.iter().all(|row| row[j].as_ref().map(|c| c.to_number().is_finite()).unwrap_or(true))).collect();
        let label_idx = headers.len().saturating_sub(1);
        let has_label = headers.len() > 1 && !column_numeric[label_idx];
        let feature_idx: Vec<usize> = (0..headers.len()).filter(|&j| column_numeric[j] && !(has_label && j == label_idx) && !target.excluded.contains(&headers[j])).collect();
        let feature_headers = feature_idx.iter().map(|&j| headers[j].clone()).collect();
        let x = raw.iter().map(|row| feature_idx.iter().map(|&j| row[j].as_ref().map(|c| c.to_number()).unwrap_or(0.0)).collect()).collect();
        let true_labels = has_label.then(|| records.rows.iter().map(|row| row[label_idx].to_js_string()).collect());
        UnsupervisedData { feature_headers, x, true_labels, label_header: has_label.then(|| headers[label_idx].clone()) }
    }
}

/// `Array.from(new Set(labels))`: the classes in the order they first appear.
pub fn classes_of(labels: &[Label]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in labels {
        if !out.iter().any(|c| c == l.class()) {
            out.push(l.class().to_string());
        }
    }
    out
}
