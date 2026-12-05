//! Tests without a normal distribution, tests of counts and proportions, corrections for many tests, sample size and
//! power, and the bootstrap (port of the web's `lib/stats/nonparametric.ts`; p-values follow scipy's conventions).

use std::collections::HashMap;
use std::f64::consts::{FRAC_1_SQRT_2, PI};

use super::descriptive::{mean, number_key, percentile_inc, sorted_copy, stdev, sum};
use super::distributions::{binomial_cdf, chi_square_right_tail, hypergeometric_pmf};
use super::optimize::{js_max, js_min, SeededRandom};
use super::special::{normal_cdf, normal_inv};

/// Midranks and the sizes of the groups of ties.
pub fn ranks(values: &[f64]) -> (Vec<f64>, Vec<f64>) {
    let mut order: Vec<usize> = (0..values.len()).collect();
    order.sort_by(|a, b| values[*a].partial_cmp(&values[*b]).unwrap_or(std::cmp::Ordering::Equal));
    let mut out = vec![0.0; values.len()];
    let mut tie_sizes = Vec::new();
    let mut i = 0;
    while i < order.len() {
        let mut j = i;
        while j + 1 < order.len() && values[order[j + 1]] == values[order[i]] {
            j += 1;
        }
        let rank = (i + j) as f64 / 2.0 + 1.0;
        for k in i..=j {
            out[order[k]] = rank;
        }
        tie_sizes.push((j - i + 1) as f64);
        i = j + 1;
    }
    (out, tie_sizes)
}

#[derive(Debug, Clone, PartialEq)]
pub struct RankTest {
    pub statistic: f64,
    pub p: f64,
    pub method: &'static str,
    pub z: Option<f64>,
}

fn mann_whitney_counts(n1: usize, n2: usize) -> Vec<f64> {
    fn f(a: usize, b: usize, memo: &mut HashMap<(usize, usize), Vec<f64>>) -> Vec<f64> {
        if a == 0 || b == 0 {
            return vec![1.0];
        }
        if let Some(hit) = memo.get(&(a, b)) {
            return hit.clone();
        }
        let x = f(a - 1, b, memo);
        let y = f(a, b - 1, memo);
        let mut out = vec![0.0; a * b + 1];
        for (k, c) in x.iter().enumerate() {
            out[k + b] += c;
        }
        for (k, c) in y.iter().enumerate() {
            out[k] += c;
        }
        memo.insert((a, b), out.clone());
        out
    }
    f(n1, n2, &mut HashMap::new())
}

/// Two-sided Mann–Whitney U, as scipy's `mannwhitneyu`. Returns the test with U1 and U2.
pub fn mann_whitney(a: &[f64], b: &[f64], method: &str) -> Result<(RankTest, f64, f64), String> {
    let n1 = a.len() as f64;
    let n2 = b.len() as f64;
    let all: Vec<f64> = a.iter().chain(b).copied().collect();
    let (r, tie_sizes) = ranks(&all);
    let r1 = sum(&r[..a.len()]);
    let u1 = r1 - n1 * (n1 + 1.0) / 2.0;
    let u2 = n1 * n2 - u1;
    let has_ties = tie_sizes.iter().any(|t| *t > 1.0);
    let exact = method == "exact" || (method == "auto" && a.len() <= 8 && b.len() <= 8 && !has_ties);
    let u = js_max(u1, u2);
    if exact {
        if has_ties {
            return Err("The exact Mann–Whitney test needs values with no ties.".into());
        }
        let counts = mann_whitney_counts(a.len(), b.len());
        let total = counts.iter().fold(0.0, |s, c| s + c);
        let mut tail = 0.0;
        let mut k = u.ceil() as usize;
        while k < counts.len() {
            tail += counts[k];
            k += 1;
        }
        return Ok((RankTest { statistic: u1, p: js_min(1.0, 2.0 * tail / total), method: "exact", z: None }, u1, u2));
    }
    let n = n1 + n2;
    let tie_term = sum(&tie_sizes.iter().map(|t| t.powi(3) - t).collect::<Vec<_>>()) / (n * (n - 1.0));
    let sigma = (n1 * n2 / 12.0 * (n + 1.0 - tie_term)).sqrt();
    let mu = n1 * n2 / 2.0;
    let z = (u - mu - 0.5) / sigma;
    Ok((RankTest { statistic: u1, p: js_min(1.0, 2.0 * normal_cdf(-z.abs())), method: "asymptotic", z: Some(z) }, u1, u2))
}

fn signed_rank_counts(n: usize) -> Vec<f64> {
    let max = n * (n + 1) / 2;
    let mut counts = vec![0.0; max + 1];
    counts[0] = 1.0;
    for k in 1..=n {
        let mut s = max;
        while s >= k {
            counts[s] += counts[s - k];
            if s == 0 {
                break;
            }
            s -= 1;
        }
    }
    counts
}

/// Wilcoxon signed-rank test, zeros dropped, two-sided. Returns the test with W+, W− and the n used.
pub fn wilcoxon_signed_rank(differences: &[f64], method: &str) -> (RankTest, f64, f64, f64) {
    let d: Vec<f64> = differences.iter().copied().filter(|v| *v != 0.0).collect();
    let n = d.len();
    let (r, tie_sizes) = ranks(&d.iter().map(|v| v.abs()).collect::<Vec<_>>());
    let w_plus = sum(&r.iter().enumerate().filter(|(i, _)| d[*i] > 0.0).map(|(_, v)| *v).collect::<Vec<_>>());
    let w_minus = sum(&r.iter().enumerate().filter(|(i, _)| d[*i] < 0.0).map(|(_, v)| *v).collect::<Vec<_>>());
    let has_ties = tie_sizes.iter().any(|t| *t > 1.0) || n != differences.len();
    let exact = method == "exact" || (method == "auto" && n <= 50 && !has_ties);
    let w = js_min(w_plus, w_minus);
    let nf = n as f64;
    if exact {
        let counts = signed_rank_counts(n);
        let total = 2f64.powi(n as i32);
        let mut lower = 0.0;
        let mut k = 0.0;
        while k <= w {
            lower += counts.get(k as usize).copied().unwrap_or(f64::NAN);
            k += 1.0;
        }
        return (RankTest { statistic: w, p: js_min(1.0, 2.0 * lower / total), method: "exact", z: None }, w_plus, w_minus, nf);
    }
    let mu = nf * (nf + 1.0) / 4.0;
    let sigma = (nf * (nf + 1.0) * (2.0 * nf + 1.0) / 24.0 - sum(&tie_sizes.iter().map(|t| t.powi(3) - t).collect::<Vec<_>>()) / 48.0).sqrt();
    let z = (w - mu) / sigma;
    (RankTest { statistic: w, p: js_min(1.0, 2.0 * normal_cdf(-z.abs())), method: "asymptotic", z: Some(z) }, w_plus, w_minus, nf)
}

/// Kruskal–Wallis: (H, df, p).
pub fn kruskal_wallis(groups: &[Vec<f64>]) -> (f64, f64, f64) {
    let all: Vec<f64> = groups.iter().flatten().copied().collect();
    let n = all.len() as f64;
    let (r, tie_sizes) = ranks(&all);
    let mut offset = 0;
    let mut h = 0.0;
    for g in groups {
        let rs = sum(&r[offset..offset + g.len()]);
        h += rs * rs / g.len() as f64;
        offset += g.len();
    }
    h = 12.0 / (n * (n + 1.0)) * h - 3.0 * (n + 1.0);
    let correction = 1.0 - sum(&tie_sizes.iter().map(|t| t.powi(3) - t).collect::<Vec<_>>()) / (n.powi(3) - n);
    let corrected = h / correction;
    let df = groups.len() as f64 - 1.0;
    (corrected, df, chi_square_right_tail(corrected, df))
}

fn kolmogorov_tail(x: f64) -> f64 {
    if x <= 0.0 || x < 0.2 {
        return 1.0;
    }
    let mut s = 0.0;
    for k in 1..=100 {
        let k = k as f64;
        let sign = if k as i64 % 2 == 1 { 1.0 } else { -1.0 };
        let term = 2.0 * sign * (-2.0 * k * k * x * x).exp();
        s += term;
        if term.abs() < 1e-16 {
            break;
        }
    }
    js_min(1.0, js_max(0.0, s))
}

fn ks_exact_tail(m: usize, n: usize, d: f64) -> f64 {
    let inside = |i: usize, j: usize| (i as f64 / m as f64 - j as f64 / n as f64).abs() < d - 1e-12;
    let mut previous = vec![0.0; n + 1];
    for i in 0..=m {
        let mut row = vec![0.0; n + 1];
        for j in 0..=n {
            if !inside(i, j) {
                continue;
            }
            if i == 0 && j == 0 {
                row[j] = 1.0;
            } else {
                row[j] = ((if i > 0 { previous[j] * i as f64 } else { 0.0 }) + (if j > 0 { row[j - 1] * j as f64 } else { 0.0 })) / (i + j) as f64;
            }
        }
        previous = row;
    }
    js_min(1.0, js_max(0.0, 1.0 - previous[n]))
}

/// Two-sample Kolmogorov–Smirnov: (D, p, method).
pub fn ks_two_sample(a: &[f64], b: &[f64]) -> (f64, f64, &'static str) {
    let xs = sorted_copy(a);
    let ys = sorted_copy(b);
    let mut seen = std::collections::HashSet::new();
    let mut all: Vec<f64> = xs.iter().chain(&ys).copied().filter(|v| seen.insert(number_key(*v))).collect();
    all.sort_by(|p, q| p.partial_cmp(q).unwrap_or(std::cmp::Ordering::Equal));
    let mut d = 0.0;
    let (mut i, mut j) = (0, 0);
    for v in &all {
        while i < xs.len() && xs[i] <= *v {
            i += 1;
        }
        while j < ys.len() && ys[j] <= *v {
            j += 1;
        }
        d = js_max(d, (i as f64 / xs.len() as f64 - j as f64 / ys.len() as f64).abs());
    }
    let tied = all.len() < xs.len() + ys.len();
    if !tied && xs.len() * ys.len() <= 10_000 {
        return (d, ks_exact_tail(xs.len(), ys.len(), d), "exact");
    }
    let en = ((xs.len() * ys.len()) as f64 / (xs.len() + ys.len()) as f64).sqrt();
    (d, kolmogorov_tail(en * d), "asymptotic")
}

/// One-sample Kolmogorov–Smirnov against a CDF: (D, p).
pub fn ks_one_sample(a: &[f64], cdf: &dyn Fn(f64) -> f64) -> (f64, f64) {
    let xs = sorted_copy(a);
    let n = xs.len() as f64;
    let mut d = 0.0;
    for (i, v) in xs.iter().enumerate() {
        let f = cdf(*v);
        d = js_max(js_max(d, (f - i as f64 / n).abs()), ((i as f64 + 1.0) / n - f).abs());
    }
    let en = n.sqrt();
    (d, kolmogorov_tail((en + 0.12 + 0.11 / en) * d))
}

fn poly(cc: &[f64], x: f64) -> f64 {
    cc.iter().enumerate().fold(0.0, |s, (j, c)| s + c * x.powi(j as i32))
}

/// Shapiro–Wilk (Royston's AS R94): (W, p).
pub fn shapiro_wilk(values: &[f64]) -> Result<(f64, f64), String> {
    let x = sorted_copy(values);
    let n = x.len();
    if n < 3 {
        return Err("The Shapiro–Wilk test needs at least 3 values.".into());
    }
    if n > 5000 {
        return Err("The Shapiro–Wilk test is defined up to 5000 values.".into());
    }
    let range = x[n - 1] - x[0];
    if range < 1e-19 {
        return Err("Every value is the same, so there is nothing to test.".into());
    }
    let nn2 = n / 2;
    let mut a = vec![0.0; nn2 + 1];
    if n == 3 {
        a[1] = FRAC_1_SQRT_2;
    } else {
        let an25 = n as f64 + 0.25;
        let mut m = vec![0.0];
        m.extend((0..nn2).map(|i| normal_inv((i as f64 + 1.0 - 0.375) / an25)));
        let summ2 = 2.0 * sum(&m[1..].iter().map(|v| v * v).collect::<Vec<_>>());
        let ssumm2 = summ2.sqrt();
        let rsn = 1.0 / (n as f64).sqrt();
        let a1 = poly(&[0.0, 0.221157, -0.147981, -2.07119, 4.434685, -2.706056], rsn) - m[1] / ssumm2;
        let i1;
        let fac;
        if n > 5 {
            i1 = 3;
            let a2 = -m[2] / ssumm2 + poly(&[0.0, 0.042981, -0.293762, -1.752461, 5.682633, -3.582633], rsn);
            fac = ((summ2 - 2.0 * m[1].powi(2) - 2.0 * m[2].powi(2)) / (1.0 - 2.0 * a1.powi(2) - 2.0 * a2.powi(2))).sqrt();
            a[2] = a2;
        } else {
            i1 = 2;
            fac = ((summ2 - 2.0 * m[1].powi(2)) / (1.0 - 2.0 * a1.powi(2))).sqrt();
        }
        a[1] = a1;
        for i in i1..=nn2 {
            a[i] = -m[i] / fac;
        }
    }
    let coefficient = |i: usize| -> f64 {
        if i < nn2 {
            -a[i + 1]
        } else if n % 2 == 1 && i == nn2 {
            0.0
        } else {
            a[n - i]
        }
    };
    let m0 = mean(&x);
    let ss = sum(&x.iter().map(|v| (v - m0).powi(2)).collect::<Vec<_>>());
    let mut num = 0.0;
    for (i, xi) in x.iter().enumerate() {
        num += coefficient(i) * xi;
    }
    let w = js_min(1.0, num * num / ss);
    if n == 3 {
        return Ok((w, js_max(0.0, 6.0 / PI * (w.sqrt().asin() - PI / 3.0))));
    }
    let y = (1.0 - w).ln();
    let xx = (n as f64).ln();
    if n <= 11 {
        let nf = n as f64;
        let gamma = poly(&[-2.273, 0.459], nf);
        if y >= gamma {
            return Ok((w, 1e-99));
        }
        let yy = -(gamma - y).ln();
        let mu = poly(&[0.544, -0.39978, 0.025054, -6.714e-4], nf);
        let sigma = poly(&[1.3822, -0.77857, 0.062767, -0.0020322], nf).exp();
        return Ok((w, 1.0 - normal_cdf((yy - mu) / sigma)));
    }
    let mu = poly(&[-1.5861, -0.31082, -0.083751, 0.0038915], xx);
    let sigma = poly(&[-0.4803, -0.082676, 0.0030302], xx).exp();
    Ok((w, 1.0 - normal_cdf((y - mu) / sigma)))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fisher {
    pub p: f64,
    pub odds_ratio: f64,
    pub p_less: f64,
    pub p_greater: f64,
}

/// Fisher's exact test of [[a, b], [c, d]], two-sided.
pub fn fisher_exact(table: [[f64; 2]; 2]) -> Fisher {
    let [[a, b], [c, d]] = table;
    let row1 = a + b;
    let col1 = a + c;
    let n = a + b + c + d;
    let low = js_max(0.0, col1 - (n - row1));
    let high = js_min(row1, col1);
    let prob = |k: f64| hypergeometric_pmf(k, row1, col1, n);
    let observed = prob(a);
    let mut p = 0.0;
    let mut k = low;
    while k <= high {
        if prob(k) <= observed * (1.0 + 1e-7) {
            p += prob(k);
        }
        k += 1.0;
    }
    let (mut p_less, mut p_greater) = (0.0, 0.0);
    k = low;
    while k <= high {
        if k <= a {
            p_less += prob(k);
        }
        if k >= a {
            p_greater += prob(k);
        }
        k += 1.0;
    }
    let odds_ratio = if b * c == 0.0 {
        if a * d == 0.0 {
            f64::NAN
        } else {
            f64::INFINITY
        }
    } else {
        a * d / (b * c)
    };
    Fisher { p: js_min(1.0, p), odds_ratio, p_less: js_min(1.0, p_less), p_greater: js_min(1.0, p_greater) }
}

/// McNemar's test: (statistic, p).
pub fn mcnemar(b: f64, c: f64, exact: bool) -> (f64, f64) {
    let n = b + c;
    if n == 0.0 {
        return (0.0, 1.0);
    }
    if exact {
        return (js_min(b, c), js_min(1.0, 2.0 * binomial_cdf(js_min(b, c), n, 0.5)));
    }
    let statistic = ((b - c).abs() - 1.0).powi(2) / n;
    (statistic, chi_square_right_tail(statistic, 1.0))
}

/// z-test of a proportion against p0, or of two proportions: (z, p, estimate, difference).
pub fn proportion_z_test(successes: f64, n: f64, p0: Option<f64>, second: Option<(f64, f64)>) -> (f64, f64, f64, Option<f64>) {
    let p1 = successes / n;
    if let Some((successes2, n2)) = second {
        let p2 = successes2 / n2;
        let pooled = (successes + successes2) / (n + n2);
        let z = (p1 - p2) / (pooled * (1.0 - pooled) * (1.0 / n + 1.0 / n2)).sqrt();
        return (z, 2.0 * normal_cdf(-z.abs()), p1, Some(p1 - p2));
    }
    let p0 = p0.unwrap_or(f64::NAN);
    let z = (p1 - p0) / (p0 * (1.0 - p0) / n).sqrt();
    (z, 2.0 * normal_cdf(-z.abs()), p1, None)
}

/// Wilson score interval.
pub fn wilson_interval(successes: f64, n: f64, confidence: f64) -> (f64, f64) {
    let z = -normal_inv((1.0 - confidence) / 2.0);
    let p = successes / n;
    let centre = (p + z * z / (2.0 * n)) / (1.0 + z * z / n);
    let half = z / (1.0 + z * z / n) * (p * (1.0 - p) / n + z * z / (4.0 * n * n)).sqrt();
    (centre - half, centre + half)
}

/// The p-values adjusted for the number of tests, in the order given.
pub fn adjust_p_values(p: &[f64], method: &str) -> Vec<f64> {
    let m = p.len();
    let mut order: Vec<usize> = (0..m).collect();
    order.sort_by(|a, b| p[*a].partial_cmp(&p[*b]).unwrap_or(std::cmp::Ordering::Equal));
    let mut out = vec![0.0; m];
    if method == "bonferroni" {
        return p.iter().map(|v| js_min(1.0, v * m as f64)).collect();
    }
    if method == "holm" {
        let mut running = 0.0;
        for (rank, idx) in order.iter().enumerate() {
            running = js_max(running, (m - rank) as f64 * p[*idx]);
            out[*idx] = js_min(1.0, running);
        }
        return out;
    }
    let c = if method == "benjamini-yekutieli" { sum(&(0..m).map(|i| 1.0 / (i as f64 + 1.0)).collect::<Vec<_>>()) } else { 1.0 };
    let mut running = 1.0;
    for rank in (0..m).rev() {
        let idx = order[rank];
        running = js_min(running, c * m as f64 * p[idx] / (rank as f64 + 1.0));
        out[idx] = js_min(1.0, running);
    }
    out
}

pub fn sample_size_two_means(delta: f64, sd: f64, alpha: f64, power: f64) -> f64 {
    (2.0 * ((normal_inv(1.0 - alpha / 2.0) + normal_inv(power)) * sd).powi(2) / delta.powi(2)).ceil()
}

pub fn sample_size_two_proportions(p1: f64, p2: f64, alpha: f64, power: f64) -> f64 {
    let pbar = (p1 + p2) / 2.0;
    ((normal_inv(1.0 - alpha / 2.0) * (2.0 * pbar * (1.0 - pbar)).sqrt() + normal_inv(power) * (p1 * (1.0 - p1) + p2 * (1.0 - p2)).sqrt()).powi(2) / (p1 - p2).powi(2)).ceil()
}

pub fn minimum_detectable_effect(n_per_group: f64, sd: f64, alpha: f64, power: f64) -> f64 {
    (normal_inv(1.0 - alpha / 2.0) + normal_inv(power)) * sd * (2.0 / n_per_group).sqrt()
}

pub fn power_two_means(delta: f64, sd: f64, n_per_group: f64, alpha: f64) -> f64 {
    let shift = delta.abs() / (sd * (2.0 / n_per_group).sqrt());
    let z = normal_inv(1.0 - alpha / 2.0);
    normal_cdf(shift - z) + normal_cdf(-shift - z)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Bootstrap {
    pub estimate: f64,
    pub low: f64,
    pub high: f64,
    pub standard_error: f64,
    pub replicates: Vec<f64>,
}

/// A bootstrap interval for a statistic of a sample (percentile, or "basic").
pub fn bootstrap_ci(data: &[f64], statistic: &dyn Fn(&[f64]) -> f64, resamples: usize, confidence: f64, seed: f64, basic: bool) -> Bootstrap {
    let mut rand = SeededRandom::new(seed);
    let n = data.len();
    let mut replicates = Vec::with_capacity(resamples);
    for _ in 0..resamples {
        let sample: Vec<f64> = (0..n).map(|_| data[(rand.next() * n as f64).floor() as usize]).collect();
        replicates.push(statistic(&sample));
    }
    let sorted = sorted_copy(&replicates);
    let estimate = statistic(data);
    let low_q = percentile_inc(&sorted, (1.0 - confidence) / 2.0);
    let high_q = percentile_inc(&sorted, 1.0 - (1.0 - confidence) / 2.0);
    let (low, high) = if basic { (2.0 * estimate - high_q, 2.0 * estimate - low_q) } else { (low_q, high_q) };
    Bootstrap { estimate, low, high, standard_error: stdev(&replicates, false), replicates }
}
