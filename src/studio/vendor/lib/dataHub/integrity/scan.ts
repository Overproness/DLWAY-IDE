// The integrity scan (M8): the checks, run on rows that are in memory, and the report they make. This is the JavaScript path of the plan's design: it reads the rows it is given, so it
// serves what holds its data already (the Model Builder, a pipeline step on a table it has loaded). The plan's SQL path, for tables too large to hold, does the same checks in DuckDB and
// is not built; the two are meant to agree, and this one is the reference they are tested against.

import { resolveContext, rowsOf } from "./context";
import { columnQuality, conflictingDuplicates, imbalance, missingTargets, neighbourDisagreement } from "./checks/labels";
import { nearDuplicates } from "./checks/near";
import { outcomeNames, singleFeature, targetCopy } from "./checks/leakage";
import { classCoverage, exactDuplicates, groupOverlap, partSizes, shift, timeOrder, type Found } from "./checks/split";
import { pointsFor, scoreOf } from "./score";
import { DEFAULT_LIMITS, SCAN_REVISION, type CheckId, type CheckNote, type IntegrityFinding, type IntegrityInput, type IntegrityOptions, type IntegrityReport } from "./types";

const SEVERITY_ORDER = { blocking: 0, warning: 1, info: 2 } as const;

export function scanIntegrity(input: IntegrityInput, options: IntegrityOptions = {}): IntegrityReport {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const deep = options.deep === true;
  const context = resolveContext(input);
  const notes: CheckNote[] = [];
  const checked: CheckId[] = [];
  const found: Found[] = [];
  const run = (ids: CheckId[], findings: Found[]) => {
    checked.push(...ids);
    found.push(...findings);
  };
  const skip = (ids: CheckId[], note: string) => ids.forEach((check) => notes.push({ check, note }));

  const hasEval = context.part.includes("validation") || context.part.includes("test");
  const hasTrain = context.part.includes("train");

  // Split integrity
  if (context.splitSource === "none") {
    skip(["S1", "S3", "S4", "S5", "S6"], "There is no split: no column says which rows are for training and which for testing, and no split was simulated. The checks between parts were not run.");
  } else {
    run(["S1"], exactDuplicates(context, limits));
    run(["S3"], groupOverlap(context, limits));
    if (context.timeColumn) run(["S4"], timeOrder(context, limits));
    else skip(["S4"], "No column is marked as a time, so rows were not checked for being older than the training rows.");
    run(["S5"], classCoverage(context));
    run(["S6"], partSizes(context));
  }
  if (context.splitSource === "simulated") notes.push({ check: "S1", note: "The split is simulated: the one the Model Builder would make with this seed. A column that says which rows are for testing would replace it." });
  if (context.splitSource !== "none" && !hasEval && hasTrain) notes.push({ check: "S1", note: "No row is held out, so nothing could be compared with training." });

  // Target leakage
  if (context.target && context.task) {
    const single = singleFeature(context, limits);
    run(["T1", "T2"], single.findings);
    if (single.note) notes.push({ check: "T1", note: single.note });
    run(["T3"], targetCopy(context));
    run(["T4"], outcomeNames(context, single.flagged));
  } else skip(["T1", "T2", "T3", "T4", "L1", "L3", "L4"], "There is no target column, so features and labels were not checked against it.");

  // Labels
  if (context.target) {
    run(["L1"], conflictingDuplicates(context, limits));
    run(["L3"], imbalance(context));
    run(["L4"], missingTargets(context));
  }

  // Quality
  run(["Q1", "Q2"], columnQuality(context));

  // The deep checks
  if (deep) {
    if (context.splitSource !== "none") {
      const near = nearDuplicates(context, limits);
      run(["S2"], near.findings);
      if (near.note) notes.push({ check: "S2", note: near.note });
      run(["S7"], shift(context));
    }
    if (context.target) {
      const neighbours = neighbourDisagreement(context, limits);
      run(["L2"], neighbours.findings);
      if (neighbours.note) notes.push({ check: "L2", note: neighbours.note });
    }
  } else skip(["S2", "S7", "L2"], "The deep checks (near copies, shift between parts, neighbours that disagree) are run on request.");

  const findings: IntegrityFinding[] = found.map((f) => ({ ...f, points: pointsFor(f) }));
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.points - a.points || a.id.localeCompare(b.id));

  const parts = { train: rowsOf(context, "train").length, validation: rowsOf(context, "validation").length, test: rowsOf(context, "test").length, unassigned: context.part.filter((p) => p === null).length };
  return {
    revision: SCAN_REVISION,
    ...scoreOf(findings),
    findings,
    checked: [...new Set(checked)],
    notes,
    context: { rows: context.n, parts, splitSource: context.splitSource, target: context.target, task: context.task, features: context.features, groups: context.groups, timeColumn: context.timeColumn },
    deep,
  };
}

/** The blocking findings of a report: what a person should see before they train. */
export const blockingOf = (report: IntegrityReport) => report.findings.filter((finding) => finding.severity === "blocking");
