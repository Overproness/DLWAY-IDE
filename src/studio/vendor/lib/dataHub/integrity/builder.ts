// The scan, for what the Model Builder holds: its dataset (the rows in memory), the Output node (the target and the task), the saved column roles and the seed. This is where the checks meet the
// choices already made in the app: the target and features are the ones the generated code will use, the split is the one it will make, and the roles the Schema Editor saved are respected.

import { collectOutputHeads, resolveFeatureHeaders, type BoundDataset } from "@/components/studio/builder/tfCodeGenerator";
import type { BuilderNodeData } from "@/components/studio/builder/types";
import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";
import { asSeed } from "@/lib/repro/seed";
import type { IntegrityInput } from "./types";

/** More rows than this are not scanned in the page: the plan's SQL path, on the Data Hub's engine, is for them. */
export const IN_PAGE_ROW_LIMIT = 200_000;
/** Up to this many rows the deep checks (near copies, shift between parts, neighbours that disagree) run with the rest; above it they are left for a request. */
export const DEEP_ROW_LIMIT = 20_000;

export interface BuilderIntegrityArgs {
  headers: string[];
  records: Record<string, unknown>[];
  mlSchema?: DatasetMLSchema;
  nodes: BuilderNodeData[];
  /** The seed the run will use: it decides the rows held out when the data has no split column. 42 when unset, what the generated code uses. */
  seed?: number;
}

/** What to scan for the table the Builder would train on, or null when there is nothing to check it against. */
export function integrityInputForBuilder(args: BuilderIntegrityArgs): IntegrityInput | null {
  const heads = collectOutputHeads(args.nodes);
  const head = heads[0];
  const roles = args.mlSchema?.roles ?? [];
  const named = (role: string) => roles.filter((r) => r.role === role && args.headers.includes(r.name)).map((r) => r.name);
  const target = head?.targetColumn && args.headers.includes(head.targetColumn) ? head.targetColumn : (named("target")[0] ?? null);
  if (!target) return null;
  const bound = { name: "", headers: args.headers, rows: [], records: args.records } as unknown as BoundDataset;
  // A picture dataset (a folder of pictures) is a table of the pictures' names, folders and sizes, and the label is made from the folder: the model reads the pixels, not those columns. Scanning them as
  // features reports "the folder predicts the label with 100% accuracy", which is how the table was made and not a leak. The columns that name a picture are ids; there are no feature columns to scan.
  const pictures = args.headers.includes("media_ref") && args.headers.includes("sample_id");
  return {
    headers: args.headers,
    records: args.records,
    target,
    task: head?.taskType === "regression" ? "regression" : head ? "classification" : undefined,
    features: pictures ? [] : resolveFeatureHeaders(bound, heads).filter((name) => !roles.some((r) => r.name === name && r.role === "ignore")),
    idColumns: [...named("id"), ...(pictures ? ["sample_id", "media_ref"].filter((name) => args.headers.includes(name) && name !== target) : [])],
    groupColumns: named("group"),
    timeColumn: named("timestamp")[0] ?? null,
    ignoreColumns: named("ignore"),
    simulate: { seed: asSeed(args.seed) ?? 42 },
  };
}

/** What the run's record keeps of a scan: enough to say what was known when the run was started. */
export interface IntegritySummary {
  revision: number;
  score: number;
  band: string;
  splitSource: string;
  /** The ids of the blocking findings. */
  blocking: string[];
  /** The person went on to train with them. */
  trainedAnyway: boolean;
}

export function summaryOf(report: { revision: number; score: number; band: string; context: { splitSource: string }; findings: { id: string; severity: string }[] }, trainedAnyway: boolean): IntegritySummary {
  return { revision: report.revision, score: report.score, band: report.band, splitSource: report.context.splitSource, blocking: report.findings.filter((f) => f.severity === "blocking").map((f) => f.id), trainedAnyway };
}
