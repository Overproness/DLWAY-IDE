//! Fitting a distribution to a column by maximum likelihood, and the Q-Q table (port of the web's `lib/stats/fit.ts`).

use std::f64::consts::PI;

use super::descriptive::sorted_copy;
use super::distributions::{exponential_cdf, gamma_cdf, gamma_inverse, lognormal_cdf, normal_dist, normal_inverse, poisson_cdf, poisson_pmf, weibull_cdf};
use super::nonparametric::ks_one_sample;
use super::special::{is_integer, lgamma};

pub const DISTRIBUTIONS: [&str; 6] = ["normal", "lognormal", "exponential", "gamma", "weibull", "poisson"];

/// The fitted parameters by name, in the web's order.
pub type Parameters = Vec<(&'static str, f64)>;

fn param(p: &Parameters, name: &str) -> f64 {
    p.iter().find(|(k, _)| *k == name).map_or(f64::NAN, |(_, v)| *v)
}

fn mean(xs: &[f64]) -> f64 {
    xs.iter().fold(0.0, |s, v| s + v) / xs.len() as f64
}

fn digamma(x: f64) -> f64 {
    let mut r = 0.0;
    let mut v = x;
    while v < 6.0 {
        r -= 1.0 / v;
        v += 1.0;
    }
    let f = 1.0 / (v * v);
    r + v.ln() - 0.5 / v - f * (1.0 / 12.0 - f * (1.0 / 120.0 - f * (1.0 / 252.0 - f * (1.0 / 240.0 - f / 132.0))))
}

fn trigamma(x: f64) -> f64 {
    let mut r = 0.0;
    let mut v = x;
    while v < 6.0 {
        r += 1.0 / (v * v);
        v += 1.0;
    }
    let f = 1.0 / (v * v);
    r + 1.0 / v + f / 2.0 + f / v * (1.0 / 6.0 - f * (1.0 / 30.0 - f * (1.0 / 42.0 - f / 30.0)))
}

fn weibull_shape(x: &[f64]) -> f64 {
    let logs: Vec<f64> = x.iter().map(|v| v.ln()).collect();
    let mean_log = mean(&logs);
    let sd = mean(&logs.iter().map(|l| (l - mean_log).powi(2)).collect::<Vec<_>>()).sqrt();
    let mut k = if sd > 0.0 { 1.2 / sd } else { 1.0 };
    for _ in 0..100 {
        let xk: Vec<f64> = x.iter().map(|v| v.powf(k)).collect();
        let s0 = xk.iter().fold(0.0, |a, b| a + b);
        let s1 = xk.iter().enumerate().fold(0.0, |a, (j, b)| a + b * logs[j]);
        let s2 = xk.iter().enumerate().fold(0.0, |a, (j, b)| a + b * logs[j] * logs[j]);
        let g = s1 / s0 - 1.0 / k - mean_log;
        let dg = (s2 * s0 - s1 * s1) / (s0 * s0) + 1.0 / (k * k);
        let next = k - g / dg;
        if !next.is_finite() || next <= 0.0 {
            break;
        }
        if (next - k).abs() < 1e-10 * k {
            return next;
        }
        k = next;
    }
    k
}

/// Why the data cannot come from the distribution, or None.
pub fn refusal(name: &str, x: &[f64]) -> Option<&'static str> {
    match name {
        "normal" => (x.len() < 2).then_some("needs at least 2 values"),
        "lognormal" | "gamma" | "weibull" => x.iter().any(|v| *v <= 0.0).then_some("needs values above 0"),
        "exponential" => {
            if x.iter().any(|v| *v < 0.0) {
                Some("needs values of 0 or more")
            } else if mean(x) <= 0.0 {
                Some("needs values above 0")
            } else {
                None
            }
        }
        "poisson" => {
            if x.iter().any(|v| *v < 0.0 || !is_integer(*v)) {
                Some("needs whole numbers of 0 or more")
            } else if mean(x) <= 0.0 {
                Some("needs a count above 0")
            } else {
                None
            }
        }
        _ => Some("is not a distribution DLWAY fits"),
    }
}

pub fn fit_parameters(name: &str, x: &[f64]) -> Parameters {
    match name {
        "normal" => {
            let m = mean(x);
            vec![("mean", m), ("sd", mean(&x.iter().map(|v| (v - m).powi(2)).collect::<Vec<_>>()).sqrt())]
        }
        "lognormal" => {
            let l: Vec<f64> = x.iter().map(|v| v.ln()).collect();
            let m = mean(&l);
            vec![("meanlog", m), ("sdlog", mean(&l.iter().map(|v| (v - m).powi(2)).collect::<Vec<_>>()).sqrt())]
        }
        "exponential" => vec![("rate", 1.0 / mean(x))],
        "gamma" => {
            let m = mean(x);
            let s = m.ln() - mean(&x.iter().map(|v| v.ln()).collect::<Vec<_>>());
            let mut k = (3.0 - s + ((s - 3.0).powi(2) + 24.0 * s).sqrt()) / (12.0 * s);
            let mut i = 0;
            while i < 50 && k.is_finite() {
                let next = k - (k.ln() - digamma(k) - s) / (1.0 / k - trigamma(k));
                if !next.is_finite() || next <= 0.0 {
                    break;
                }
                if (next - k).abs() < 1e-12 * k {
                    k = next;
                    break;
                }
                k = next;
                i += 1;
            }
            vec![("shape", k), ("scale", m / k)]
        }
        "weibull" => {
            let shape = weibull_shape(x);
            vec![("shape", shape), ("scale", mean(&x.iter().map(|v| v.powf(shape)).collect::<Vec<_>>()).powf(1.0 / shape))]
        }
        _ => vec![("lambda", mean(x))],
    }
}

fn log_pdf(name: &str, v: f64, p: &Parameters) -> f64 {
    match name {
        "normal" => -param(p, "sd").ln() - 0.5 * (2.0 * PI).ln() - 0.5 * ((v - param(p, "mean")) / param(p, "sd")).powi(2),
        "lognormal" => -(v * param(p, "sdlog")).ln() - 0.5 * (2.0 * PI).ln() - 0.5 * ((v.ln() - param(p, "meanlog")) / param(p, "sdlog")).powi(2),
        "exponential" => param(p, "rate").ln() - param(p, "rate") * v,
        "gamma" => (param(p, "shape") - 1.0) * v.ln() - v / param(p, "scale") - lgamma(param(p, "shape")) - param(p, "shape") * param(p, "scale").ln(),
        "weibull" => (param(p, "shape") / param(p, "scale")).ln() + (param(p, "shape") - 1.0) * (v / param(p, "scale")).ln() - (v / param(p, "scale")).powf(param(p, "shape")),
        _ => poisson_pmf(v, param(p, "lambda")).ln(),
    }
}

fn cdf(name: &str, v: f64, p: &Parameters) -> f64 {
    match name {
        "normal" => normal_dist(v, param(p, "mean"), param(p, "sd"), true),
        "lognormal" => lognormal_cdf(v, param(p, "meanlog"), param(p, "sdlog")),
        "exponential" => exponential_cdf(v, param(p, "rate")),
        "gamma" => gamma_cdf(v, param(p, "shape"), param(p, "scale")),
        "weibull" => weibull_cdf(v, param(p, "shape"), param(p, "scale")),
        _ => poisson_cdf(v.floor(), param(p, "lambda")),
    }
}

fn inverse(name: &str, q: f64, p: &Parameters) -> f64 {
    match name {
        "normal" => normal_inverse(q, param(p, "mean"), param(p, "sd")),
        "lognormal" => normal_inverse(q, param(p, "meanlog"), param(p, "sdlog")).exp(),
        "exponential" => -(1.0 - q).ln() / param(p, "rate"),
        "gamma" => gamma_inverse(q, param(p, "shape"), param(p, "scale")),
        "weibull" => param(p, "scale") * (-(1.0 - q).ln()).powf(1.0 / param(p, "shape")),
        _ => {
            let mut k = 0.0;
            while poisson_cdf(k, param(p, "lambda")) < q && k < 1e6 {
                k += 1.0;
            }
            k
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DistributionFit {
    pub distribution: String,
    pub parameters: Parameters,
    pub log_likelihood: f64,
    pub aic: f64,
    pub bic: f64,
    pub ks_distance: f64,
    pub ks_p: f64,
    pub n: f64,
}

pub fn fit_distribution(name: &str, x: &[f64]) -> DistributionFit {
    let params = fit_parameters(name, x);
    let log_likelihood = x.iter().fold(0.0, |s, v| s + log_pdf(name, *v, &params));
    let k = params.len() as f64;
    let (d, p) = ks_one_sample(x, &|v| cdf(name, v, &params));
    DistributionFit {
        distribution: name.to_string(),
        log_likelihood,
        aic: 2.0 * k - 2.0 * log_likelihood,
        bic: k * (x.len() as f64).ln() - 2.0 * log_likelihood,
        ks_distance: d,
        ks_p: p,
        n: x.len() as f64,
        parameters: params,
    }
}

/// Every candidate the data can come from, best AIC first, and the refused ones with the reason.
pub fn fit_distributions(x: &[f64], names: &[String]) -> (Vec<DistributionFit>, Vec<(String, &'static str)>) {
    let mut fits = Vec::new();
    let mut refused = Vec::new();
    for name in names {
        match refusal(name, x) {
            Some(reason) => refused.push((name.clone(), reason)),
            None => fits.push(fit_distribution(name, x)),
        }
    }
    fits.sort_by(|a, b| a.aic.partial_cmp(&b.aic).unwrap_or(std::cmp::Ordering::Equal));
    (fits, refused)
}

#[derive(Debug, Clone, PartialEq)]
pub struct QqPoint {
    pub rank: f64,
    pub probability: f64,
    pub theoretical: f64,
    pub sample: f64,
}

pub fn qq_points(x: &[f64], name: &str, params: Option<Parameters>) -> Vec<QqPoint> {
    let p = params.unwrap_or_else(|| fit_parameters(name, x));
    let sorted = sorted_copy(x);
    let n = sorted.len() as f64;
    sorted
        .iter()
        .enumerate()
        .map(|(i, sample)| {
            let probability = (i as f64 + 0.5) / n;
            QqPoint { rank: i as f64 + 1.0, probability, theoretical: inverse(name, probability, &p), sample: *sample }
        })
        .collect()
}

pub fn qq_correlation(points: &[QqPoint]) -> f64 {
    let a: Vec<f64> = points.iter().map(|q| q.theoretical).collect();
    let b: Vec<f64> = points.iter().map(|q| q.sample).collect();
    let (ma, mb) = (mean(&a), mean(&b));
    let (mut sab, mut saa, mut sbb) = (0.0, 0.0, 0.0);
    for i in 0..a.len() {
        sab += (a[i] - ma) * (b[i] - mb);
        saa += (a[i] - ma).powi(2);
        sbb += (b[i] - mb).powi(2);
    }
    sab / (saa * sbb).sqrt()
}

/// The name a parameter list is keyed by (for `Parameters` read back from JSON).
pub fn parameter_name(name: &str) -> Option<&'static str> {
    ["mean", "sd", "meanlog", "sdlog", "rate", "shape", "scale", "lambda"].into_iter().find(|k| *k == name)
}
