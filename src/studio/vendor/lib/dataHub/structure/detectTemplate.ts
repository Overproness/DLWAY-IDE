// Layout-template auto-detection for the Structure Manager (design artboard 4a's header chip:
// "Detected COCO with 94% confidence from annotations.json keys"). All 6 of the plan's named
// layouts are now covered (ImageFolder, COCO, YOLO, Pascal VOC, HuggingFace, Hive-partitioned).
//
// Path-only heuristics — no file content is read (no JSON/XML parsing, no image header sniffing,
// no .txt label-line parsing). The design's own "94% confidence from annotations.json keys"
// phrasing implies content verification; this module itself still doesn't do that on its own, so
// COCO's OWN confidence stays deliberately capped low and its reason text still says
// "not content-verified" rather than overclaiming precision this code doesn't have — a caller
// wanting the real thing now has one: verifyCocoDetection.ts's verifyCocoDetectionFromText,
// wired as an on-demand "Verify" button in the Roles tab (StructureManager.tsx) rather than made
// part of THIS module's own always-synchronous, path-only contract — see that file's own header
// for why a synchronous, two-call-site function wasn't the right place to add file I/O. YOLO and
// VOC get a genuinely *computed* confidence instead of a
// flat cap — unlike COCO's "a JSON file exists somewhere" check, both can verify a real, specific
// per-file correspondence from paths alone (images/x.jpg <-> labels/x.txt for YOLO;
// JPEGImages/x.jpg <-> Annotations/x.xml for VOC) without reading any file's actual bytes, so their
// confidence is the real matched fraction, not a guess — still a path-only heuristic (two files
// sharing a derived path doesn't guarantee correct semantic pairing), just a stronger one than
// COCO's "a JSON file exists nearby." HuggingFace and Hive-partition are similarly computed (a real
// matched fraction, not a cap) but their suggestedRules are honestly partial: neither convention's
// real payload — a per-file split name (HuggingFace) or per-directory partition key/value
// (Hive) — fits the Roles tab's single glob->role shape, since that's one tag per file, not a named
// column. Both detectors used to only SAY so in their own reason text, pointing at the Manifest
// tab's regex column extraction as where that value actually belongs without doing anything about
// it; now they also populate suggestedExtractedColumns with real, ready-to-use regexes for exactly
// that column (HuggingFace's own split-recognition pattern for "split"; Hive's own
// "key=value"-segment pattern, one column per partition key found) — a caller applying the
// detection gets both the role tag AND the real column, not just a role tag and a suggestion in
// prose.
//
// suggestedRules/suggestedExtractedColumns ids are placeholders for display only — a caller that
// actually adopts them into a real StructureMapping must assign fresh, unique ids (this module has
// no id-uniqueness contract across repeated detection runs).

import type { StructureRule } from "./rules";

/** Shape-compatible with (but not the same type as) manifest.ts's own ExtractedColumn — this
 *  module doesn't import that type at all, to keep detectTemplate.ts's own dependency surface
 *  exactly what it was before (path-only, no coupling to the Manifest tab's module); a caller
 *  applying a suggestion constructs a real ExtractedColumn from this shape plus a fresh id. */
export interface SuggestedExtractedColumn {
  name: string;
  regex: string;
}

export interface TemplateDetectionResult {
  templateId: string;
  templateName: string;
  confidence: number; // 0-1 heuristic score, not a calibrated probability
  reason: string;
  suggestedRules: StructureRule[];
  /** Real, ready-to-use regex column suggestions for the Manifest tab — populated only by
   *  detectors whose real payload doesn't fit a role tag (HuggingFace, Hive-partition today).
   *  Absent (not an empty array) for every other detector, since there's nothing to suggest. */
  suggestedExtractedColumns?: SuggestedExtractedColumn[];
}

const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "bmp", "gif", "webp", "tiff", "tif"];

function extOf(path: string): string {
  const idx = path.lastIndexOf(".");
  return idx === -1 ? "" : path.slice(idx + 1).toLowerCase();
}

function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.includes(extOf(path));
}

function parentOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

function hasSegment(path: string, name: string): boolean {
  return path.toLowerCase().split("/").includes(name.toLowerCase());
}

function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function basenameNoExt(path: string): string {
  const base = basenameOf(path);
  const idx = base.lastIndexOf(".");
  return idx === -1 ? base : base.slice(0, idx);
}

/** The YOLO convention's own label path for an image under an "images" directory segment: swap
 *  that segment for "labels" and the extension for ".txt" — e.g. "ds/images/train/0001.jpg" ->
 *  "ds/labels/train/0001.txt". Returns null when the path has no "images" segment to swap at all
 *  (not a YOLO-shaped path to begin with). Only the FIRST "images" segment is swapped — a
 *  deliberately simple rule, undefined (not incorrect, just unspecified) for the degenerate case of
 *  a path containing the segment more than once.
 *
 *  Exported (not module-private) so yoloLinks.ts's own Links-tab check reuses this exact same
 *  derivation rather than re-deriving the images<->labels correspondence a second, possibly
 *  subtly different way — the same "reuse over reimplementation" discipline this session's own
 *  split-seed bug (caught only because two independent encodings of the same value happened to
 *  cancel out) already established the hard way once. */
export function yoloLabelPathFor(imagePath: string): string | null {
  const segs = imagePath.split("/");
  const idx = segs.findIndex((s) => s.toLowerCase() === "images");
  if (idx === -1) return null;
  const labelSegs = [...segs];
  labelSegs[idx] = "labels";
  const last = labelSegs[labelSegs.length - 1];
  const dot = last.lastIndexOf(".");
  labelSegs[labelSegs.length - 1] = `${dot === -1 ? last : last.slice(0, dot)}.txt`;
  return labelSegs.join("/");
}

const PARTITION_SEGMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=([^/=]+)$/;

/** The partition keys (e.g. "year", "month") a Hive-partitioned path's own directory segments
 *  declare — checks directory segments only, never the filename itself, since a filename
 *  containing a literal "=" isn't a partition value under this convention. */
function hivePartitionKeysOf(path: string): string[] {
  const dirSegs = path.split("/").slice(0, -1);
  const keys: string[] = [];
  for (const seg of dirSegs) {
    const m = seg.match(PARTITION_SEGMENT_RE);
    if (m) keys.push(m[1]);
  }
  return keys;
}

// The Hugging Face Hub's own auto-converted-parquet layout: data/<split>-00000-of-00001.parquet
// (also seen as bare data/<split>.parquet, or with a trailing hash segment). "val" is accepted
// alongside "validation" — both appear in the wild.
const HF_SPLIT_FILENAME_RE = /^(train|validation|val|test)([._-].*)?\.(parquet|arrow)$/i;

/** Runs every built-in detector against a flat path list, sorted highest-confidence first. Returns
 *  an empty array (not a "none" placeholder) when nothing matches — the caller decides how to
 *  present "no template detected." */
export function detectTemplates(paths: string[]): TemplateDetectionResult[] {
  if (paths.length === 0) return [];
  const results: TemplateDetectionResult[] = [];

  // ── ImageFolder: >=2 subdirectories whose files are ALL images (train/cats/*.jpg, train/dogs/*.jpg) ──
  const byParent = new Map<string, string[]>();
  for (const p of paths) {
    const parent = parentOf(p);
    const arr = byParent.get(parent);
    if (arr) arr.push(p);
    else byParent.set(parent, [p]);
  }
  const classDirs: string[] = [];
  let imageFolderMatchedFiles = 0;
  for (const [parent, files] of byParent) {
    if (parent === "") continue; // a "class" dir must be at least one level deep from wherever paths start
    if (files.length > 0 && files.every(isImagePath)) {
      classDirs.push(parent);
      imageFolderMatchedFiles += files.length;
    }
  }
  if (classDirs.length >= 2) {
    const extensions = [...new Set(paths.filter(isImagePath).map(extOf))];
    results.push({
      templateId: "imagefolder",
      templateName: "ImageFolder",
      confidence: Math.round((imageFolderMatchedFiles / paths.length) * 100) / 100,
      reason: `${classDirs.length} class-labeled subfolders of images detected (e.g. ${classDirs.slice(0, 2).join(", ")}).`,
      suggestedRules: extensions.map((ext, i) => ({ id: `imagefolder-${i}`, role: "image", pattern: `**/*.${ext}` })),
    });
  }

  // ── COCO: at least one JSON file alongside at least one image file — a common shape, not verified ──
  const jsonFiles = paths.filter((p) => extOf(p) === "json");
  const hasImages = paths.some(isImagePath);
  if (jsonFiles.length > 0 && hasImages) {
    const annotationsFile = jsonFiles.find((p) => p.toLowerCase().includes("annotation")) ?? jsonFiles[0];
    const imageExtensions = [...new Set(paths.filter(isImagePath).map(extOf))];
    results.push({
      templateId: "coco",
      templateName: "COCO",
      confidence: 0.55,
      reason: `Found ${annotationsFile} alongside image files, a common COCO-style layout, not content-verified.`,
      suggestedRules: [
        { id: "coco-json", role: "annotation", pattern: jsonFiles.length === 1 ? annotationsFile : "**/*.json" },
        ...imageExtensions.map((ext, i) => ({ id: `coco-image-${i}`, role: "image", pattern: `**/*.${ext}` })),
      ],
    });
  }

  // ── YOLO: images/**/x.jpg with a real matching labels/**/x.txt at the derived path ──
  const yoloImages = paths.filter((p) => isImagePath(p) && hasSegment(p, "images"));
  if (yoloImages.length > 0) {
    const pathSetLower = new Set(paths.map((p) => p.toLowerCase()));
    const yoloMatched = yoloImages.filter((p) => {
      const candidate = yoloLabelPathFor(p);
      return candidate !== null && pathSetLower.has(candidate.toLowerCase());
    }).length;
    if (yoloMatched > 0) {
      const extensions = [...new Set(yoloImages.map(extOf))];
      results.push({
        templateId: "yolo",
        templateName: "YOLO",
        confidence: Math.round((yoloMatched / yoloImages.length) * 100) / 100,
        reason: `${yoloMatched} of ${yoloImages.length} images/ files have a matching labels/ .txt at the derived path.`,
        suggestedRules: [
          ...extensions.map((ext, i) => ({ id: `yolo-image-${i}`, role: "image", pattern: `**/*.${ext}` })),
          { id: "yolo-label", role: "label", pattern: "**/*.txt" },
        ],
      });
    }
  }

  // ── Pascal VOC: JPEGImages/x.jpg with a real matching Annotations/x.xml by basename ──
  const xmlAnnotations = paths.filter((p) => extOf(p) === "xml" && hasSegment(p, "Annotations"));
  const vocImages = paths.filter((p) => isImagePath(p) && hasSegment(p, "JPEGImages"));
  if (xmlAnnotations.length > 0 && vocImages.length > 0) {
    const xmlBasenames = new Set(xmlAnnotations.map((p) => basenameNoExt(p).toLowerCase()));
    const vocMatched = vocImages.filter((p) => xmlBasenames.has(basenameNoExt(p).toLowerCase())).length;
    if (vocMatched > 0) {
      const extensions = [...new Set(vocImages.map(extOf))];
      results.push({
        templateId: "voc",
        templateName: "Pascal VOC",
        confidence: Math.round((vocMatched / vocImages.length) * 100) / 100,
        reason: `${vocMatched} of ${vocImages.length} JPEGImages/ files have a matching Annotations/ .xml by basename.`,
        suggestedRules: [
          { id: "voc-xml", role: "annotation", pattern: "**/*.xml" },
          ...extensions.map((ext, i) => ({ id: `voc-image-${i}`, role: "image", pattern: `**/*.${ext}` })),
        ],
      });
    }
  }

  // ── HuggingFace: data/<split>-....parquet|arrow, the Hub's own auto-converted-parquet layout ──
  const hfCandidates = paths.filter((p) => hasSegment(p, "data") && (extOf(p) === "parquet" || extOf(p) === "arrow"));
  if (hfCandidates.length > 0) {
    const hfMatched = hfCandidates.filter((p) => HF_SPLIT_FILENAME_RE.test(basenameOf(p)));
    if (hfMatched.length > 0) {
      const splitNames = [...new Set(hfMatched.map((p) => basenameOf(p).match(HF_SPLIT_FILENAME_RE)![1].toLowerCase()))];
      const extensions = [...new Set(hfMatched.map(extOf))];
      results.push({
        templateId: "huggingface",
        templateName: "HuggingFace",
        confidence: Math.round((hfMatched.length / hfCandidates.length) * 100) / 100,
        reason: `${hfMatched.length} of ${hfCandidates.length} data/ parquet/arrow files are named for a recognized split (${splitNames.join(", ")}), the Hub's own auto-converted-parquet convention. Per-file split isn't assigned automatically as a Roles split; applying this also adds a "split" Manifest column extracted from the filename.`,
        suggestedRules: extensions.map((ext, i) => ({ id: `huggingface-data-${i}`, role: "data", pattern: `**/*.${ext}` })),
        // Matches HF_SPLIT_FILENAME_RE's own recognized-split-name logic against the basename,
        // but as a regex meant to run against the FULL PATH (extractColumnValue's own contract) —
        // "[._-]" covers both "train-00000-of-00001.parquet" and the bare "train.parquet" form.
        suggestedExtractedColumns: [{ name: "split", regex: "(train|validation|val|test)[._-]" }],
      });
    }
  }

  // ── Hive-partitioned: key=value directory segments (year=2023/month=01/part-00000.parquet) ──
  const hiveMatchedPaths = paths.filter((p) => hivePartitionKeysOf(p).length > 0);
  if (hiveMatchedPaths.length > 0) {
    const partitionKeys = [...new Set(hiveMatchedPaths.flatMap(hivePartitionKeysOf))];
    const extensions = [...new Set(hiveMatchedPaths.map(extOf))].filter(Boolean);
    results.push({
      templateId: "hive-partition",
      templateName: "Hive-partitioned",
      confidence: Math.round((hiveMatchedPaths.length / paths.length) * 100) / 100,
      reason: `${hiveMatchedPaths.length} of ${paths.length} files sit under key=value partition folders (${partitionKeys.slice(0, 3).join(", ")}), a role tag can't capture a per-directory partition value; applying this also adds one Manifest column per partition key found.`,
      suggestedRules: extensions.map((ext, i) => ({ id: `hive-data-${i}`, role: "data", pattern: `**/*.${ext}` })),
      suggestedExtractedColumns: partitionKeys.map((key) => ({ name: key, regex: `${key}=([^/]+)` })),
    });
  }

  return results.sort((a, b) => b.confidence - a.confidence);
}
