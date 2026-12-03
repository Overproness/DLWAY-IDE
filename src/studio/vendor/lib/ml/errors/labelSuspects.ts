// Rows the Data Hub's Health check (M8) marked as label suspects, for error analysis's hardest rows (M13 §4: "an M8 label suspect gets a badge, since a confident mistake that
// is also a label suspect is more likely a wrong label than a wrong model"). Read from the scan kept for the dataset version the evaluation read; nothing is scanned here.
//
// Two of M8's checks name rows: L1, rows whose features are the same as a row with another label, and L2, rows whose nearest neighbours mostly carry another label. Both list
// their rows by position in the version's rows, which is how a Builder evaluation names its rows too ("position" keys). Each finding keeps its top rows only (50), so a row that
// is not marked may still be a suspect further down the list.

import type { IntegrityReport } from "@/lib/dataHub/integrity/types";

export type SuspectCheck = "L1" | "L2";

export const SUSPECT_REASON: Record<SuspectCheck, string> = {
  L1: "another row has the same features and a different label",
  L2: "its nearest rows mostly carry another label",
};

/** Row position → the checks that name it. */
export function labelSuspectsOf(report: Pick<IntegrityReport, "findings"> | null | undefined): Map<number, SuspectCheck[]> {
  const out = new Map<number, SuspectCheck[]>();
  for (const finding of report?.findings ?? []) {
    if (finding.check !== "L1" && finding.check !== "L2") continue;
    const rows = new Set<number>(finding.evidence.rows ?? []);
    for (const [a, b] of finding.evidence.pairs ?? []) {
      rows.add(a);
      rows.add(b);
    }
    for (const row of rows) {
      const checks = out.get(row) ?? [];
      if (!checks.includes(finding.check)) checks.push(finding.check);
      out.set(row, checks);
    }
  }
  return out;
}

/** The checks that name the row an evaluation calls `key`, when its keys are positions in the same rows; null otherwise. */
export function suspectChecks(suspects: ReadonlyMap<number, SuspectCheck[]>, key: number | string, keyKind: "position" | "id"): SuspectCheck[] | null {
  if (keyKind !== "position") return null;
  return suspects.get(Number(key)) ?? null;
}

export function describeSuspect(checks: readonly SuspectCheck[]): string {
  return `Label suspect (Data Hub → Health): ${checks.map((check) => SUSPECT_REASON[check]).join("; ")}. A confident mistake on such a row is as likely a wrong label as a wrong model.`;
}
