//! Regression (port of the web's `lib/stats/regression.ts` and `heteroscedasticity.ts`): least squares with Excel's
//! Regression output and diagnostics, ridge, the lasso and elastic net, logistic regression, and the
//! Breusch–Pagan and White tests.

use std::f64::consts::PI;

use super::descriptive::{mean, sum};
use super::distributions::{chi_square_right_tail, f_right_tail, t_cdf, t_inverse};
use super::linalg::{back_substitute, cholesky_solve, invert, multiply_vector, qr_solve, xtx_inverse, Matrix};
use super::optimize::js_max;
use super::special::normal_cdf;

#[derive(Debug, Clone, Default)]
pub struct OlsOptions {
    pub intercept: Option<bool>,
    pub names: Option<Vec<String>>,
    pub confidence: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OlsResult {
    pub names: Vec<String>,
    pub coefficients: Vec<f64>,
    pub standard_errors: Vec<f64>,
    pub t_stats: Vec<f64>,
    pub p_values: Vec<f64>,
    pub ci_low: Vec<f64>,
    pub ci_high: Vec<f64>,
    pub n: f64,
    pub p: f64,
    pub df_model: f64,
    pub df_residual: f64,
    pub r2: f64,
    pub adjusted_r2: f64,
    pub standard_error: f64,
    pub f: f64,
    pub f_p: f64,
    pub ss_regression: f64,
    pub ss_residual: f64,
    pub ss_total: f64,
    pub fitted: Vec<f64>,
    pub residuals: Vec<f64>,
    pub standardized_residuals: Vec<f64>,
    pub studentized_residuals: Vec<f64>,
    pub leverage: Vec<f64>,
    pub cooks_distance: Vec<f64>,
    pub durbin_watson: f64,
    pub vif: Vec<f64>,
    pub log_likelihood: f64,
    pub aic: f64,
    pub bic: f64,
    pub has_intercept: bool,
}

fn with_intercept(x: &[Vec<f64>], intercept: bool) -> Matrix {
    if intercept {
        x.iter().map(|row| std::iter::once(1.0).chain(row.iter().copied()).collect()).collect()
    } else {
        x.to_vec()
    }
}

pub fn ols(x: &[Vec<f64>], y: &[f64], options: &OlsOptions) -> Result<OlsResult, String> {
    let intercept = options.intercept != Some(false);
    let n = y.len();
    let design = with_intercept(x, intercept);
    let p = design.first().map_or(0, |r| r.len());
    if n <= p {
        return Err(format!("Regression needs more rows ({n}) than coefficients ({p})."));
    }
    let qr = qr_solve(&design, y);
    if qr.rank_deficient {
        return Err("Two or more predictors move together exactly, so the regression has no single answer. Remove one of them.".into());
    }
    let coefficients = back_substitute(&qr.r, &qr.qty[..p]);
    let fitted = multiply_vector(&design, &coefficients);
    let residuals: Vec<f64> = y.iter().zip(&fitted).map(|(v, f)| v - f).collect();
    let ss_residual = sum(&residuals.iter().map(|r| r * r).collect::<Vec<_>>());
    let center = if intercept { mean(y) } else { 0.0 };
    let ss_total = sum(&y.iter().map(|v| (v - center).powi(2)).collect::<Vec<_>>());
    let ss_regression = ss_total - ss_residual;
    let (nf, pf) = (n as f64, p as f64);
    let df_residual = nf - pf;
    let df_model = if intercept { pf - 1.0 } else { pf };
    let mse = ss_residual / df_residual;
    let standard_error = mse.sqrt();
    let cov = xtx_inverse(&qr.r);
    let standard_errors: Vec<f64> = (0..coefficients.len()).map(|i| (mse * cov[i][i]).sqrt()).collect();
    let t_stats: Vec<f64> = coefficients.iter().zip(&standard_errors).map(|(c, s)| c / s).collect();
    let p_values = t_stats.iter().map(|t| 2.0 * t_cdf(-t.abs(), df_residual)).collect();
    let confidence = options.confidence.unwrap_or(0.95);
    let critical = -t_inverse((1.0 - confidence) / 2.0, df_residual);
    let r2 = if ss_total == 0.0 { f64::NAN } else { 1.0 - ss_residual / ss_total };
    let f = if df_model > 0.0 { ss_regression / df_model / mse } else { f64::NAN };
    let mut names: Vec<String> = if intercept { vec!["Intercept".into()] } else { vec![] };
    match &options.names {
        Some(given) => names.extend(given.iter().cloned()),
        None => {
            if let Some(first) = x.first() {
                names.extend((0..first.len()).map(|j| format!("X{}", j + 1)));
            }
        }
    }
    let standardized = residuals.iter().map(|r| r / standard_error).collect();
    let studentized = residuals.iter().enumerate().map(|(i, r)| r / (standard_error * js_max(1e-12, 1.0 - qr.leverage[i]).sqrt())).collect();
    let cooks = residuals.iter().enumerate().map(|(i, r)| r * r / (pf * mse) * (qr.leverage[i] / (1.0 - qr.leverage[i]).powi(2))).collect();
    let dw = sum(&residuals[1.min(residuals.len())..].iter().enumerate().map(|(i, r)| (r - residuals[i]).powi(2)).collect::<Vec<_>>()) / ss_residual;
    let log_likelihood = -nf / 2.0 * ((2.0 * PI).ln() + (ss_residual / nf).ln() + 1.0);
    let vif = if x.first().is_some_and(|r| r.len() > 1) { variance_inflation(x) } else { vec![] };
    Ok(OlsResult {
        names,
        ci_low: coefficients.iter().zip(&standard_errors).map(|(c, s)| c - critical * s).collect(),
        ci_high: coefficients.iter().zip(&standard_errors).map(|(c, s)| c + critical * s).collect(),
        coefficients,
        standard_errors,
        t_stats,
        p_values,
        n: nf,
        p: pf,
        df_model,
        df_residual,
        r2,
        adjusted_r2: 1.0 - (1.0 - r2) * ((nf - if intercept { 1.0 } else { 0.0 }) / df_residual),
        standard_error,
        f,
        f_p: if f.is_nan() { f64::NAN } else { f_right_tail(f, df_model, df_residual) },
        ss_regression,
        ss_residual,
        ss_total,
        fitted,
        residuals,
        standardized_residuals: standardized,
        studentized_residuals: studentized,
        leverage: qr.leverage,
        cooks_distance: cooks,
        durbin_watson: dw,
        vif,
        log_likelihood,
        aic: 2.0 * (pf + 1.0) - 2.0 * log_likelihood,
        bic: nf.ln() * (pf + 1.0) - 2.0 * log_likelihood,
        has_intercept: intercept,
    })
}

/// 1 / (1 − R²) of each predictor regressed on the others.
pub fn variance_inflation(x: &[Vec<f64>]) -> Vec<f64> {
    let k = x[0].len();
    (0..k)
        .map(|j| {
            let others: Matrix = x.iter().map(|row| row.iter().enumerate().filter(|(c, _)| *c != j).map(|(_, v)| *v).collect()).collect();
            let target: Vec<f64> = x.iter().map(|row| row[j]).collect();
            match ols(&others, &target, &OlsOptions::default()) {
                Ok(fit) => 1.0 / (1.0 - fit.r2),
                Err(_) => f64::INFINITY,
            }
        })
        .collect()
}

pub fn predict_ols(coefficients: &[f64], has_intercept: bool, x: &[Vec<f64>]) -> Vec<f64> {
    multiply_vector(&with_intercept(x, has_intercept), coefficients)
}

pub fn polynomial_design(x: &[f64], degree: usize) -> Matrix {
    x.iter().map(|v| (0..degree).map(|k| v.powi(k as i32 + 1)).collect()).collect()
}

fn standardized(x: &[Vec<f64>], n: f64) -> (Vec<f64>, Vec<f64>, Matrix) {
    let k = x[0].len();
    let means: Vec<f64> = (0..k).map(|j| mean(&x.iter().map(|r| r[j]).collect::<Vec<_>>())).collect();
    let sds: Vec<f64> = (0..k)
        .map(|j| {
            let sd = (sum(&x.iter().map(|r| (r[j] - means[j]).powi(2)).collect::<Vec<_>>()) / n).sqrt();
            if sd == 0.0 || sd.is_nan() {
                1.0
            } else {
                sd
            }
        })
        .collect();
    let z = x.iter().map(|r| r.iter().enumerate().map(|(j, v)| (v - means[j]) / sds[j]).collect()).collect();
    (means, sds, z)
}

/// Ridge regression on standardized predictors; coefficients on the original scale.
pub fn ridge(x: &[Vec<f64>], y: &[f64], lambda: f64) -> (f64, Vec<f64>) {
    let n = y.len() as f64;
    let k = x[0].len();
    let (means, sds, z) = standardized(x, n);
    let my = mean(y);
    let xtx: Matrix = (0..k).map(|a| (0..k).map(|b| sum(&z.iter().map(|r| r[a] * r[b]).collect::<Vec<_>>()) + if a == b { lambda * n } else { 0.0 }).collect()).collect();
    let xty: Vec<f64> = (0..k).map(|a| sum(&z.iter().enumerate().map(|(i, r)| r[a] * (y[i] - my)).collect::<Vec<_>>())).collect();
    let beta = cholesky_solve(&xtx, &xty).unwrap_or_else(|| vec![0.0; k]);
    let coefficients: Vec<f64> = beta.iter().enumerate().map(|(j, b)| b / sds[j]).collect();
    let intercept = my - sum(&coefficients.iter().enumerate().map(|(j, c)| c * means[j]).collect::<Vec<_>>());
    (intercept, coefficients)
}

/// The lasso and the elastic net by coordinate descent: (intercept, coefficients, how many are not zero).
pub fn elastic_net(x: &[Vec<f64>], y: &[f64], lambda: f64, alpha: f64, iterations: usize) -> (f64, Vec<f64>, f64) {
    let n = y.len();
    let nf = n as f64;
    let k = x[0].len();
    let (means, sds, z) = standardized(x, nf);
    let my = mean(y);
    let mut beta = vec![0.0; k];
    let mut residual: Vec<f64> = y.iter().map(|v| v - my).collect();
    let soft = |v: f64, t: f64| -> f64 {
        let sign = if v > 0.0 {
            1.0
        } else if v < 0.0 {
            -1.0
        } else {
            v
        };
        sign * js_max(0.0, v.abs() - t)
    };
    for _ in 0..iterations {
        let mut change: f64 = 0.0;
        for j in 0..k {
            let rho = sum(&z.iter().enumerate().map(|(i, r)| r[j] * (residual[i] + r[j] * beta[j])).collect::<Vec<_>>()) / nf;
            let updated = soft(rho, lambda * alpha) / (1.0 + lambda * (1.0 - alpha));
            let delta = updated - beta[j];
            if delta != 0.0 {
                for i in 0..n {
                    residual[i] -= z[i][j] * delta;
                }
                beta[j] = updated;
                change = js_max(change, delta.abs());
            }
        }
        if change < 1e-10 {
            break;
        }
    }
    let coefficients: Vec<f64> = beta.iter().enumerate().map(|(j, b)| b / sds[j]).collect();
    let intercept = my - sum(&coefficients.iter().enumerate().map(|(j, c)| c * means[j]).collect::<Vec<_>>());
    let non_zero = coefficients.iter().filter(|c| **c != 0.0).count() as f64;
    (intercept, coefficients, non_zero)
}

#[derive(Debug, Clone, PartialEq)]
pub struct LogisticResult {
    pub names: Vec<String>,
    pub coefficients: Vec<f64>,
    pub standard_errors: Vec<f64>,
    pub z_stats: Vec<f64>,
    pub p_values: Vec<f64>,
    pub odds_ratios: Vec<f64>,
    pub odds_ratio_low: Vec<f64>,
    pub odds_ratio_high: Vec<f64>,
    pub log_likelihood: f64,
    pub null_log_likelihood: f64,
    pub pseudo_r2: f64,
    pub aic: f64,
    pub iterations: f64,
    pub converged: bool,
    pub fitted: Vec<f64>,
    pub n: f64,
}

fn sigmoid(t: f64) -> f64 {
    1.0 / (1.0 + (-t).exp())
}

/// Logistic regression of a 0/1 outcome by iteratively re-weighted least squares.
pub fn logistic(x: &[Vec<f64>], y: &[f64], names: Option<Vec<String>>, max_iterations: Option<usize>) -> Result<LogisticResult, String> {
    let design = with_intercept(x, true);
    let n = y.len();
    let p = design[0].len();
    let mut beta = vec![0.0; p];
    let mut converged = false;
    let mut iterations = 0usize;
    let mut information: Matrix = vec![];
    let limit = max_iterations.unwrap_or(100);
    while iterations < limit {
        let eta = multiply_vector(&design, &beta);
        let mu: Vec<f64> = eta.iter().map(|t| sigmoid(*t)).collect();
        let w: Vec<f64> = mu.iter().map(|m| js_max(m * (1.0 - m), 1e-10)).collect();
        let grad: Vec<f64> = (0..p).map(|j| sum(&design.iter().enumerate().map(|(i, r)| r[j] * (y[i] - mu[i])).collect::<Vec<_>>())).collect();
        information = (0..p).map(|a| (0..p).map(|b| sum(&design.iter().enumerate().map(|(i, r)| r[a] * r[b] * w[i]).collect::<Vec<_>>())).collect()).collect();
        let step = cholesky_solve(&information, &grad).ok_or("The predictors separate the outcome perfectly or move together, so the logistic regression has no single answer.")?;
        beta = beta.iter().enumerate().map(|(j, b)| b + step[j]).collect();
        if step.iter().map(|s| s.abs()).fold(f64::NEG_INFINITY, js_max) < 1e-9 {
            converged = true;
            iterations += 1;
            break;
        }
        iterations += 1;
    }
    let mu: Vec<f64> = multiply_vector(&design, &beta).iter().map(|t| sigmoid(*t)).collect();
    let loglik = sum(&y.iter().enumerate().map(|(i, v)| if *v == 1.0 { js_max(mu[i], 1e-300).ln() } else { js_max(1.0 - mu[i], 1e-300).ln() }).collect::<Vec<_>>());
    let rate = mean(y);
    let null_loglik = n as f64 * (rate * rate.ln() + (1.0 - rate) * (1.0 - rate).ln());
    let covariance = invert(&information).unwrap_or_else(|| information.iter().map(|r| r.iter().map(|_| f64::NAN).collect()).collect());
    let se: Vec<f64> = (0..p).map(|i| covariance[i][i].sqrt()).collect();
    let z: Vec<f64> = beta.iter().zip(&se).map(|(b, s)| b / s).collect();
    let crit = 1.959963984540054;
    let mut all_names = vec!["Intercept".to_string()];
    match names {
        Some(given) => all_names.extend(given),
        None => all_names.extend((0..x[0].len()).map(|j| format!("X{}", j + 1))),
    }
    Ok(LogisticResult {
        names: all_names,
        standard_errors: se.clone(),
        p_values: z.iter().map(|v| 2.0 * normal_cdf(-v.abs())).collect(),
        z_stats: z,
        odds_ratios: beta.iter().map(|b| b.exp()).collect(),
        odds_ratio_low: beta.iter().zip(&se).map(|(b, s)| (b - crit * s).exp()).collect(),
        odds_ratio_high: beta.iter().zip(&se).map(|(b, s)| (b + crit * s).exp()).collect(),
        coefficients: beta,
        log_likelihood: loglik,
        null_log_likelihood: null_loglik,
        pseudo_r2: 1.0 - loglik / null_loglik,
        aic: 2.0 * p as f64 - 2.0 * loglik,
        iterations: iterations as f64,
        converged,
        fitted: mu,
        n: n as f64,
    })
}

pub fn predict_logistic(coefficients: &[f64], x: &[Vec<f64>]) -> Vec<f64> {
    multiply_vector(&with_intercept(x, true), coefficients).iter().map(|t| sigmoid(*t)).collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Heteroscedasticity {
    pub test: &'static str,
    pub statistic: f64,
    pub df: f64,
    pub p: f64,
    pub f: f64,
    pub f_p: f64,
}

pub fn residuals_of(x: &[Vec<f64>], y: &[f64]) -> Result<Vec<f64>, String> {
    Ok(ols(x, y, &OlsOptions::default())?.residuals)
}

fn auxiliary(test: &'static str, z: &[Vec<f64>], squared: &[f64]) -> Result<Heteroscedasticity, String> {
    let n = squared.len() as f64;
    let mut kept: Vec<usize> = Vec::new();
    for j in 0..z.first().map_or(0, |r| r.len()) {
        let col: Vec<f64> = z.iter().map(|r| r[j]).collect();
        let constant = col.iter().all(|v| *v == col[0]);
        let duplicate = kept.iter().any(|c| z.iter().all(|r| (r[*c] - r[j]).abs() < 1e-12));
        if !constant && !duplicate {
            kept.push(j);
        }
    }
    let mut fit = None;
    while !kept.is_empty() && fit.is_none() {
        let reduced: Matrix = z.iter().map(|r| kept.iter().map(|j| r[*j]).collect()).collect();
        match ols(&reduced, squared, &OlsOptions::default()) {
            Ok(f) => fit = Some(f),
            Err(_) => {
                kept.pop();
            }
        }
    }
    let fit = match fit {
        Some(f) if f.r2.is_finite() => f,
        _ => return Err("The residuals have no spread to test.".into()),
    };
    let statistic = n * fit.r2;
    let df = kept.len() as f64;
    Ok(Heteroscedasticity { test, statistic, df, p: chi_square_right_tail(statistic, df), f: fit.f, f_p: fit.f_p })
}

/// Breusch–Pagan (studentized).
pub fn breusch_pagan(x: &[Vec<f64>], y: &[f64]) -> Result<Heteroscedasticity, String> {
    let e = residuals_of(x, y)?;
    auxiliary("breusch-pagan", x, &e.iter().map(|r| r * r).collect::<Vec<_>>())
}

/// White's test: the predictors, their squares and products.
pub fn white_test(x: &[Vec<f64>], y: &[f64]) -> Result<Heteroscedasticity, String> {
    let e = residuals_of(x, y)?;
    let k = x.first().map_or(0, |r| r.len());
    let z: Matrix = x
        .iter()
        .map(|row| {
            let mut out = row.clone();
            for a in 0..k {
                for b in a..k {
                    out.push(row[a] * row[b]);
                }
            }
            out
        })
        .collect();
    auxiliary("white", &z, &e.iter().map(|r| r * r).collect::<Vec<_>>())
}
