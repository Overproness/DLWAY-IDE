//! What-if analysis (port of the web's `lib/stats/whatif.ts`): Goal Seek, data tables, Monte Carlo with seeded draws,
//! and the tornado chart. A model is a function of its inputs.

use super::descriptive::{mean, percentile_inc, sorted_copy, stdev};
use super::optimize::{js_max, js_min, SeededRandom};
use super::special::normal_inv;

#[derive(Debug, Clone, PartialEq)]
pub struct GoalSeek {
    pub x: f64,
    pub value: f64,
    pub converged: bool,
    pub iterations: f64,
}

#[derive(Debug, Clone, Default)]
pub struct GoalSeekOptions {
    pub guess: Option<f64>,
    pub lower: Option<f64>,
    pub upper: Option<f64>,
    pub tolerance: Option<f64>,
    pub max_iterations: Option<usize>,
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

/// JavaScript's `Math.sign(a) === Math.sign(b)` (NaN is never equal).
fn same_sign(a: f64, b: f64) -> bool {
    sign(a) == sign(b)
}

pub fn goal_seek(f: &dyn Fn(f64) -> f64, target: f64, options: &GoalSeekOptions) -> GoalSeek {
    let g = |x: f64| f(x) - target;
    let tolerance = options.tolerance.unwrap_or(1e-10);
    let lo = options.lower.unwrap_or(f64::NEG_INFINITY);
    let hi = options.upper.unwrap_or(f64::INFINITY);
    let clamp = |x: f64| js_min(hi, js_max(lo, x));
    let mut x0 = clamp(options.guess.unwrap_or(0.0));
    let mut iterations = 0usize;
    let mut x1 = clamp(x0 + if x0.abs() > 1e-8 { x0.abs() * 1e-4 } else { 1e-4 });
    let mut f0 = g(x0);
    let mut f1 = g(x1);
    while iterations < options.max_iterations.unwrap_or(100) {
        if f1.abs() <= tolerance {
            return GoalSeek { x: x1, value: f(x1), converged: true, iterations: iterations as f64 };
        }
        if f1 == f0 || !f0.is_finite() || !f1.is_finite() {
            break;
        }
        let x2 = clamp(x1 - f1 * (x1 - x0) / (f1 - f0));
        x0 = x1;
        f0 = f1;
        x1 = x2;
        f1 = g(x1);
        if x1 == x0 {
            break;
        }
        iterations += 1;
    }
    if f1.abs() <= tolerance {
        return GoalSeek { x: x1, value: f(x1), converged: true, iterations: iterations as f64 };
    }
    let centre = clamp(options.guess.unwrap_or(0.0));
    let mut step = js_max(1.0, centre.abs());
    let (mut a, mut b) = (centre, centre);
    let mut fa = g(a);
    let mut fb = fa;
    let mut k = 0;
    while k < 80 && same_sign(fa, fb) && fa != 0.0 {
        a = clamp(centre - step);
        b = clamp(centre + step);
        fa = g(a);
        fb = g(b);
        step *= 2.0;
        k += 1;
    }
    if fa == 0.0 {
        return GoalSeek { x: a, value: f(a), converged: true, iterations: iterations as f64 };
    }
    if same_sign(fa, fb) {
        let best = if f1.abs() < fa.abs() { x1 } else { a };
        return GoalSeek { x: best, value: f(best), converged: false, iterations: iterations as f64 };
    }
    for _ in 0..300 {
        let m = (a + b) / 2.0;
        let fm = g(m);
        if fm.abs() <= tolerance || b - a < 1e-15 * (1.0 + m.abs()) {
            return GoalSeek { x: m, value: f(m), converged: true, iterations: iterations as f64 };
        }
        if same_sign(fm, fa) {
            a = m;
            fa = fm;
        } else {
            b = m;
        }
        iterations += 1;
    }
    let m = (a + b) / 2.0;
    GoalSeek { x: m, value: f(m), converged: g(m).abs() < 1e-6, iterations: iterations as f64 }
}

pub fn data_table(f: &dyn Fn(f64) -> f64, inputs: &[f64]) -> Vec<(f64, f64)> {
    inputs.iter().map(|x| (*x, f(*x))).collect()
}

pub fn data_table2(f: &dyn Fn(f64, f64) -> f64, row_inputs: &[f64], column_inputs: &[f64]) -> Vec<Vec<f64>> {
    row_inputs.iter().map(|r| column_inputs.iter().map(|c| f(*r, *c)).collect()).collect()
}

#[derive(Debug, Clone, PartialEq)]
pub enum Distribution {
    Constant(f64),
    Uniform(f64, f64),
    Normal(f64, f64),
    Lognormal(f64, f64),
    Triangular(f64, f64, f64),
    Discrete(Vec<f64>, Option<Vec<f64>>),
}

/// One draw from a distribution.
pub fn draw(d: &Distribution, rand: &mut SeededRandom) -> f64 {
    match d {
        Distribution::Constant(v) => *v,
        Distribution::Uniform(min, max) => min + (max - min) * rand.next(),
        Distribution::Normal(m, sd) => m + sd * normal_inv(js_min(1.0 - 1e-12, js_max(1e-12, rand.next()))),
        Distribution::Lognormal(mu, sigma) => (mu + sigma * normal_inv(js_min(1.0 - 1e-12, js_max(1e-12, rand.next())))).exp(),
        Distribution::Triangular(min, mode, max) => {
            let u = rand.next();
            let c = (mode - min) / (max - min);
            if u < c {
                min + (u * (max - min) * (mode - min)).sqrt()
            } else {
                max - ((1.0 - u) * (max - min) * (max - mode)).sqrt()
            }
        }
        Distribution::Discrete(values, weights) => {
            let w = weights.clone().unwrap_or_else(|| vec![1.0; values.len()]);
            let total = w.iter().fold(0.0, |s, v| s + v);
            let mut t = rand.next() * total;
            for (i, v) in values.iter().enumerate() {
                t -= w[i];
                if t < 0.0 {
                    return *v;
                }
            }
            values[values.len() - 1]
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct MonteCarlo {
    pub runs: f64,
    pub mean: f64,
    pub sd: f64,
    pub min: f64,
    pub max: f64,
    pub percentiles: Vec<(f64, f64)>,
    pub probability_above: Vec<(f64, f64)>,
    pub histogram: Vec<(f64, f64, f64)>,
    pub results: Vec<f64>,
}

/// Runs a model with its inputs drawn from distributions; inputs in the order given (as JavaScript keeps an object's).
pub fn monte_carlo(model: &dyn Fn(&[(String, f64)]) -> f64, inputs: &[(String, Distribution)], runs: usize, seed: f64, thresholds: &[f64], bins: usize) -> MonteCarlo {
    let mut rand = SeededRandom::new(seed);
    let mut results = Vec::with_capacity(runs);
    for _ in 0..runs {
        let values: Vec<(String, f64)> = inputs.iter().map(|(name, d)| (name.clone(), draw(d, &mut rand))).collect();
        results.push(model(&values));
    }
    let sorted = sorted_copy(&results);
    let percentiles = [1.0, 5.0, 10.0, 25.0, 50.0, 75.0, 90.0, 95.0, 99.0].iter().map(|p| (*p, percentile_inc(&sorted, p / 100.0))).collect();
    let lo = sorted[0];
    let hi = sorted[sorted.len() - 1];
    let raw_width = (hi - lo) / bins as f64;
    let width = if raw_width == 0.0 || raw_width.is_nan() { 1.0 } else { raw_width };
    let mut histogram: Vec<(f64, f64, f64)> = (0..bins).map(|i| (lo + i as f64 * width, lo + (i as f64 + 1.0) * width, 0.0)).collect();
    for v in &results {
        let at = ((v - lo) / width).floor();
        let index = if at < (bins - 1) as f64 { at as usize } else { bins - 1 };
        histogram[index].2 += 1.0;
    }
    let probability_above = thresholds.iter().map(|t| (*t, results.iter().filter(|v| **v > *t).count() as f64 / runs as f64)).collect();
    MonteCarlo { runs: runs as f64, mean: mean(&results), sd: stdev(&results, false), min: lo, max: hi, percentiles, probability_above, histogram, results }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TornadoBar {
    pub input: String,
    pub base: f64,
    pub low: f64,
    pub high: f64,
    pub swing: f64,
}

pub fn tornado(model: &dyn Fn(&[(String, f64)]) -> f64, base: &[(String, f64)], share: f64) -> Vec<TornadoBar> {
    let baseline = model(base);
    let moved = |input: &str, factor: f64| -> Vec<(String, f64)> { base.iter().map(|(k, v)| (k.clone(), if k == input { v * factor } else { *v })).collect() };
    let mut bars: Vec<TornadoBar> = base
        .iter()
        .map(|(input, _)| {
            let low = model(&moved(input, 1.0 - share));
            let high = model(&moved(input, 1.0 + share));
            TornadoBar { input: input.clone(), base: baseline, low, high, swing: (high - low).abs() }
        })
        .collect();
    bars.sort_by(|a, b| b.swing.partial_cmp(&a.swing).unwrap_or(std::cmp::Ordering::Equal));
    bars
}
