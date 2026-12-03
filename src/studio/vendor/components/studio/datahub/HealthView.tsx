"use client";

// The Health tab of a dataset version (M8): the integrity score, what was found and why it matters, the rows behind each finding, and the fixes that can be made from here. Applying a fix
// never changes the scanned version: it changes a column's role, opens the split screen or seeds a Transform step, and the version is scanned again for what changed.

import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { DataGrid } from "@/components/studio/grid/DataGrid";
import { dataFrameSource } from "@/components/studio/grid/adapters/dataFrameSource";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { AUTO_ROW_LIMIT, DEEP_ROW_LIMIT, IN_PAGE_ROW_LIMIT, integrityInputForVersion, keepScan, runScan, scanKey, storedScan, type StoredScan } from "@/lib/dataHub/integrity/versionScan";
import { rolesWith } from "@/lib/dataHub/integrity/fixes";
import { resolveContext } from "@/lib/dataHub/integrity/context";
import { addImageDuplicates } from "@/lib/dataHub/integrity/imageDuplicates";
import { scanLargeVersion } from "@/lib/dataHub/integrity/largeVersion";
import type { DatasetMLSchema, MLRole } from "@/lib/dataHub/schema/mlSchema";
import type { Category, IntegrityFinding, IntegrityFix, IntegrityReport } from "@/lib/dataHub/integrity/types";
import type { SplitMode } from "@/lib/dataHub/transform/rowSplit";
import type { StepSpec } from "@/lib/dataHub/transform/session";
import { currentDataRows } from "@/lib/repro/verify/data";
import type { CellValue, DataFrame } from "@/lib/ml/preprocessing/types";
import type { DatasetVersion } from "@/lib/dataHub/model/types";
import { cn } from "@/lib/utils";
import { CenterMessage, HubButton, LoadingMessage, SectionLabel, StatBox, Tag } from "./ui/hub";
import { formatRelativeTime } from "./ui/format";
import { scoreTone } from "./IntegrityPill";

const EVIDENCE_ROWS = 100;
const CATEGORY_LABEL: Record<Category, string> = { split: "Split", leakage: "Target leakage", labels: "Labels", quality: "Quality" };
const SEVERITY_TONE = { blocking: "danger", warning: "warn", info: "neutral" } as const;
const SCORE_TEXT = { success: "text-hub-success", accent: "text-primary", warn: "text-hub-warn", danger: "text-hub-danger" } as const;
interface Rows {
  headers: string[];
  records: Record<string, unknown>[];
}

/** The rows behind a finding as a grid: evidence rows, or the two of each pair side by side in order. */
export function evidenceFrame(rows: Rows, finding: IntegrityFinding): DataFrame | null {
  const ids = finding.evidence.pairs?.length ? finding.evidence.pairs.flat() : (finding.evidence.rows ?? []);
  const chosen = ids.filter((id) => id >= 0 && id < rows.records.length).slice(0, EVIDENCE_ROWS);
  if (chosen.length === 0) return null;
  const cell = (value: unknown): CellValue => (value === undefined ? null : typeof value === "object" && value !== null ? JSON.stringify(value) : (value as CellValue));
  return {
    rowCount: chosen.length,
    columns: [
      { name: "row", type: "int64", values: chosen.map((id) => id + 1) },
      ...rows.headers.map((name) => ({ name, type: "string" as const, values: chosen.map((id) => cell(rows.records[id][name])) })),
    ],
  };
}

const roleSchema = (headers: string[], schema: DatasetMLSchema | undefined, target: string | null, column: string, role: MLRole): DatasetMLSchema => ({ roles: rolesWith(headers, schema, target, column, role), updatedAt: Date.now() });

export function HealthView({
  projectId,
  datasetId,
  version,
  onOpenTransform,
  onOpenSplit,
}: {
  projectId: string;
  datasetId: string;
  version: DatasetVersion;
  onOpenTransform: (datasetId: string, seedSteps?: StepSpec[]) => void;
  onOpenSplit: (datasetId: string, prefill: { mode: SplitMode; column?: string; identicalOn?: string[] }) => void;
}) {
  const mlSchema = useDatasetStore((s) => s.datasets[datasetId]?.mlSchema);
  const setMLSchema = useDatasetStore((s) => s.setMLSchema);
  const [rows, setRows] = useState<(Rows & { versionId: string }) | { versionId: string; error: string } | null>(null);
  const [scan, setScan] = useState<StoredScan | null>(null);
  const [running, setRunning] = useState<"cheap" | "deep" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<{ title: string; df: DataFrame } | null>(null);
  // A version too large for the page is not read into it: DuckDB checks it where it is (integrity/largeVersion.ts).
  const large = (version.stats?.rowCount ?? 0) > IN_PAGE_ROW_LIMIT || (!!rows && rows.versionId === version.id && "records" in rows && rows.records.length > IN_PAGE_ROW_LIMIT);

  useEffect(() => {
    let live = true;
    void (async () => {
      const kept = await storedScan(projectId, version.id).catch(() => null);
      if (live && kept) setScan(kept);
      if (large) return;
      const read = await currentDataRows(projectId, datasetId, version.id);
      if (live) setRows(read.ok ? { versionId: version.id, headers: read.headers, records: read.records } : { versionId: version.id, error: read.reason });
    })();
    return () => {
      live = false;
    };
  }, [projectId, datasetId, version.id, large]);

  const table = rows && rows.versionId === version.id && "records" in rows ? rows : null;
  const input = useMemo(() => (table ? integrityInputForVersion(table.headers, table.records, mlSchema) : null), [table, mlSchema]);
  // The rows evidence is shown from: the version's, or for a large one the few the scan kept.
  const shown = large ? (scan?.rows ?? null) : table;

  const run = useCallback(
    async (deep: boolean) => {
      if (!input && !large) return;
      setRunning(deep ? "deep" : "cheap");
      setFailure(null);
      try {
        const next: StoredScan = large ? await scanLargeVersion(projectId, version, mlSchema, deep) : { key: await scanKey(version.id, input!, deep), report: await runScan(input!, deep), at: Date.now() };
        // For a folder of pictures the deep check also looks for the same or near-same pictures in more than one part.
        if (deep && !large && input!.headers.includes("media_ref")) {
          const context = resolveContext(input!);
          next.report = await addImageDuplicates(next.report, input!.records.map((r) => (typeof r.media_ref === "string" ? r.media_ref : null)), context.part);
        }
        await keepScan(projectId, version.id, next);
        setScan(next);
      } catch (error) {
        setFailure(error instanceof Error ? error.message : String(error));
      } finally {
        setRunning(null);
      }
    },
    [input, projectId, version, mlSchema, large],
  );

  // A kept result stands until what it was made from changes. A small table is then scanned again on its own, with the deep checks when it is small enough for them.
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let live = true;
    if (!input || large) return;
    void (async () => {
      const kept = await storedScan(projectId, version.id).catch(() => null);
      const current = kept ? kept.key === (await scanKey(version.id, input, kept.report.deep)) : false;
      if (!live) return;
      setStale(!!kept && !current);
      if (current) setScan(kept);
      else if (input.records.length <= AUTO_ROW_LIMIT) await run(input.records.length <= DEEP_ROW_LIMIT);
    })();
    return () => {
      live = false;
    };
  }, [input, large, projectId, version.id, run]);

  const applyFix = async (finding: IntegrityFinding, fix: IntegrityFix, report: IntegrityReport) => {
    if (fix.kind === "role") {
      await setMLSchema(datasetId, roleSchema(shown!.headers, mlSchema, report.context.target, fix.column, fix.role));
      toast.success(`${fix.column} is now marked ${fix.role}. The check runs again.`);
    } else if (fix.kind === "resplit") {
      // A grouped split with no column named is about copies: rows with the same features stay in one part.
      onOpenSplit(datasetId, { mode: fix.mode, column: fix.column, ...(fix.mode === "grouped" && !fix.column ? { identicalOn: report.context.features } : {}) });
    } else if (fix.kind === "remove-rows") {
      onOpenTransform(datasetId, [{ transformId: "deduplicate-rows", params: { columns: report.context.features, keepFirst: true, ...(finding.check === "S2" ? { fuzzy: true } : {}) }, label: "Remove copies" }]);
    } else {
      const df = shown ? evidenceFrame(shown, finding) : null;
      if (df) setEvidence({ title: finding.title, df });
      else onOpenTransform(datasetId);
    }
  };

  const evidenceSource = useMemo(() => (evidence ? dataFrameSource(`integrity-evidence-${evidence.title}`, evidence.df) : null), [evidence]);

  if (rows && rows.versionId === version.id && "error" in rows) return <CenterMessage>{rows.error}</CenterMessage>;
  if (!large && !table) return <LoadingMessage>Reading the rows of this version…</LoadingMessage>;

  const report = scan?.report ?? null;
  const grouped = report ? (["split", "leakage", "labels", "quality"] as const).map((category) => ({ category, findings: report.findings.filter((f) => f.category === category) })).filter((g) => g.findings.length > 0) : [];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-[18px] py-4">
      {!report ? (
        <CenterMessage className="py-10">
          {running ? (
            <LoadingMessage>Checking the data…</LoadingMessage>
          ) : (
            <span className="flex flex-col items-center gap-2">
              <ShieldCheck aria-hidden className="h-5 w-5" />
              <span>Duplicates between training and test, a column that gives the answer away, shared groups, label problems.</span>
              {large && <span className="max-w-[46ch] text-center">This version has {(version.stats?.rowCount ?? 0).toLocaleString()} rows. The checks between training and test read all of them; the others read a sample.</span>}
              <HubButton variant="solid" size="sm" onClick={() => void run(!large && !!table && table.records.length <= DEEP_ROW_LIMIT)}>
                Check this version
              </HubButton>
              {failure && <span className="text-hub-danger">{failure}</span>}
            </span>
          )}
        </CenterMessage>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <span className="flex items-baseline gap-1">
              <span className={cn("font-display text-[40px] font-semibold leading-none", SCORE_TEXT[scoreTone(report.score)])}>{report.score}</span>
              <span className="text-[12px] text-muted-foreground">/ 100</span>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-semibold text-foreground">{report.headline}</span>
              <span className="block text-[11.5px] leading-snug text-muted-foreground">
                {report.context.rows.toLocaleString()} rows · target {report.context.target ?? "not set (mark one in the schema editor)"} ·{" "}
                {report.context.splitSource === "column" ? "the data's split column" : report.context.splitSource === "simulated" ? "a simulated split (the Model Builder's own, seed 42)" : "no split"}
                {" · "}
                {report.context.parts.train.toLocaleString()} train, {report.context.parts.validation.toLocaleString()} validation, {report.context.parts.test.toLocaleString()} test
                {scan ? ` · checked ${formatRelativeTime(scan.at)}` : ""}
                {stale && !running ? " · the roles changed since" : ""}
              </span>
            </span>
            {!report.deep && (
              <HubButton variant="outline" size="sm" busy={running === "deep"} disabled={!!running} onClick={() => void run(true)} title="Near copies, shift between the parts and neighbours that disagree">
                Run deep checks
              </HubButton>
            )}
            <HubButton variant="ghost" size="sm" busy={running === "cheap"} disabled={!!running} onClick={() => void run(report.deep)}>
              <RefreshCw aria-hidden className="h-3 w-3" /> Check again
            </HubButton>
          </div>
          {failure && <p className="mt-2 text-[12px] text-hub-danger">{failure}</p>}

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(Object.keys(CATEGORY_LABEL) as Category[]).map((category) => (
              <StatBox key={category} label={CATEGORY_LABEL[category]} value={report.subscores[category]} />
            ))}
          </div>

          {grouped.length === 0 && <p className="mt-4 text-[12.5px] text-muted-foreground">No problems were found by the checks that ran.</p>}
          {grouped.map(({ category, findings }) => (
            <section key={category} className="mt-5" aria-label={CATEGORY_LABEL[category]}>
              <SectionLabel right={findings.length}>{CATEGORY_LABEL[category]}</SectionLabel>
              <ul className="mt-2 space-y-2">
                {findings.map((finding) => (
                  <li key={finding.id} className="rounded-[10px] border border-border bg-card/55 px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag tone={SEVERITY_TONE[finding.severity]} filled>
                        {finding.severity}
                      </Tag>
                      <span className="min-w-0 text-[13px] font-medium text-foreground">{finding.title}</span>
                      <span className="font-mono text-[10.5px] text-muted-foreground">{finding.check}</span>
                    </div>
                    <p className="mt-1 text-[12px] leading-snug text-muted-foreground">{finding.why}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {finding.fixes.map((fix) => (
                        <HubButton key={fix.label} size="xs" variant="outline" onClick={() => void applyFix(finding, fix, report)}>
                          {fix.label}
                        </HubButton>
                      ))}
                      {(finding.evidence.rows?.length || finding.evidence.pairs?.length) && !finding.fixes.some((fix) => fix.kind === "review") ? (
                        <HubButton
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            const df = shown ? evidenceFrame(shown, finding) : null;
                            if (df) setEvidence({ title: finding.title, df });
                          }}
                        >
                          View rows
                        </HubButton>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}

          {report.notes.length > 0 && (
            <section className="mt-5" aria-label="What was not checked">
              <SectionLabel>What was not checked, and why</SectionLabel>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11.5px] leading-snug text-muted-foreground">
                {report.notes.map((note, index) => (
                  <li key={index}>
                    <span className="font-mono">{note.check}</span> {note.note}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <Dialog open={!!evidence} onOpenChange={(open) => !open && setEvidence(null)}>
        <DialogContent className="flex h-[70vh] max-w-[860px] flex-col gap-3">
          <DialogHeader>
            <DialogTitle className="text-[13.5px]">{evidence?.title}</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-border">{evidenceSource && <DataGrid source={evidenceSource} />}</div>
          <span className="font-mono text-[11px] text-muted-foreground">up to {EVIDENCE_ROWS} of the rows behind this finding · row numbers count from 1</span>
        </DialogContent>
      </Dialog>
    </div>
  );
}
