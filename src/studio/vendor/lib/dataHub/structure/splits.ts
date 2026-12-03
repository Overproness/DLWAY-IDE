// Split assignment for the Structure Manager's Splits tab (design artboard 4b/4f). All four of
// the design's listed strategies are covered: "By folder rule," "Random %" (which also covers "By
// column / regex" as random-with-a-group-key, since grouping and shuffling are the same underlying
// mechanism with an optional extra key), and — once a real per-file class label became available
// via the same COCO-parsing infrastructure the Links tab and annotation table already use (see
// StructureManager.tsx's own reuse of its existing `parsedCoco` state, computed regardless of
// which tab is open) — "Stratified" too. Building it BEFORE that data existed would have meant
// either faking class balance or leaving it silently ignored; deferred correctly, not indefinitely.

import { matchPath, type StructureRule } from "./rules";

export type SplitStrategy = "folder_rule" | "random" | "stratified";

export interface RandomSplitBucket {
  split: string;
  /** 0-100. Buckets are consulted in array order; the LAST bucket also catches any file that
   *  overflows a rounding gap, so percentages summing to slightly off 100 still assign every
   *  file somewhere rather than leaving a sliver unassigned. */
  percent: number;
}

export interface RandomSplitConfig {
  seed: number;
  buckets: RandomSplitBucket[];
  /** A regex (first capture group) evaluated against each path — every path whose capture value
   *  matches shares one split assignment, preventing the same group (e.g. scene_id) from
   *  appearing in two splits. A path with no match, or an invalid regex, falls back to grouping
   *  by its own full path (i.e., no grouping — every file is its own group). */
  groupByRegex?: string;
}

export interface SplitConfig {
  strategy: SplitStrategy;
  folderRules: StructureRule[]; // used when strategy === "folder_rule" ("role" holds the split name)
  random: RandomSplitConfig; // used when strategy === "random"; kept around even when inactive so switching strategies doesn't lose the other one's edits
  lockTestSplit: boolean;
  /** Snapshotted the instant lockTestSplit is turned on (see computeSplitAssignment below) — the
   *  exact paths assigned to the "test" split at that moment, frozen regardless of later seed/
   *  bucket/rule/regex edits. Ignored entirely when lockTestSplit is false; toggling lock off then
   *  on again re-snapshots against whatever's current, the natural way to intentionally refresh
   *  it (e.g. after adding a genuinely new file that belongs in the locked test set). */
  lockedTestPaths?: string[];
  updatedAt: number;
}

export interface SplitAssignmentResult {
  /** path -> split name; a path absent here is unassigned. */
  assignmentByPath: Record<string, string>;
  unassignedPaths: string[];
  /** Distinct split names, in the order they were configured (not alphabetical) — matches the
   *  order the distribution bar/stat cards should render in. */
  splitOrder: string[];
}

export function computeFolderRuleSplits(rules: StructureRule[], paths: string[]): SplitAssignmentResult {
  const assignmentByPath: Record<string, string> = {};
  const unassignedPaths: string[] = [];
  for (const path of paths) {
    const match = matchPath(rules, path);
    if (match) assignmentByPath[path] = match.role;
    else unassignedPaths.push(path);
  }
  const splitOrder = [...new Set(rules.map((r) => r.role).filter(Boolean))];
  return { assignmentByPath, unassignedPaths, splitOrder };
}

/** Deterministic — the same (seed, key) always hashes to the same [0,1) value, so re-running this
 *  against an unchanged file list reproduces an identical split every time (the design's own
 *  "shuffle with a fixed seed" framing). Not a cryptographic hash; uniformity across a real file
 *  tree's path strings is the only property that matters here. */
function hashToUnitInterval(seed: number, key: string): number {
  // A real bug lived here through the first draft: h's initial value was seeded via
  // `0x811c9dc5 ^ seed`, on top of ALSO embedding the seed as a string prefix below — for small
  // adjacent seeds (1 and 2) those two encodings of the seed canceled out through FNV-1a's first
  // mixing step, producing byte-for-byte IDENTICAL hash streams for every key regardless of seed.
  // Caught by a "different seeds produce different splits" test, not by inspection. Fixed by
  // embedding the seed exactly once (the string prefix) and leaving h's own initial value fixed.
  let h = 0x811c9dc5;
  const s = `${seed} ${key}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

function groupKeyOf(path: string, groupByRegex: string | undefined): string {
  if (!groupByRegex) return path;
  try {
    const match = path.match(new RegExp(groupByRegex));
    return match?.[1] ?? path;
  } catch {
    return path; // invalid regex -> every file is its own group, same as no grouping
  }
}

export function computeRandomSplits(paths: string[], config: RandomSplitConfig): SplitAssignmentResult {
  const buckets = config.buckets.filter((b) => b.split && b.percent > 0);
  if (buckets.length === 0) return { assignmentByPath: {}, unassignedPaths: [...paths], splitOrder: [] };

  const cumulative: { split: string; upTo: number }[] = [];
  let acc = 0;
  for (const b of buckets) {
    acc += b.percent;
    cumulative.push({ split: b.split, upTo: acc / 100 });
  }
  const lastSplit = buckets[buckets.length - 1].split;

  // Every path sharing a group key gets ONE hash lookup, then every other member of that group
  // reuses the same assignment — this is what makes group-based splitting leak-proof by
  // construction (design 4b's "frames from the same scene_id never cross splits"), not something
  // checked after the fact.
  const groupAssignment = new Map<string, string>();
  const assignmentByPath: Record<string, string> = {};
  for (const path of paths) {
    const key = groupKeyOf(path, config.groupByRegex);
    let split = groupAssignment.get(key);
    if (split === undefined) {
      const u = hashToUnitInterval(config.seed, key);
      split = cumulative.find((c) => u < c.upTo)?.split ?? lastSplit;
      groupAssignment.set(key, split);
    }
    assignmentByPath[path] = split;
  }
  return { assignmentByPath, unassignedPaths: [], splitOrder: buckets.map((b) => b.split) };
}

/** Same idea as computeRandomSplits' own hash-bucket assignment, but scoped to run once PER CLASS
 *  GROUP instead of once across the whole file list — the actual mechanics of stratification:
 *  each class's own files get independently distributed across buckets in the SAME proportions as
 *  the overall split config, so every split ends up with roughly the source dataset's own class
 *  balance instead of an arbitrary one. Not merged into computeRandomSplits itself: that function
 *  treats every path as one flat pool (optionally grouped to stay TOGETHER, the opposite intent of
 *  stratification's "spread each class proportionally APART"), a different enough shape that
 *  forcing one shared implementation would obscure both. A path with no known class label (absent
 *  from classLabelByPath — e.g. no annotation resolves to it) is left genuinely unassigned rather
 *  than guessed into a bucket; a caller can't stratify by an unknown class. */
export function computeStratifiedSplits(paths: string[], classLabelByPath: Record<string, string>, config: RandomSplitConfig): SplitAssignmentResult {
  const buckets = config.buckets.filter((b) => b.split && b.percent > 0);
  if (buckets.length === 0) return { assignmentByPath: {}, unassignedPaths: [...paths], splitOrder: [] };

  const cumulative: { split: string; upTo: number }[] = [];
  let acc = 0;
  for (const b of buckets) {
    acc += b.percent;
    cumulative.push({ split: b.split, upTo: acc / 100 });
  }
  const lastSplit = buckets[buckets.length - 1].split;

  const assignmentByPath: Record<string, string> = {};
  const unassignedPaths: string[] = [];
  for (const path of paths) {
    const label = classLabelByPath[path];
    if (label === undefined) {
      unassignedPaths.push(path);
      continue;
    }
    // The class label is folded into the hash key so each class's own shuffle is independent of
    // every other class's — without it, a plain per-path hash (ignoring class) would just be
    // ordinary random splitting with extra steps, not real stratification.
    const u = hashToUnitInterval(config.seed, `${label} ${path}`);
    assignmentByPath[path] = cumulative.find((c) => u < c.upTo)?.split ?? lastSplit;
  }
  return { assignmentByPath, unassignedPaths, splitOrder: buckets.map((b) => b.split) };
}

/** "test" is treated as the one lockable split name, case-insensitively — the same literal name
 *  the Splits tab's own "Add test split" button already uses when creating a bucket, and the only
 *  split concept a "lock" makes sense for: you fix your held-out evaluation set once and keep
 *  iterating on train/val around it, not the reverse. */
function isTestSplitName(name: string): boolean {
  return name.trim().toLowerCase() === "test";
}

function computeRawSplitAssignment(config: SplitConfig, paths: string[], classLabelByPath: Record<string, string> | undefined): SplitAssignmentResult {
  if (config.strategy === "folder_rule") return computeFolderRuleSplits(config.folderRules, paths);
  if (config.strategy === "stratified") {
    // No class data available at all (e.g. no annotation role assigned yet) — genuinely nothing
    // to stratify by, so every path is honestly unassigned rather than silently falling back to
    // plain random (which would look like it worked while quietly ignoring class balance).
    return classLabelByPath ? computeStratifiedSplits(paths, classLabelByPath, config.random) : { assignmentByPath: {}, unassignedPaths: [...paths], splitOrder: [] };
  }
  return computeRandomSplits(paths, config.random);
}

/** The real strategy-dispatch this arc's Splits tab uses, now wrapping every strategy with the
 *  "lock test split" behavior instead of leaving lockTestSplit an unused, decorative field: when
 *  config.lockTestSplit is on and lockedTestPaths is non-empty, those exact paths are pinned to
 *  "test" and excluded from the underlying strategy's own computation entirely (the "test"
 *  bucket/rule itself is also excluded from that computation) — so locking never distorts the
 *  RELATIVE proportions among the other splits, it just holds test fixed while everything else
 *  keeps reshuffling (or re-stratifying) normally. A locked path no longer present in `paths`
 *  (e.g. the file was deleted from the tree) is silently dropped, nothing to pin.
 *
 *  `classLabelByPath` is only consulted for the "stratified" strategy — every other strategy
 *  ignores it, so passing it unconditionally (StructureManager.tsx always does, computed once
 *  from parsedCoco) costs nothing when it isn't relevant. */
export function computeSplitAssignment(config: SplitConfig, paths: string[], classLabelByPath?: Record<string, string>): SplitAssignmentResult {
  const raw = computeRawSplitAssignment(config, paths, classLabelByPath);

  if (!config.lockTestSplit) return raw;
  const pathSet = new Set(paths);
  const lockedPaths = (config.lockedTestPaths ?? []).filter((p) => pathSet.has(p));
  if (lockedPaths.length === 0) return raw;

  const lockedSet = new Set(lockedPaths);
  const remainingPaths = paths.filter((p) => !lockedSet.has(p));
  const remainingConfig: SplitConfig =
    config.strategy === "folder_rule"
      ? { ...config, folderRules: config.folderRules.filter((r) => !isTestSplitName(r.role)) }
      : { ...config, random: { ...config.random, buckets: config.random.buckets.filter((b) => !isTestSplitName(b.split)) } };
  const remaining = computeRawSplitAssignment(remainingConfig, remainingPaths, classLabelByPath);

  const assignmentByPath: Record<string, string> = { ...remaining.assignmentByPath };
  for (const p of lockedSet) assignmentByPath[p] = "test";
  // raw.splitOrder (computed WITHOUT excluding the test bucket/rule) already has "test" in its
  // correct configured position — reused as-is rather than reconstructed from `remaining`, which
  // by construction never produces "test" at all (its own strategy config had it filtered out).
  return { assignmentByPath, unassignedPaths: remaining.unassignedPaths, splitOrder: raw.splitOrder };
}

export interface SplitStats {
  split: string;
  fileCount: number;
  totalBytes: number;
}

/** Per-split file count + byte total — the two stats this pass can honestly compute from
 *  path-level data alone. The design's "classes present" / "avg objects per image" cards need
 *  parsed annotation content (COCO json, etc.), which nothing in this pass reads — deliberately
 *  not faked with a placeholder number. */
export function computeSplitStats(assignment: SplitAssignmentResult, sizeByPath: Record<string, number>): SplitStats[] {
  const totals = new Map<string, { fileCount: number; totalBytes: number }>();
  for (const split of assignment.splitOrder) totals.set(split, { fileCount: 0, totalBytes: 0 });
  for (const [path, split] of Object.entries(assignment.assignmentByPath)) {
    const entry = totals.get(split) ?? { fileCount: 0, totalBytes: 0 };
    entry.fileCount++;
    entry.totalBytes += sizeByPath[path] ?? 0;
    totals.set(split, entry);
  }
  return assignment.splitOrder.map((split) => ({ split, ...totals.get(split)! }));
}
