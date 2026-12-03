// Cross-asset link checking for the Structure Manager's Links tab (design artboard 4c: "labels →
// images" path resolution + "labels internal" foreign-key resolution). Deliberately scoped to
// COCO only — the one annotation format this arc's detectTemplate.ts already understands the
// shape of — not a generic link-rule engine for arbitrary formats (YOLO/VOC txt-based labels have
// a different enough structure that "one COCO parser" doesn't generalize to them for free; a real,
// disclosed scope cut, not an oversight).
//
// Pure and synchronous once handed parsed JSON — the actual file read (getBlobByHash + .text())
// stays in the UI layer, matching every other structure/*.ts module's "no IO in here" shape.

export interface CocoImage {
  id: number;
  file_name: string;
}

export interface CocoAnnotation {
  id: number;
  image_id: number;
}

/** An annotation/category record with every original JSON field preserved, not narrowed the way
 *  CocoAnnotation above is — checkCocoLinks only ever needs id/image_id, but a normalized
 *  annotation table (annotationTable.ts) needs whatever else is actually there (category_id,
 *  bbox, area, iscrowd, ...), which varies by COCO task (detection/segmentation/keypoints). */
export type CocoRawRecord = Record<string, unknown>;

export interface ParsedCoco {
  images: CocoImage[];
  annotations: CocoAnnotation[];
  /** Same annotations as `annotations` above, field-preserving — kept as a separate array rather
   *  than widening `annotations` itself so checkCocoLinks's existing narrow contract (and every
   *  test built against it) is completely unaffected; only annotationTable.ts reads this. Optional
   *  (defaulting to empty, never undefined from parseCocoJson itself) so a ParsedCoco built by
   *  hand for a checkCocoLinks-only test doesn't need to care about it. */
  rawAnnotations?: CocoRawRecord[];
  /** COCO's optional categories[] array (id/name pairs), field-preserving. Empty when the file
   *  has no categories key at all — not every COCO variant defines one. Same optionality
   *  reasoning as rawAnnotations above. */
  rawCategories?: CocoRawRecord[];
}

/** Returns null (never throws) for anything that isn't valid JSON, or valid JSON missing the
 *  images[]/annotations[] arrays a COCO file must have — same "don't guess" contract as every
 *  other parser in this arc. Tolerant of extra/missing fields per-entry: an images[] entry
 *  missing `id` or `file_name` is silently dropped rather than failing the whole parse, since one
 *  malformed entry in an 8,000-image file shouldn't block checking the other 7,999. */
export function parseCocoJson(text: string): ParsedCoco | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const obj = data as Record<string, unknown>;
  if (!Array.isArray(obj.images) || !Array.isArray(obj.annotations)) return null;

  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

  const images: CocoImage[] = obj.images
    .filter((i): i is Record<string, unknown> => isRecord(i) && "id" in i && "file_name" in i)
    .map((i) => ({ id: Number(i.id), file_name: String(i.file_name) }));
  const annotations: CocoAnnotation[] = obj.annotations
    .filter((a): a is Record<string, unknown> => isRecord(a) && "id" in a && "image_id" in a)
    .map((a) => ({ id: Number(a.id), image_id: Number(a.image_id) }));
  const rawAnnotations: CocoRawRecord[] = obj.annotations.filter(isRecord);
  const rawCategories: CocoRawRecord[] = Array.isArray(obj.categories) ? obj.categories.filter(isRecord) : [];

  return { images, annotations, rawAnnotations, rawCategories };
}

export interface CocoLinkReport {
  totalImages: number;
  totalAnnotations: number;
  linkedAnnotationCount: number;
  /** annotation.id values whose image_id has no matching images[].id — the "labels internal"
   *  check's failures. */
  unresolvedAnnotationIds: number[];
  duplicateImageIds: number[];
  /** file_name of every images[] entry with zero annotations pointing at it. */
  imagesWithoutAnnotations: string[];
  /** Tree paths that a images[].file_name resolved to. */
  matchedImagePaths: string[];
  /** Image-role tree paths no images[].file_name referenced — the design's "Unlinked" panel. */
  unmatchedImagePaths: string[];
  /** images[].file_name values with no matching file anywhere in the tree. */
  unmatchedCocoFileNames: string[];
}

function basename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

/** Matches COCO's file_name against tree paths by basename, not full relative path — COCO's own
 *  file_name convention varies project to project (sometimes a bare name, sometimes
 *  "train2017/000001.jpg"), while this app's tree paths are rooted at the dataset's own top-level
 *  folder name, so the two rarely share a literal prefix even when they refer to the same file.
 *  Basename matching is the honest common denominator; a real, disclosed limitation is that two
 *  images with the same basename in different subfolders would collide (last one wins). */
export function checkCocoLinks(parsed: ParsedCoco, imageTreePaths: string[]): CocoLinkReport {
  const idCounts = new Map<number, number>();
  for (const img of parsed.images) idCounts.set(img.id, (idCounts.get(img.id) ?? 0) + 1);
  const duplicateImageIds = [...idCounts.entries()].filter(([, count]) => count > 1).map(([id]) => id);

  const imageIdSet = new Set(parsed.images.map((i) => i.id));
  const annotatedImageIds = new Set<number>();
  let linkedAnnotationCount = 0;
  const unresolvedAnnotationIds: number[] = [];
  for (const ann of parsed.annotations) {
    if (imageIdSet.has(ann.image_id)) {
      linkedAnnotationCount++;
      annotatedImageIds.add(ann.image_id);
    } else {
      unresolvedAnnotationIds.push(ann.id);
    }
  }
  const imagesWithoutAnnotations = parsed.images.filter((i) => !annotatedImageIds.has(i.id)).map((i) => i.file_name);

  const treeBasenameToPath = new Map<string, string>();
  for (const p of imageTreePaths) treeBasenameToPath.set(basename(p), p);

  const matchedImagePaths: string[] = [];
  const unmatchedCocoFileNames: string[] = [];
  const matchedBasenames = new Set<string>();
  for (const img of parsed.images) {
    const bn = basename(img.file_name);
    const treePath = treeBasenameToPath.get(bn);
    if (treePath) {
      matchedImagePaths.push(treePath);
      matchedBasenames.add(bn);
    } else {
      unmatchedCocoFileNames.push(img.file_name);
    }
  }
  const unmatchedImagePaths = imageTreePaths.filter((p) => !matchedBasenames.has(basename(p)));

  return {
    totalImages: parsed.images.length,
    totalAnnotations: parsed.annotations.length,
    linkedAnnotationCount,
    unresolvedAnnotationIds,
    duplicateImageIds,
    imagesWithoutAnnotations,
    matchedImagePaths,
    unmatchedImagePaths,
    unmatchedCocoFileNames,
  };
}
