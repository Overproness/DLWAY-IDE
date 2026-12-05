//! Hypothesis tests with the numbers Excel's Analysis ToolPak reports (port of the web's `lib/stats/tests.ts`).

use super::descriptive::{mean, sum, variance};
use super::distributions::{chi_square_right_tail, f_cdf, f_right_tail, t_cdf, t_inverse};
use super::special::normal_cdf;

#[derive(Debug, Clone, PartialEq)]
pub struct TTestResult {
    pub kind: &'static str,
    pub n1: f64,
    pub n2: f64,
    pub mean1: f64,
    pub mean2: f64,
    pub variance1: f64,
    pub variance2: f64,
    pub t: f64,
    pub df: f64,
    pub p_one_tail: f64,
    pub p_two_tail: f64,
    pub t_critical_two_tail: f64,
    pub t_critical_one_tail: f64,
    pub pooled_variance: Option<f64>,
    pub pearson: Option<f64>,
}

#[allow(clippy::too_many_arguments)]
fn finish_t(kind: &'static str, n1: f64, n2: f64, mean1: f64, mean2: f64, variance1: f64, variance2: f64, t: f64, df: f64, alpha: f64) -> TTestResult {
    let tail = t_cdf(-t.abs(), df);
    TTestResult {
        kind,
        n1,
        n2,
        mean1,
        mean2,
        variance1,
        variance2,
        t,
        df,
        p_one_tail: tail,
        p_two_tail: 2.0 * tail,
        t_critical_one_tail: -t_inverse(alpha, df),
        t_critical_two_tail: -t_inverse(alpha / 2.0, df),
        pooled_variance: None,
        pearson: None,
    }
}

/// Welch's test.
pub fn t_test_unequal_variance(a: &[f64], b: &[f64], alpha: f64) -> TTestResult {
    let (n1, n2) = (a.len() as f64, b.len() as f64);
    let (m1, m2) = (mean(a), mean(b));
    let (v1, v2) = (variance(a, false), variance(b, false));
    let se1 = v1 / n1;
    let se2 = v2 / n2;
    let df = (se1 + se2).powi(2) / (se1.powi(2) / (n1 - 1.0) + se2.powi(2) / (n2 - 1.0));
    finish_t("two-sample-unequal-variance", n1, n2, m1, m2, v1, v2, (m1 - m2) / (se1 + se2).sqrt(), df, alpha)
}

/// Pooled variances.
pub fn t_test_equal_variance(a: &[f64], b: &[f64], alpha: f64) -> TTestResult {
    let (n1, n2) = (a.len() as f64, b.len() as f64);
    let (m1, m2) = (mean(a), mean(b));
    let (v1, v2) = (variance(a, false), variance(b, false));
    let df = n1 + n2 - 2.0;
    let pooled = ((n1 - 1.0) * v1 + (n2 - 1.0) * v2) / df;
    let mut result = finish_t("two-sample-equal-variance", n1, n2, m1, m2, v1, v2, (m1 - m2) / (pooled * (1.0 / n1 + 1.0 / n2)).sqrt(), df, alpha);
    result.pooled_variance = Some(pooled);
    result
}

/// The mean of the paired differences.
pub fn t_test_paired(a: &[f64], b: &[f64], alpha: f64) -> TTestResult {
    let n = a.len().min(b.len());
    let x = &a[..n];
    let y = &b[..n];
    let d: Vec<f64> = x.iter().zip(y).map(|(v, w)| v - w).collect();
    let md = mean(&d);
    let sd = variance(&d, false).sqrt();
    let (vx, vy) = (variance(x, false), variance(y, false));
    let cov = sum(&x.iter().zip(y).map(|(v, w)| (v - mean(x)) * (w - mean(y))).collect::<Vec<_>>()) / (n as f64 - 1.0);
    let nf = n as f64;
    let mut result = finish_t("paired", nf, nf, mean(x), mean(y), vx, vy, md / (sd / nf.sqrt()), nf - 1.0, alpha);
    result.pearson = Some(cov / (vx * vy).sqrt());
    result
}

pub fn t_test_one_sample(a: &[f64], hypothesised_mean: f64, alpha: f64) -> TTestResult {
    let n = a.len() as f64;
    let v = variance(a, false);
    finish_t("one-sample", n, 0.0, mean(a), hypothesised_mean, v, 0.0, (mean(a) - hypothesised_mean) / (v / n).sqrt(), n - 1.0, alpha)
}

#[derive(Debug, Clone, PartialEq)]
pub struct ZTestResult {
    pub z: f64,
    pub p_one_tail: f64,
    pub p_two_tail: f64,
    pub mean1: f64,
    pub mean2: f64,
}

pub fn z_test_two_sample(a: &[f64], b: &[f64], variance1: f64, variance2: f64) -> ZTestResult {
    let z = (mean(a) - mean(b)) / (variance1 / a.len() as f64 + variance2 / b.len() as f64).sqrt();
    let tail = normal_cdf(-z.abs());
    ZTestResult { z, p_one_tail: tail, p_two_tail: 2.0 * tail, mean1: mean(a), mean2: mean(b) }
}

/// Z.TEST(array, x, sigma).
pub fn z_test_one_sample(a: &[f64], hypothesised_mean: f64, sigma: Option<f64>) -> f64 {
    let s = sigma.unwrap_or_else(|| variance(a, false).sqrt());
    1.0 - normal_cdf((mean(a) - hypothesised_mean) / (s / (a.len() as f64).sqrt()))
}

#[derive(Debug, Clone, PartialEq)]
pub struct FTestResult {
    pub f: f64,
    pub df1: f64,
    pub df2: f64,
    pub p_one_tail: f64,
    pub p_two_tail: f64,
    pub variance1: f64,
    pub variance2: f64,
}

pub fn f_test(a: &[f64], b: &[f64]) -> FTestResult {
    let (v1, v2) = (variance(a, false), variance(b, false));
    let f = v1 / v2;
    let (df1, df2) = (a.len() as f64 - 1.0, b.len() as f64 - 1.0);
    let upper = f_right_tail(f, df1, df2);
    let lower = f_cdf(f, df1, df2);
    FTestResult { f, df1, df2, p_one_tail: if f < 1.0 { lower } else { upper }, p_two_tail: f64::min(1.0, 2.0 * lower.min(upper)), variance1: v1, variance2: v2 }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AnovaGroup {
    pub name: String,
    pub count: f64,
    pub sum: f64,
    pub mean: f64,
    pub variance: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AnovaResult {
    pub groups: Vec<AnovaGroup>,
    pub ss_between: f64,
    pub ss_within: f64,
    pub ss_total: f64,
    pub df_between: f64,
    pub df_within: f64,
    pub ms_between: f64,
    pub ms_within: f64,
    pub f: f64,
    pub p: f64,
    pub f_critical: f64,
    pub eta_squared: f64,
}

/// One-way ANOVA.
pub fn anova_one_way(groups: &[(String, Vec<f64>)], alpha: f64) -> AnovaResult {
    let all: Vec<f64> = groups.iter().flat_map(|(_, v)| v.iter().copied()).collect();
    let grand = mean(&all);
    let k = groups.len() as f64;
    let n = all.len() as f64;
    let summary: Vec<AnovaGroup> = groups
        .iter()
        .map(|(name, values)| AnovaGroup {
            name: name.clone(),
            count: values.len() as f64,
            sum: sum(values),
            mean: mean(values),
            variance: if values.len() > 1 { variance(values, false) } else { f64::NAN },
        })
        .collect();
    let ss_between = sum(&summary.iter().map(|g| g.count * (g.mean - grand).powi(2)).collect::<Vec<_>>());
    let ss_within = sum(&groups.iter().map(|(_, v)| sum(&v.iter().map(|x| (x - mean(v)).powi(2)).collect::<Vec<_>>())).collect::<Vec<_>>());
    let df_between = k - 1.0;
    let df_within = n - k;
    let ms_between = ss_between / df_between;
    let ms_within = ss_within / df_within;
    let f = ms_between / ms_within;
    AnovaResult {
        groups: summary,
        ss_between,
        ss_within,
        ss_total: ss_between + ss_within,
        df_between,
        df_within,
        ms_between,
        ms_within,
        f,
        p: f_right_tail(f, df_between, df_within),
        f_critical: f_inverse_right(alpha, df_between, df_within),
        eta_squared: ss_between / (ss_between + ss_within),
    }
}

fn f_inverse_right(alpha: f64, d1: f64, d2: f64) -> f64 {
    let mut lo = 0.0;
    let mut hi = 1.0;
    while f_right_tail(hi, d1, d2) > alpha && hi < 1e9 {
        hi *= 2.0;
    }
    for _ in 0..200 {
        let mid = (lo + hi) / 2.0;
        if f_right_tail(mid, d1, d2) > alpha {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    (lo + hi) / 2.0
}

#[derive(Debug, Clone, PartialEq)]
pub struct TwoWayAnovaRow {
    pub source: &'static str,
    pub ss: f64,
    pub df: f64,
    pub ms: f64,
    pub f: Option<f64>,
    pub p: Option<f64>,
}

/// Two-factor ANOVA; `cells[i][j]` holds the replicates of row level i and column level j.
pub fn anova_two_way(cells: &[Vec<Vec<f64>>]) -> Vec<TwoWayAnovaRow> {
    let rows = cells.len() as f64;
    let cols = cells[0].len();
    let r = cells[0][0].len() as f64;
    let all: Vec<f64> = cells.iter().flat_map(|row| row.iter().flat_map(|c| c.iter().copied())).collect();
    let grand = mean(&all);
    let row_means: Vec<f64> = cells.iter().map(|row| mean(&row.iter().flat_map(|c| c.iter().copied()).collect::<Vec<_>>())).collect();
    let col_means: Vec<f64> = (0..cols).map(|j| mean(&cells.iter().flat_map(|row| row[j].iter().copied()).collect::<Vec<_>>())).collect();
    let colsf = cols as f64;
    let ss_rows = colsf * r * sum(&row_means.iter().map(|m| (m - grand).powi(2)).collect::<Vec<_>>());
    let ss_cols = rows * r * sum(&col_means.iter().map(|m| (m - grand).powi(2)).collect::<Vec<_>>());
    let ss_total = sum(&all.iter().map(|v| (v - grand).powi(2)).collect::<Vec<_>>());
    let mut out = Vec::new();
    if r == 1.0 {
        let ss_error = ss_total - ss_rows - ss_cols;
        let df_rows = rows - 1.0;
        let df_cols = colsf - 1.0;
        let df_error = df_rows * df_cols;
        let ms_error = ss_error / df_error;
        out.push(TwoWayAnovaRow { source: "Rows", ss: ss_rows, df: df_rows, ms: ss_rows / df_rows, f: Some(ss_rows / df_rows / ms_error), p: Some(f_right_tail(ss_rows / df_rows / ms_error, df_rows, df_error)) });
        out.push(TwoWayAnovaRow { source: "Columns", ss: ss_cols, df: df_cols, ms: ss_cols / df_cols, f: Some(ss_cols / df_cols / ms_error), p: Some(f_right_tail(ss_cols / df_cols / ms_error, df_cols, df_error)) });
        out.push(TwoWayAnovaRow { source: "Error", ss: ss_error, df: df_error, ms: ms_error, f: None, p: None });
        out.push(TwoWayAnovaRow { source: "Total", ss: ss_total, df: rows * colsf - 1.0, ms: f64::NAN, f: None, p: None });
        return out;
    }
    let cell_means: Vec<Vec<f64>> = cells.iter().map(|row| row.iter().map(|c| mean(c)).collect()).collect();
    let ss_cells = r * sum(&cell_means.iter().flat_map(|row| row.iter().map(|m| (m - grand).powi(2))).collect::<Vec<_>>());
    let ss_interaction = ss_cells - ss_rows - ss_cols;
    let ss_error = ss_total - ss_cells;
    let df_rows = rows - 1.0;
    let df_cols = colsf - 1.0;
    let df_interaction = df_rows * df_cols;
    let df_error = rows * colsf * (r - 1.0);
    let ms_error = ss_error / df_error;
    let line = |source: &'static str, ss: f64, df: f64| TwoWayAnovaRow { source, ss, df, ms: ss / df, f: Some(ss / df / ms_error), p: Some(f_right_tail(ss / df / ms_error, df, df_error)) };
    out.push(line("Sample (rows)", ss_rows, df_rows));
    out.push(line("Columns", ss_cols, df_cols));
    out.push(line("Interaction", ss_interaction, df_interaction));
    out.push(TwoWayAnovaRow { source: "Within", ss: ss_error, df: df_error, ms: ms_error, f: None, p: None });
    out.push(TwoWayAnovaRow { source: "Total", ss: ss_total, df: rows * colsf * r - 1.0, ms: f64::NAN, f: None, p: None });
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChiSquareResult {
    pub chi_square: f64,
    pub df: f64,
    pub p: f64,
    pub expected: Vec<Vec<f64>>,
    pub contributions: Vec<Vec<f64>>,
    pub cramers_v: Option<f64>,
}

/// Chi-square test of independence; `yates` corrects a 2 × 2 table for continuity.
pub fn chi_square_independence(observed: &[Vec<f64>], yates: bool) -> ChiSquareResult {
    let rows = observed.len();
    let cols = observed[0].len();
    let row_sums: Vec<f64> = observed.iter().map(|r| sum(r)).collect();
    let col_sums: Vec<f64> = (0..cols).map(|j| sum(&observed.iter().map(|r| r[j]).collect::<Vec<_>>())).collect();
    let total = sum(&row_sums);
    let expected: Vec<Vec<f64>> = (0..rows).map(|i| col_sums.iter().map(|c| row_sums[i] * c / total).collect()).collect();
    let correct = yates && rows == 2 && cols == 2;
    let contributions: Vec<Vec<f64>> = observed
        .iter()
        .enumerate()
        .map(|(i, r)| r.iter().enumerate().map(|(j, o)| f64::max(0.0, (o - expected[i][j]).abs() - if correct { 0.5 } else { 0.0 }).powi(2) / expected[i][j]).collect())
        .collect();
    let chi_square = sum(&contributions.iter().flatten().copied().collect::<Vec<_>>());
    let df = ((rows - 1) * (cols - 1)) as f64;
    let smaller = (rows - 1).min(cols - 1) as f64;
    ChiSquareResult { chi_square, df, p: chi_square_right_tail(chi_square, df), expected, contributions, cramers_v: Some((chi_square / (total * smaller)).sqrt()) }
}

/// Goodness of fit of observed counts to expected counts.
pub fn chi_square_goodness_of_fit(observed: &[f64], expected: &[f64], estimated_parameters: f64) -> ChiSquareResult {
    let contributions = vec![observed.iter().enumerate().map(|(i, o)| (o - expected[i]).powi(2) / expected[i]).collect::<Vec<_>>()];
    let chi_square = sum(&contributions[0]);
    let df = observed.len() as f64 - 1.0 - estimated_parameters;
    ChiSquareResult { chi_square, df, p: chi_square_right_tail(chi_square, df), expected: vec![expected.to_vec()], contributions, cramers_v: None }
}
