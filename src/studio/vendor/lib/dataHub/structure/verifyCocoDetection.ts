// Content-verified COCO detection confidence — the specific gap detectTemplate.ts's own header
// comment has named since it was first built: "the design's own '94% confidence from
// annotations.json keys' phrasing implies content verification; this pass doesn't do that." This
// closes it, but deliberately NOT by making detectTemplates() itself async — that function is a
// synchronous, path-only heuristic used from two real call sites (the Roles tab's live re-run on
// every rule edit, and the Add-data wizard's Structure step immediately after ingest), and forcing
// both of those to become async I/O consumers just to upgrade one detector's confidence would be a
// disproportionately large, riskier change for the payoff. Instead, this is a real but explicitly
// ON-DEMAND upgrade: given the actual bytes of a candidate annotations file (read once, by the UI
// layer, only when a user clicks "Verify"), it reuses cocoLinks.ts's own already-tested
// parseCocoJson + checkCocoLinks — not new JSON-parsing or matching logic — so "verified" here
// means the exact same real structural/cross-reference check the Links tab already performs, just
// surfaced earlier, during Roles-tab detection, instead of only after Links is opened.

import { parseCocoJson, checkCocoLinks } from "./cocoLinks";

export interface CocoVerificationResult {
  /** False when the file isn't valid COCO JSON at all (parseCocoJson returned null) — a real,
   *  distinct outcome from "valid COCO JSON, but few/no images actually resolve," which is
   *  `verified: true` with a low `confidence` instead. */
  verified: boolean;
  /** 0 when unverified; otherwise the real fraction of the JSON's own declared images[] entries
   *  that resolve to an actual file in the tree by basename (cocoLinks.ts's own matching rule) —
   *  not a guess, not a flat cap. */
  confidence: number;
  reason: string;
}

/** Pure — takes the annotation file's already-read text and the full list of tree paths to
 *  cross-reference against (not filtered to image extensions: COCO doesn't mandate a specific
 *  raster format, and basename matching against the whole tree is simpler and no less correct). */
export function verifyCocoDetectionFromText(text: string, treePaths: string[]): CocoVerificationResult {
  const parsed = parseCocoJson(text);
  if (!parsed) {
    return { verified: false, confidence: 0, reason: "Not valid COCO JSON, missing or malformed images[]/annotations[] arrays." };
  }
  if (parsed.images.length === 0) {
    return { verified: true, confidence: 0, reason: "Valid COCO JSON, but its images[] array is empty. Nothing to cross-reference." };
  }
  const report = checkCocoLinks(parsed, treePaths);
  const confidence = Math.round((report.matchedImagePaths.length / report.totalImages) * 100) / 100;
  return {
    verified: true,
    confidence,
    reason: `Verified real COCO structure: ${report.matchedImagePaths.length} of ${report.totalImages} declared images[] entries resolve to a real file in this tree by basename.`,
  };
}
