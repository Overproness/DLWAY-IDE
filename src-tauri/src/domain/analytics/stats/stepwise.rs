//! Stepwise choice of a regression's predictors, recursive elimination (port of the web's `lib/stats/stepwise.ts`),
//! and Kaplan–Meier survival and the Lorenz curve (`survival.ts`).

use std::collections::HashSet;
use std::f64::consts::PI;

use super::descriptive::{number_key, sorted_copy};
use super::regression::{ols, OlsOptions};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Score {
    pub aic: f64,
    pub bic: f64,
    pub adjusted_r2: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub step: f64,
    pub action: &'static str,
    pub predictor: isize,
    pub name: String,
    pub predictors: Vec<usize>,
    pub aic: f64,
    pub bic: f64,
    pub adjusted_r2: f64,
    pub p: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct StepwiseOptions {
    pub direction: Option<String>,
    pub criterion: Option<String>,
    pub enter: Option<f64>,
    pub leave: Option<f64>,
    pub keep: Vec<usize>,
}

fn ols_score(x: &[Vec<f64>], y: &[f64], set: &[usize]) -> Option<(Score, Vec<f64>)> {
    let columns: Vec<Vec<f64>> = x.iter().map(|row| set.iter().map(|j| row[*j]).collect()).collect();
    let f = ols(&columns, y, &OlsOptions::default()).ok()?;
    Some((Score { aic: f.aic, bic: f.bic, adjusted_r2: f.adjusted_r2 }, f.p_values[1..].to_vec()))
}

fn null_ols(y: &[f64]) -> Score {
    let n = y.len() as f64;
    let m = y.iter().fold(0.0, |s, v| s + v) / n;
    let sse = y.iter().fold(0.0, |s, v| s + (v - m).powi(2));
    let ll = -n / 2.0 * ((2.0 * PI).ln() + (sse / n).ln() + 1.0);
    Score { aic: 2.0 * 2.0 - 2.0 * ll, bic: n.ln() * 2.0 - 2.0 * ll, adjusted_r2: 0.0 }
}

pub fn stepwise_select(x: &[Vec<f64>], y: &[f64], names: &[String], options: &StepwiseOptions) -> Result<(Vec<usize>, Vec<Step>), String> {
    let direction = options.direction.as_deref().unwrap_or("both");
    let criterion = options.criterion.as_deref().unwrap_or("aic");
    let enter = options.enter.unwrap_or(0.05);
    let leave = options.leave.unwrap_or(0.1);
    let keep: HashSet<usize> = options.keep.iter().copied().collect();
    let k = x.first().map_or(0, |r| r.len());
    let score = |f: &Score| if criterion == "bic" { f.bic } else { f.aic };
    let mut current: Vec<usize> = if direction == "backward" { (0..k).collect() } else { options.keep.clone() };
    let mut steps: Vec<Step> = Vec::new();
    let record = |steps: &mut Vec<Step>, current: &[usize], action: &'static str, predictor: isize, p: Option<f64>| {
        let f = if current.is_empty() { null_ols(y) } else { ols_score(x, y, current).map_or_else(|| null_ols(y), |s| s.0) };
        steps.push(Step {
            step: steps.len() as f64,
            action,
            predictor,
            name: if predictor < 0 { String::new() } else { names.get(predictor as usize).cloned().unwrap_or_default() },
            predictors: current.to_vec(),
            aic: f.aic,
            bic: f.bic,
            adjusted_r2: f.adjusted_r2,
            p,
        });
    };
    record(&mut steps, &current, "start", -1, None);
    let current_fit = |current: &[usize]| -> Result<(Score, Vec<f64>), String> {
        if current.is_empty() {
            return Ok((null_ols(y), vec![]));
        }
        ols_score(x, y, current).ok_or_else(|| "Two or more of the predictors move together exactly, so the search cannot start from all of them. Remove one of them.".to_string())
    };
    let best_removal = |current: &[usize]| -> Result<Option<(usize, f64)>, String> {
        let (base, base_p) = current_fit(current)?;
        let mut best: Option<(usize, f64, f64)> = None;
        for (pos, j) in current.iter().enumerate() {
            if keep.contains(j) {
                continue;
            }
            if criterion == "p-value" {
                let p = base_p[pos];
                if p > leave && best.is_none_or(|b| p > b.1) {
                    best = Some((*j, p, p));
                }
                continue;
            }
            let without: Vec<usize> = current.iter().copied().filter(|c| c != j).collect();
            let f = if without.is_empty() { Some(null_ols(y)) } else { ols_score(x, y, &without).map(|s| s.0) };
            if let Some(f) = f {
                if score(&f) < score(&base) - 1e-9 && best.is_none_or(|b| score(&f) < b.2) {
                    best = Some((*j, base_p[pos], score(&f)));
                }
            }
        }
        Ok(best.map(|b| (b.0, b.1)))
    };
    let best_addition = |current: &[usize]| -> Result<Option<(usize, f64)>, String> {
        let (base, _) = if current.is_empty() { (null_ols(y), vec![]) } else { current_fit(current)? };
        let mut best: Option<(usize, f64, f64)> = None;
        for j in 0..k {
            if current.contains(&j) {
                continue;
            }
            let trial: Vec<usize> = current.iter().copied().chain(std::iter::once(j)).collect();
            let Some((f, fp)) = ols_score(x, y, &trial) else { continue };
            let p = fp[trial.len() - 1];
            if criterion == "p-value" {
                if p <= enter && best.is_none_or(|b| p < b.2) {
                    best = Some((j, p, p));
                }
            } else if score(&f) < score(&base) - 1e-9 && best.is_none_or(|b| score(&f) < b.2) {
                best = Some((j, p, score(&f)));
            }
        }
        Ok(best.map(|b| (b.0, b.1)))
    };
    for _ in 0..4 * k + 4 {
        if direction == "backward" {
            let Some((out, p)) = best_removal(&current)? else { break };
            current.retain(|c| *c != out);
            record(&mut steps, &current, "remove", out as isize, Some(p));
            continue;
        }
        if let Some((add, p)) = best_addition(&current)? {
            current.push(add);
            record(&mut steps, &current, "add", add as isize, Some(p));
            if direction == "both" {
                for _ in 0..k {
                    match best_removal(&current)? {
                        Some((out, p)) if out != add => {
                            current.retain(|c| *c != out);
                            record(&mut steps, &current, "remove", out as isize, Some(p));
                        }
                        _ => break,
                    }
                }
            }
            continue;
        }
        break;
    }
    let mut predictors = current;
    predictors.sort_unstable();
    Ok((predictors, steps))
}

/// Recursive feature elimination: (kept, eliminated in order, ranking).
pub fn recursive_elimination(k: usize, importance: &dyn Fn(&[usize]) -> Option<Vec<f64>>, keep_count: f64) -> (Vec<usize>, Vec<usize>, Vec<f64>) {
    let mut set: Vec<usize> = (0..k).collect();
    let mut eliminated = Vec::new();
    while (set.len() as f64) > f64::max(1.0, keep_count) {
        let Some(scores) = importance(&set) else { break };
        if scores.len() != set.len() {
            break;
        }
        let mut worst = 0;
        for i in 1..scores.len() {
            if scores[i] < scores[worst] {
                worst = i;
            }
        }
        eliminated.push(set[worst]);
        set.remove(worst);
    }
    let mut ranking = vec![1.0; k];
    for (i, j) in eliminated.iter().enumerate() {
        ranking[*j] = (eliminated.len() - i + 1) as f64;
    }
    (set, eliminated, ranking)
}

#[derive(Debug, Clone, PartialEq)]
pub struct SurvivalPoint {
    pub time: f64,
    pub at_risk: f64,
    pub events: f64,
    pub censored: f64,
    pub survival: f64,
    pub standard_error: f64,
    pub lower: f64,
    pub upper: f64,
}

/// Kaplan–Meier with Greenwood's standard error and a log-log interval.
pub fn kaplan_meier(durations: &[f64], events: &[bool]) -> Vec<SurvivalPoint> {
    let n = durations.len();
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|a, b| durations[*a].partial_cmp(&durations[*b]).unwrap_or(std::cmp::Ordering::Equal));
    let mut seen = HashSet::new();
    let times: Vec<f64> = order.iter().map(|i| durations[*i]).filter(|t| seen.insert(number_key(*t))).collect();
    let mut out = Vec::new();
    let mut at_risk = n as f64;
    let mut survival = 1.0;
    let mut greenwood = 0.0;
    for time in times {
        let at: Vec<usize> = order.iter().copied().filter(|i| durations[*i] == time).collect();
        let d = at.iter().filter(|i| events.get(**i).copied().unwrap_or(false)).count() as f64;
        let c = at.len() as f64 - d;
        if d > 0.0 {
            survival *= 1.0 - d / at_risk;
            greenwood += if at_risk - d > 0.0 { d / (at_risk * (at_risk - d)) } else { 0.0 };
        }
        if d > 0.0 || c > 0.0 {
            let se = survival * greenwood.sqrt();
            let (mut lower, mut upper) = (survival, survival);
            if survival > 0.0 && survival < 1.0 && greenwood > 0.0 {
                let log_log = (-survival.ln()).ln();
                let se_log_log = greenwood.sqrt() / survival.ln().abs();
                lower = (-(log_log + 1.959964 * se_log_log).exp()).exp();
                upper = (-(log_log - 1.959964 * se_log_log).exp()).exp();
            }
            out.push(SurvivalPoint { time, at_risk, events: d, censored: c, survival, standard_error: se, lower, upper });
        }
        at_risk -= at.len() as f64;
    }
    out
}

pub fn median_survival(curve: &[SurvivalPoint]) -> Option<f64> {
    curve.iter().find(|p| p.survival <= 0.5).map(|p| p.time)
}

/// The Lorenz curve (population share, amount share) and the Gini coefficient.
pub fn lorenz(values: &[f64]) -> (Vec<(f64, f64)>, f64) {
    let xs = sorted_copy(values);
    let total = xs.iter().fold(0.0, |a, b| a + b);
    let n = xs.len() as f64;
    let mut run = 0.0;
    let mut points = vec![(0.0, 0.0)];
    for (i, x) in xs.iter().enumerate() {
        let population = (i as f64 + 1.0) / n;
        let share = if total == 0.0 {
            population
        } else {
            run += x;
            run / total
        };
        points.push((population, share));
    }
    let gini = if total == 0.0 || xs.is_empty() { 0.0 } else { 2.0 * xs.iter().enumerate().fold(0.0, |a, (i, x)| a + (i as f64 + 1.0) * x) / (n * total) - (n + 1.0) / n };
    (points, gini)
}
