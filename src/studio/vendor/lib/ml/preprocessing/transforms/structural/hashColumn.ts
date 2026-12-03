// Real SHA-256 anonymization for a PII/sensitive column (schema editor's "Hash it" — design
// artboard 9a: "Detected as PII — set to ignore, masked in previews. Hash it / Drop it").
// mainThreadOnly + fitAsync/transformAsync, the exact pattern custom-code.ts already established
// for a transform that can't be a synchronous function — crypto.subtle.digest has no synchronous
// form in a browser, and reusing it (rather than a second, hand-rolled JS hash implementation) is
// the same "don't reimplement a trusted primitive" discipline lib/dataHub/storage/hash.ts's own
// content-hasher already follows for blob storage. Folds to SQL via DuckDB's own sha256() scalar
// (confirmed live: sha256('hello') matches the standard SHA-256 test vector exactly) in
// compileSql.ts — the far more common execution path, since Apply prefers the SQL path whenever a
// pipeline fully folds.

import type { Transform, DataFrame, TransformResult, CellValue } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  columns: string[];
}
type State = object;

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hashColumns(df: DataFrame, params: Params): Promise<TransformResult> {
  const targetNames = new Set(params.columns ?? []);
  if (targetNames.size === 0) return { df, diagnostics: ["No columns selected, nothing hashed"] };

  let hashedCount = 0;
  const foundNames = new Set<string>();
  const newColumns = await Promise.all(
    df.columns.map(async (col) => {
      if (!targetNames.has(col.name)) return col;
      foundNames.add(col.name);
      const values: CellValue[] = await Promise.all(
        col.values.map(async (v) => {
          if (v === null || v === undefined) return null;
          hashedCount++;
          return sha256Hex(String(v));
        }),
      );
      return { ...col, type: "string" as const, values };
    }),
  );

  const missing = [...targetNames].filter((n) => !foundNames.has(n));
  const diagnostics = [`Hashed ${hashedCount} value(s) across ${foundNames.size} column(s) (SHA-256)`];
  if (missing.length > 0) diagnostics.push(`Column(s) not found: ${missing.join(", ")}`);
  return { df: { ...df, columns: newColumns }, diagnostics };
}

const hashColumn: Transform<Params, State> = {
  id: "hash-column",
  name: "Hash Column",
  category: "structural",
  priority: 6,
  description: "Replace each value with its SHA-256 hash, one-way anonymization for PII/sensitive columns. Nulls stay null.",
  workerRequired: false,
  mainThreadOnly: true,
  trainingOnly: false,
  // DataHub surface membership goes through surfaces.ts's own DATA_HUB_TRANSFORMS list (its
  // "reviewable, single-diff source of truth"), not this field — leaving it absent here avoids
  // declaring the same fact in two places that could drift.
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns", default: [], columnRole: "input" },
    },
    required: ["columns"],
  },

  validateParams(params: Params): string | null {
    if (!params.columns?.length) return "Select at least one column to hash.";
    return null;
  },

  // Not invoked at runtime — PipelineRunner prefers fitAsync/transformAsync below whenever a
  // transform sets mainThreadOnly, since crypto.subtle.digest has no synchronous form. Present
  // only to satisfy the interface, matching custom-code.ts's own identical stub.
  fit(): State {
    return {};
  },
  transform(df: DataFrame): TransformResult {
    return { df, diagnostics: ["skipped, mainThreadOnly transform, use fitAsync/transformAsync"] };
  },
  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  async fitAsync(df: DataFrame, params: Params) {
    const result = await hashColumns(df, params);
    return { result, state: {} };
  },
  async transformAsync(df: DataFrame, params: Params) {
    return hashColumns(df, params);
  },

  describeFit() {
    return "Hashes at every execute (not cached, deterministic, so re-hashing is idempotent per value)";
  },
};

registerTransform(hashColumn);
export { hashColumn };
