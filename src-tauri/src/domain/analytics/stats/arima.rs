//! ARIMA(p, d, q) with an optional seasonal difference, and auto-ARIMA (port of the web's `lib/stats/arima.ts`).

use std::f64::consts::PI;

use super::distributions::normal_inverse;
use super::optimize::{js_max, nelder_mead, SearchOptions};

fn mean(x: &[f64]) -> f64 {
    if x.is_empty() {
        0.0
    } else {
        x.iter().fold(0.0, |s, v| s + v) / x.len() as f64
    }
}

fn difference(x: &[f64], lag: usize) -> Vec<f64> {
    if lag >= x.len() {
        return vec![];
    }
    x[lag..].iter().enumerate().map(|(i, v)| v - x[i]).collect()
}

fn from_partials(r: &[f64]) -> Vec<f64> {
    let mut a: Vec<f64> = Vec::with_capacity(r.len());
    for j in 0..r.len() {
        let prev = a.clone();
        a.push(r[j]);
        for k in 0..j {
            a[k] = prev[k] - r[j] * prev[j - 1 - k];
        }
    }
    a
}

/// KPSS statistic of level stationarity (5% critical value 0.463).
pub fn kpss(x: &[f64]) -> f64 {
    let n = x.len();
    let nf = n as f64;
    let m = mean(x);
    let e: Vec<f64> = x.iter().map(|v| v - m).collect();
    let (mut s, mut sum_s2) = (0.0, 0.0);
    for v in &e {
        s += v;
        sum_s2 += s * s;
    }
    let lags = js_max(1.0, (12.0 * (nf / 100.0).powf(0.25)).floor()) as usize;
    let mut variance = e.iter().fold(0.0, |a, v| a + v * v) / nf;
    for l in 1..=lags {
        let mut cov = 0.0;
        for t in l..n {
            cov += e[t] * e[t - l];
        }
        variance += 2.0 * (1.0 - l as f64 / (lags as f64 + 1.0)) * cov / nf;
    }
    sum_s2 / (nf * nf * js_max(variance, 1e-300))
}

pub fn choose_differences(x: &[f64], max: usize) -> usize {
    let mut series = x.to_vec();
    for d in 0..max {
        if series.len() < 8 || kpss(&series) < 0.463 {
            return d;
        }
        series = difference(&series, 1);
    }
    max
}

fn arma_residuals(w: &[f64], ar: &[f64], ma: &[f64]) -> Vec<f64> {
    let mut e = vec![0.0; w.len()];
    let p = ar.len();
    for t in p..w.len() {
        let mut pred = 0.0;
        for i in 0..p {
            pred += ar[i] * w[t - 1 - i];
        }
        let mut j = 0;
        while j < ma.len() && t >= 1 + j && t - 1 - j >= p {
            pred += ma[j] * e[t - 1 - j];
            j += 1;
        }
        e[t] = w[t] - pred;
    }
    e
}

#[derive(Debug, Clone, PartialEq)]
pub struct ArimaFit {
    pub p: usize,
    pub d: usize,
    pub q: usize,
    pub ar: Vec<f64>,
    pub ma: Vec<f64>,
    pub mean: f64,
    pub sigma2: f64,
    pub n: f64,
    pub log_likelihood: f64,
    pub aic: f64,
    pub bic: f64,
    pub seasonal_period: usize,
    pub seasonal_differences: usize,
    pub fitted: Vec<Option<f64>>,
    pub residuals: Vec<Option<f64>>,
    levels: Vec<(usize, Vec<f64>)>,
    z: Vec<f64>,
    e: Vec<f64>,
    big: Vec<f64>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ArimaOptions {
    pub seasonal_period: Option<f64>,
    pub seasonal_differences: Option<f64>,
}

pub fn fit_arima(y: &[f64], p: usize, d: usize, q: usize, options: ArimaOptions) -> Result<ArimaFit, String> {
    let m = match options.seasonal_period {
        Some(s) if s > 1.0 => s.trunc() as usize,
        _ => 0,
    };
    let seasonal_differences = if m > 0 { js_max(0.0, options.seasonal_differences.unwrap_or(1.0).trunc()) as usize } else { 0 };
    if y.iter().any(|v| !v.is_finite()) {
        return Err("ARIMA needs every value of the series to be a number.".into());
    }
    let mut levels: Vec<(usize, Vec<f64>)> = Vec::new();
    let mut w = y.to_vec();
    for _ in 0..seasonal_differences {
        levels.push((m, w[w.len().saturating_sub(m)..].to_vec()));
        w = difference(&w, m);
    }
    for _ in 0..d {
        levels.push((1, w[w.len().saturating_sub(1)..].to_vec()));
        w = difference(&w, 1);
    }
    if w.len() < p + q + 5 {
        return Err(format!("The series is too short for an ARIMA({p},{d},{q}) model: it has {} values left after differencing.", w.len()));
    }
    let centre = if d == 0 && seasonal_differences == 0 { mean(&w) } else { 0.0 };
    let z: Vec<f64> = w.iter().map(|v| v - centre).collect();
    let k = p + q;
    let unpack = |theta: &[f64]| -> (Vec<f64>, Vec<f64>) {
        let ar = from_partials(&theta[..p].iter().map(|v| v.tanh()).collect::<Vec<_>>());
        let ma = from_partials(&theta[p..].iter().map(|v| v.tanh()).collect::<Vec<_>>()).iter().map(|c| -c).collect();
        (ar, ma)
    };
    let css = |theta: &[f64]| -> f64 {
        let (ar, ma) = unpack(theta);
        let e = arma_residuals(&z, &ar, &ma);
        let mut s = 0.0;
        for t in p..e.len() {
            s += e[t] * e[t];
        }
        s
    };
    let (mut ar, mut ma) = (vec![], vec![]);
    if k > 0 {
        let options = SearchOptions { max_iterations: Some(600 * k), tolerance: Some(1e-12), step: Some(0.3), ..Default::default() };
        let mut results: Vec<_> = [vec![0.1; k], vec![-0.1; k]].iter().map(|s| nelder_mead(&css, s, &options)).collect();
        results.sort_by(|a, b| a.value.partial_cmp(&b.value).unwrap_or(std::cmp::Ordering::Equal));
        (ar, ma) = unpack(&results[0].x);
    }
    let e = arma_residuals(&z, &ar, &ma);
    let used = &e[p.min(e.len())..];
    let sigma2 = js_max(used.iter().fold(0.0, |s, v| s + v * v) / js_max(1.0, used.len() as f64), 1e-300);
    let n_used = used.len() as f64;
    let log_likelihood = -n_used / 2.0 * ((2.0 * PI * sigma2).ln() + 1.0);
    let params = (k + 1 + if d == 0 && seasonal_differences == 0 { 1 } else { 0 }) as f64;
    let aic = -2.0 * log_likelihood + 2.0 * params;
    let bic = -2.0 * log_likelihood + n_used.ln() * params;
    let lost = y.len() - w.len();
    let mut fitted = vec![None; y.len()];
    let mut residuals = vec![None; y.len()];
    if levels.is_empty() {
        for t in p..y.len() {
            fitted[t] = Some(y[t] - e[t]);
            residuals[t] = Some(e[t]);
        }
    } else {
        for t in p..w.len() {
            let orig = t + lost;
            fitted[orig] = Some(y[orig] - e[t]);
            residuals[orig] = Some(e[t]);
        }
    }
    let times = |a: &[f64], b: &[f64]| -> Vec<f64> {
        let mut out = vec![0.0; a.len() + b.len() - 1];
        for (i, x) in a.iter().enumerate() {
            for (j, v) in b.iter().enumerate() {
                out[i + j] += x * v;
            }
        }
        out
    };
    let mut big: Vec<f64> = std::iter::once(1.0).chain(ar.iter().map(|c| -c)).collect();
    for _ in 0..d {
        big = times(&big, &[1.0, -1.0]);
    }
    for _ in 0..seasonal_differences {
        let mut seasonal = vec![1.0];
        seasonal.extend(std::iter::repeat_n(0.0, m - 1));
        seasonal.push(-1.0);
        big = times(&big, &seasonal);
    }
    Ok(ArimaFit { p, d, q, ar, ma, mean: centre, sigma2, n: n_used, log_likelihood, aic, bic, seasonal_period: m, seasonal_differences, fitted, residuals, levels, z, e, big })
}

/// (value, lower, upper) for each step ahead.
pub fn arima_forecast(fit: &ArimaFit, horizon: usize, confidence: f64) -> Vec<(f64, f64, f64)> {
    let mut history = fit.z.clone();
    let mut errors = fit.e.clone();
    let mut out = Vec::with_capacity(horizon);
    for _ in 0..horizon {
        let mut pred = 0.0;
        for i in 0..fit.p {
            pred += fit.ar[i] * history[history.len() - 1 - i];
        }
        for j in 0..fit.q {
            pred += fit.ma[j] * if errors.len() > j { errors[errors.len() - 1 - j] } else { 0.0 };
        }
        history.push(pred);
        errors.push(0.0);
        out.push(pred + fit.mean);
    }
    let mut series = out;
    for (lag, tail) in fit.levels.iter().rev() {
        let mut restored: Vec<f64> = Vec::with_capacity(series.len());
        for h in 0..series.len() {
            let prev = if h < *lag { tail[tail.len() - lag + h] } else { restored[h - lag] };
            restored.push(prev + series[h]);
        }
        series = restored;
    }
    let theta: Vec<f64> = std::iter::once(1.0).chain(fit.ma.iter().copied()).collect();
    let mut psi: Vec<f64> = Vec::with_capacity(horizon);
    for j in 0..horizon {
        let mut v = if j < theta.len() { theta[j] } else { 0.0 };
        let mut i = 1;
        while i < fit.big.len() && i <= j {
            v -= fit.big[i] * psi[j - i];
            i += 1;
        }
        psi.push(v);
    }
    let z95 = normal_inverse(1.0 - (1.0 - confidence) / 2.0, 0.0, 1.0);
    series
        .iter()
        .enumerate()
        .map(|(h, value)| {
            let half = z95 * (fit.sigma2 * psi[..h + 1].iter().fold(0.0, |s, v| s + v * v)).sqrt();
            (*value, value - half, value + half)
        })
        .collect()
}

/// d from KPSS, then the p and q with the smallest AIC: (best, every order tried with its AIC, best first).
pub fn auto_arima(y: &[f64], options: ArimaOptions, max_p: usize, max_q: usize, d: Option<usize>) -> Result<(ArimaFit, Vec<((usize, usize, usize), f64)>), String> {
    let m = match options.seasonal_period {
        Some(s) if s > 1.0 => s.trunc() as usize,
        _ => 0,
    };
    let mut base = y.to_vec();
    if m > 0 && options.seasonal_differences.unwrap_or(1.0) > 0.0 {
        base = difference(&base, m);
    }
    let d = d.unwrap_or_else(|| choose_differences(&base, 2));
    let mut tried: Vec<((usize, usize, usize), f64, ArimaFit)> = Vec::new();
    for p in 0..=max_p {
        for q in 0..=max_q {
            if let Ok(fit) = fit_arima(y, p, d, q, options) {
                if fit.aic.is_finite() {
                    tried.push(((p, d, q), fit.aic, fit));
                }
            }
        }
    }
    if tried.is_empty() {
        return Err("No ARIMA model could be fitted: the series is too short.".into());
    }
    tried.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let orders = tried.iter().map(|(o, aic, _)| (*o, *aic)).collect();
    Ok((tried.swap_remove(0).2, orders))
}
