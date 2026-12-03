// Checking a dataset version too large to hold in the page: its table is read where it is by DuckDB (lib/dataHub/integrity/sqlScan.ts). Only the rows the findings point at are kept with the
// scan, so it can be shown again without reading the data.

import type { DatasetVersion } from "@/lib/dataHub/model/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { registerDatasetVersionTable } from "@/lib/pipelines/assets/registerDatasetVersionTable";
import { scanLargeTable, type SqlEngine } from "./sqlScan";
import type { IntegrityFinding, IntegrityReport } from "./types";
import { integrityInputForVersion, runScan, scanKey, type StoredScan } from "./versionScan";

/** The findings' evidence rewritten to point into the few rows it names. */
export function compactEvidence(report: IntegrityReport, records: Record<string, unknown>[]): { report: IntegrityReport; records: Record<string, unknown>[] } {
  const place = new Map<number, number>();
  const kept: Record<string, unknown>[] = [];
  const at = (id: number): number => {
    let found = place.get(id);
    if (found === undefined) {
      found = kept.length;
      place.set(id, found);
      kept.push(records[id]);
    }
    return found;
  };
  const known = (id: number) => id >= 0 && id < records.length;
  const findings: IntegrityFinding[] = report.findings.map((finding) => ({
    ...finding,
    evidence: {
      ...finding.evidence,
      ...(finding.evidence.rows ? { rows: finding.evidence.rows.filter(known).slice(0, 100).map(at) } : {}),
      ...(finding.evidence.pairs ? { pairs: finding.evidence.pairs.filter(([a, b]) => known(a) && known(b)).slice(0, 50).map(([a, b]) => [at(a), at(b)] as [number, number]) } : {}),
    },
    fixes: finding.fixes.map((fix) => (fix.kind === "remove-rows" ? { ...fix, rows: [] } : fix)),
  }));
  return { report: { ...report, findings }, records: kept };
}

export async function scanLargeVersion(projectId: string, version: DatasetVersion, mlSchema: DatasetMLSchema | undefined, deep: boolean, given?: SqlEngine & { close?: () => Promise<void>; dropFile?: (name: string) => Promise<void> }, target?: string): Promise<StoredScan> {
  const engine = given ?? (await (await import("@/lib/dataHub/engine")).createEngine());
  const table = `integrity-${version.id.slice(-10)}-${Date.now().toString(36)}`;
  try {
    const source = await registerDatasetVersionTable(projectId, version, engine as Parameters<typeof registerDatasetVersionTable>[2], table);
    const scanned = await scanLargeTable(engine, source, { mlSchema, deep, run: runScan, ...(target ? { target } : {}) });
    const compact = compactEvidence(scanned.report, scanned.records);
    const key = await scanKey(version.id, integrityInputForVersion(scanned.headers, [], mlSchema), deep);
    return { key, report: compact.report, at: Date.now(), rows: { headers: scanned.headers, records: compact.records } };
  } finally {
    await engine.dropFile?.(table).catch(() => {});
    if (!given) await engine.close?.().catch(() => {});
  }
}
