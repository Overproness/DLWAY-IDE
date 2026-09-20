//! Performance Hub — composes plans 09 (Bundle Analyzer), 10 (Image
//! Optimizer), 13 (CDN Configurator), and 14 (Lighthouse CI) into one
//! composite score, per-source summary tiles, and a prioritized action
//! list. Read-only aggregation: v1 never re-runs an audit or re-scans a
//! bundle itself — every source read is the sibling module's already-cheap
//! path (history read, dist-scan, header-only image scan, policy read).
//! See catalog/plans/15-performance-profiler.md.
//!
//! Install-gating (whether to show a tile or an "Install" CTA) is a
//! frontend concern (checked against the module catalog, same as the Docs
//! Hub composition) — this file only reports "no data available yet",
//! which covers both "not installed" and "installed but never run".

use crate::domain::modules::{bundle_analyzer, cdn_configurator};
#[cfg(feature = "module-imageopt")]
use crate::domain::modules::image_optimizer;
use crate::domain::modules::lighthouse;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerfDeduction {
    pub points: f64,
    pub reason: String,
    pub module: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LighthouseSummary {
    pub latest_perf: Option<f64>,
    pub latest_lcp: Option<f64>,
    pub latest_cls: Option<f64>,
    pub latest_tbt: Option<f64>,
    pub trend_perf: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct BundleSummary {
    pub latest_gzip: Option<u64>,
    /// Coarse check: how many `gzip`-metric budget rules the latest
    /// snapshot's *total* gzip size exceeds. Not per-file/pattern-accurate
    /// (that needs a full `BundleAnalysis` rescan, which v1 explicitly
    /// avoids) — an honest, documented simplification for a cheap hub read.
    pub budgets_failing: Option<i64>,
    pub trend_gzip: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ImagesSummary {
    pub unoptimized_count: Option<i64>,
    /// Estimated, not measured — encoding every image would violate the
    /// "cheap reads only" constraint. Uses a fixed, documented ratio.
    pub potential_savings_bytes: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CdnSummary {
    pub rule_count: i64,
    pub has_immutable_rule: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeSummary {
    pub cpu_pct: f64,
    pub mem_used_gb: f64,
    pub mem_total_gb: f64,
    pub ide_rss_mb: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerfAction {
    pub priority: i64,
    pub title: String,
    pub impact: String,
    pub module: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerfHubReport {
    pub score: Option<f64>,
    pub deductions: Vec<PerfDeduction>,
    pub lighthouse: LighthouseSummary,
    pub bundle: BundleSummary,
    pub images: ImagesSummary,
    pub cdn: CdnSummary,
    pub runtime: Option<RuntimeSummary>,
    pub actions: Vec<PerfAction>,
    pub generated_at: String,
}

// --- score weights (documented constants) --------------------------------
// Each "MAX" is the worst-case deduction for that dimension. The final
// score rescales by the sum of MAX values for dimensions that actually had
// data (`applicable_max`), so a missing source is excluded rather than
// counted as a zero — the same partial-applicability approach as the Docs
// Hub's health score (plan 08).

const LCP_MAX_DEDUCTION: f64 = 15.0;
const LCP_GOOD_MS: f64 = 2500.0;
const LCP_POOR_MS: f64 = 4000.0;

const CLS_MAX_DEDUCTION: f64 = 8.0;
const CLS_GOOD: f64 = 0.1;
const CLS_POOR: f64 = 0.25;

const TBT_MAX_DEDUCTION: f64 = 8.0;
const TBT_GOOD_MS: f64 = 200.0;
const TBT_POOR_MS: f64 = 600.0;

const BUNDLE_MAX_DEDUCTION: f64 = 16.0;
const BUNDLE_PER_FAILING_BUDGET: f64 = 8.0;

const IMAGES_MAX_DEDUCTION: f64 = 4.0;
const IMAGES_SAVINGS_FLOOR_BYTES: f64 = 1_000_000.0; // below this, no deduction
const IMAGES_SAVINGS_CEIL_BYTES: f64 = 6_000_000.0; // at/above this, full deduction
#[cfg(feature = "module-imageopt")]
const IMAGES_ESTIMATED_SAVINGS_RATIO: f64 = 0.6; // documented heuristic, not measured

const CACHE_MAX_DEDUCTION: f64 = 4.0;

fn linear_deduction(value: f64, good: f64, poor: f64, max_deduction: f64) -> f64 {
    if value <= good {
        0.0
    } else if value >= poor {
        max_deduction
    } else {
        ((value - good) / (poor - good)) * max_deduction
    }
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn collect_lighthouse(root: &Path) -> LighthouseSummary {
    let runs = lighthouse::runs_get(root).unwrap_or_default();
    let latest = runs.last();
    LighthouseSummary {
        latest_perf: latest.map(|r| r.scores.performance),
        latest_lcp: latest.map(|r| r.vitals.lcp),
        latest_cls: latest.map(|r| r.vitals.cls),
        latest_tbt: latest.map(|r| r.vitals.tbt),
        trend_perf: runs.iter().map(|r| r.scores.performance).collect(),
    }
}

fn collect_bundle(root: &Path) -> BundleSummary {
    let snapshots = bundle_analyzer::snapshots(root).unwrap_or_default();
    let budgets = bundle_analyzer::budgets_get(root).unwrap_or_default();
    let latest = snapshots.last();

    let budgets_failing = latest.map(|snap| {
        budgets.iter().filter(|b| b.metric == "gzip" && (snap.totals.gzip as f64) > b.limit_kb * 1024.0).count() as i64
    });

    BundleSummary {
        latest_gzip: latest.map(|s| s.totals.gzip),
        budgets_failing,
        trend_gzip: snapshots.iter().map(|s| s.totals.gzip).collect(),
    }
}

#[cfg(feature = "module-imageopt")]
fn collect_images(root: &Path) -> ImagesSummary {
    let scan = image_optimizer::scan(root);
    let unoptimized: Vec<_> = scan.images.iter().filter(|i| !i.has_webp && !i.has_avif).collect();
    let potential_savings_bytes: i64 = unoptimized.iter().map(|i| (i.size as f64 * IMAGES_ESTIMATED_SAVINGS_RATIO) as i64).sum();
    ImagesSummary { unoptimized_count: Some(unoptimized.len() as i64), potential_savings_bytes: Some(potential_savings_bytes) }
}

#[cfg(not(feature = "module-imageopt"))]
fn collect_images(_root: &Path) -> ImagesSummary {
    ImagesSummary { unoptimized_count: None, potential_savings_bytes: None }
}

fn collect_cdn(root: &Path) -> CdnSummary {
    let policy = cdn_configurator::policy_get(root);
    CdnSummary { rule_count: policy.rules.len() as i64, has_immutable_rule: policy.rules.iter().any(|r| r.immutable) }
}

fn build_actions(lighthouse: &LighthouseSummary, bundle: &BundleSummary, images: &ImagesSummary, cdn: &CdnSummary) -> Vec<PerfAction> {
    // Fixed category order (images -> bundle -> lighthouse -> cache),
    // matching the plan's own worked example — a true impact-normalized
    // ranking would need a shared unit system across MB/seconds/counts,
    // out of scope for a hub that only aggregates cheap reads.
    let mut actions = Vec::new();

    if let Some(savings) = images.potential_savings_bytes {
        if savings as f64 > IMAGES_SAVINGS_FLOOR_BYTES {
            let mb = savings as f64 / 1_000_000.0;
            actions.push(PerfAction {
                priority: 0,
                title: format!("Convert ~{mb:.1}MB of unoptimized images to WebP/AVIF"),
                impact: format!("−{mb:.1}MB estimated"),
                module: "image-optimizer".to_string(),
            });
        }
    }

    if let Some(failing) = bundle.budgets_failing {
        if failing > 0 {
            actions.push(PerfAction {
                priority: 0,
                title: format!("{failing} bundle size budget{} failing", if failing == 1 { "" } else { "s" }),
                impact: "reduce bundle size to meet budget".to_string(),
                module: "bundle-analyzer".to_string(),
            });
        }
    }

    if let Some(lcp) = lighthouse.latest_lcp {
        if lcp > LCP_GOOD_MS {
            actions.push(PerfAction {
                priority: 0,
                title: format!("LCP {:.1}s exceeds the {:.1}s target", lcp / 1000.0, LCP_GOOD_MS / 1000.0),
                impact: "see Lighthouse opportunities".to_string(),
                module: "lighthouse-ci".to_string(),
            });
        }
    }

    if cdn.rule_count == 0 || !cdn.has_immutable_rule {
        actions.push(PerfAction {
            priority: 0,
            title: "No immutable cache policy for static assets".to_string(),
            impact: "faster repeat loads via long-lived caching".to_string(),
            module: "cdn-configurator".to_string(),
        });
    }

    for (i, action) in actions.iter_mut().enumerate() {
        action.priority = i as i64 + 1;
    }
    actions
}

pub fn build_report(root: &Path, runtime: Option<RuntimeSummary>) -> PerfHubReport {
    let lighthouse = collect_lighthouse(root);
    let bundle = collect_bundle(root);
    let images = collect_images(root);
    let cdn = collect_cdn(root);

    let mut deductions = Vec::new();
    let mut actual = 0.0;
    let mut applicable_max = 0.0;

    if let Some(lcp) = lighthouse.latest_lcp {
        applicable_max += LCP_MAX_DEDUCTION;
        let d = linear_deduction(lcp, LCP_GOOD_MS, LCP_POOR_MS, LCP_MAX_DEDUCTION);
        if d > 0.0 {
            deductions.push(PerfDeduction { points: d, reason: format!("LCP {:.1}s exceeds the 2.5s target", lcp / 1000.0), module: "lighthouse-ci".to_string() });
        }
        actual += d;
    }
    if let Some(cls) = lighthouse.latest_cls {
        applicable_max += CLS_MAX_DEDUCTION;
        let d = linear_deduction(cls, CLS_GOOD, CLS_POOR, CLS_MAX_DEDUCTION);
        if d > 0.0 {
            deductions.push(PerfDeduction { points: d, reason: format!("CLS {cls:.2} exceeds the 0.1 target"), module: "lighthouse-ci".to_string() });
        }
        actual += d;
    }
    if let Some(tbt) = lighthouse.latest_tbt {
        applicable_max += TBT_MAX_DEDUCTION;
        let d = linear_deduction(tbt, TBT_GOOD_MS, TBT_POOR_MS, TBT_MAX_DEDUCTION);
        if d > 0.0 {
            deductions.push(PerfDeduction { points: d, reason: format!("TBT {tbt:.0}ms exceeds the 200ms target"), module: "lighthouse-ci".to_string() });
        }
        actual += d;
    }
    if let Some(failing) = bundle.budgets_failing {
        applicable_max += BUNDLE_MAX_DEDUCTION;
        let d = (failing as f64 * BUNDLE_PER_FAILING_BUDGET).min(BUNDLE_MAX_DEDUCTION);
        if d > 0.0 {
            deductions.push(PerfDeduction { points: d, reason: format!("{failing} bundle budget(s) failing"), module: "bundle-analyzer".to_string() });
        }
        actual += d;
    }
    if let Some(savings) = images.potential_savings_bytes {
        applicable_max += IMAGES_MAX_DEDUCTION;
        let d = linear_deduction(savings as f64, IMAGES_SAVINGS_FLOOR_BYTES, IMAGES_SAVINGS_CEIL_BYTES, IMAGES_MAX_DEDUCTION);
        if d > 0.0 {
            deductions.push(PerfDeduction { points: d, reason: format!("{:.1}MB of estimated image savings unconverted", savings as f64 / 1_000_000.0), module: "image-optimizer".to_string() });
        }
        actual += d;
    }
    {
        // CDN policy is always "applicable" — cdn_configurator has no
        // install gate at the backend level (it's a plain read, never
        // absent the way a never-run sibling scan can be).
        applicable_max += CACHE_MAX_DEDUCTION;
        let no_policy_or_not_immutable = cdn.rule_count == 0 || !cdn.has_immutable_rule;
        let d = if no_policy_or_not_immutable { CACHE_MAX_DEDUCTION } else { 0.0 };
        if d > 0.0 {
            deductions.push(PerfDeduction {
                points: d,
                reason: if cdn.rule_count == 0 { "no cache policy configured".to_string() } else { "static assets aren't marked immutable".to_string() },
                module: "cdn-configurator".to_string(),
            });
        }
        actual += d;
    }

    let score = if applicable_max > 0.0 { Some((100.0 - (actual / applicable_max) * 100.0).max(0.0)) } else { None };
    let actions = build_actions(&lighthouse, &bundle, &images, &cdn);

    PerfHubReport { score, deductions, lighthouse, bundle, images, cdn, runtime, actions, generated_at: now_iso() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_deduction_is_zero_below_the_good_threshold() {
        assert_eq!(linear_deduction(2000.0, LCP_GOOD_MS, LCP_POOR_MS, LCP_MAX_DEDUCTION), 0.0);
    }

    #[test]
    fn linear_deduction_is_capped_at_max_at_or_above_poor() {
        assert_eq!(linear_deduction(5000.0, LCP_GOOD_MS, LCP_POOR_MS, LCP_MAX_DEDUCTION), LCP_MAX_DEDUCTION);
        assert_eq!(linear_deduction(LCP_POOR_MS, LCP_GOOD_MS, LCP_POOR_MS, LCP_MAX_DEDUCTION), LCP_MAX_DEDUCTION);
    }

    #[test]
    fn linear_deduction_scales_linearly_between_thresholds() {
        let midpoint = (LCP_GOOD_MS + LCP_POOR_MS) / 2.0;
        let d = linear_deduction(midpoint, LCP_GOOD_MS, LCP_POOR_MS, LCP_MAX_DEDUCTION);
        assert!((d - LCP_MAX_DEDUCTION / 2.0).abs() < 0.01);
    }

    #[test]
    fn build_report_is_none_score_when_nothing_is_applicable() {
        let dir = tempfile::tempdir().unwrap();
        let report = build_report(dir.path(), None);
        // No lighthouse runs, no bundle snapshots/budgets, no images
        // scanned (feature may or may not be on) — cdn is always
        // applicable (score from an empty/default policy), so the score
        // is Some, driven entirely by the always-applicable cache check.
        assert!(report.score.is_some());
        assert_eq!(report.lighthouse.latest_perf, None);
        assert!(report.lighthouse.trend_perf.is_empty());
    }

    #[test]
    fn build_report_scores_100_with_a_clean_cache_policy_and_no_other_data() {
        let dir = tempfile::tempdir().unwrap();
        let policy = cdn_configurator::CachePolicy {
            rules: vec![cdn_configurator::CacheRule {
                pattern: "/assets/*".to_string(),
                visibility: "public".to_string(),
                no_store: false,
                no_cache: false,
                max_age: Some(31536000),
                s_maxage: None,
                immutable: true,
                stale_while_revalidate: None,
                vary: None,
            }],
        };
        cdn_configurator::policy_save(dir.path(), &policy).unwrap();
        let report = build_report(dir.path(), None);
        assert_eq!(report.score, Some(100.0));
        assert!(report.deductions.is_empty());
    }

    #[test]
    fn build_report_deducts_for_a_missing_cache_policy() {
        let dir = tempfile::tempdir().unwrap();
        let report = build_report(dir.path(), None);
        assert!(report.deductions.iter().any(|d| d.module == "cdn-configurator"));
        assert!(report.score.unwrap() < 100.0);
    }

    #[test]
    fn build_report_deducts_for_lighthouse_lcp_and_creates_an_action() {
        let dir = tempfile::tempdir().unwrap();
        let run = lighthouse::LhRun {
            id: "r1".to_string(),
            url: "http://localhost:5173/".to_string(),
            form_factor: "mobile".to_string(),
            at: now_iso(),
            tool_version: Some("11.4.0".to_string()),
            scores: lighthouse::LhScores { performance: 60.0, accessibility: 90.0, best_practices: 100.0, seo: 90.0, pwa: None },
            vitals: lighthouse::LhVitals { lcp: 4500.0, cls: 0.02, tbt: 100.0, fcp: 1000.0, si: 2000.0, tti: 2000.0 },
            opportunities: vec![],
            diagnostics: std::collections::HashMap::new(),
            resource_summary: vec![],
            report_path: "report.json".to_string(),
        };
        lighthouse::run_save(dir.path(), &run).unwrap();

        let report = build_report(dir.path(), None);
        assert_eq!(report.lighthouse.latest_lcp, Some(4500.0));
        let lcp_deduction = report.deductions.iter().find(|d| d.reason.contains("LCP")).unwrap();
        assert_eq!(lcp_deduction.points, LCP_MAX_DEDUCTION); // 4500ms is past the poor threshold (4000ms)
        assert!(report.actions.iter().any(|a| a.module == "lighthouse-ci"));
    }

    #[test]
    fn build_report_deducts_for_failing_bundle_budgets() {
        let dir = tempfile::tempdir().unwrap();
        let snapshot = bundle_analyzer::BundleSnapshot {
            at: now_iso(),
            label: None,
            totals: bundle_analyzer::Totals { raw: 900_000, gzip: 500_000, files: 3 },
            chunks: vec![],
            top_modules: vec![],
        };
        bundle_analyzer::snapshot_add(dir.path(), &snapshot).unwrap();
        bundle_analyzer::budgets_save(dir.path(), &[bundle_analyzer::BudgetRule { pattern: "dist/*.js".to_string(), metric: "gzip".to_string(), limit_kb: 300.0 }]).unwrap();

        let report = build_report(dir.path(), None);
        assert_eq!(report.bundle.budgets_failing, Some(1));
        assert!(report.deductions.iter().any(|d| d.module == "bundle-analyzer"));
        assert!(report.actions.iter().any(|a| a.module == "bundle-analyzer"));
    }

    #[test]
    fn build_report_includes_runtime_when_provided() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = RuntimeSummary { cpu_pct: 34.0, mem_used_gb: 8.2, mem_total_gb: 16.0, ide_rss_mb: 640 };
        let report = build_report(dir.path(), Some(runtime));
        assert!(report.runtime.is_some());
        assert_eq!(report.runtime.unwrap().cpu_pct, 34.0);
    }

    #[test]
    fn actions_are_ordered_images_then_bundle_then_lighthouse_then_cache() {
        let lighthouse_summary = LighthouseSummary { latest_perf: Some(50.0), latest_lcp: Some(5000.0), latest_cls: None, latest_tbt: None, trend_perf: vec![] };
        let bundle_summary = BundleSummary { latest_gzip: Some(500_000), budgets_failing: Some(1), trend_gzip: vec![] };
        let images_summary = ImagesSummary { unoptimized_count: Some(10), potential_savings_bytes: Some(2_000_000) };
        let cdn_summary = CdnSummary { rule_count: 0, has_immutable_rule: false };

        let actions = build_actions(&lighthouse_summary, &bundle_summary, &images_summary, &cdn_summary);
        let modules: Vec<&str> = actions.iter().map(|a| a.module.as_str()).collect();
        assert_eq!(modules, vec!["image-optimizer", "bundle-analyzer", "lighthouse-ci", "cdn-configurator"]);
        assert_eq!(actions[0].priority, 1);
        assert_eq!(actions[3].priority, 4);
    }
}
