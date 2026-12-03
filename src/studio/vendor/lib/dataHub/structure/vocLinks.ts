// Pascal VOC link checking for the Links tab — the third of three real, separately-designed
// checks (COCO, YOLO, now VOC), not a generic multi-format engine (cocoLinks.ts's own header
// still explains why that wasn't attempted).
//
// The pass before this one's own disclosure ("VOC... would need actual XML parsing, genuinely more
// work") was right about building a normalized VOC annotation table (extracting class/bbox data
// FROM each XML file, the same kind of work annotationTable.ts does for COCO — now built, see
// vocAnnotationTable.ts), but WRONG about what the LINKS question itself needs: "does
// every image have a matching annotation file, and vice versa" is pure basename correspondence
// between two real sets of tree files, exactly like YOLO's own check, and exactly the same
// basename-matching rule detectTemplate.ts's own VOC layout detector already established (an
// image and its annotation share a basename, e.g. JPEGImages/0001.jpg <-> Annotations/0001.xml,
// regardless of the two directories' own differing prefixes) — no XML content read at all.

/** Exported for reuse by vocAnnotationTable.ts's own basename-based image resolution — the exact
 *  same rule, not a second, possibly-drifting reimplementation of it. */
export function basenameNoExt(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const idx = base.lastIndexOf(".");
  return idx === -1 ? base : base.slice(0, idx);
}

export interface VocLinkReport {
  totalImages: number;
  totalAnnotations: number;
  linkedCount: number;
  /** image-role paths with no matching annotation-role file by basename. */
  imagesWithoutAnnotations: string[];
  /** annotation-role paths no image-role file's basename resolves to. */
  annotationsWithoutImages: string[];
}

export function checkVocLinks(imagePaths: string[], annotationPaths: string[]): VocLinkReport {
  const annotationBasenames = new Set(annotationPaths.map((p) => basenameNoExt(p).toLowerCase()));
  const imageBasenames = new Set<string>();
  const imagesWithoutAnnotations: string[] = [];
  let linkedCount = 0;
  for (const imgPath of imagePaths) {
    const bn = basenameNoExt(imgPath).toLowerCase();
    imageBasenames.add(bn);
    if (annotationBasenames.has(bn)) linkedCount++;
    else imagesWithoutAnnotations.push(imgPath);
  }
  const annotationsWithoutImages = annotationPaths.filter((p) => !imageBasenames.has(basenameNoExt(p).toLowerCase()));
  return {
    totalImages: imagePaths.length,
    totalAnnotations: annotationPaths.length,
    linkedCount,
    imagesWithoutAnnotations,
    annotationsWithoutImages,
  };
}
