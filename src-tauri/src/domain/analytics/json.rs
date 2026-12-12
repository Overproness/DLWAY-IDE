//! The JSON shapes the web's analytics functions take and give, for calling the Rust port by name
//! (`super::call`). Numbers JSON cannot hold travel as `{"$f": "NaN" | "Infinity" | "-Infinity"}`, as the golden
//! outputs write them (scripts/parity/analytics-golden.mjs).

use serde_json::{json, Map, Value};

pub type Args<'a> = &'a [Value];

pub fn number_of(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64(),
        Value::Object(o) => match o.get("$f").and_then(Value::as_str) {
            Some("NaN") => Some(f64::NAN),
            Some("Infinity") => Some(f64::INFINITY),
            Some("-Infinity") => Some(f64::NEG_INFINITY),
            _ => None,
        },
        _ => None,
    }
}

fn missing(i: usize, what: &str) -> String {
    format!("argument {} should be {what}", i + 1)
}

/// A number argument.
pub fn num(args: Args, i: usize) -> Result<f64, String> {
    args.get(i).and_then(number_of).ok_or_else(|| missing(i, "a number"))
}

/// An optional number argument (missing or null: the JavaScript default applies).
pub fn num_or(args: Args, i: usize, default: f64) -> Result<f64, String> {
    match args.get(i) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => number_of(v).ok_or_else(|| missing(i, "a number")),
    }
}

pub fn opt_num(args: Args, i: usize) -> Result<Option<f64>, String> {
    match args.get(i) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => number_of(v).map(Some).ok_or_else(|| missing(i, "a number")),
    }
}

pub fn flag_or(args: Args, i: usize, default: bool) -> Result<bool, String> {
    match args.get(i) {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Bool(b)) => Ok(*b),
        _ => Err(missing(i, "true or false")),
    }
}

pub fn numbers_of(value: &Value) -> Option<Vec<f64>> {
    value.as_array()?.iter().map(number_of).collect()
}

/// A list of numbers.
pub fn vec(args: Args, i: usize) -> Result<Vec<f64>, String> {
    args.get(i).and_then(numbers_of).ok_or_else(|| missing(i, "a list of numbers"))
}

/// A list of numbers or nulls (empty cells).
pub fn cells(args: Args, i: usize) -> Result<Vec<Option<f64>>, String> {
    let list = args.get(i).and_then(Value::as_array).ok_or_else(|| missing(i, "a list"))?;
    list.iter().map(|v| if v.is_null() { Ok(None) } else { number_of(v).map(Some).ok_or_else(|| missing(i, "numbers or nulls")) }).collect()
}

pub fn matrix_of(value: &Value) -> Option<Vec<Vec<f64>>> {
    value.as_array()?.iter().map(numbers_of).collect()
}

/// Rows of numbers.
pub fn matrix(args: Args, i: usize) -> Result<Vec<Vec<f64>>, String> {
    args.get(i).and_then(matrix_of).ok_or_else(|| missing(i, "rows of numbers"))
}

/// An object argument.
pub fn object(args: Args<'_>, i: usize) -> Result<&Map<String, Value>, String> {
    args.get(i).and_then(Value::as_object).ok_or_else(|| missing(i, "an object"))
}

pub fn field_numbers(o: &Map<String, Value>, key: &str) -> Result<Vec<f64>, String> {
    o.get(key).and_then(numbers_of).ok_or_else(|| format!("\"{key}\" should be a list of numbers"))
}

/// A number as the golden file writes it.
pub fn n(x: f64) -> Value {
    if x.is_finite() {
        json!(x)
    } else {
        json!({ "$f": if x.is_nan() { "NaN" } else if x > 0.0 { "Infinity" } else { "-Infinity" } })
    }
}

pub fn on(x: Option<f64>) -> Value {
    x.map_or(Value::Null, n)
}

pub fn nv(xs: &[f64]) -> Value {
    Value::Array(xs.iter().map(|x| n(*x)).collect())
}

pub fn nm(rows: &[Vec<f64>]) -> Value {
    Value::Array(rows.iter().map(|r| nv(r)).collect())
}

/// An object from fields in order; a `None` field is left out (JavaScript's `undefined`).
pub fn obj(fields: Vec<(&str, Option<Value>)>) -> Value {
    let mut map = Map::new();
    for (key, value) in fields {
        if let Some(value) = value {
            map.insert(key.to_string(), value);
        }
    }
    Value::Object(map)
}
