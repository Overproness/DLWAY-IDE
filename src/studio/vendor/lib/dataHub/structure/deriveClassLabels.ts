// Derives a real per-image "dominant class" label from parsed COCO annotations — the one piece of
// data "Stratified" splitting needs (see splits.ts's own header) that was genuinely unavailable
// until this arc built real COCO content parsing elsewhere (cocoLinks.ts's parseCocoJson,
// annotationTable.ts's category resolution) — this module doesn't parse anything itself, it just
// reuses that already-real data to answer a different question: not "what are this image's
// annotations," but "what's the single class label this image should count as, for balancing
// splits."
//
// For an image with multiple annotations of different categories, the category with the most
// annotations wins (ties broken by first-seen order in annotations[], not object-iteration
// quirks) — a real, concrete choice for "this image's dominant content," not the only defensible
// one (mean/mode of object AREA, say, would be another), but a disclosed one rather than leaving
// every multi-object image unlabeled and unusable for stratification.
//
// computeSplitClassStats (below) answers a related but different question with the same
// underlying data: not "what's this ONE image's dominant class," but "what classes/avg-objects
// does each SPLIT actually contain" — the design's own per-split "classes present"/"avg objects
// per image" stat cards and "missing classes" warning (artboard 4b/4f), left unbuilt by the
// Splits tab's own earlier pass for the identical reason ("needs parsed annotation content") this
// whole module exists to resolve.

import type { ParsedCoco } from "./cocoLinks";

function basename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

/** `imageTreePaths` — same role as cocoLinks.ts's checkCocoLinks: the image-role tree paths to
 *  resolve each image's file_name against (basename-matched). A path is present in the returned
 *  map only when BOTH its image has at least one real category_id-bearing annotation AND its
 *  file_name resolves to a real tree file — every other case is a genuine "can't stratify this
 *  path," left absent rather than defaulted to some placeholder label. */
export function deriveClassLabelByImagePath(parsed: ParsedCoco, imageTreePaths: string[]): Record<string, string> {
  const treeBasenameToPath = new Map<string, string>();
  for (const p of imageTreePaths) treeBasenameToPath.set(basename(p), p);

  const rawAnnotations = parsed.rawAnnotations ?? [];
  const rawCategories = parsed.rawCategories ?? [];
  const categoryNameById = new Map<number, string>();
  for (const cat of rawCategories) {
    if (typeof cat.id === "number" && typeof cat.name === "string") categoryNameById.set(cat.id, cat.name);
  }

  const categoryCountsByImageId = new Map<number, Map<number, number>>();
  for (const a of rawAnnotations) {
    if (typeof a.image_id !== "number" || typeof a.category_id !== "number") continue;
    let counts = categoryCountsByImageId.get(a.image_id);
    if (!counts) {
      counts = new Map();
      categoryCountsByImageId.set(a.image_id, counts);
    }
    counts.set(a.category_id, (counts.get(a.category_id) ?? 0) + 1);
  }

  const dominantCategoryByImageId = new Map<number, number>();
  for (const [imageId, counts] of categoryCountsByImageId) {
    let bestCategory = -1;
    let bestCount = -1;
    for (const [categoryId, count] of counts) {
      // Strict > (not >=) — the FIRST category encountered at the max count keeps winning ties,
      // since a later equal count never satisfies count > bestCount.
      if (count > bestCount) {
        bestCount = count;
        bestCategory = categoryId;
      }
    }
    dominantCategoryByImageId.set(imageId, bestCategory);
  }

  const classLabelByPath: Record<string, string> = {};
  for (const img of parsed.images) {
    const dominant = dominantCategoryByImageId.get(img.id);
    if (dominant === undefined) continue;
    const treePath = treeBasenameToPath.get(basename(img.file_name));
    if (!treePath) continue;
    classLabelByPath[treePath] = categoryNameById.get(dominant) ?? String(dominant);
  }
  return classLabelByPath;
}

export interface SplitClassStats {
  split: string;
  /** Every distinct category name present among this split's real image annotations (not just
   *  each image's single dominant class — deriveClassLabelByImagePath's own "one label per
   *  image" simplification doesn't apply here; a multi-object image contributes ALL its real
   *  categories to its split's presence set), sorted alphabetically for stable display order. */
  classesPresent: string[];
  /** Real total annotation count / real image count for this split. 0 (not NaN) when the split
   *  has no images with resolvable data at all. */
  avgObjectsPerImage: number;
  /** Classes present in at least one OTHER split but absent from this one — the design's own
   *  "missing classes" warning (artboard 4b/4f), now a real, computed list. */
  missingClasses: string[];
}

/** The other half of the design's per-split stat cards this arc's earlier Splits pass had to
 *  leave out ("need parsed annotation content, which nothing in this pass reads") — now buildable
 *  from the exact same already-parsed COCO data deriveClassLabelByImagePath above reuses, just
 *  answering a per-SPLIT question instead of a per-IMAGE one. A path with no resolvable split
 *  assignment (splitByPath has no entry for it) is simply not counted toward any split's stats,
 *  matching how unassigned paths are already excluded from computeSplitStats' own file/byte
 *  tallies. */
export function computeSplitClassStats(
  parsed: ParsedCoco,
  imageTreePaths: string[],
  splitByPath: Record<string, string>,
  splitOrder: string[],
): SplitClassStats[] {
  const treeBasenameToPath = new Map<string, string>();
  for (const p of imageTreePaths) treeBasenameToPath.set(basename(p), p);
  const pathByImageId = new Map<number, string>();
  for (const img of parsed.images) {
    const treePath = treeBasenameToPath.get(basename(img.file_name));
    if (treePath) pathByImageId.set(img.id, treePath);
  }

  const rawAnnotations = parsed.rawAnnotations ?? [];
  const rawCategories = parsed.rawCategories ?? [];
  const categoryNameById = new Map<number, string>();
  for (const cat of rawCategories) {
    if (typeof cat.id === "number" && typeof cat.name === "string") categoryNameById.set(cat.id, cat.name);
  }

  const annotationCountByImageId = new Map<number, number>();
  const categoriesByImageId = new Map<number, Set<string>>();
  for (const a of rawAnnotations) {
    if (typeof a.image_id !== "number") continue;
    annotationCountByImageId.set(a.image_id, (annotationCountByImageId.get(a.image_id) ?? 0) + 1);
    if (typeof a.category_id === "number") {
      const name = categoryNameById.get(a.category_id) ?? String(a.category_id);
      let set = categoriesByImageId.get(a.image_id);
      if (!set) {
        set = new Set();
        categoriesByImageId.set(a.image_id, set);
      }
      set.add(name);
    }
  }

  const classesBySplit = new Map<string, Set<string>>();
  const objectCountBySplit = new Map<string, number>();
  const imageCountBySplit = new Map<string, number>();
  for (const split of splitOrder) {
    classesBySplit.set(split, new Set());
    objectCountBySplit.set(split, 0);
    imageCountBySplit.set(split, 0);
  }

  for (const [imageId, path] of pathByImageId) {
    const split = splitByPath[path];
    if (split === undefined) continue;
    if (!classesBySplit.has(split)) {
      classesBySplit.set(split, new Set());
      objectCountBySplit.set(split, 0);
      imageCountBySplit.set(split, 0);
    }
    imageCountBySplit.set(split, (imageCountBySplit.get(split) ?? 0) + 1);
    objectCountBySplit.set(split, (objectCountBySplit.get(split) ?? 0) + (annotationCountByImageId.get(imageId) ?? 0));
    const cats = categoriesByImageId.get(imageId);
    if (cats) for (const c of cats) classesBySplit.get(split)!.add(c);
  }

  const allClasses = new Set<string>();
  for (const set of classesBySplit.values()) for (const c of set) allClasses.add(c);

  return splitOrder.map((split) => {
    const present = classesBySplit.get(split) ?? new Set<string>();
    const imageCount = imageCountBySplit.get(split) ?? 0;
    const objectCount = objectCountBySplit.get(split) ?? 0;
    return {
      split,
      classesPresent: [...present].sort(),
      avgObjectsPerImage: imageCount > 0 ? Math.round((objectCount / imageCount) * 100) / 100 : 0,
      missingClasses: [...allClasses].filter((c) => !present.has(c)).sort(),
    };
  });
}
