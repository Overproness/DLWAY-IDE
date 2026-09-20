//! Pure drift/data-quality statistics for Model Monitoring (plan 29) — no
//! IO, no persistence, hand-verifiable against known expected values.
//! Everything here operates on plain slices so it's trivial to unit-test
//! with hand-computed fixtures.

use std::collections::HashMap;

/// Substituted for a zero bin/category proportion so PSI's `ln` never
/// divides by (or takes the log of) zero — the same guard scikit-style PSI
/// implementations use.
pub const PSI_EPSILON: f64 = 1e-4;

pub fn mean(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.iter().sum::<f64>() / values.len() as f64
}

/// Sample variance (n-1 denominator); 0.0 for fewer than 2 points rather
/// than NaN — callers treat 0 variance as "no variance" (a documented edge
/// case, not a crash).
pub fn variance(values: &[f64]) -> f64 {
    if values.len() < 2 {
        return 0.0;
    }
    let m = mean(values);
    values.iter().map(|v| (v - m).powi(2)).sum::<f64>() / (values.len() - 1) as f64
}

/// Linearly-interpolated percentile values at each of `points` (each in
/// `[0, 100]`) from an already-sorted slice.
pub fn quantiles_at(sorted: &[f64], points: &[f64]) -> Vec<f64> {
    if sorted.is_empty() {
        return vec![0.0; points.len()];
    }
    if sorted.len() == 1 {
        return vec![sorted[0]; points.len()];
    }
    points
        .iter()
        .map(|p| {
            let rank = (p.clamp(0.0, 100.0) / 100.0) * (sorted.len() - 1) as f64;
            let lo = rank.floor() as usize;
            let hi = rank.ceil() as usize;
            if lo == hi {
                sorted[lo]
            } else {
                let frac = rank - lo as f64;
                sorted[lo] * (1.0 - frac) + sorted[hi] * frac
            }
        })
        .collect()
}

/// The 0th/10th/../100th percentiles (11 edges, 10 bins) — used as the
/// fixed PSI bin edges captured at baseline time so every later batch is
/// binned identically.
pub fn decile_edges(sorted: &[f64]) -> Vec<f64> {
    let points: Vec<f64> = (0..=10).map(|i| (i * 10) as f64).collect();
    let mut edges = quantiles_at(sorted, &points);
    // Guard against a (near-)constant feature collapsing all edges to the
    // same value, which would make every value land in bin 0 only —
    // nudge the outer edge open so `histogram_proportions` still spreads
    // across bins in a way that reads as "no real variance" rather than a
    // single degenerate spike.
    if let (Some(first), Some(last)) = (edges.first().copied(), edges.last().copied()) {
        if (last - first).abs() < f64::EPSILON {
            if let Some(last_mut) = edges.last_mut() {
                *last_mut += 1.0;
            }
        }
    }
    edges
}

fn bin_index(edges: &[f64], v: f64) -> usize {
    let n_bins = edges.len().saturating_sub(1).max(1);
    if edges.len() < 2 {
        return 0;
    }
    if v <= edges[0] {
        return 0;
    }
    if v >= edges[n_bins] {
        return n_bins - 1;
    }
    for i in 0..n_bins {
        if v >= edges[i] && v < edges[i + 1] {
            return i;
        }
    }
    n_bins - 1
}

/// Proportions of `values` falling in each `[edges[i], edges[i+1])` bin
/// (values are clamped into the first/last bin, never dropped).
pub fn histogram_proportions(values: &[f64], edges: &[f64]) -> Vec<f64> {
    let n_bins = edges.len().saturating_sub(1).max(1);
    if values.is_empty() {
        return vec![0.0; n_bins];
    }
    let mut counts = vec![0usize; n_bins];
    for &v in values {
        counts[bin_index(edges, v)] += 1;
    }
    let total = values.len() as f64;
    counts.into_iter().map(|c| c as f64 / total).collect()
}

/// Population Stability Index between two same-length proportion vectors.
/// 0 for identical distributions; standard bands are `<0.1` no shift,
/// `0.1-0.2` moderate, `>0.2` significant.
pub fn psi(baseline_props: &[f64], current_props: &[f64]) -> f64 {
    baseline_props
        .iter()
        .zip(current_props.iter())
        .map(|(b, c)| {
            let b = b.max(PSI_EPSILON);
            let c = c.max(PSI_EPSILON);
            (c - b) * (c / b).ln()
        })
        .sum()
}

/// Evaluates the baseline's CDF at `x` via linear interpolation over its
/// stored percentile function (`quantiles[i]` = value at the i-th
/// percentile, `i = 0..=100`).
fn cdf_from_quantiles(quantiles: &[f64], x: f64) -> f64 {
    if quantiles.is_empty() {
        return 0.0;
    }
    if x <= quantiles[0] {
        return 0.0;
    }
    let last = quantiles.len() - 1;
    if x >= quantiles[last] {
        return 1.0;
    }
    for i in 0..last {
        if x >= quantiles[i] && x <= quantiles[i + 1] {
            let span = quantiles[i + 1] - quantiles[i];
            let frac = if span.abs() < f64::EPSILON { 0.0 } else { (x - quantiles[i]) / span };
            let p_lo = i as f64 / last as f64;
            let p_hi = (i + 1) as f64 / last as f64;
            return p_lo + frac * (p_hi - p_lo);
        }
    }
    1.0
}

/// Two-sample Kolmogorov-Smirnov statistic (max absolute CDF difference)
/// between a baseline distribution (known only through its stored
/// percentile function — raw baseline rows are never persisted) and a new
/// batch's sorted raw values. Checks both the value just before and at
/// each empirical-CDF jump, the standard way to get the exact sup
/// difference against a step function.
pub fn ks_statistic(baseline_quantiles: &[f64], new_sorted: &[f64]) -> f64 {
    if new_sorted.is_empty() || baseline_quantiles.is_empty() {
        return 0.0;
    }
    let n = new_sorted.len() as f64;
    let mut max_diff = 0.0f64;
    for (i, &x) in new_sorted.iter().enumerate() {
        let ecdf_before = i as f64 / n;
        let ecdf_at = (i + 1) as f64 / n;
        let baseline_cdf = cdf_from_quantiles(baseline_quantiles, x);
        max_diff = max_diff.max((baseline_cdf - ecdf_before).abs()).max((baseline_cdf - ecdf_at).abs());
    }
    max_diff
}

/// 1-D Wasserstein (earth-mover) distance approximated from matched
/// percentile points — exact in the limit as the point count grows;
/// with 101 points (0..=100th percentile) this is accurate enough for
/// drift monitoring while only ever needing quantiles, not raw rows.
pub fn wasserstein_1d(baseline_quantiles: &[f64], new_quantiles: &[f64]) -> f64 {
    if baseline_quantiles.is_empty() || baseline_quantiles.len() != new_quantiles.len() {
        return 0.0;
    }
    let n = baseline_quantiles.len() as f64;
    baseline_quantiles.iter().zip(new_quantiles.iter()).map(|(b, c)| (b - c).abs()).sum::<f64>() / n
}

/// Pearson's chi-square statistic comparing observed category counts in
/// the current batch against baseline proportions scaled to the current
/// sample size. Categories whose expected count is negligible are
/// skipped (avoids a divide-by-near-zero blowing the statistic up).
pub fn chi_square(baseline_props: &HashMap<String, f64>, current_counts: &HashMap<String, usize>, current_total: usize) -> f64 {
    if current_total == 0 {
        return 0.0;
    }
    let total = current_total as f64;
    baseline_props
        .iter()
        .filter_map(|(cat, &p)| {
            let expected = p * total;
            if expected < PSI_EPSILON {
                return None;
            }
            let observed = *current_counts.get(cat).unwrap_or(&0) as f64;
            Some((observed - expected).powi(2) / expected)
        })
        .sum()
}

/// Accuracy/precision/recall/F1, macro-averaged over classes from paired
/// label/prediction vectors. AUC is a documented v1 cut — it needs
/// continuous probability scores, not hard predicted labels, which this
/// module's `labelsPath`/`predsPath` CSV inputs don't guarantee.
pub fn classification_metrics(labels: &[String], preds: &[String]) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    let n = labels.len().min(preds.len());
    if n == 0 {
        return out;
    }

    let correct = (0..n).filter(|&i| labels[i] == preds[i]).count();
    out.insert("accuracy".to_string(), correct as f64 / n as f64);

    let mut classes: Vec<String> = labels[..n].iter().chain(preds[..n].iter()).cloned().collect::<std::collections::HashSet<_>>().into_iter().collect();
    classes.sort();

    let mut precisions = vec![];
    let mut recalls = vec![];
    for class in &classes {
        let tp = (0..n).filter(|&i| preds[i] == *class && labels[i] == *class).count() as f64;
        let predicted_positive = (0..n).filter(|&i| preds[i] == *class).count() as f64;
        let actual_positive = (0..n).filter(|&i| labels[i] == *class).count() as f64;
        if predicted_positive > 0.0 {
            precisions.push(tp / predicted_positive);
        }
        if actual_positive > 0.0 {
            recalls.push(tp / actual_positive);
        }
    }
    let precision = mean(&precisions);
    let recall = mean(&recalls);
    out.insert("precision".to_string(), precision);
    out.insert("recall".to_string(), recall);
    out.insert("f1".to_string(), if precision + recall > 0.0 { 2.0 * precision * recall / (precision + recall) } else { 0.0 });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mean_and_variance_of_known_values() {
        let values = vec![2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0];
        assert_eq!(mean(&values), 5.0);
        // Sample variance of this classic example is exactly 4.571428... (32/7)
        assert!((variance(&values) - 32.0 / 7.0).abs() < 1e-9);
    }

    #[test]
    fn variance_of_a_single_point_is_zero_not_nan() {
        assert_eq!(variance(&[5.0]), 0.0);
        assert_eq!(variance(&[]), 0.0);
    }

    #[test]
    fn quantiles_at_interpolates_linearly() {
        let sorted = vec![0.0, 10.0, 20.0, 30.0, 40.0];
        let points = vec![0.0, 50.0, 100.0];
        let q = quantiles_at(&sorted, &points);
        assert_eq!(q, vec![0.0, 20.0, 40.0]);
    }

    #[test]
    fn quantiles_at_handles_an_empty_slice() {
        assert_eq!(quantiles_at(&[], &[0.0, 50.0, 100.0]), vec![0.0, 0.0, 0.0]);
    }

    #[test]
    fn decile_edges_produces_11_edges() {
        let sorted: Vec<f64> = (0..=100).map(|i| i as f64).collect();
        assert_eq!(decile_edges(&sorted).len(), 11);
    }

    #[test]
    fn histogram_proportions_sum_to_one_and_split_evenly_for_uniform_data() {
        let sorted: Vec<f64> = (0..100).map(|i| i as f64).collect();
        let edges = decile_edges(&sorted);
        let props = histogram_proportions(&sorted, &edges);
        assert_eq!(props.len(), 10);
        let total: f64 = props.iter().sum();
        assert!((total - 1.0).abs() < 1e-9);
        // Roughly even split for uniform data across deciles.
        for p in props {
            assert!((p - 0.1).abs() < 0.02, "expected ~0.1 per decile bin, got {p}");
        }
    }

    #[test]
    fn histogram_proportions_clamps_out_of_range_values_into_the_edge_bins() {
        let edges = vec![0.0, 10.0, 20.0];
        let props = histogram_proportions(&[-5.0, 100.0], &edges);
        assert_eq!(props, vec![0.5, 0.5]);
    }

    #[test]
    fn psi_of_identical_distributions_is_zero() {
        let props = vec![0.25, 0.25, 0.25, 0.25];
        assert!(psi(&props, &props).abs() < 1e-9);
    }

    #[test]
    fn psi_of_a_hand_computed_shift_matches_the_known_value() {
        // baseline [0.5, 0.5] -> current [0.3, 0.7]:
        // (0.3-0.5)*ln(0.3/0.5) + (0.7-0.5)*ln(0.7/0.5) = 0.16946 (hand-computed)
        let baseline = vec![0.5, 0.5];
        let current = vec![0.3, 0.7];
        let result = psi(&baseline, &current);
        assert!((result - 0.1694595722).abs() < 1e-6, "got {result}");
    }

    #[test]
    fn psi_guards_against_zero_proportion_bins() {
        let baseline = vec![1.0, 0.0];
        let current = vec![0.9, 0.1];
        let result = psi(&baseline, &current);
        assert!(result.is_finite());
    }

    #[test]
    fn ks_statistic_of_identical_distributions_is_near_zero() {
        let baseline_quantiles: Vec<f64> = (0..=100).map(|i| i as f64).collect();
        let new_sorted: Vec<f64> = (0..=100).map(|i| i as f64).collect();
        let ks = ks_statistic(&baseline_quantiles, &new_sorted);
        assert!(ks < 0.02, "expected near-zero KS for identical distributions, got {ks}");
    }

    #[test]
    fn ks_statistic_of_a_shifted_distribution_is_large() {
        // baseline ~ Uniform(0,100); new batch shifted by +50 -> heavy CDF mismatch.
        let baseline_quantiles: Vec<f64> = (0..=100).map(|i| i as f64).collect();
        let new_sorted: Vec<f64> = (0..=100).map(|i| (i + 50) as f64).collect();
        let ks = ks_statistic(&baseline_quantiles, &new_sorted);
        assert!(ks > 0.4, "expected a large KS statistic for a shifted distribution, got {ks}");
    }

    #[test]
    fn ks_statistic_is_empty_safe() {
        assert_eq!(ks_statistic(&[], &[1.0]), 0.0);
        assert_eq!(ks_statistic(&[1.0], &[]), 0.0);
    }

    #[test]
    fn wasserstein_1d_of_a_constant_shift_equals_the_shift_exactly() {
        // quantile_Y(p) = quantile_X(p) + c for every p when Y = X + c, so
        // the mean absolute difference is exactly |c| — a precise,
        // hand-verifiable case (not just "roughly close").
        let baseline_quantiles: Vec<f64> = (0..=100).map(|i| i as f64).collect();
        let shifted_quantiles: Vec<f64> = (0..=100).map(|i| (i + 50) as f64).collect();
        let w = wasserstein_1d(&baseline_quantiles, &shifted_quantiles);
        assert!((w - 50.0).abs() < 1e-9, "expected exactly 50.0, got {w}");
    }

    #[test]
    fn wasserstein_1d_of_identical_quantiles_is_zero() {
        let q: Vec<f64> = (0..=100).map(|i| i as f64).collect();
        assert_eq!(wasserstein_1d(&q, &q), 0.0);
    }

    #[test]
    fn wasserstein_1d_requires_matching_lengths() {
        assert_eq!(wasserstein_1d(&[1.0, 2.0], &[1.0]), 0.0);
    }

    #[test]
    fn chi_square_of_a_hand_computed_shift_matches_the_known_value() {
        // expected A=50,B=50 vs observed A=30,B=70: (30-50)^2/50 + (70-50)^2/50 = 16
        let mut baseline = HashMap::new();
        baseline.insert("A".to_string(), 0.5);
        baseline.insert("B".to_string(), 0.5);
        let mut current = HashMap::new();
        current.insert("A".to_string(), 30usize);
        current.insert("B".to_string(), 70usize);
        let result = chi_square(&baseline, &current, 100);
        assert!((result - 16.0).abs() < 1e-9, "got {result}");
    }

    #[test]
    fn chi_square_of_identical_proportions_is_zero() {
        let mut baseline = HashMap::new();
        baseline.insert("A".to_string(), 0.5);
        baseline.insert("B".to_string(), 0.5);
        let mut current = HashMap::new();
        current.insert("A".to_string(), 50usize);
        current.insert("B".to_string(), 50usize);
        let result = chi_square(&baseline, &current, 100);
        assert!(result.abs() < 1e-9);
    }

    #[test]
    fn classification_metrics_on_a_perfect_prediction_set() {
        let labels = vec!["cat".to_string(), "dog".to_string(), "cat".to_string(), "dog".to_string()];
        let preds = labels.clone();
        let metrics = classification_metrics(&labels, &preds);
        assert_eq!(metrics["accuracy"], 1.0);
        assert_eq!(metrics["precision"], 1.0);
        assert_eq!(metrics["recall"], 1.0);
        assert_eq!(metrics["f1"], 1.0);
    }

    #[test]
    fn classification_metrics_on_a_known_confusion_matrix() {
        // 2 classes, one misclassification: labels [A,A,B,B], preds [A,B,B,B]
        // accuracy = 3/4 = 0.75
        // class A: tp=1, predicted_positive=1 -> precision_A=1.0; actual_positive=2 -> recall_A=0.5
        // class B: tp=2, predicted_positive=3 -> precision_B=2/3; actual_positive=2 -> recall_B=1.0
        // macro precision = (1.0 + 2/3)/2 = 0.8333...; macro recall = (0.5+1.0)/2 = 0.75
        let labels = vec!["A".to_string(), "A".to_string(), "B".to_string(), "B".to_string()];
        let preds = vec!["A".to_string(), "B".to_string(), "B".to_string(), "B".to_string()];
        let metrics = classification_metrics(&labels, &preds);
        assert!((metrics["accuracy"] - 0.75).abs() < 1e-9);
        assert!((metrics["precision"] - 0.8333333333).abs() < 1e-6);
        assert!((metrics["recall"] - 0.75).abs() < 1e-9);
    }

    #[test]
    fn classification_metrics_of_empty_input_is_empty() {
        assert!(classification_metrics(&[], &[]).is_empty());
    }
}
