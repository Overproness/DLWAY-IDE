//! The functions a golden case passes by name (`{"$fn": name}`): an objective, a statistic, a model. The same list,
//! written the same way, is in scripts/parity/analytics-golden.mjs; keep the two alike.

use std::f64::consts::PI;

use serde_json::Value;

pub fn name_of(value: Option<&Value>) -> Option<&str> {
    value?.get("$fn")?.as_str()
}

pub fn objective(name: &str) -> Option<fn(&[f64]) -> f64> {
    Some(match name {
        "rosenbrock" => |x: &[f64]| (1.0 - x[0]).powi(2) + 100.0 * (x[1] - x[0].powi(2)).powi(2),
        "sphereShifted" => |x: &[f64]| x.iter().enumerate().fold(0.0, |s, (i, v)| s + (v - (i as f64 + 1.0)).powi(2)),
        "absSum" => |x: &[f64]| x.iter().fold(0.0, |s, v| s + (v - 0.5).abs()),
        "sumAtMostTwo" => |x: &[f64]| x[0] + x[1] - 2.0,
        "mean" => |xs: &[f64]| xs.iter().fold(0.0, |s, v| s + v) / xs.len() as f64,
        "stdev" => |xs: &[f64]| {
            let m = xs.iter().fold(0.0, |s, v| s + v) / xs.len() as f64;
            (xs.iter().fold(0.0, |s, v| s + (v - m).powi(2)) / (xs.len() as f64 - 1.0)).sqrt()
        },
        "median" => |xs: &[f64]| {
            let s = super::descriptive::sorted_copy(xs);
            let n = s.len();
            if n % 2 == 1 {
                s[(n - 1) / 2]
            } else {
                (s[n / 2 - 1] + s[n / 2]) / 2.0
            }
        },
        _ => return None,
    })
}

fn sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

pub fn scalar(name: &str) -> Option<fn(f64) -> f64> {
    Some(match name {
        "normalCdf" => |x: f64| 0.5 * (1.0 + sign(x) * (1.0 - (-2.0 * x * x / PI).exp()).sqrt()),
        "cubic" => |x: f64| x.powi(3) - 2.0 * x - 5.0,
        "square" => |x: f64| x * x,
        "step" => |x: f64| if x < 0.0 { 0.0 } else { 1.0 },
        _ => return None,
    })
}

pub fn pair(name: &str) -> Option<fn(f64, f64) -> f64> {
    match name {
        "product" => Some(|r: f64, c: f64| r * c + r),
        _ => None,
    }
}

fn input(inputs: &[(String, f64)], key: &str) -> f64 {
    inputs.iter().find(|(k, _)| k == key).map_or(f64::NAN, |(_, v)| *v)
}

/// A model of named inputs giving one result.
pub fn model(name: &str) -> Option<fn(&[(String, f64)]) -> f64> {
    match name {
        "profit" => Some(|i: &[(String, f64)]| input(i, "units") * (input(i, "price") - input(i, "cost")) - input(i, "fixed")),
        _ => None,
    }
}

/// A model of named inputs giving named results.
pub fn model_outputs(name: &str) -> Option<fn(&[(String, f64)]) -> Vec<(&'static str, f64)>> {
    match name {
        "profitBreakdown" => Some(|i: &[(String, f64)]| {
            vec![("revenue", input(i, "units") * input(i, "price")), ("profit", input(i, "units") * (input(i, "price") - input(i, "cost")) - input(i, "fixed"))]
        }),
        _ => None,
    }
}

pub fn forecaster(name: &str) -> Option<fn(&[f64], usize) -> Vec<f64>> {
    Some(match name {
        "naive" => |history: &[f64], steps: usize| vec![history[history.len() - 1]; steps],
        "drift" => |history: &[f64], steps: usize| {
            let last = history[history.len() - 1];
            let slope = (last - history[0]) / f64::max(1.0, history.len() as f64 - 1.0);
            (0..steps).map(|h| last + slope * (h as f64 + 1.0)).collect()
        },
        _ => return None,
    })
}

pub fn importance(name: &str) -> Option<fn(&[usize]) -> Option<Vec<f64>>> {
    match name {
        "importanceByIndex" => Some(|set: &[usize]| Some(set.iter().map(|j| ((j * 7) % 5) as f64 + *j as f64 / 10.0).collect())),
        _ => None,
    }
}
