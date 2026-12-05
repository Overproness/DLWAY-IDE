//! Descriptive statistics, defined the way Excel defines them (port of the web's `lib/stats/descriptive.ts`). Every
//! function takes plain numbers with the empty cells already left out; an undefined result is NaN.

use std::collections::HashMap;

/// Left to right, as JavaScript's `reduce` adds.
pub fn sum(xs: &[f64]) -> f64 {
    xs.iter().fold(0.0, |s, v| s + v)
}

pub fn mean(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        f64::NAN
    } else {
        sum(xs) / xs.len() as f64
    }
}

fn squares(xs: &[f64], about: f64) -> f64 {
    xs.iter().fold(0.0, |s, v| s + (v - about).powi(2))
}

pub fn variance(xs: &[f64], population: bool) -> f64 {
    let n = xs.len();
    if n == 0 || (!population && n < 2) {
        return f64::NAN;
    }
    squares(xs, mean(xs)) / if population { n as f64 } else { (n - 1) as f64 }
}

pub fn stdev(xs: &[f64], population: bool) -> f64 {
    variance(xs, population).sqrt()
}

pub fn standard_error(xs: &[f64]) -> f64 {
    stdev(xs, false) / (xs.len() as f64).sqrt()
}

/// JavaScript's `sort((a, b) => a - b)`: a NaN compares as equal.
pub fn sorted_copy(xs: &[f64]) -> Vec<f64> {
    let mut sorted = xs.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    sorted
}

/// PERCENTILE.INC / QUARTILE.INC.
pub fn percentile_inc(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() || p < 0.0 || p > 1.0 {
        return f64::NAN;
    }
    let position = p * (sorted.len() - 1) as f64;
    let low = position.floor() as usize;
    let high = position.ceil() as usize;
    sorted[low] + (sorted[high] - sorted[low]) * (position - low as f64)
}

/// PERCENTILE.EXC / QUARTILE.EXC.
pub fn percentile_exc(sorted: &[f64], p: f64) -> f64 {
    let n = sorted.len() as f64;
    if sorted.is_empty() || p < 1.0 / (n + 1.0) - 1e-12 || p > n / (n + 1.0) + 1e-12 {
        return f64::NAN;
    }
    let position = p * (n + 1.0) - 1.0;
    let low = position.floor().max(0.0) as usize;
    let high = (position.ceil() as usize).min(sorted.len() - 1);
    sorted[low] + (sorted[high] - sorted[low]) * (position - position.floor())
}

pub fn quartile_inc(sorted: &[f64], q: f64) -> f64 {
    if super::special::is_integer(q) && (0.0..=4.0).contains(&q) {
        percentile_inc(sorted, q / 4.0)
    } else {
        f64::NAN
    }
}

pub fn quartile_exc(sorted: &[f64], q: f64) -> f64 {
    if super::special::is_integer(q) && (1.0..=3.0).contains(&q) {
        percentile_exc(sorted, q / 4.0)
    } else {
        f64::NAN
    }
}

/// The k-th largest (LARGE) or smallest (SMALL) number; k counts from 1.
pub fn kth(xs: &[f64], k: f64, largest: bool) -> f64 {
    if !super::special::is_integer(k) || k < 1.0 || k > xs.len() as f64 {
        return f64::NAN;
    }
    let sorted = sorted_copy(xs);
    let k = k as usize;
    if largest {
        sorted[sorted.len() - k]
    } else {
        sorted[k - 1]
    }
}

/// PERCENTRANK.INC and .EXC, cut (not rounded) to `digits` digits.
pub fn percent_rank(xs: &[f64], x: f64, exclusive: bool, digits: f64) -> f64 {
    let sorted = sorted_copy(xs);
    let n = sorted.len();
    if n == 0 || x < sorted[0] || x > sorted[n - 1] {
        return f64::NAN;
    }
    let rank = match sorted.iter().position(|v| *v == x) {
        Some(first) => first as f64,
        None => {
            let mut i = 0;
            while sorted[i + 1] < x {
                i += 1;
            }
            i as f64 + (x - sorted[i]) / (sorted[i + 1] - sorted[i])
        }
    };
    let value = if exclusive { (rank + 1.0) / (n as f64 + 1.0) } else { rank / (n as f64 - 1.0) };
    let scale = 10f64.powf(digits);
    (value * scale + 1e-9).floor() / scale
}

/// RANK.EQ.
pub fn rank_eq(xs: &[f64], x: f64, ascending: bool) -> f64 {
    1.0 + xs.iter().filter(|v| if ascending { **v < x } else { **v > x }).count() as f64
}

/// RANK.AVG.
pub fn rank_avg(xs: &[f64], x: f64, ascending: bool) -> f64 {
    let ties = xs.iter().filter(|v| **v == x).count() as f64;
    rank_eq(xs, x, ascending) + (ties - 1.0) / 2.0
}

pub fn geometric_mean(xs: &[f64]) -> f64 {
    if xs.is_empty() || xs.iter().any(|v| *v <= 0.0) {
        return f64::NAN;
    }
    (sum(&xs.iter().map(|v| v.ln()).collect::<Vec<_>>()) / xs.len() as f64).exp()
}

pub fn harmonic_mean(xs: &[f64]) -> f64 {
    if xs.is_empty() || xs.iter().any(|v| *v <= 0.0) {
        return f64::NAN;
    }
    xs.len() as f64 / sum(&xs.iter().map(|v| 1.0 / v).collect::<Vec<_>>())
}

/// TRIMMEAN.
pub fn trimmed_mean(xs: &[f64], fraction: f64) -> f64 {
    if xs.is_empty() || !(0.0..1.0).contains(&fraction) {
        return f64::NAN;
    }
    let each = (xs.len() as f64 * fraction / 2.0).floor() as usize;
    let sorted = sorted_copy(xs);
    mean(&sorted[each..sorted.len() - each])
}

pub fn average_deviation(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        return f64::NAN;
    }
    sum(&xs.iter().map(|v| (v - mean(xs)).abs()).collect::<Vec<_>>()) / xs.len() as f64
}

pub fn sum_of_squared_deviations(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        f64::NAN
    } else {
        squares(xs, mean(xs))
    }
}

pub fn sum_of_squares(xs: &[f64]) -> f64 {
    xs.iter().fold(0.0, |s, v| s + v * v)
}

/// SKEW.
pub fn skewness(xs: &[f64]) -> f64 {
    let n = xs.len() as f64;
    if xs.len() < 3 {
        return f64::NAN;
    }
    let s = stdev(xs, false);
    if s == 0.0 {
        return f64::NAN;
    }
    let m = mean(xs);
    n / ((n - 1.0) * (n - 2.0)) * sum(&xs.iter().map(|v| ((v - m) / s).powi(3)).collect::<Vec<_>>())
}

/// SKEW.P.
pub fn skewness_population(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        return f64::NAN;
    }
    let s = stdev(xs, true);
    if s == 0.0 {
        return f64::NAN;
    }
    let m = mean(xs);
    sum(&xs.iter().map(|v| ((v - m) / s).powi(3)).collect::<Vec<_>>()) / xs.len() as f64
}

/// KURT.
pub fn kurtosis(xs: &[f64]) -> f64 {
    let n = xs.len() as f64;
    if xs.len() < 4 {
        return f64::NAN;
    }
    let s = stdev(xs, false);
    if s == 0.0 {
        return f64::NAN;
    }
    let m = mean(xs);
    n * (n + 1.0) / ((n - 1.0) * (n - 2.0) * (n - 3.0)) * sum(&xs.iter().map(|v| ((v - m) / s).powi(4)).collect::<Vec<_>>())
        - 3.0 * (n - 1.0).powi(2) / ((n - 2.0) * (n - 3.0))
}

/// The key JavaScript's Map gives a number (SameValueZero: 0 and −0 are one key, every NaN is one key).
pub(crate) fn number_key(v: f64) -> u64 {
    if v == 0.0 {
        0
    } else if v.is_nan() {
        f64::NAN.to_bits()
    } else {
        v.to_bits()
    }
}

/// MODE.SNGL: the number that occurs most often; of several that tie, the one met first.
pub fn mode_first(xs: &[f64]) -> f64 {
    if xs.is_empty() {
        return f64::NAN;
    }
    let mut counts: HashMap<u64, usize> = HashMap::new();
    for v in xs {
        *counts.entry(number_key(*v)).or_insert(0) += 1;
    }
    let mut best = f64::NAN;
    let mut best_count = 1;
    for v in xs {
        let c = counts[&number_key(*v)];
        if c > best_count {
            best = *v;
            best_count = c;
        }
    }
    best
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Pairs {
    pub x: Vec<f64>,
    pub y: Vec<f64>,
}

/// The rows where both cells hold a number.
pub fn pairs_of(ys: &[Option<f64>], xs: &[Option<f64>]) -> Pairs {
    let mut out = Pairs::default();
    for i in 0..ys.len().min(xs.len()) {
        if let (Some(a), Some(b)) = (xs[i], ys[i]) {
            out.x.push(a);
            out.y.push(b);
        }
    }
    out
}

pub fn covariance(p: &Pairs, population: bool) -> f64 {
    let n = p.x.len();
    if n == 0 || (!population && n < 2) {
        return f64::NAN;
    }
    let mx = mean(&p.x);
    let my = mean(&p.y);
    sum(&p.x.iter().zip(&p.y).map(|(x, y)| (x - mx) * (y - my)).collect::<Vec<_>>()) / if population { n as f64 } else { (n - 1) as f64 }
}

pub fn pearson(p: &Pairs) -> f64 {
    if p.x.len() < 2 {
        return f64::NAN;
    }
    let sx = stdev(&p.x, false);
    let sy = stdev(&p.y, false);
    if sx == 0.0 || sy == 0.0 {
        f64::NAN
    } else {
        covariance(p, false) / (sx * sy)
    }
}

pub fn r_squared(p: &Pairs) -> f64 {
    pearson(p).powi(2)
}

pub fn slope(p: &Pairs) -> f64 {
    let sxx = sum_of_squared_deviations(&p.x);
    if p.x.len() < 2 || sxx == 0.0 {
        f64::NAN
    } else {
        covariance(p, false) * (p.x.len() - 1) as f64 / sxx
    }
}

pub fn intercept(p: &Pairs) -> f64 {
    mean(&p.y) - slope(p) * mean(&p.x)
}

/// STEYX.
pub fn standard_error_of_estimate(p: &Pairs) -> f64 {
    let n = p.x.len();
    if n < 3 {
        return f64::NAN;
    }
    let b = slope(p);
    let a = intercept(p);
    (sum(&p.x.iter().zip(&p.y).map(|(x, y)| (y - (a + b * x)).powi(2)).collect::<Vec<_>>()) / (n - 2) as f64).sqrt()
}

pub fn forecast_linear(x: f64, p: &Pairs) -> f64 {
    intercept(p) + slope(p) * x
}

/// STANDARDIZE.
pub fn standardize(x: f64, mean: f64, sd: f64) -> f64 {
    if sd <= 0.0 {
        f64::NAN
    } else {
        (x - mean) / sd
    }
}
