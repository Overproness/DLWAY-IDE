// Pure role-mapping rules engine for the Structure Manager's Roles tab (design artboard 4a) — no
// IndexedDB, no React, no engine access, so it's cheap to re-run on every rule edit for a live
// match-count/unmatched-files preview ("rules and tree edits stay in sync", per 4a's own copy).

import { matchesGlob } from "./glob";

export interface StructureRule {
  id: string;
  /** Free-form tag (the design shows "image"/"annotation"/"label"/etc. as examples, not a fixed
   *  enum — a COCO/YOLO/VOC dataset each use different vocabularies for the same idea). */
  role: string;
  pattern: string;
  note?: string;
}

export interface RuleMatch {
  role: string;
  ruleId: string;
}

/** First matching rule wins, in list order — matches how the design's rule list itself reads
 *  top-to-bottom, and lets a user put a narrower exception before a broader catch-all. */
export function matchPath(rules: StructureRule[], path: string): RuleMatch | null {
  for (const rule of rules) {
    if (rule.pattern && matchesGlob(rule.pattern, path)) return { role: rule.role, ruleId: rule.id };
  }
  return null;
}

export interface RulesSummary {
  mappedCount: number;
  totalCount: number;
  unmatchedPaths: string[];
  /** Keyed by rule id — how many of the given paths that specific rule matched (a rule matching 0
   *  is worth surfacing in the UI as likely dead/mistyped). */
  matchCountByRuleId: Record<string, number>;
}

export function summarizeRules(rules: StructureRule[], paths: string[]): RulesSummary {
  const matchCountByRuleId: Record<string, number> = {};
  for (const rule of rules) matchCountByRuleId[rule.id] = 0;
  const unmatchedPaths: string[] = [];
  let mappedCount = 0;

  for (const path of paths) {
    const match = matchPath(rules, path);
    if (match) {
      mappedCount++;
      matchCountByRuleId[match.ruleId]++;
    } else {
      unmatchedPaths.push(path);
    }
  }

  return { mappedCount, totalCount: paths.length, unmatchedPaths, matchCountByRuleId };
}
