//! Generalized linear models by iteratively re-weighted least squares (port of the web's `lib/stats/glm.ts`).

use std::f64::consts::PI;

use super::distributions::{chi_square_right_tail, normal_inverse, t_cdf, t_inverse};
use super::linalg::{cholesky_solve, invert, Matrix};
use super::optimize::{js_max, js_min};
use super::special::{lgamma, normal_cdf};

pub const FAMILIES: [(&str, &str, &[&str]); 7] = [
    ("gaussian", "Normal", &["identity", "log", "inverse"]),
    ("binomial", "Binomial", &["logit", "probit", "log"]),
    ("quasibinomial", "Quasi-binomial", &["logit", "probit", "log"]),
    ("poisson", "Poisson", &["log", "identity", "sqrt"]),
    ("quasipoisson", "Quasi-Poisson", &["log", "identity", "sqrt"]),
    ("gamma", "Gamma", &["inverse", "log", "identity"]),
    ("inverse-gaussian", "Inverse Gaussian", &["log", "identity", "inverse"]),
];

pub fn default_link(family: &str) -> Option<&'static str> {
    FAMILIES.iter().find(|f| f.0 == family).map(|f| f.2[0])
}

fn sign(v: f64) -> f64 {
    if v > 0.0 {
        1.0
    } else if v < 0.0 {
        -1.0
    } else {
        v
    }
}

fn probit_inverse(p: f64) -> f64 {
    let a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    let b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    let c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    let d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    let x = if p < 0.02425 {
        let q = (-2.0 * p.ln()).sqrt();
        (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
    } else if p > 1.0 - 0.02425 {
        let q = (-2.0 * (1.0 - p).ln()).sqrt();
        -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
    } else {
        let q = p - 0.5;
        let r = q * q;
        (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0)
    };
    let e = normal_cdf(x) - p;
    let u = e * (2.0 * PI).sqrt() * (x * x / 2.0).exp();
    x - u / (1.0 + x * u / 2.0)
}

fn link_fn(link: &str, mu: f64) -> f64 {
    match link {
        "identity" => mu,
        "log" => mu.ln(),
        "logit" => (mu / (1.0 - mu)).ln(),
        "inverse" => 1.0 / mu,
        "sqrt" => mu.sqrt(),
        _ => probit_inverse(mu),
    }
}

fn link_inverse(link: &str, eta: f64) -> f64 {
    match link {
        "identity" => eta,
        "log" => eta.exp(),
        "logit" => 1.0 / (1.0 + (-eta).exp()),
        "inverse" => 1.0 / eta,
        "sqrt" => eta * eta,
        _ => normal_cdf(eta),
    }
}

fn link_derivative(link: &str, eta: f64) -> f64 {
    match link {
        "identity" => 1.0,
        "log" => eta.exp(),
        "logit" => {
            let p = 1.0 / (1.0 + (-eta).exp());
            js_max(p * (1.0 - p), 1e-12)
        }
        "inverse" => -1.0 / (eta * eta),
        "sqrt" => 2.0 * eta,
        _ => js_max((-eta * eta / 2.0).exp() / (2.0 * PI).sqrt(), 1e-12),
    }
}

fn xlogy(y: f64, mu: f64) -> f64 {
    if y == 0.0 {
        0.0
    } else {
        y * (y / mu).ln()
    }
}

fn variance(family: &str, m: f64) -> f64 {
    match family {
        "gaussian" => 1.0,
        "binomial" | "quasibinomial" => m * (1.0 - m),
        "poisson" | "quasipoisson" => m,
        "gamma" => m * m,
        _ => m.powi(3),
    }
}

fn unit_deviance(family: &str, y: f64, m: f64) -> f64 {
    match family {
        "gaussian" => (y - m).powi(2),
        "binomial" | "quasibinomial" => 2.0 * (xlogy(y, m) + xlogy(1.0 - y, 1.0 - m)),
        "poisson" | "quasipoisson" => 2.0 * (xlogy(y, m) - (y - m)),
        "gamma" => -2.0 * ((y / m).ln() - (y - m) / m),
        _ => (y - m).powi(2) / (y * m * m),
    }
}

fn start(family: &str, y: f64) -> f64 {
    match family {
        "binomial" | "quasibinomial" => (y + 0.5) / 2.0,
        "poisson" | "quasipoisson" => y + 0.1,
        _ => y,
    }
}

fn invalid(family: &str, y: f64) -> Option<&'static str> {
    match family {
        "binomial" | "quasibinomial" if y < 0.0 || y > 1.0 => Some("needs outcomes between 0 and 1"),
        "poisson" | "quasipoisson" if y < 0.0 => Some("needs counts of 0 or more"),
        "gamma" | "inverse-gaussian" if y <= 0.0 => Some("needs outcomes above 0"),
        _ => None,
    }
}

#[derive(Debug, Clone, Default)]
pub struct GlmOptions {
    pub family: String,
    pub link: Option<String>,
    pub names: Option<Vec<String>>,
    pub offset: Option<Vec<f64>>,
    pub weights: Option<Vec<f64>>,
    pub max_iterations: Option<usize>,
    pub confidence: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GlmResult {
    pub family: String,
    pub link: String,
    pub names: Vec<String>,
    pub coefficients: Vec<f64>,
    pub standard_errors: Vec<f64>,
    pub statistics: Vec<f64>,
    pub statistic_kind: &'static str,
    pub p_values: Vec<f64>,
    pub ci_low: Vec<f64>,
    pub ci_high: Vec<f64>,
    pub n: f64,
    pub df_residual: f64,
    pub df_null: f64,
    pub deviance: f64,
    pub null_deviance: f64,
    pub dispersion: f64,
    pub aic: Option<f64>,
    pub log_likelihood: Option<f64>,
    pub iterations: f64,
    pub converged: bool,
    pub fitted: Vec<f64>,
    pub linear_predictor: Vec<f64>,
    pub deviance_residuals: Vec<f64>,
    pub pearson_residuals: Vec<f64>,
    pub pseudo_r2: f64,
    pub model_p: f64,
}

struct Fit {
    beta: Vec<f64>,
    mu: Vec<f64>,
    eta: Vec<f64>,
    deviance: f64,
    iterations: usize,
    converged: bool,
    cov: Option<Matrix>,
    pearson: f64,
}

pub fn glm(x: &[Vec<f64>], y: &[f64], options: &GlmOptions) -> Result<GlmResult, String> {
    let family = options.family.as_str();
    let known = FAMILIES.iter().find(|f| f.0 == family).ok_or_else(|| format!("Unknown family \"{family}\"."))?;
    let link = options.link.clone().unwrap_or_else(|| known.2[0].to_string());
    if !known.2.contains(&link.as_str()) {
        return Err(format!("The {} family does not use the {link} link. Use {}.", known.1, known.2.join(", ")));
    }
    let n = y.len();
    let weights = options.weights.clone().unwrap_or_else(|| vec![1.0; n]);
    let offset = options.offset.clone().unwrap_or_else(|| vec![0.0; n]);
    for v in y {
        if let Some(why) = invalid(family, *v) {
            return Err(format!("The {} family {why}.", known.1));
        }
    }
    let design: Matrix = x.iter().map(|r| std::iter::once(1.0).chain(r.iter().copied()).collect()).collect();
    let p = design.first().map_or(1, |r| r.len());
    if n <= p {
        return Err(format!("The model needs more rows ({n}) than coefficients ({p})."));
    }
    let fit_iteratively = |columns: &Matrix| -> Result<Fit, String> {
        let width = columns[0].len();
        let mut mu: Vec<f64> = y.iter().map(|v| start(family, *v)).collect();
        let mut eta: Vec<f64> = mu.iter().map(|m| link_fn(&link, *m)).collect();
        let mut beta = vec![0.0; width];
        let mut deviance = f64::INFINITY;
        let mut cov = None;
        let mut iterations = 0;
        let mut converged = false;
        while iterations < options.max_iterations.unwrap_or(50) {
            let d: Vec<f64> = eta.iter().map(|e| link_derivative(&link, *e)).collect();
            let w: Vec<f64> = mu.iter().enumerate().map(|(i, m)| weights[i] * d[i] * d[i] / js_max(variance(family, *m), 1e-300)).collect();
            let z: Vec<f64> = eta.iter().enumerate().map(|(i, e)| e - offset[i] + (y[i] - mu[i]) / d[i]).collect();
            let xtx: Matrix = (0..width).map(|a| (0..width).map(|b| columns.iter().enumerate().fold(0.0, |s, (i, row)| s + w[i] * row[a] * row[b])).collect()).collect();
            let xtz: Vec<f64> = (0..width).map(|a| columns.iter().enumerate().fold(0.0, |s, (i, row)| s + w[i] * row[a] * z[i])).collect();
            beta = cholesky_solve(&xtx, &xtz).ok_or("The predictors move together exactly (or separate the outcome perfectly), so the model has no single answer. Remove one of them.")?;
            cov = invert(&xtx);
            eta = columns.iter().enumerate().map(|(i, row)| row.iter().enumerate().fold(0.0, |s, (j, v)| s + v * beta[j]) + offset[i]).collect();
            mu = eta.iter().map(|e| link_inverse(&link, *e)).collect();
            if family == "binomial" || family == "quasibinomial" {
                mu = mu.iter().map(|m| js_min(1.0 - 1e-12, js_max(1e-12, *m))).collect();
            }
            if family == "poisson" || family == "quasipoisson" {
                mu = mu.iter().map(|m| js_max(*m, 1e-12)).collect();
            }
            let dev = y.iter().enumerate().fold(0.0, |s, (i, v)| s + weights[i] * unit_deviance(family, *v, mu[i]));
            if (dev - deviance).abs() / (dev.abs() + 0.1) < 1e-10 {
                deviance = dev;
                converged = true;
                iterations += 1;
                break;
            }
            deviance = dev;
            iterations += 1;
        }
        let pearson = y.iter().enumerate().fold(0.0, |s, (i, v)| s + weights[i] * (v - mu[i]).powi(2) / variance(family, mu[i]));
        Ok(Fit { beta, mu, eta, deviance, iterations, converged, cov, pearson })
    };
    let full = fit_iteratively(&design)?;
    let null_fit = fit_iteratively(&design.iter().map(|_| vec![1.0]).collect())?;
    let nf = n as f64;
    let pf = p as f64;
    let df_residual = nf - pf;
    let estimated = matches!(family, "gaussian" | "quasibinomial" | "quasipoisson" | "gamma" | "inverse-gaussian");
    let dispersion = if estimated { full.pearson / df_residual } else { 1.0 };
    let se: Vec<f64> = (0..full.beta.len()).map(|j| (dispersion * full.cov.as_ref().map_or(f64::NAN, |c| c[j][j])).sqrt()).collect();
    let stats: Vec<f64> = full.beta.iter().zip(&se).map(|(b, s)| b / s).collect();
    let p_values = stats.iter().map(|s| if estimated { 2.0 * t_cdf(-s.abs(), df_residual) } else { 2.0 * normal_cdf(-s.abs()) }).collect();
    let confidence = options.confidence.unwrap_or(0.95);
    let crit = if estimated { -t_inverse((1.0 - confidence) / 2.0, df_residual) } else { normal_inverse(1.0 - (1.0 - confidence) / 2.0, 0.0, 1.0) };
    let mu = &full.mu;
    let log_likelihood = match family {
        "poisson" => Some(y.iter().enumerate().fold(0.0, |s, (i, v)| s + weights[i] * (v * mu[i].ln() - mu[i] - lgamma(v + 1.0)))),
        "binomial" => Some(y.iter().enumerate().fold(0.0, |s, (i, v)| s + weights[i] * (v * mu[i].ln() + (1.0 - v) * (1.0 - mu[i]).ln()))),
        "gaussian" => Some(-nf / 2.0 * ((2.0 * PI * full.deviance / nf).ln() + 1.0)),
        "gamma" => {
            let disp = full.deviance / nf;
            Some(y.iter().enumerate().fold(0.0, |s, (i, v)| s + weights[i] * (1.0 / disp * (v / (mu[i] * disp)).ln() - v / (mu[i] * disp) - v.ln() - lgamma(1.0 / disp))))
        }
        "inverse-gaussian" => {
            let disp = full.deviance / nf;
            Some(y.iter().enumerate().fold(0.0, |s, (i, v)| s + weights[i] * (-0.5 * ((2.0 * PI * disp * v.powi(3)).ln() + (v - mu[i]).powi(2) / (disp * v * mu[i].powi(2))))))
        }
        _ => None,
    };
    let extra = if matches!(family, "gaussian" | "gamma" | "inverse-gaussian") { 1.0 } else { 0.0 };
    let aic = log_likelihood.map(|l| -2.0 * l + 2.0 * (pf + extra));
    let deviance = full.deviance;
    let deviance_residuals = y.iter().enumerate().map(|(i, v)| sign(v - mu[i]) * js_max(0.0, weights[i] * unit_deviance(family, *v, mu[i])).sqrt()).collect();
    let pearson_residuals = y.iter().enumerate().map(|(i, v)| weights[i].sqrt() * (v - mu[i]) / variance(family, mu[i]).sqrt()).collect();
    let mut names = vec!["Intercept".to_string()];
    match &options.names {
        Some(given) => names.extend(given.iter().cloned()),
        None => {
            if let Some(first) = x.first() {
                names.extend((0..first.len()).map(|j| format!("X{}", j + 1)));
            }
        }
    }
    Ok(GlmResult {
        family: family.to_string(),
        link: link.clone(),
        names,
        ci_low: full.beta.iter().zip(&se).map(|(b, s)| b - crit * s).collect(),
        ci_high: full.beta.iter().zip(&se).map(|(b, s)| b + crit * s).collect(),
        coefficients: full.beta.clone(),
        standard_errors: se,
        statistics: stats,
        statistic_kind: if estimated { "t" } else { "z" },
        p_values,
        n: nf,
        df_residual,
        df_null: nf - 1.0,
        deviance,
        null_deviance: null_fit.deviance,
        dispersion,
        aic,
        log_likelihood,
        iterations: full.iterations as f64,
        converged: full.converged,
        fitted: full.mu.clone(),
        linear_predictor: full.eta.clone(),
        deviance_residuals,
        pearson_residuals,
        pseudo_r2: if null_fit.deviance > 0.0 { 1.0 - deviance / null_fit.deviance } else { f64::NAN },
        model_p: chi_square_right_tail(js_max(0.0, (null_fit.deviance - deviance) / dispersion), pf - 1.0),
    })
}

pub fn predict_glm(coefficients: &[f64], link: &str, x: &[Vec<f64>], offset: Option<&[f64]>) -> Vec<f64> {
    x.iter()
        .enumerate()
        .map(|(i, row)| link_inverse(link, coefficients[0] + row.iter().enumerate().fold(0.0, |s, (j, v)| s + v * coefficients[j + 1]) + offset.and_then(|o| o.get(i).copied()).unwrap_or(0.0)))
        .collect()
}
