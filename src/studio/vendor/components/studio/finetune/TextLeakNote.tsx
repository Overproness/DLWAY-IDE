"use client";

// Texts that are in both the training and the validation rows (M8, §4.5), said before a kernel run: scraped text often repeats, and a model scored on texts it was trained on looks better
// than it is. The same checks as the Data Hub's Health tab, on the text column: exact copies, and near copies when the table is small enough for the deep check.

import { useEffect, useState } from "react";
import { DEEP_ROW_LIMIT, IN_PAGE_ROW_LIMIT, runScan } from "@/lib/dataHub/integrity/versionScan";
import type { IntegrityFinding } from "@/lib/dataHub/integrity/types";
import { Callout } from "../datahub/ui/hub";

export function TextLeakNote({ headers, records, textColumn, labelColumn, splitColumn }: { headers: string[]; records: Record<string, unknown>[]; textColumn: string; labelColumn: string | null; splitColumn: string }) {
  const [result, setResult] = useState<{ key: unknown; findings: IntegrityFinding[] } | null>(null);
  const tooLarge = records.length > IN_PAGE_ROW_LIMIT;

  useEffect(() => {
    if (tooLarge) return;
    let live = true;
    void runScan({ headers, records, target: labelColumn, features: [textColumn], splitColumn }, records.length <= DEEP_ROW_LIMIT)
      .then((report) => live && setResult({ key: records, findings: report.findings.filter((f) => f.check === "S1" || f.check === "S2") }))
      .catch(() => live && setResult({ key: records, findings: [] }));
    return () => {
      live = false;
    };
  }, [headers, records, textColumn, labelColumn, splitColumn, tooLarge]);

  const findings = result && result.key === records ? result.findings : [];
  if (findings.length === 0) return null;
  return (
    <Callout tone={findings.some((f) => f.severity === "blocking") ? "danger" : "warn"}>
      <span className="font-semibold">Before you train: </span>
      {findings.map((f) => f.title).join("; ")}. Scores on the validation rows will look better than they are. Remove the copies in the Data Hub (its Health tab has the fix), then pick the new version here.
    </Callout>
  );
}
