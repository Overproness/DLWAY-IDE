// The score of a report (M8, §4.3): out of 100, with a subscore for each category and a formula that can be read. A problem that makes the results of a split untrustworthy caps the score at 49,
// so a dataset with one such problem and nothing else wrong cannot score "usable". The points are placeholders until they are calibrated on planted issues and on datasets with known leaks.

import type { Category, IntegrityFinding, IntegrityReport } from "./types";

/** The most each category can take off the score. */
export const CATEGORY_CAP: Record<Category, number> = { split: 60, leakage: 60, labels: 25, quality: 10 };
export const BLOCKING_CAP = 49;

/** What a finding costs: a blocking one 30 to 50, a warning 5 to 15, an info 0 to 2, more the larger the share of rows it touches. */
export function pointsFor(finding: Omit<IntegrityFinding, "points">): number {
  if (finding.check === "T4") return 0; // names a leak T1 already counted
  const size = Math.min(1, finding.measure.share * 10);
  if (finding.severity === "blocking") return Math.round(30 + 20 * size);
  if (finding.severity === "warning") return Math.round(5 + 10 * size);
  return Math.round(Math.min(2, finding.measure.share * 20) * 10) / 10;
}

export const BANDS: { min: number; band: IntegrityReport["band"]; headline: string }[] = [
  { min: 90, band: "trusted", headline: "No problems found that would make results unreliable." },
  { min: 70, band: "usable", headline: "Usable; some things to look at." },
  { min: 50, band: "optimistic", headline: "Results may be optimistic; see the warnings." },
  { min: 0, band: "untrusted", headline: "Results from this split can't be trusted yet." },
];

export function scoreOf(findings: IntegrityFinding[]): Pick<IntegrityReport, "score" | "band" | "headline" | "subscores"> {
  const taken: Record<Category, number> = { split: 0, leakage: 0, labels: 0, quality: 0 };
  for (const finding of findings) taken[finding.category] += finding.points;
  let score = 100;
  for (const category of Object.keys(taken) as Category[]) score -= Math.min(CATEGORY_CAP[category], taken[category]);
  if (findings.some((finding) => finding.severity === "blocking")) score = Math.min(score, BLOCKING_CAP);
  score = Math.max(0, Math.round(score));
  const band = BANDS.find((b) => score >= b.min)!;
  const sub = (category: Category) => Math.max(0, Math.round(100 - taken[category]));
  return { score, band: band.band, headline: band.headline, subscores: { split: sub("split"), leakage: sub("leakage"), labels: sub("labels"), quality: sub("quality") } };
}
