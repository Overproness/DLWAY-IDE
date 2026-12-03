// Turns a parsed COCO file's annotations[] array into a real, normalized, one-row-per-annotation
// tabular DataFrame — the M2 sketch's own "annotation parsers → a normalized annotation table"
// item, the one piece of that list nothing else in the Structure Manager produces (the Links tab
// only *validates* references; the Manifest tab is one row per *file*, not one row per label).
//
// Deliberately scoped to COCO's own most common, well-known annotation fields rather than a fully
// generic "flatten whatever keys exist" scheme: annotation_id, image_id, image_path (resolved the
// same basename-matching way cocoLinks.ts's own "labels -> images" check does), category_id +
// category_name (when a categories[] array is present), and bbox_x/y/width/height (when any
// annotation actually has a real 4-number bbox — COCO detection's own field).
//
// `segmentation` (a polygon or RLE mask) and `keypoints` (a flat coordinate array) are COCO's
// other two annotation shapes (instance/panoptic segmentation, pose estimation) — genuinely
// EXPLODING either into per-point/per-vertex columns is still deliberately not attempted: "how
// many columns, one row per point?" stays a real, task-specific design question a bbox-shaped
// table can't answer for free. But dropping the data entirely (the original behavior here) was a
// real information-loss bug for any segmentation/pose dataset, not a defensible scope cut — a
// segmentation_json/keypoints_json column now preserves the exact original value, JSON-stringified
// verbatim, so it's at least accessible (filterable via a non-null check, parseable downstream)
// instead of silently gone. This is "preserved, not exploded," a materially different and more
// honest position than the original "not flattened" note implied.

import type { DataFrame, ColumnType } from "@/lib/ml/preprocessing/types";
import type { ParsedCoco } from "./cocoLinks";

function basename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

function isBbox(v: unknown): v is [number, number, number, number] {
  return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number");
}

/** `imageTreePaths` — same role as cocoLinks.ts's checkCocoLinks: the image-role tree paths to
 *  resolve each annotation's image_id against (via its image's file_name, basename-matched). */
export function buildCocoAnnotationTable(parsed: ParsedCoco, imageTreePaths: string[]): DataFrame {
  const treeBasenameToPath = new Map<string, string>();
  for (const p of imageTreePaths) treeBasenameToPath.set(basename(p), p);

  const imagePathByImageId = new Map<number, string | null>();
  for (const img of parsed.images) {
    const treePath = treeBasenameToPath.get(basename(img.file_name));
    imagePathByImageId.set(img.id, treePath ?? null);
  }

  const rawAnnotations = parsed.rawAnnotations ?? [];
  const rawCategories = parsed.rawCategories ?? [];

  const categoryNameById = new Map<number, string>();
  for (const cat of rawCategories) {
    if (typeof cat.id === "number" && typeof cat.name === "string") categoryNameById.set(cat.id, cat.name);
  }

  const hasCategoryId = rawAnnotations.some((a) => typeof a.category_id === "number");
  const hasCategoryNames = hasCategoryId && categoryNameById.size > 0;
  const hasBbox = rawAnnotations.some((a) => isBbox(a.bbox));
  const hasArea = rawAnnotations.some((a) => typeof a.area === "number");
  const hasIscrowd = rawAnnotations.some((a) => typeof a.iscrowd === "number");
  const hasSegmentation = rawAnnotations.some((a) => a.segmentation !== undefined && a.segmentation !== null);
  const hasKeypoints = rawAnnotations.some((a) => Array.isArray(a.keypoints));
  const hasNumKeypoints = rawAnnotations.some((a) => typeof a.num_keypoints === "number");

  const columns: { name: string; type: ColumnType }[] = [
    { name: "annotation_id", type: "int64" },
    { name: "image_id", type: "int64" },
    { name: "image_path", type: "string" },
    ...(hasCategoryId ? [{ name: "category_id", type: "int64" as ColumnType }] : []),
    ...(hasCategoryNames ? [{ name: "category_name", type: "string" as ColumnType }] : []),
    ...(hasBbox
      ? ([
          { name: "bbox_x", type: "float64" },
          { name: "bbox_y", type: "float64" },
          { name: "bbox_width", type: "float64" },
          { name: "bbox_height", type: "float64" },
        ] as { name: string; type: ColumnType }[])
      : []),
    ...(hasArea ? [{ name: "area", type: "float64" as ColumnType }] : []),
    ...(hasIscrowd ? [{ name: "iscrowd", type: "int64" as ColumnType }] : []),
    ...(hasSegmentation ? [{ name: "segmentation_json", type: "string" as ColumnType }] : []),
    ...(hasKeypoints ? [{ name: "keypoints_json", type: "string" as ColumnType }] : []),
    ...(hasNumKeypoints ? [{ name: "num_keypoints", type: "int64" as ColumnType }] : []),
  ];

  const rowCount = rawAnnotations.length;
  return {
    rowCount,
    columns: columns.map((col) => ({
      name: col.name,
      type: col.type,
      values: rawAnnotations.map((a) => {
        switch (col.name) {
          case "annotation_id":
            return typeof a.id === "number" ? a.id : null;
          case "image_id":
            return typeof a.image_id === "number" ? a.image_id : null;
          case "image_path":
            return typeof a.image_id === "number" ? (imagePathByImageId.get(a.image_id) ?? null) : null;
          case "category_id":
            return typeof a.category_id === "number" ? a.category_id : null;
          case "category_name":
            return typeof a.category_id === "number" ? (categoryNameById.get(a.category_id) ?? null) : null;
          case "bbox_x":
            return isBbox(a.bbox) ? a.bbox[0] : null;
          case "bbox_y":
            return isBbox(a.bbox) ? a.bbox[1] : null;
          case "bbox_width":
            return isBbox(a.bbox) ? a.bbox[2] : null;
          case "bbox_height":
            return isBbox(a.bbox) ? a.bbox[3] : null;
          case "area":
            return typeof a.area === "number" ? a.area : null;
          case "iscrowd":
            return typeof a.iscrowd === "number" ? a.iscrowd : null;
          case "segmentation_json":
            return a.segmentation !== undefined && a.segmentation !== null ? JSON.stringify(a.segmentation) : null;
          case "keypoints_json":
            return Array.isArray(a.keypoints) ? JSON.stringify(a.keypoints) : null;
          case "num_keypoints":
            return typeof a.num_keypoints === "number" ? a.num_keypoints : null;
          default:
            return null;
        }
      }),
    })),
  };
}
