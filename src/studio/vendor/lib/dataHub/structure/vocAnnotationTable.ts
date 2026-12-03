// Turns a set of parsed Pascal VOC per-image XML annotation files into a real, normalized,
// one-row-per-object tabular DataFrame — VOC's own analog of annotationTable.ts's COCO table, and
// the piece vocLinks.ts's own header named as the genuinely bigger, still-open half of "the Links
// tab's own VOC gap" (Links only validates image<->annotation-file correspondence by path; this
// reads each XML file's real object/bbox content).
//
// Deliberately reuses fast-xml-parser (already a guarded, dynamic-import-only dependency per
// scripts/check-bundle-discipline.mjs, and already the exact library lib/dataHub/parse/xml.ts uses
// for generic XML-to-table flattening) rather than the browser's DOMParser — fast-xml-parser is a
// plain JS library with no DOM dependency, so this module's parsing logic is unit-testable under
// vitest's node environment the same way every other structure/*.ts module is, unlike
// imageDimensions.ts's createImageBitmap (which genuinely has no non-browser equivalent). The
// import is dynamic (`await import("fast-xml-parser")`), not a static top-level one, specifically
// so this module can be statically imported from StructureManager.tsx (a component) without pulling
// the heavy parser into the eagerly-bundled chunk — the same discipline lib/dataHub/parse/*.ts's
// own dynamic-import boundary already enforces for every other format.
//
// Deliberately scoped to VOC's own well-known <object> fields: bounding boxes are kept in VOC's own
// native xmin/ymin/xmax/ymax corner convention (not converted to COCO's x/y/width/height) — a real,
// disclosed choice to preserve the source format's own semantics rather than force a shape onto
// data that was never expressed that way. <segmented>/<pose>/<truncated>/<difficult> are VOC's own
// well-known per-object/per-image quality flags; polygon-style <polygon> segmentation (an
// occasional VOC extension, not the base Pascal VOC 2012 spec) is out of scope, matching
// annotationTable.ts's own "preserve the well-known shape, don't attempt every possible extension"
// precedent.

import type { DataFrame, ColumnType } from "@/lib/ml/preprocessing/types";
import { basenameNoExt } from "./vocLinks";

export interface VocAnnotationFile {
  /** The tree path of the .xml annotation file itself. */
  annotationPath: string;
  /** That file's raw XML text. */
  xmlText: string;
}

function toNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "1" || s === "true") return true;
    if (s === "0" || s === "false") return false;
  }
  return null;
}

interface RawVocObject {
  annotationPath: string;
  imagePath: string | null;
  name: string | null;
  xmin: number | null;
  ymin: number | null;
  xmax: number | null;
  ymax: number | null;
  difficult: boolean | null;
  truncated: boolean | null;
  pose: string | null;
}

/** `imageTreePaths` — the image-role tree paths to resolve each XML file against by basename, the
 *  exact rule vocLinks.ts's checkVocLinks already uses for its own image<->annotation matching. */
export async function buildVocAnnotationTable(files: VocAnnotationFile[], imageTreePaths: string[]): Promise<DataFrame> {
  const treeBasenameToPath = new Map<string, string>();
  for (const p of imageTreePaths) treeBasenameToPath.set(basenameNoExt(p).toLowerCase(), p);

  const { XMLParser } = await import("fast-xml-parser");
  // isArray forces <object> to always be an array, even when a file has exactly one — without
  // this, fast-xml-parser returns a bare object for a single <object>, which would silently drop
  // every other object in a multi-object file if handled naively downstream.
  const parser = new XMLParser({ ignoreAttributes: true, isArray: (name) => name === "object" });

  const rawObjects: RawVocObject[] = [];
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = parser.parse(file.xmlText);
    } catch {
      continue; // one malformed file shouldn't block every other file's objects from being tabulated
    }
    const imagePath = treeBasenameToPath.get(basenameNoExt(file.annotationPath).toLowerCase()) ?? null;
    const annotation = (parsed as { annotation?: unknown })?.annotation as Record<string, unknown> | undefined;
    const objects = annotation?.object;
    if (!Array.isArray(objects)) continue;
    for (const obj of objects) {
      if (!obj || typeof obj !== "object") continue;
      const o = obj as Record<string, unknown>;
      const bndbox = o.bndbox as Record<string, unknown> | undefined;
      rawObjects.push({
        annotationPath: file.annotationPath,
        imagePath,
        name: typeof o.name === "string" ? o.name : o.name != null ? String(o.name) : null,
        xmin: toNum(bndbox?.xmin),
        ymin: toNum(bndbox?.ymin),
        xmax: toNum(bndbox?.xmax),
        ymax: toNum(bndbox?.ymax),
        difficult: toBool(o.difficult),
        truncated: toBool(o.truncated),
        pose: typeof o.pose === "string" ? o.pose : null,
      });
    }
  }

  const hasDifficult = rawObjects.some((o) => o.difficult !== null);
  const hasTruncated = rawObjects.some((o) => o.truncated !== null);
  const hasPose = rawObjects.some((o) => o.pose !== null);
  const hasBbox = rawObjects.some((o) => o.xmin !== null || o.ymin !== null || o.xmax !== null || o.ymax !== null);

  const columns: { name: string; type: ColumnType }[] = [
    { name: "annotation_id", type: "int64" },
    { name: "annotation_path", type: "string" },
    { name: "image_path", type: "string" },
    { name: "category_name", type: "string" },
    ...(hasBbox
      ? ([
          { name: "bbox_xmin", type: "float64" },
          { name: "bbox_ymin", type: "float64" },
          { name: "bbox_xmax", type: "float64" },
          { name: "bbox_ymax", type: "float64" },
        ] as { name: string; type: ColumnType }[])
      : []),
    ...(hasDifficult ? [{ name: "difficult", type: "boolean" as ColumnType }] : []),
    ...(hasTruncated ? [{ name: "truncated", type: "boolean" as ColumnType }] : []),
    ...(hasPose ? [{ name: "pose", type: "string" as ColumnType }] : []),
  ];

  return {
    rowCount: rawObjects.length,
    columns: columns.map((col) => ({
      name: col.name,
      type: col.type,
      values: rawObjects.map((o, i) => {
        switch (col.name) {
          case "annotation_id":
            return i;
          case "annotation_path":
            return o.annotationPath;
          case "image_path":
            return o.imagePath;
          case "category_name":
            return o.name;
          case "bbox_xmin":
            return o.xmin;
          case "bbox_ymin":
            return o.ymin;
          case "bbox_xmax":
            return o.xmax;
          case "bbox_ymax":
            return o.ymax;
          case "difficult":
            return o.difficult;
          case "truncated":
            return o.truncated;
          case "pose":
            return o.pose;
          default:
            return null;
        }
      }),
    })),
  };
}
