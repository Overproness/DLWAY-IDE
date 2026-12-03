// Manifest generation for the Structure Manager's Manifest tab (design artboard 4d/4h: "one row
// per asset, exports as tabular... the manifest itself becomes a tabular asset you can query and
// transform"). Built mostly from data this pass already has — paths, role/split assignments,
// file sizes, and regex-extracted path columns — plus, as of the image-dimensions follow-on, a
// real "width"/"height" column pair when the caller supplies dimensionsByPath (computed
// separately, async, by imageDimensions.ts — this function itself stays synchronous and
// I/O-free, matching every other field here, which are all precomputed maps passed in rather than
// resolved inline).
//
// Produces a real lib/ml/preprocessing/types.ts DataFrame specifically so CSV export can reuse
// lib/dataHub/transform/dataFrameToCsv.ts verbatim rather than writing a second CSV serializer.

import type { DataFrame } from "@/lib/ml/preprocessing/types";
import type { ImageDimensions } from "./imageDimensions";

export interface ExtractedColumn {
  id: string;
  name: string;
  /** First capture group is the extracted value; a path with no match, or an invalid regex,
   *  yields null for that row (not an empty string — genuinely "not extracted", not "extracted as
   *  empty"). */
  regex: string;
}

export function extractColumnValue(path: string, regex: string): string | null {
  if (!regex) return null;
  try {
    const match = path.match(new RegExp(regex));
    return match?.[1] ?? null;
  } catch {
    return null; // invalid regex — same "don't guess" fallback used throughout this arc
  }
}

export interface ManifestInput {
  paths: string[];
  sizeByPath: Record<string, number>;
  /** path -> role, from the Roles tab's rule matches; a path absent here is unmapped. */
  roleByPath: Record<string, string>;
  /** path -> split, from the Splits tab's assignment; a path absent here is unassigned. */
  splitByPath: Record<string, string>;
  extractedColumns: ExtractedColumn[];
  /** path -> {width, height}, precomputed (async, elsewhere — see imageDimensions.ts) for
   *  whichever image-role paths have actually been decoded so far. Absent or empty entirely
   *  omits the width/height columns from the result rather than emitting an all-null pair; a
   *  path present in this map but resolved to `null` (a real decode failure, e.g. a corrupt
   *  file) still gets real null cells, distinct from "never attempted." */
  dimensionsByPath?: Record<string, ImageDimensions | null>;
}

export function buildManifestDataFrame(input: ManifestInput): DataFrame {
  const { paths, sizeByPath, roleByPath, splitByPath, extractedColumns, dimensionsByPath } = input;
  const hasDimensions = !!dimensionsByPath && Object.keys(dimensionsByPath).length > 0;
  return {
    rowCount: paths.length,
    columns: [
      { name: "path", type: "string", values: [...paths] },
      { name: "role", type: "string", values: paths.map((p) => roleByPath[p] ?? null) },
      { name: "split", type: "string", values: paths.map((p) => splitByPath[p] ?? null) },
      { name: "size_bytes", type: "int64", values: paths.map((p) => sizeByPath[p] ?? 0) },
      ...(hasDimensions
        ? ([
            { name: "width", type: "int64", values: paths.map((p) => dimensionsByPath![p]?.width ?? null) },
            { name: "height", type: "int64", values: paths.map((p) => dimensionsByPath![p]?.height ?? null) },
          ] as { name: string; type: "int64"; values: (number | null)[] }[])
        : []),
      ...extractedColumns
        .filter((c) => c.name)
        .map((c) => ({
          name: c.name,
          type: "string" as const,
          values: paths.map((p) => extractColumnValue(p, c.regex)),
        })),
    ],
  };
}
