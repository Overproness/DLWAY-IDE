// YOLO link checking for the Structure Manager's Links tab — extends Links beyond COCO-only
// (cocoLinks.ts's own header explains why a single generic multi-format link engine wasn't built
// there; this is the second, genuinely different check that pass deferred, not an attempt at that
// generic engine after all).
//
// Unlike COCO (one annotations.json cross-referencing every image by numeric id), YOLO's own
// convention is one label .txt PER IMAGE, at a path DERIVED from the image's own path — so
// "linking" here is a pure path-correspondence check, no file content needs to be read at all. A
// real, structural difference from COCO's JSON-content-dependent checks, not a narrower version
// of the same idea — which is also why this reuses detectTemplate.ts's own yoloLabelPathFor
// (the exact rule the YOLO layout detector already established) rather than re-deriving the
// images<->labels correspondence a second time.

import { yoloLabelPathFor } from "./detectTemplate";

export interface YoloLinkReport {
  totalImages: number;
  totalLabels: number;
  linkedCount: number;
  /** image-role paths with no matching labels/ .txt at the derived path. */
  imagesWithoutLabels: string[];
  /** label-role paths no image's own derived path resolves to. */
  labelsWithoutImages: string[];
}

export function checkYoloLinks(imagePaths: string[], labelPaths: string[]): YoloLinkReport {
  const labelPathSetLower = new Set(labelPaths.map((p) => p.toLowerCase()));
  const imagesWithoutLabels: string[] = [];
  let linkedCount = 0;
  const derivedFromImages = new Set<string>();
  for (const imgPath of imagePaths) {
    const derived = yoloLabelPathFor(imgPath);
    if (derived) derivedFromImages.add(derived.toLowerCase());
    if (derived && labelPathSetLower.has(derived.toLowerCase())) {
      linkedCount++;
    } else {
      imagesWithoutLabels.push(imgPath);
    }
  }

  const labelsWithoutImages = labelPaths.filter((p) => !derivedFromImages.has(p.toLowerCase()));

  return {
    totalImages: imagePaths.length,
    totalLabels: labelPaths.length,
    linkedCount,
    imagesWithoutLabels,
    labelsWithoutImages,
  };
}
