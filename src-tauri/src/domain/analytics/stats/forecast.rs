//! Forecasting (port of the web's `lib/stats/forecast.ts`): trendlines, exponential smoothing (Holt–Winters) with
//! the constants found by Nelder–Mead, season detection, classical decomposition, accuracy measures and back-tests.

use std::f64::consts::PI;

use super::descriptive::{mean, sum};
use super::optimize::{js_max, js_min, js_round, nelder_mead, SearchOptions};
use super::regression::{ols, polynomial_design, OlsOptions};
use super::special::normal_inv;

/// JavaScript's `toExponential(4)`: "1.2346e+5".
pub(crate) fn to_exponential4(n: f64) -> String {
    let text = format!("{n:.4e}");
    match text.split_once('e') {
        Some((mantissa, exponent)) if !exponent.starts_with('-') => format!("{mantissa}e+{exponent}"),
        _ => text,
    }
}

/// JavaScript's `String(n)` for a number that prints without an exponent.
pub(crate) fn js_string(n: f64) -> String {
    if n == 0.0 {
        return "0".into();
    }
    format!("{n}")
}

fn fmt(n: f64) -> String {
    if n.abs() >= 1e5 || (n.abs() < 1e-3 && n != 0.0) {
        to_exponential4(n)
    } else {
        js_string(js_round(n * 1e6) / 1e6)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Trendline {
    pub model: &'static str,
    pub degree: f64,
    pub coefficients: Vec<f64>,
    pub r2: f64,
    pub equation: String,
}

impl Trendline {
    pub fn predict(&self, v: f64) -> f64 {
        let c = &self.coefficients;
        match self.model {
            "linear" => c[0] + c[1] * v,
            "exponential" => c[0] * (c[1] * v).exp(),
            "logarithmic" => c[0] + c[1] * v.ln(),
            "power" => c[0] * v.powf(c[1]),
            _ => c.iter().enumerate().fold(0.0, |acc, (i, k)| acc + k * v.powi(i as i32)),
        }
    }
}

fn single(xs: &[f64]) -> Vec<Vec<f64>> {
    xs.iter().map(|v| vec![*v]).collect()
}

pub fn fit_trendline(xs: &[f64], ys: &[f64], model: &str, degree: f64) -> Result<Trendline, String> {
    let n = xs.len().min(ys.len());
    let (x, y) = (&xs[..n], &ys[..n]);
    let fit = |design: Vec<Vec<f64>>, target: Vec<f64>| ols(&design, &target, &OlsOptions::default());
    match model {
        "linear" => {
            let f = fit(single(x), y.to_vec())?;
            let (a, b) = (f.coefficients[0], f.coefficients[1]);
            Ok(Trendline { model: "linear", degree: 1.0, coefficients: vec![a, b], r2: f.r2, equation: format!("y = {}x {} {}", fmt(b), if a < 0.0 { "-" } else { "+" }, fmt(a.abs())) })
        }
        "exponential" => {
            if y.iter().any(|v| *v <= 0.0) {
                return Err("An exponential trendline needs every value above 0.".into());
            }
            let f = fit(single(x), y.iter().map(|v| v.ln()).collect())?;
            let (a, b) = (f.coefficients[0].exp(), f.coefficients[1]);
            Ok(Trendline { model: "exponential", degree: 1.0, coefficients: vec![a, b], r2: f.r2, equation: format!("y = {}e^({}x)", fmt(a), fmt(b)) })
        }
        "logarithmic" => {
            if x.iter().any(|v| *v <= 0.0) {
                return Err("A logarithmic trendline needs every x above 0.".into());
            }
            let f = fit(single(&x.iter().map(|v| v.ln()).collect::<Vec<_>>()), y.to_vec())?;
            let (a, b) = (f.coefficients[0], f.coefficients[1]);
            Ok(Trendline { model: "logarithmic", degree: 1.0, coefficients: vec![a, b], r2: f.r2, equation: format!("y = {}ln(x) {} {}", fmt(b), if a < 0.0 { "-" } else { "+" }, fmt(a.abs())) })
        }
        "power" => {
            if x.iter().any(|v| *v <= 0.0) || y.iter().any(|v| *v <= 0.0) {
                return Err("A power trendline needs every x and y above 0.".into());
            }
            let f = fit(single(&x.iter().map(|v| v.ln()).collect::<Vec<_>>()), y.iter().map(|v| v.ln()).collect())?;
            let (a, b) = (f.coefficients[0].exp(), f.coefficients[1]);
            Ok(Trendline { model: "power", degree: 1.0, coefficients: vec![a, b], r2: f.r2, equation: format!("y = {}x^{}", fmt(a), fmt(b)) })
        }
        _ => {
            let d = js_min(6.0, js_max(2.0, degree.trunc()));
            let f = fit(polynomial_design(x, d as usize), y.to_vec())?;
            let c = f.coefficients;
            let mut terms: Vec<String> = c
                .iter()
                .enumerate()
                .map(|(i, v)| {
                    let joint = if i == 0 {
                        ""
                    } else if *v < 0.0 {
                        " - "
                    } else {
                        " + "
                    };
                    let power = match i {
                        0 => String::new(),
                        1 => "x".into(),
                        _ => format!("x^{i}"),
                    };
                    format!("{joint}{}{power}", fmt(if i == 0 { *v } else { v.abs() }))
                })
                .collect();
            terms.reverse();
            Ok(Trendline { model: "polynomial", degree: d, coefficients: c, r2: f.r2, equation: format!("y = {}", terms.join("")) })
        }
    }
}

pub fn moving_average(ys: &[f64], window: f64) -> Vec<Option<f64>> {
    (0..ys.len())
        .map(|i| {
            if ((i + 1) as f64) < window {
                None
            } else {
                let w = window as usize;
                Some(mean(&ys[i + 1 - w..i + 1]))
            }
        })
        .collect()
}

/// `predicted[i]` as JavaScript reads it: past the end is undefined, which makes the arithmetic NaN.
fn at(xs: &[f64], i: usize) -> f64 {
    xs.get(i).copied().unwrap_or(f64::NAN)
}

pub fn rmse(actual: &[f64], predicted: &[f64]) -> f64 {
    mean(&actual.iter().enumerate().map(|(i, a)| (a - at(predicted, i)).powi(2)).collect::<Vec<_>>()).sqrt()
}

pub fn mae(actual: &[f64], predicted: &[f64]) -> f64 {
    mean(&actual.iter().enumerate().map(|(i, a)| (a - at(predicted, i)).abs()).collect::<Vec<_>>())
}

pub fn mape(actual: &[f64], predicted: &[f64]) -> f64 {
    let rows: Vec<(f64, f64)> = actual.iter().enumerate().map(|(i, a)| (*a, at(predicted, i))).filter(|(a, _)| *a != 0.0).collect();
    if rows.is_empty() {
        f64::NAN
    } else {
        mean(&rows.iter().map(|(a, p)| ((a - p) / a).abs()).collect::<Vec<_>>())
    }
}

pub fn smape(actual: &[f64], predicted: &[f64]) -> f64 {
    mean(&actual.iter().enumerate().map(|(i, a)| if *a == 0.0 && at(predicted, i) == 0.0 { 0.0 } else { 2.0 * (a - at(predicted, i)).abs() / (a.abs() + at(predicted, i).abs()) }).collect::<Vec<_>>())
}

pub fn mase(actual: &[f64], predicted: &[f64], training: &[f64], season: usize) -> f64 {
    let scale = mean(&training[season.min(training.len())..].iter().enumerate().map(|(i, v)| (v - training[i]).abs()).collect::<Vec<_>>());
    if scale == 0.0 {
        f64::NAN
    } else {
        mae(actual, predicted) / scale
    }
}

pub fn autocorrelation(ys: &[f64], lag: usize) -> f64 {
    let m = mean(ys);
    let denominator = sum(&ys.iter().map(|v| (v - m).powi(2)).collect::<Vec<_>>());
    if denominator == 0.0 || lag >= ys.len() {
        return 0.0;
    }
    let mut num = 0.0;
    for i in lag..ys.len() {
        num += (ys[i] - m) * (ys[i - lag] - m);
    }
    num / denominator
}

pub fn detect_seasonality(ys: &[f64], max_period: Option<f64>) -> Result<f64, String> {
    let n = ys.len();
    if n < 6 {
        return Ok(1.0);
    }
    let fit = ols(&(0..n).map(|i| vec![i as f64]).collect::<Vec<_>>(), ys, &OlsOptions::default())?;
    let detrended: Vec<f64> = ys.iter().enumerate().map(|(i, v)| v - (fit.coefficients[0] + fit.coefficients[1] * i as f64)).collect();
    let mut best = 1.0;
    let mut best_score = 0.3;
    let limit = js_min(max_period.unwrap_or((n / 2) as f64), (n / 2) as f64);
    let mut period = 2usize;
    while (period as f64) <= limit {
        let r = autocorrelation(&detrended, period);
        let left = autocorrelation(&detrended, period - 1);
        let right = autocorrelation(&detrended, period + 1);
        let double = if period * 2 < n - 1 { autocorrelation(&detrended, period * 2) } else { r };
        let score = js_min(r, (r + double) / 2.0 + 0.1);
        if r > left && r >= right && score > best_score + 1e-9 {
            best = period as f64;
            best_score = score;
        }
        period += 1;
    }
    Ok(best)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EtsSettings {
    pub period: usize,
    pub trend: &'static str,
    pub seasonal: &'static str,
    pub alpha: f64,
    pub beta: f64,
    pub gamma: f64,
    pub phi: f64,
}

struct Run {
    fitted: Vec<f64>,
    level: f64,
    slope: f64,
    seasonal: Vec<f64>,
    sse: f64,
}

fn run(y: &[f64], o: &EtsSettings) -> Run {
    let n = y.len();
    let m = o.period;
    let multiplicative = o.seasonal == "multiplicative";
    let season = o.seasonal != "none" && m > 1;
    let first_block = if season { &y[..m.min(n)] } else { &y[..n.min(2)] };
    let mut level = if season { mean(first_block) } else { y[0] };
    let mut slope = 0.0;
    if o.trend != "none" {
        if season && n >= 2 * m {
            slope = (mean(&y[m..2 * m]) - mean(&y[..m])) / m as f64;
        } else if n >= 2 {
            slope = y[1] - y[0];
        }
    }
    let mut seasonal = vec![if multiplicative { 1.0 } else { 0.0 }; if season { m } else { 0 }];
    if season {
        for i in 0..m {
            seasonal[i] = if multiplicative {
                if level == 0.0 {
                    1.0
                } else {
                    y[i] / level
                }
            } else {
                y[i] - level
            };
        }
    }
    let mut fitted = Vec::with_capacity(n);
    let mut sse = 0.0;
    let phi = if o.trend == "damped" { o.phi } else { 1.0 };
    for t in 0..n {
        let s = if season {
            seasonal[t % m]
        } else if multiplicative {
            1.0
        } else {
            0.0
        };
        let base = level + if o.trend == "none" { 0.0 } else { phi * slope };
        let prediction = if multiplicative && season { base * s } else { base + s };
        fitted.push(prediction);
        if t >= if season { m } else { 1 } {
            sse += (y[t] - prediction).powi(2);
        }
        let previous_level = level;
        let mut deseasonalised = y[t];
        if season {
            deseasonalised = if multiplicative { y[t] / if s == 0.0 { 1.0 } else { s } } else { y[t] - s };
        }
        level = o.alpha * deseasonalised + (1.0 - o.alpha) * base;
        if o.trend != "none" {
            slope = o.beta * (level - previous_level) + (1.0 - o.beta) * phi * slope;
        }
        if season {
            seasonal[t % m] = if multiplicative { o.gamma * (y[t] / if level == 0.0 { 1.0 } else { level }) + (1.0 - o.gamma) * s } else { o.gamma * (y[t] - level) + (1.0 - o.gamma) * s };
        }
    }
    Run { fitted, level, slope, seasonal, sse }
}

#[derive(Debug, Clone, Default)]
pub struct EtsOptions {
    pub period: Option<f64>,
    pub trend: Option<String>,
    pub seasonal: Option<String>,
    pub alpha: Option<f64>,
    pub beta: Option<f64>,
    pub gamma: Option<f64>,
    pub phi: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EtsFit {
    pub settings: EtsSettings,
    pub fitted: Vec<f64>,
    pub residuals: Vec<f64>,
    pub sse: f64,
    pub sigma: f64,
    pub aic: f64,
    pub rmse: f64,
    pub mae: f64,
    pub mape: f64,
    pub mase: f64,
    pub level: f64,
    pub slope: f64,
    pub season_indices: Vec<f64>,
    n: usize,
}

fn trend_name(text: Option<&str>) -> &'static str {
    match text {
        Some("none") => "none",
        Some("damped") => "damped",
        _ => "additive",
    }
}

fn seasonal_name(text: &str) -> &'static str {
    match text {
        "none" => "none",
        "multiplicative" => "multiplicative",
        _ => "additive",
    }
}

pub fn fit_ets(y: &[f64], options: &EtsOptions) -> Result<EtsFit, String> {
    let n = y.len();
    if n < 4 {
        return Err("Forecasting needs at least 4 values.".into());
    }
    let period = js_max(1.0, options.period.unwrap_or(1.0).trunc()) as usize;
    let seasonal = if period > 1 { seasonal_name(options.seasonal.as_deref().unwrap_or("additive")) } else { "none" };
    if seasonal != "none" && n < 2 * period {
        return Err(format!("A season of {period} needs at least {} values; there are {n}.", 2 * period));
    }
    if seasonal == "multiplicative" && y.iter().any(|v| *v <= 0.0) {
        return Err("A multiplicative season needs every value above 0.".into());
    }
    let trend = trend_name(options.trend.as_deref());
    let mut free: Vec<&str> = Vec::new();
    let base = EtsSettings { period, trend, seasonal, alpha: options.alpha.unwrap_or(0.5), beta: options.beta.unwrap_or(0.1), gamma: options.gamma.unwrap_or(0.1), phi: options.phi.unwrap_or(0.98) };
    if options.alpha.is_none() {
        free.push("alpha");
    }
    if trend != "none" && options.beta.is_none() {
        free.push("beta");
    }
    if seasonal != "none" && options.gamma.is_none() {
        free.push("gamma");
    }
    if trend == "damped" && options.phi.is_none() {
        free.push("phi");
    }
    let build = |x: &[f64]| -> EtsSettings {
        let mut o = base;
        for (i, key) in free.iter().enumerate() {
            let v = if *key == "phi" { js_min(0.995, js_max(0.8, x[i])) } else { js_min(1.0, js_max(0.0, x[i])) };
            match *key {
                "alpha" => o.alpha = v,
                "beta" => o.beta = v,
                "gamma" => o.gamma = v,
                _ => o.phi = v,
            }
        }
        o
    };
    let mut best = base;
    if !free.is_empty() {
        let mut best_sse = f64::INFINITY;
        for start in [0.2, 0.5, 0.8] {
            let initial: Vec<f64> = free.iter().map(|k| if *k == "phi" { 0.95 } else if *k == "alpha" { start } else { js_min(0.5, start / 2.0) }).collect();
            let objective = |x: &[f64]| run(y, &build(x)).sse;
            let result = nelder_mead(&objective, &initial, &SearchOptions { max_iterations: Some(400), tolerance: Some(1e-12), ..Default::default() });
            if result.value < best_sse {
                best_sse = result.value;
                best = build(&result.x);
            }
        }
    }
    let r = run(y, &best);
    let skip = if seasonal != "none" { period } else { 1 };
    let residuals: Vec<f64> = y.iter().enumerate().map(|(i, v)| v - r.fitted[i]).collect();
    let used = &residuals[skip.min(n)..];
    let k = free.len() + 2 + if seasonal != "none" { period } else { 0 };
    let sigma = (sum(&used.iter().map(|e| e * e).collect::<Vec<_>>()) / js_max(1.0, used.len() as f64 - k as f64)).sqrt();
    let used_n = used.len() as f64;
    let log_like = -used_n / 2.0 * ((2.0 * PI).ln() + (js_max(r.sse, 1e-300) / used_n).ln() + 1.0);
    let fitted_used = &r.fitted[skip.min(n)..];
    let actual_used = &y[skip.min(n)..];
    Ok(EtsFit {
        settings: best,
        residuals,
        sse: r.sse,
        sigma,
        aic: 2.0 * k as f64 - 2.0 * log_like,
        rmse: rmse(actual_used, fitted_used),
        mae: mae(actual_used, fitted_used),
        mape: mape(actual_used, fitted_used),
        mase: mase(actual_used, fitted_used, y, if seasonal != "none" { period } else { 1 }),
        level: r.level,
        slope: r.slope,
        season_indices: r.seasonal,
        fitted: r.fitted,
        n,
    })
}

/// (value, lower, upper) for each step ahead.
pub fn ets_forecast(fit: &EtsFit, steps: usize, confidence: f64) -> Vec<(f64, f64, f64)> {
    let best = &fit.settings;
    let z = -normal_inv((1.0 - confidence) / 2.0);
    let phi = if best.trend == "damped" { best.phi } else { 1.0 };
    let mut out = Vec::new();
    for h in 1..=steps {
        let mut damp = 0.0;
        let mut phi_power = 1.0;
        for _ in 1..=h {
            phi_power *= phi;
            damp += phi_power;
        }
        let s = if best.seasonal != "none" { fit.season_indices[(fit.n + h - 1) % best.period] } else { 0.0 };
        let level_part = fit.level + if best.trend == "none" { 0.0 } else { damp * fit.slope };
        let value = if best.seasonal == "multiplicative" { level_part * s } else { level_part + s };
        let mut variance = 1.0;
        for j in 1..h {
            let mut c = best.alpha;
            if best.trend != "none" {
                let mut d = 0.0;
                let mut p = 1.0;
                for _ in 1..=j {
                    p *= phi;
                    d += p;
                }
                c += best.alpha * best.beta * d;
            }
            if best.seasonal != "none" && j % best.period == 0 {
                c += best.gamma * (1.0 - best.alpha);
            }
            variance += c * c;
        }
        let half = z * fit.sigma * variance.sqrt() * if best.seasonal == "multiplicative" { s.abs() } else { 1.0 };
        out.push((value, value - half, value + half));
    }
    out
}

/// Excel's Forecast Sheet: (fit, period, points).
pub fn forecast_sheet(y: &[f64], horizon: usize, period: Option<f64>, confidence: Option<f64>, trend: Option<String>, seasonal: Option<String>) -> Result<(EtsFit, f64, Vec<(f64, f64, f64)>), String> {
    let period = match period {
        Some(p) => p,
        None => detect_seasonality(y, None)?,
    };
    let fit = fit_ets(y, &EtsOptions { period: Some(period), trend: Some(trend.unwrap_or_else(|| "additive".into())), seasonal: Some(seasonal.unwrap_or_else(|| "additive".into())), ..Default::default() })?;
    let points = ets_forecast(&fit, horizon, confidence.unwrap_or(0.95));
    Ok((fit, period, points))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Decomposition {
    pub trend: Vec<Option<f64>>,
    pub seasonal: Vec<f64>,
    pub residual: Vec<Option<f64>>,
    pub indices: Vec<f64>,
}

pub fn decompose(y: &[f64], period: usize, multiplicative: bool) -> Result<Decomposition, String> {
    let n = y.len();
    if period < 2 || n < 2 * period {
        return Err(format!("Decomposition needs at least two seasons: {} values for a season of {period}.", 2 * period));
    }
    let trend: Vec<Option<f64>> = (0..n)
        .map(|i| {
            if period % 2 == 1 {
                let half = (period - 1) / 2;
                if i < half || i + half >= n {
                    None
                } else {
                    Some(mean(&y[i - half..i + half + 1]))
                }
            } else {
                let half = period / 2;
                if i < half || i + half >= n {
                    return None;
                }
                let window = &y[i - half..i + half + 1];
                Some((sum(window) - window[0] / 2.0 - window[window.len() - 1] / 2.0) / period as f64)
            }
        })
        .collect();
    let detrended: Vec<Option<f64>> = y.iter().enumerate().map(|(i, v)| trend[i].map(|t| if multiplicative { v / t } else { v - t })).collect();
    let raw: Vec<f64> = (0..period)
        .map(|k| {
            let vals: Vec<f64> = detrended.iter().enumerate().filter(|(i, v)| i % period == k && v.is_some()).map(|(_, v)| v.unwrap()).collect();
            if vals.is_empty() {
                0.0
            } else {
                mean(&vals)
            }
        })
        .collect();
    let centre = mean(&raw);
    let indices: Vec<f64> = raw.iter().map(|v| if multiplicative { v / centre } else { v - centre }).collect();
    let seasonal: Vec<f64> = (0..n).map(|i| indices[i % period]).collect();
    let residual = y.iter().enumerate().map(|(i, v)| trend[i].map(|t| if multiplicative { v / (t * seasonal[i]) } else { v - t - seasonal[i] })).collect();
    Ok(Decomposition { trend, seasonal, residual, indices })
}

#[derive(Debug, Clone, PartialEq)]
pub struct Backtest {
    pub rmse: f64,
    pub mae: f64,
    pub mape: f64,
    pub mase: f64,
    pub actual: Vec<f64>,
    pub predicted: Vec<f64>,
}

pub fn backtest_holdout(y: &[f64], horizon: usize, forecaster: &dyn Fn(&[f64], usize) -> Vec<f64>) -> Backtest {
    let split = y.len().saturating_sub(horizon);
    let (train, actual) = (&y[..split], &y[split..]);
    let predicted = forecaster(train, horizon);
    Backtest { rmse: rmse(actual, &predicted), mae: mae(actual, &predicted), mape: mape(actual, &predicted), mase: mase(actual, &predicted, train, 1), actual: actual.to_vec(), predicted }
}

pub fn backtest_rolling(y: &[f64], horizon: usize, start: usize, forecaster: &dyn Fn(&[f64], usize) -> Vec<f64>, step: usize) -> Backtest {
    let mut actual = Vec::new();
    let mut predicted = Vec::new();
    let mut origin = start;
    while origin + horizon <= y.len() {
        let pred = forecaster(&y[..origin], horizon);
        for h in 0..horizon {
            actual.push(y[origin + h]);
            predicted.push(pred.get(h).copied().unwrap_or(f64::NAN));
        }
        origin += step;
    }
    let training = &y[..start.min(y.len())];
    Backtest { rmse: rmse(&actual, &predicted), mae: mae(&actual, &predicted), mape: mape(&actual, &predicted), mase: mase(&actual, &predicted, training, 1), actual, predicted }
}
