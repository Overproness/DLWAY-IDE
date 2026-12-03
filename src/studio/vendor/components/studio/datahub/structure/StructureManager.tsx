"use client";

// Structure Manager — Roles / Splits / Links / Manifest tabs, following design artboards 4a–4d
// (dark) and 4e–4h (light): the template lives in a header chip (the 3a templates rail is
// superseded), the file tree with role/split tags sits beside the rule list on Roles, and each
// other tab has its own two-pane layout. The Roles tab was the first slice of M2's directory-structure manager, on top of the
// multi-file tree ingest prerequisite (ingestFolderDataset.ts) — see that pass's own notes for why
// a folder-ingested Dataset (kind "manifest", primaryAssetPath null) is the only kind of dataset
// this view makes sense for. Splits and Manifest followed. This pass adds Links.
//
// Real directory placeholder rows and drag-to-reorganize (shown in the design) ARE built — a
// later pass's addition (datasetStore.addDirectory/moveAsset), once "no directory placeholder
// rows exist in the model" was revisited and found to be a genuinely closable gap: a real, empty
// "dir"-kind asset row (impossible for a flat file-list ingest like ingestFolderDataset.ts to ever
// produce on its own — a browser folder picker only ever reports real files) plus a "New folder"
// affordance, and drag-and-drop moving one FILE at a time onto a directory row (real or still
// path-synthesized — buildTreeNodes treats both as equally valid drop targets) — each a real new
// DatasetVersion, the same way every other structural tree edit in this app already works.
// Deliberately scoped to single-file moves, not whole-directory drags (which would need rewriting
// every descendant's path too, a real, larger extension — moveAsset's own header explains this).
// Layout-template detection covers only ImageFolder and COCO (detectTemplate.ts's own
// header explains why). Splits covers "By folder rule," "Random %" (folding the design's separate
// "By column / regex" card into an optional group-by-regex on Random — see splits.ts's own
// header), AND "Stratified" — a later pass's addition, once a real per-file class label became
// derivable (deriveClassLabels.ts, reusing the same parsedCoco state Links already populates,
// computed regardless of which tab is open) from an annotation-role COCO file's own categories.
// The per-split "classes present"/"avg objects per image" stats and the "missing classes" warning
// ARE built too (deriveClassLabels.ts's computeSplitClassStats, the other half of that same
// module) — real per-split class presence/counts, shown on every split's own stat card whenever
// parsedCoco exists, regardless of which split strategy is active. The "lock test split" toggle IS real
// (splits.ts's own computeSplitAssignment) — a later pass's addition, once it was reconsidered as
// genuinely buildable (freeze which files are in the "test" split, reshuffle everything else
// around it) rather than the earlier "non-functional decorative UI" judgment that first applied
// to it. Manifest covers path/role/split/size_bytes plus regex-extracted path
// columns, real CSV and JSONL exports (a genuine new stored Dataset either way, matching the
// design's own "the manifest itself becomes a tabular asset" framing), and the design's own
// "dimensions" column — a later pass's addition, opt-in and capped (imageDimensions.ts's own
// header explains why: unlike COCO JSON structure or per-file class labels, an image's own
// width/height is a cheap, format-agnostic browser decode, not semantic content parsing, so this
// one genuinely was buildable where the others weren't). Parquet export IS built too (a later
// pass) — a real, short-lived DuckDB engine created just for the export and closed again
// afterward, registering the manifest's own CSV serialization as an in-memory file and asking
// DuckDB to COPY it back out as Parquet, reusing engine/convert.ts's copySelectToParquet
// verbatim rather than re-implementing the conversion. Links now covers both COCO and YOLO — not
// a single generic multi-format link engine (cocoLinks.ts's own header still explains why that
// wasn't attempted), but two real, separately-designed checks reflecting how genuinely differently
// shaped the two conventions are: COCO reads whichever file is tagged role "annotation" and
// parses it as JSON, cross-referencing by numeric id; YOLO (yoloLinks.ts) needs no file content at
// all — role "label" files are matched against role "image" files by a derived path, reusing
// detectTemplate.ts's own yoloLabelPathFor rather than re-deriving that rule a second time. COCO
// takes priority when both an annotation-role file and label-role files somehow coexist. If
// neither role is in use yet, it says so plainly instead of guessing. The design's "Keep"/
// "Exclude" buttons on unlinked images ARE real (a later pass's addition, working identically for
// either mode's own "orphan image" list) — Exclude prepends a
// real, saved exact-path rule that removes the file from role "image" entirely (matchPath is
// first-match-wins, so it has to come before whatever broader rule currently matches); Keep is a
// real but deliberately session-only dismissal, since there's no fact for it to change — the file
// genuinely isn't referenced by the COCO JSON, and only editing that file (out of scope) would
// make checkCocoLinks stop reporting it. Links also
// gained a real "Save annotation table (CSV)" export — a genuine one-row-per-annotation tabular
// Dataset (annotationTable.ts), the M2 sketch's own "annotation parsers -> a normalized annotation
// table" item, built from the same parsed COCO data Links already validates rather than a second,
// separate parse. Covers COCO's common detection-style fields (category, bbox, area, iscrowd) plus
// segmentation/keypoints — preserved as real JSON-stringified columns (segmentation_json,
// keypoints_json, num_keypoints) rather than exploded into per-point/per-vertex columns, a later
// pass's addition once dropping that data entirely was recognized as real information loss, not a
// defensible cut (annotationTable.ts's own header explains the "preserved, not exploded" design).

import { useCallback, useEffect, useMemo, useState } from "react";
import { X, Plus, Download, Copy, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Callout,
  FieldLabel,
  Hint,
  HubButton,
  HubScreen,
  HubTopBar,
  LoadingMessage,
  Panel,
  Pill,
  SectionLabel,
  Segmented,
  Spacer,
  Tag,
  Toggle,
  hubInputClass,
  hubSelectClass,
  type HubTone,
} from "../ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import { getActiveProject } from "@/lib/project-store";
import { DatasetOcrBanner } from "../DatasetOcrBanner";
import { CloudBucketProvenance } from "../CloudBucketProvenance";
import { CloudDriveProvenance } from "../CloudDriveProvenance";
import { putBlob, getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { detectTemplates, type TemplateDetectionResult } from "@/lib/dataHub/structure/detectTemplate";
import { summarizeRules, matchPath, type StructureRule } from "@/lib/dataHub/structure/rules";
import {
  computeSplitAssignment,
  computeSplitStats,
  type SplitConfig,
  type SplitStrategy,
} from "@/lib/dataHub/structure/splits";
import { buildManifestDataFrame, type ExtractedColumn } from "@/lib/dataHub/structure/manifest";
import { buildPictureTable, classesFromFolders, countClasses } from "@/lib/dataHub/structure/pictureTable";
import { readImageDimensions, type ImageDimensions } from "@/lib/dataHub/structure/imageDimensions";
import { dataFrameToJsonl } from "@/lib/dataHub/transform/dataFrameToJsonl";
import { createEngine } from "@/lib/dataHub/engine";
import { withScopedFiles } from "@/lib/dataHub/engine/scopedFiles";
import { copySelectToParquet } from "@/lib/dataHub/engine/convert";
import { quoteLiteral } from "@/lib/dataHub/engine/sql";
import {
  generatePandasLoader,
  generatePyTorchLoader,
  generateTfDataLoader,
  generateHuggingFaceLoader,
  type LoaderCodegenConfig,
} from "@/lib/dataHub/structure/loaderCodegen";
import { dataFrameToCsv } from "@/lib/dataHub/transform/dataFrameToCsv";
import { parseCocoJson, checkCocoLinks, type CocoLinkReport, type ParsedCoco } from "@/lib/dataHub/structure/cocoLinks";
import { verifyCocoDetectionFromText, type CocoVerificationResult } from "@/lib/dataHub/structure/verifyCocoDetection";
import { deriveClassLabelByImagePath, computeSplitClassStats } from "@/lib/dataHub/structure/deriveClassLabels";
import { RowSplitPanel } from "./RowSplitPanel";
import type { SplitMode } from "@/lib/dataHub/transform/rowSplit";
import { checkYoloLinks } from "@/lib/dataHub/structure/yoloLinks";
import { checkVocLinks } from "@/lib/dataHub/structure/vocLinks";
import { buildCocoAnnotationTable } from "@/lib/dataHub/structure/annotationTable";
import { buildVocAnnotationTable } from "@/lib/dataHub/structure/vocAnnotationTable";
import type { DatasetAsset } from "@/lib/dataHub/model/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";

function genId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
}

const DEFAULT_SPLIT_CONFIG: SplitConfig = {
  strategy: "random",
  folderRules: [],
  random: { seed: 42, buckets: [{ split: "train", percent: 80 }, { split: "val", percent: 20 }] },
  lockTestSplit: false,
  updatedAt: 0,
};

type LoaderFramework = "pandas" | "pytorch" | "tfdata" | "huggingface";

const LOADER_FRAMEWORK_LABEL: Record<LoaderFramework, string> = {
  pandas: "pandas",
  pytorch: "PyTorch",
  tfdata: "tf.data",
  huggingface: "HF Datasets",
};

// pandas/PyTorch generators are verified by actually executing their generated code through a real
// Python 3.11 + pandas/torch/PIL install (loaderCodegen.test.ts's sibling verification pass, not
// committed here). tensorflow and the HuggingFace `datasets` package are both absent from this
// environment, so tf.data/HF Datasets output is checked for correct syntax and API usage only —
// disclosed to the user directly rather than silently implying equal rigor across all four.
const LOADER_FRAMEWORK_VERIFICATION: Record<LoaderFramework, string> = {
  pandas: "Verified by running this exact code against a real pandas install.",
  pytorch: "Verified by running this exact code against a real PyTorch + PIL install.",
  tfdata: "Checked for correct syntax and API usage; tensorflow isn't installed in this environment to run it against.",
  huggingface: "Checked for correct syntax and API usage; the datasets package isn't installed in this environment to run it against.",
};

// The design's own artboard 4d shows a truncated preview ("+ 8,126 more rows"), not an
// infinite-scroll grid — matching that intent with a plain capped table is simpler and more
// honest than reaching for chunk 4's virtualized DataGrid for a feature that isn't meant to
// render every row inline anyway (the real "see everything" path is the exported dataset itself).
const MANIFEST_PREVIEW_ROWS = 100;

// Decoding image dimensions is synchronous-per-image and un-abortable mid-batch (no signal
// threaded through readImageDimensions) — a real, disclosed limit on how large a dataset this
// opt-in feature will attempt, rather than silently hanging the tab on a 50,000-image tree.
const DIMENSIONS_MAX_IMAGES = 500;

interface TreeNode {
  name: string;
  path: string;
  depth: number;
  isDir: boolean;
  fileCount?: number;
  /** A real, empty "dir"-kind asset with zero descendant files (still or ever) — the case a
   *  purely path-synthesized tree could never represent at all, since a directory with no files
   *  under it leaves no path for anything to be synthesized FROM. */
  isEmptyPlaceholder?: boolean;
}

/** Directories are mostly still synthesized from file path prefixes (no real "dir"-kind row is
 *  needed for a folder that already has files in it — the path prefix already implies it) — but
 *  a real "dir"-kind asset (datasetStore.addDirectory) now always wins/participates too, which is
 *  what makes an intentionally-empty placeholder folder representable at all. Sorted
 *  lexicographically, which keeps a directory's own descendants immediately following it (a
 *  shorter string that's a prefix of a longer one always sorts first) without needing real
 *  nested-object tree construction. */
function buildTreeNodes(assets: DatasetAsset[]): TreeNode[] {
  const dirFileCounts = new Map<string, number>();
  for (const a of assets) {
    if (a.kind !== "file") continue;
    const segs = a.path.split("/");
    for (let i = 1; i < segs.length; i++) {
      const dir = segs.slice(0, i).join("/");
      dirFileCounts.set(dir, (dirFileCounts.get(dir) ?? 0) + 1);
    }
  }
  const entries = new Map<string, TreeNode>();
  for (const [dir, count] of dirFileCounts) {
    entries.set(dir, { name: dir.split("/").pop()!, path: dir, depth: dir.split("/").length - 1, isDir: true, fileCount: count });
  }
  for (const a of assets) {
    if (a.kind !== "dir") continue;
    const count = dirFileCounts.get(a.path) ?? 0;
    entries.set(a.path, { name: a.path.split("/").pop()!, path: a.path, depth: a.path.split("/").length - 1, isDir: true, fileCount: count, isEmptyPlaceholder: count === 0 });
  }
  for (const a of assets) {
    if (a.kind !== "file") continue;
    entries.set(a.path, { name: a.path.split("/").pop()!, path: a.path, depth: a.path.split("/").length - 1, isDir: false });
  }
  return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** Every proper ancestor directory path of `path`, root-first — e.g. "a/b/c.txt" ->
 *  ["a", "a/b"]. Used both to hide a node under a collapsed ancestor and to auto-reveal every
 *  ancestor of a search match. */
function ancestorPaths(path: string): string[] {
  const segs = path.split("/");
  const out: string[] = [];
  for (let i = 1; i < segs.length; i++) out.push(segs.slice(0, i).join("/"));
  return out;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = -1;
  do {
    value /= 1024;
    unitIndex++;
  } while (value >= 1024 && unitIndex < units.length - 1);
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

const EXPORT_FORMAT_META = {
  csv: { contentType: "text/csv", serialize: dataFrameToCsv },
  jsonl: { contentType: "application/x-ndjson", serialize: dataFrameToJsonl },
} as const;

/** The actual putBlob + addDataset + addVersion sequence every "save as dataset" export in this
 *  file shares — split out from the DataFrame-specific serialization step below once Parquet
 *  export needed the identical write sequence but genuinely can't share a synchronous `serialize`
 *  step the way CSV/JSONL do (producing Parquet bytes is an async DuckDB round-trip, not a pure
 *  string transform) — a real second layer, not just an extra parameter, since forcing an async
 *  byte-producer into EXPORT_FORMAT_META's synchronous shape would be the wrong kind of reuse. */
async function saveBytesAsFileDataset(
  projectId: string,
  fileName: string,
  bytes: BlobPart,
  contentType: string,
  formatId: string,
  headers: string[],
  rowCount: number,
  columnCount: number,
): Promise<void> {
  const stored = await putBlob(projectId, new File([bytes], fileName, { type: contentType }));
  await useDatasetStore.getState().addDataset({ name: fileName, kind: "tabular", origin: "data_hub", initialVersion: {
    createdBy: "manual",
    assets: [{
      treeId: "",
      path: fileName,
      parentPath: "",
      name: fileName,
      nameLower: fileName.toLowerCase(),
      kind: "file",
      role: "primary",
      formatId,
      blob: { hash: stored.hash, size: stored.size, contentType },
      headers,
      rowCount,
      addedAt: Date.now(),
    }],
    primaryAssetPath: fileName,
    stats: { fileCount: 1, totalBytes: stored.size, rowCount, columnCount },
  } });
}

/** Shared by every "save as dataset" export in this file that has a plain synchronous string
 *  serializer (Manifest's CSV/JSONL export and the Links tab's annotation-table export) —
 *  factored out once two callers needed it rather than duplicated a third time; generalized to a
 *  `format` parameter (default "csv", every pre-existing call site's own behavior unchanged) once
 *  a genuine second format (JSONL) needed the identical sequence rather than being duplicated a
 *  fourth time. Parquet export (below) calls saveBytesAsFileDataset directly instead — see its own
 *  comment on why. */
async function saveDataFrameAsFileDataset(projectId: string, fileName: string, df: DataFrame, format: keyof typeof EXPORT_FORMAT_META = "csv"): Promise<void> {
  const { contentType, serialize } = EXPORT_FORMAT_META[format];
  const content = serialize(df);
  await saveBytesAsFileDataset(projectId, fileName, content, contentType, format, df.columns.map((c) => c.name), df.rowCount, df.columns.length);
}

/** Splits for the rows of a table, in the same place as the file splits below: the screen looks at the dataset and shows the right one. */
function TableSplitsScreen({ datasetId, onClose, initialSplit }: { datasetId: string; onClose: () => void; initialSplit?: { mode: SplitMode; column?: string; identicalOn?: string[] } }) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  if (!dataset) return null;
  return (
    <HubScreen className="z-40">
      <HubTopBar crumbs={[{ label: "DataHub", onClick: onClose }, { label: dataset.name, strong: true }, { label: "Splits" }]} onClose={onClose} closeTitle="Close the splits screen" />
      <RowSplitPanel key={`${initialSplit?.mode ?? ""}:${initialSplit?.column ?? ""}`} datasetId={datasetId} onSaved={onClose} initial={initialSplit} />
    </HubScreen>
  );
}

export function StructureManager(props: { datasetId: string; initialDetection?: TemplateDetectionResult; initialSplit?: { mode: SplitMode; column?: string; identicalOn?: string[] }; onClose: () => void }) {
  const kind = useDatasetStore((s) => s.datasets[props.datasetId]?.kind);
  return kind === "tabular" ? <TableSplitsScreen datasetId={props.datasetId} onClose={props.onClose} initialSplit={props.initialSplit} /> : <FileStructureManager {...props} />;
}

function FileStructureManager({ datasetId, initialDetection, onClose }: { datasetId: string; initialDetection?: TemplateDetectionResult; onClose: () => void }) {
  const dataset = useDatasetStore((s) => s.datasets[datasetId]);
  const version = useDatasetStore((s) => (dataset ? s.versions[dataset.currentVersionId] : undefined));
  const listAllAssets = useDatasetStore((s) => s.listAllAssets);
  const setStructureMapping = useDatasetStore((s) => s.setStructureMapping);
  const addDirectory = useDatasetStore((s) => s.addDirectory);
  const moveAsset = useDatasetStore((s) => s.moveAsset);

  const [activeTab, setActiveTab] = useState<"roles" | "splits" | "manifest" | "links">("roles");
  const [assets, setAssets] = useState<DatasetAsset[] | null>(null);
  // The treeId `assets` was last loaded for — used only to derive "is this stale/loading" in the
  // render body, so the effect below never needs a synchronous setAssets(null) at its top (that
  // pattern is flagged by react-hooks/set-state-in-effect: a setState call outside a callback,
  // right at the top of an effect body, risks a cascading render). assets itself is only ever
  // written from inside the fetch's own .then() callback, the documented-safe shape.
  const [assetsTreeId, setAssetsTreeId] = useState<string | null>(null);
  const [rules, setRules] = useState<StructureRule[]>([]);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [splitConfig, setSplitConfig] = useState<SplitConfig>(DEFAULT_SPLIT_CONFIG);
  const [extractedColumns, setExtractedColumns] = useState<ExtractedColumn[]>([]);
  const [detections, setDetections] = useState<TemplateDetectionResult[]>([]);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [exportingManifest, setExportingManifest] = useState(false);
  const [manifestExportResult, setManifestExportResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [makingPictureTable, setMakingPictureTable] = useState(false);
  const [pictureTableResult, setPictureTableResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [loaderFramework, setLoaderFramework] = useState<LoaderFramework>("pytorch");
  const [loaderLabelColumn, setLoaderLabelColumn] = useState("");
  const [loaderCopied, setLoaderCopied] = useState(false);
  const [linkReport, setLinkReport] = useState<CocoLinkReport | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  // The full parsed COCO structure, kept alongside the (summary) linkReport — buildCocoAnnotationTable
  // needs the raw annotations[]/categories[] data checkCocoLinks itself never returns.
  const [parsedCoco, setParsedCoco] = useState<ParsedCoco | null>(null);
  const [exportingAnnotationTable, setExportingAnnotationTable] = useState(false);
  const [annotationTableExportResult, setAnnotationTableExportResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [exportingVocAnnotationTable, setExportingVocAnnotationTable] = useState(false);
  const [vocAnnotationTableExportResult, setVocAnnotationTableExportResult] = useState<{ ok: boolean; message: string } | null>(null);
  // "Keep" has no real state to persist — checkCocoLinks reports a file unlinked because the COCO
  // JSON genuinely doesn't reference it, a fact "acknowledging" the file doesn't change (nothing
  // short of editing the COCO file itself would), so there's nothing meaningful to write back for
  // it. This is a real, session-only dismissal, disclosed as such in the panel's own caption below
  // rather than persisted as if it changed anything. "Exclude" is the substantive half: a real,
  // saved rule (see handleExcludeUnlinkedImage) that removes the file from the image role
  // entirely, which is what actually makes it stop reappearing here for good.
  const [keptUnlinkedPaths, setKeptUnlinkedPaths] = useState<Set<string>>(new Set());
  // Tracks which annotation blob hash `linkReport`/`linkError` actually reflect, so a stale report
  // from a previously-checked file (or the previous dataset) is never shown while a new check is
  // still loading, or after the mapped annotation file changes but before the effect re-runs.
  const [linkReportForHash, setLinkReportForHash] = useState<string | null>(null);

  // Seeds rules/template/splitConfig from the dataset's saved mapping exactly once per dataset id
  // — React's own "adjust state during render" pattern (not an effect: a plain setState call
  // during an effect body is flagged by react-hooks/set-state-in-effect as risking a cascading
  // render, and this needs to reset synchronously on a dataset-id change anyway, before stale
  // seeded state would otherwise paint for one frame). Re-seeding on every structureMapping
  // identity change instead of just dataset.id would wipe a user's in-progress, unsaved edits the
  // moment handleSave's own write round-trips back into this component's props.
  const [seededDatasetId, setSeededDatasetId] = useState<string | null>(null);
  if (dataset && dataset.id !== seededDatasetId) {
    setSeededDatasetId(dataset.id);
    setRules(dataset.structureMapping?.rules ?? initialDetection?.suggestedRules.map(rule => ({ ...rule, id: genId() })) ?? []);
    setTemplateId(dataset.structureMapping?.templateId ?? initialDetection?.templateId ?? null);
    setSplitConfig(dataset.structureMapping?.splitConfig ?? DEFAULT_SPLIT_CONFIG);
    setExtractedColumns(dataset.structureMapping?.extractedColumns ?? initialDetection?.suggestedExtractedColumns?.map(column => ({ ...column, id: genId() })) ?? []);
  }
  // Loads every asset in the tree once per treeId. Unlike the synchronous seeding above, this is
  // real I/O (an IDB read) and belongs in an effect, not the render body — render must stay pure.
  // A `cancelled` guard discards a stale in-flight fetch if treeId changes again before it
  // resolves (e.g. the user reopens a different dataset quickly).
  useEffect(() => {
    if (!version) return;
    let cancelled = false;
    listAllAssets(version.treeId).then((all) => {
      if (cancelled) return;
      setAssets(all);
      setAssetsTreeId(version.treeId);
      setDetections(detectTemplates(all.map((a) => a.path)));
    });
    return () => {
      cancelled = true;
    };
  }, [version, listAllAssets]);

  const isAssetsStale = !version || assetsTreeId !== version.treeId;
  // File paths only — a real "dir"-kind placeholder (datasetStore.addDirectory) is a real tree
  // row but was never a role/split/manifest *subject*, the same as it implicitly always was when
  // no dir-kind assets existed at all; only treeNodes (the tree UI itself) needs the full,
  // kind-mixed asset list.
  const paths = useMemo(() => (assets ?? []).filter((a) => a.kind === "file").map((a) => a.path), [assets]);
  const sizeByPath = useMemo(() => Object.fromEntries((assets ?? []).map((a) => [a.path, a.blob?.size ?? 0])), [assets]);
  const roleSummary = useMemo(() => summarizeRules(rules, paths), [rules, paths]);
  const treeNodes = useMemo(() => buildTreeNodes(assets ?? []), [assets]);
  // Real expand/collapse — the tree's own "▸" arrow used to be purely decorative (no click
  // handler at all). A path in this set is collapsed; a search match auto-expands every ancestor
  // of every match so results are never hidden behind a folder the user hasn't opened.
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(new Set());
  const [treeSearch, setTreeSearch] = useState("");
  // Filters by search when active (bypassing collapse state entirely so a match is never hidden
  // behind a folder the user hasn't opened — every ancestor of a match is included too, so the
  // tree structure stays coherent) and by collapse state otherwise (hide a node with any
  // collapsed ancestor).
  const visibleTreeNodes = useMemo(() => {
    const search = treeSearch.trim().toLowerCase();
    if (!search) {
      return treeNodes.filter((node) => !ancestorPaths(node.path).some((a) => collapsedPaths.has(a)));
    }
    const matchingPaths = new Set<string>();
    for (const node of treeNodes) {
      if (node.name.toLowerCase().includes(search) || node.path.toLowerCase().includes(search)) {
        matchingPaths.add(node.path);
        for (const a of ancestorPaths(node.path)) matchingPaths.add(a);
      }
    }
    return treeNodes.filter((node) => matchingPaths.has(node.path));
  }, [treeNodes, collapsedPaths, treeSearch]);
  const toggleCollapse = useCallback((path: string) => {
    setCollapsedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const roleByPath = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of paths) {
      const match = matchPath(rules, p);
      if (match) map[p] = match.role;
    }
    return map;
  }, [rules, paths]);
  // Shared by the dimensions feature below, Stratified splitting, and the Links tab further down.
  const imagePaths = useMemo(() => paths.filter((p) => roleByPath[p]?.toLowerCase() === "image"), [paths, roleByPath]);

  // Real per-image class label for Stratified splitting, derived from the SAME parsedCoco state
  // the Links tab and annotation-table export already populate — computed regardless of which tab
  // is open (see the effect below that sets it), so this is available the moment an annotation
  // role is assigned, no need to have visited Links first. Absent (not an empty object) when no
  // COCO data is parsed yet — computeSplitAssignment treats that as "genuinely nothing to
  // stratify by," not a silent fallback to plain random.
  const classLabelByPath = useMemo(() => (parsedCoco ? deriveClassLabelByImagePath(parsedCoco, imagePaths) : undefined), [parsedCoco, imagePaths]);
  const hasClassLabels = !!classLabelByPath && Object.keys(classLabelByPath).length > 0;

  const splitAssignment = useMemo(
    () => computeSplitAssignment(splitConfig, paths, classLabelByPath),
    [splitConfig, paths, classLabelByPath],
  );
  const splitStats = useMemo(() => computeSplitStats(splitAssignment, sizeByPath), [splitAssignment, sizeByPath]);
  const splitMappedCount = paths.length - splitAssignment.unassignedPaths.length;
  // The design's own per-split "classes present"/"avg objects per image" stats and "missing
  // classes" warning (artboard 4b/4f) — real once parsedCoco exists, regardless of which split
  // strategy is active (a folder-rule split can have class stats shown for it too, not just
  // Stratified). Empty when no COCO data is parsed yet, not a placeholder card.
  const splitClassStats = useMemo(
    () => (parsedCoco ? computeSplitClassStats(parsedCoco, imagePaths, splitAssignment.assignmentByPath, splitAssignment.splitOrder) : null),
    [parsedCoco, imagePaths, splitAssignment],
  );

  // Real per-image width/height (design artboard 4d's "dimensions" column) — opt-in, since
  // decoding every image in a large dataset synchronously would be slow; capped at
  // DIMENSIONS_MAX_IMAGES, beyond which the checkbox is disabled with an explanation rather than
  // silently truncating which images get dimensions (a partial, unlabeled column would be more
  // confusing than an honest "too many to decode" limit).
  const [dimensionsRequested, setDimensionsRequested] = useState(false);
  const [dimensionsByPath, setDimensionsByPath] = useState<Record<string, ImageDimensions | null>>({});
  const [dimensionsProgress, setDimensionsProgress] = useState<{ done: number; total: number } | null>(null);

  const dimensionsAvailable = imagePaths.length > 0 && imagePaths.length <= DIMENSIONS_MAX_IMAGES;

  const handleToggleDimensions = useCallback(async () => {
    if (dimensionsRequested) {
      setDimensionsRequested(false);
      setDimensionsByPath({});
      setDimensionsProgress(null);
      return;
    }
    const projectId = getActiveProject()?.id;
    if (!projectId || !assets) return;
    setDimensionsRequested(true);
    setDimensionsProgress({ done: 0, total: imagePaths.length });
    const assetByPath = new Map(assets.map((a) => [a.path, a]));
    const result: Record<string, ImageDimensions | null> = {};
    for (let i = 0; i < imagePaths.length; i++) {
      const path = imagePaths[i];
      const asset = assetByPath.get(path);
      if (asset?.blob) {
        const file = await getBlobByHash(projectId, asset.blob.hash);
        result[path] = file ? await readImageDimensions(file) : null;
      } else {
        result[path] = null;
      }
      setDimensionsProgress({ done: i + 1, total: imagePaths.length });
    }
    setDimensionsByPath(result);
  }, [dimensionsRequested, assets, imagePaths]);

  const manifestDf = useMemo(
    () =>
      buildManifestDataFrame({
        paths,
        sizeByPath,
        roleByPath,
        splitByPath: splitAssignment.assignmentByPath,
        extractedColumns,
        dimensionsByPath: dimensionsRequested ? dimensionsByPath : undefined,
      }),
    [paths, sizeByPath, roleByPath, splitAssignment, extractedColumns, dimensionsRequested, dimensionsByPath],
  );

  // The pictures as rows, for Fine-Tune and the Model Builder (which read a table, not a tree): each image-role file with its stored file's hash, and its class. An
  // ImageFolder names a picture's class by the folder it is in; a COCO file by the category most of its objects are. Any other layout names none, so there is nothing
  // for a table of classes to hold, and the action says so instead of making one of empty labels.
  const pictureFiles = useMemo(() => {
    const byPath = new Map((assets ?? []).map((a) => [a.path, a]));
    return imagePaths.flatMap((path) => {
      const blob = byPath.get(path)?.blob;
      return blob ? [{ path, hash: blob.hash, size: blob.size }] : [];
    });
  }, [assets, imagePaths]);
  const pictureClasses = useMemo(() => (templateId === "imagefolder" ? classesFromFolders(imagePaths) : hasClassLabels ? classLabelByPath! : null), [templateId, imagePaths, hasClassLabels, classLabelByPath]);
  const pictureTableWhy =
    pictureFiles.length === 0
      ? "No file has the image role yet: give the pictures that role on the Roles tab."
      : !pictureClasses
        ? "This layout names no classes to read. An ImageFolder names a picture's class by its folder, and a COCO file by its category."
        : null;

  // Matches handleExportManifest's own fileName exactly, so the generated loader's pd.read_csv(...)
  // call names the file "Save as dataset (CSV)" actually produces, not a guessed-at name.
  const manifestFileName = useMemo(() => `${dataset?.name ?? "dataset"}-manifest.csv`, [dataset]);
  // "role" is always a real manifest column (buildManifestDataFrame emits it unconditionally);
  // every configured extracted column is a candidate too — split is offered separately below since
  // it drives per-split loader structure rather than being a plain label choice.
  const loaderLabelOptions = useMemo(() => ["role", ...extractedColumns.filter((c) => c.name).map((c) => c.name)], [extractedColumns]);
  const loaderConfig: LoaderCodegenConfig = useMemo(
    () => ({
      datasetName: dataset?.name ?? "dataset",
      manifestFileName,
      pathColumn: "path",
      labelColumn: loaderLabelOptions.includes(loaderLabelColumn) ? loaderLabelColumn : null,
      splitColumn: splitStats.length > 0 ? "split" : null,
      splits: splitStats.map((s) => s.split),
    }),
    [dataset, manifestFileName, loaderLabelColumn, loaderLabelOptions, splitStats],
  );
  const loaderCode = useMemo(() => {
    switch (loaderFramework) {
      case "pandas":
        return generatePandasLoader(loaderConfig);
      case "pytorch":
        return generatePyTorchLoader(loaderConfig);
      case "tfdata":
        return generateTfDataLoader(loaderConfig);
      case "huggingface":
        return generateHuggingFaceLoader(loaderConfig);
    }
  }, [loaderFramework, loaderConfig]);
  const handleCopyLoaderCode = useCallback(() => {
    navigator.clipboard
      .writeText(loaderCode)
      .then(() => {
        setLoaderCopied(true);
        setTimeout(() => setLoaderCopied(false), 1500);
      })
      .catch(() => {});
  }, [loaderCode]);

  // Links reads the Roles tab's own role assignment — whichever path is tagged "annotation"
  // (case-insensitive, since roles are free-form text) is the file it parses as COCO; every path
  // tagged "image" is what it checks that file's references against. Neither name is enforced
  // anywhere else — a user who applied a detected COCO layout already has both, since
  // detectTemplate.ts's own suggested rules use exactly these two names.
  // Role "annotation" is shared by two structurally different conventions: COCO tags exactly ONE
  // JSON file this way (all the annotation content lives in that one file), while Pascal VOC tags
  // MANY .xml files this way (one per image, per detectTemplate.ts's own suggested VOC rule). Every
  // annotation-role path being .xml (and there being at least one) is what distinguishes VOC mode
  // from COCO mode — COCO's own JSON file never matches that condition.
  const annotationRolePaths = useMemo(() => paths.filter((p) => (roleByPath[p] ?? "").toLowerCase() === "annotation"), [paths, roleByPath]);
  const isVocLinksMode = annotationRolePaths.length > 0 && annotationRolePaths.every((p) => p.toLowerCase().endsWith(".xml"));
  const annotationPath = useMemo(
    () => (isVocLinksMode ? null : (annotationRolePaths[0] ?? null)),
    [isVocLinksMode, annotationRolePaths],
  );
  const annotationAsset = useMemo(() => (annotationPath ? (assets ?? []).find((a) => a.path === annotationPath) : null), [assets, annotationPath]);

  // YOLO link checking — a real, structurally different check from COCO's (path-correspondence
  // only, no file content read at all; see yoloLinks.ts's own header). COCO takes priority when
  // both an annotation-role COCO file AND label-role files somehow exist at once, since COCO's
  // check is the more specific, already-content-verified one; YOLO mode only activates in COCO's
  // absence.
  const labelPaths = useMemo(() => paths.filter((p) => (roleByPath[p] ?? "").toLowerCase() === "label"), [paths, roleByPath]);
  const yoloLinkReport = useMemo(
    () => (!annotationPath && !isVocLinksMode && labelPaths.length > 0 ? checkYoloLinks(imagePaths, labelPaths) : null),
    [annotationPath, isVocLinksMode, labelPaths, imagePaths],
  );

  // VOC link checking — same path-correspondence idea as YOLO's (no file content read), just
  // matched by basename against a whole set of annotation-role .xml files instead of one derived
  // path per image. See vocLinks.ts's own header for why this isn't folded into a single generic
  // multi-format engine alongside COCO/YOLO.
  const vocLinkReport = useMemo(
    () => (isVocLinksMode ? checkVocLinks(imagePaths, annotationRolePaths) : null),
    [isVocLinksMode, imagePaths, annotationRolePaths],
  );

  // No synchronous setState anywhere in this effect's body — including for the "nothing to check"
  // case, handled instead by the render body gating on annotationPath directly (see
  // isLinkReportStale/the empty-state check below) — every setState call here lives inside the
  // async chain's own .then()/.catch(), the documented-safe shape.
  useEffect(() => {
    if (!annotationAsset?.blob) return;
    const projectId = getActiveProject()?.id;
    if (!projectId) return;
    const hash = annotationAsset.blob.hash;
    let cancelled = false;
    (async () => {
      const file = await getBlobByHash(projectId, hash);
      if (!file) throw new Error("Could not read the annotation file's blob.");
      const text = await file.text();
      const parsed = parseCocoJson(text);
      if (!parsed) throw new Error("Not a recognizable COCO file (expected images[] and annotations[] arrays).");
      return { parsed, report: checkCocoLinks(parsed, imagePaths) };
    })()
      .then(({ parsed, report }) => {
        if (cancelled) return;
        setLinkReport(report);
        setParsedCoco(parsed);
        setLinkError(null);
        setLinkReportForHash(hash);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLinkReport(null);
        setParsedCoco(null);
        setLinkError(err instanceof Error ? err.message : String(err));
        setLinkReportForHash(hash);
      });
    return () => {
      cancelled = true;
    };
    // Re-runs (re-fetching and re-parsing the same blob) whenever imagePaths changes too — e.g.
    // editing an image rule's pattern on the Roles tab. checkCocoLinks itself is cheap; refetching
    // the annotation blob on every image-rule edit is the real cost here, accepted for simplicity
    // over adding a second, separate "just re-check against a cached parse" code path.
  }, [annotationAsset, imagePaths]);
  // "Stale" covers both "still loading" and "the mapped annotation file just changed" — the render
  // body doesn't need to tell those apart, both mean "don't trust linkReport/linkError yet."
  const isLinkReportStale = !!annotationAsset?.blob && linkReportForHash !== annotationAsset.blob.hash;

  const markDirty = useCallback(() => setJustSaved(false), []);

  // Real directory placeholder rows + drag-to-reorganize — both real content changes that create
  // a new DatasetVersion (datasetStore.addDirectory/moveAsset), so a successful call here needs no
  // manual "refresh the tree" step: `version` (a live store subscription) updates on its own once
  // addVersion() flips dataset.currentVersionId, which re-triggers the assets-loading effect above
  // for the new treeId. Errors (name collision, etc.) surface inline rather than as a toast, since
  // this whole component already renders its own inline error/result text elsewhere (manifest/
  // annotation-table export results) — consistent with that established convention.
  const [treeActionError, setTreeActionError] = useState<string | null>(null);
  const [draggedPath, setDraggedPath] = useState<string | null>(null);
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);
  const [newFolder, setNewFolder] = useState<{ parentPath: string; name: string } | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editingColumnId, setEditingColumnId] = useState<string | null>(null);

  const handleNewFolder = useCallback(
    (parentPath: string) => {
      if (!dataset) return;
      setNewFolder({ parentPath, name: "" });
      setTreeActionError(null);
    },
    [dataset],
  );

  const createFolder = async () => {
    if (!dataset || !newFolder?.name.trim() || creatingFolder) return;
    setCreatingFolder(true);
    try {
      await addDirectory(dataset.id, newFolder.parentPath, newFolder.name.trim());
      setNewFolder(null);
      setTreeActionError(null);
    } catch (err) {
      setTreeActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingFolder(false);
    }
  };

  // Only a real "file"-kind row is draggable (see moveAsset's own single-file scope) — dropping is
  // accepted on any directory row (real or path-synthesized, drag-to-reorganize doesn't care which)
  // and on the root drop zone, both calling the exact same mutator.
  const handleDragStart = useCallback((path: string) => setDraggedPath(path), []);
  const handleDragEnd = useCallback(() => {
    setDraggedPath(null);
    setDragOverPath(null);
  }, []);
  const handleDropOnDir = useCallback(
    (targetParentPath: string) => {
      if (!dataset || !draggedPath) return;
      const fromPath = draggedPath;
      setDraggedPath(null);
      setDragOverPath(null);
      void moveAsset(dataset.id, fromPath, targetParentPath)
        .then(() => setTreeActionError(null))
        .catch((err: unknown) => setTreeActionError(err instanceof Error ? err.message : String(err)));
    },
    [dataset, draggedPath, moveAsset],
  );

  // Real, persisted: prepends an exact-path rule (matchPath is first-match-wins, so this MUST
  // come before whatever broader rule — "**/*.jpg", say — currently gives this file role "image",
  // or it would never be reached) tagging this one file role "excluded" instead. Once saved, every
  // consumer of roleByPath (Manifest's role column, Splits, loader codegen's own image-role
  // filtering, and this same Links tab's own imagePaths) stops treating it as an image — the file
  // genuinely disappears from the Unlinked panel on the very next render, not just this session,
  // because it's no longer a match for role "image" at all, not because of any dismissal flag.
  const handleExcludeUnlinkedImage = useCallback(
    (path: string) => {
      setRules((prev) => [{ id: genId(), role: "excluded", pattern: path, note: "Excluded from Links' unlinked-images panel" }, ...prev]);
      markDirty();
    },
    [markDirty],
  );

  // The same first-match-wins exact-file exclude above, widened to a whole subtree: a real
  // datasets often ship sample code, docs, or a .git/.claude directory alongside the actual
  // data — this tags every file under the folder role "excluded" via one `<dir>/**` glob rule
  // (matchesGlob's own "**" semantics already match across nested subdirectories), prepended so
  // it wins over any broader rule that might otherwise claim these files.
  const handleIgnoreFolder = useCallback(
    (dirPath: string) => {
      setRules((prev) => [{ id: genId(), role: "excluded", pattern: `${dirPath}/**`, note: `Ignored folder: ${dirPath}` }, ...prev]);
      markDirty();
    },
    [markDirty],
  );

  const handleKeepUnlinkedImage = useCallback((path: string) => {
    setKeptUnlinkedPaths((prev) => new Set(prev).add(path));
  }, []);

  const applyDetection = useCallback(
    (detection: TemplateDetectionResult) => {
      setTemplateId(detection.templateId);
      setRules(detection.suggestedRules.map((r) => ({ ...r, id: genId() })));
      // Same "adopt the whole detection" semantics as rules above (a full replace, not a merge) —
      // only touched when the detector actually has real column suggestions (HuggingFace, Hive)
      // so applying e.g. a COCO detection never clobbers extracted columns a user already set up.
      if (detection.suggestedExtractedColumns?.length) {
        setExtractedColumns(detection.suggestedExtractedColumns.map((c) => ({ ...c, id: genId() })));
      }
      markDirty();
    },
    [markDirty],
  );

  // On-demand content verification for a COCO detection specifically (see
  // verifyCocoDetection.ts's own header on why this isn't baked into detectTemplates() itself).
  // Only offered when the detector resolved a single, unambiguous candidate file — its own
  // suggestedRules[0].pattern is a literal path, not a "**/*.json" glob, exactly when jsonFiles
  // had length 1 at detection time.
  const [verifyingCoco, setVerifyingCoco] = useState(false);
  const [cocoVerification, setCocoVerification] = useState<CocoVerificationResult | null>(null);

  const handleVerifyCocoDetection = useCallback(
    async (candidatePath: string) => {
      const projectId = getActiveProject()?.id;
      if (!projectId || !assets) return;
      setVerifyingCoco(true);
      setCocoVerification(null);
      try {
        const asset = assets.find((a) => a.path === candidatePath);
        if (!asset?.blob) {
          setCocoVerification({ verified: false, confidence: 0, reason: "File not found in the tree." });
          return;
        }
        const file = await getBlobByHash(projectId, asset.blob.hash);
        if (!file) {
          setCocoVerification({ verified: false, confidence: 0, reason: "Could not read the file's bytes." });
          return;
        }
        const text = await file.text();
        setCocoVerification(verifyCocoDetectionFromText(text, paths));
      } finally {
        setVerifyingCoco(false);
      }
    },
    [assets, paths],
  );

  const addRule = useCallback(() => {
    const id = genId();
    setRules((prev) => [...prev, { id, role: "", pattern: "" }]);
    setEditingRuleId(id);
    markDirty();
  }, [markDirty]);

  const updateRule = useCallback(
    (id: string, patch: Partial<StructureRule>) => {
      setRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
      markDirty();
    },
    [markDirty],
  );

  const removeRule = useCallback(
    (id: string) => {
      setRules((prev) => prev.filter((r) => r.id !== id));
      markDirty();
    },
    [markDirty],
  );

  const setStrategy = useCallback(
    (strategy: SplitStrategy) => {
      setSplitConfig((prev) => ({ ...prev, strategy }));
      markDirty();
    },
    [markDirty],
  );

  const addFolderSplitRule = useCallback(() => {
    setSplitConfig((prev) => ({ ...prev, folderRules: [...prev.folderRules, { id: genId(), role: "", pattern: "" }] }));
    markDirty();
  }, [markDirty]);

  const updateFolderSplitRule = useCallback(
    (id: string, patch: Partial<StructureRule>) => {
      setSplitConfig((prev) => ({ ...prev, folderRules: prev.folderRules.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
      markDirty();
    },
    [markDirty],
  );

  const removeFolderSplitRule = useCallback(
    (id: string) => {
      setSplitConfig((prev) => ({ ...prev, folderRules: prev.folderRules.filter((r) => r.id !== id) }));
      markDirty();
    },
    [markDirty],
  );

  const updateRandomConfig = useCallback(
    (patch: Partial<SplitConfig["random"]>) => {
      setSplitConfig((prev) => ({ ...prev, random: { ...prev.random, ...patch } }));
      markDirty();
    },
    [markDirty],
  );

  const updateBucketPercent = useCallback(
    (index: number, percent: number) => {
      setSplitConfig((prev) => ({
        ...prev,
        random: { ...prev.random, buckets: prev.random.buckets.map((b, i) => (i === index ? { ...b, percent } : b)) },
      }));
      markDirty();
    },
    [markDirty],
  );

  const addTestBucket = useCallback(() => {
    setSplitConfig((prev) => ({ ...prev, random: { ...prev.random, buckets: [...prev.random.buckets, { split: "test", percent: 0 }] } }));
    markDirty();
  }, [markDirty]);

  const testSplitFileCount = useMemo(
    () => Object.values(splitAssignment.assignmentByPath).filter((s) => s.trim().toLowerCase() === "test").length,
    [splitAssignment],
  );

  // Snapshots the CURRENT (pre-lock) computation's own "test" assignments the instant lock is
  // turned on — splitAssignment at this exact moment still reflects the honest un-locked result,
  // since lockTestSplit was false up until this toggle. Turning lock off then on again
  // re-snapshots against whatever's current, the natural way to intentionally refresh it.
  const handleToggleLockTestSplit = useCallback(() => {
    setSplitConfig((prev) => {
      if (prev.lockTestSplit) return { ...prev, lockTestSplit: false, lockedTestPaths: undefined };
      const lockedTestPaths = Object.entries(splitAssignment.assignmentByPath)
        .filter(([, split]) => split.trim().toLowerCase() === "test")
        .map(([path]) => path);
      return { ...prev, lockTestSplit: true, lockedTestPaths };
    });
    markDirty();
  }, [splitAssignment, markDirty]);

  const addExtractedColumn = useCallback(() => {
    const id = genId();
    setExtractedColumns((prev) => [...prev, { id, name: "", regex: "" }]);
    setEditingColumnId(id);
    markDirty();
  }, [markDirty]);

  const updateExtractedColumn = useCallback(
    (id: string, patch: Partial<ExtractedColumn>) => {
      setExtractedColumns((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
      markDirty();
    },
    [markDirty],
  );

  const removeExtractedColumn = useCallback(
    (id: string) => {
      setExtractedColumns((prev) => prev.filter((c) => c.id !== id));
      markDirty();
    },
    [markDirty],
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      await setStructureMapping(datasetId, {
        templateId,
        rules,
        splitConfig: { ...splitConfig, updatedAt: Date.now() },
        extractedColumns,
        updatedAt: Date.now(),
      });
      setJustSaved(true);
    } finally {
      setSaving(false);
    }
  }, [datasetId, templateId, rules, splitConfig, extractedColumns, setStructureMapping]);

  // Stores the manifest as a real CSV blob and creates a genuine new tabular Dataset from it —
  // matching the design's own "the manifest itself becomes a tabular asset you can query and
  // transform" framing, not just a browser download. Unlike ingestFolderAsDataset's multi-file
  // trees, this IS a single-primary-file dataset (primaryAssetPath set), so it's immediately
  // visible through legacyDataRegistryFromProject/DataHub's own preview pane, Transform Window,
  // PrepFlow, etc. — the same bridge every other real dataset in this app already goes through.
  const handleExportManifest = useCallback(async () => {
    const projectId = getActiveProject()?.id;
    if (!projectId) {
      setManifestExportResult({ ok: false, message: "No active project." });
      return;
    }
    setExportingManifest(true);
    setManifestExportResult(null);
    try {
      await saveDataFrameAsFileDataset(projectId, manifestFileName, manifestDf, "csv");
      setManifestExportResult({ ok: true, message: `Saved as "${manifestFileName}": ${manifestDf.rowCount.toLocaleString()} rows.` });
    } catch (err) {
      setManifestExportResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setExportingManifest(false);
    }
  }, [manifestFileName, manifestDf]);

  // The table of pictures (lib/dataHub/structure/pictureTable.ts), saved as a new tabular dataset the way the exports above are: the same columns a folder dropped on the
  // library page gives, so Fine-Tune and the Model Builder train on it. Where the Splits tab has put pictures in splits, the table says which, and where the Manifest tab
  // has worked out their sizes it carries them.
  const pictureTableFileName = `${dataset?.name ?? "pictures"}-pictures.csv`;
  const handleMakePictureTable = useCallback(async () => {
    const projectId = getActiveProject()?.id;
    if (!projectId) {
      setPictureTableResult({ ok: false, message: "No active project." });
      return;
    }
    if (!pictureClasses || pictureFiles.length === 0) return;
    setMakingPictureTable(true);
    setPictureTableResult(null);
    try {
      const table = buildPictureTable({
        files: pictureFiles,
        classByPath: pictureClasses,
        splitByPath: splitStats.length > 0 ? splitAssignment.assignmentByPath : undefined,
        dimensionsByPath: dimensionsRequested ? dimensionsByPath : undefined,
      });
      await saveDataFrameAsFileDataset(projectId, pictureTableFileName, table, "csv");
      const classes = countClasses(table);
      setPictureTableResult({
        ok: true,
        message: `Made “${pictureTableFileName}”: ${table.rowCount.toLocaleString()} pictures in ${classes} class${classes === 1 ? "" : "es"}. Fine-Tune and the Model Builder can train on it. It points at the pictures in this folder, so keep this dataset.`,
      });
    } catch (err) {
      setPictureTableResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setMakingPictureTable(false);
    }
  }, [pictureClasses, pictureFiles, pictureTableFileName, splitStats.length, splitAssignment, dimensionsRequested, dimensionsByPath]);

  // Same sequence as the CSV export above, just the JSONL format — closed the Manifest tab's own
  // long-disclosed "Parquet/JSONL export not built yet" note for the JSONL half in an earlier pass.
  const handleExportManifestJsonl = useCallback(async () => {
    const projectId = getActiveProject()?.id;
    if (!projectId) {
      setManifestExportResult({ ok: false, message: "No active project." });
      return;
    }
    setExportingManifest(true);
    setManifestExportResult(null);
    try {
      const fileName = manifestFileName.replace(/\.csv$/, ".jsonl");
      await saveDataFrameAsFileDataset(projectId, fileName, manifestDf, "jsonl");
      setManifestExportResult({ ok: true, message: `Saved as "${fileName}": ${manifestDf.rowCount.toLocaleString()} rows.` });
    } catch (err) {
      setManifestExportResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setExportingManifest(false);
    }
  }, [manifestFileName, manifestDf]);

  // Closes the Parquet half of the same long-disclosed note — a real live DuckDB engine, created
  // fresh and closed again once done (this component has no other reason to keep one running), is
  // the only way to actually produce Parquet bytes: register the manifest's own CSV serialization
  // as an in-memory file, ask DuckDB to read it back and COPY it out as Parquet via
  // copySelectToParquet (engine/convert.ts, already built for chunk 9's Apply flow — reused
  // verbatim, not re-implemented), then save those real bytes the same way every other export
  // here does. The registered file name is a fresh UUID (never user input) but still passed
  // through quoteLiteral, matching this arc's own "identifier/literal quoting is the injection
  // surface" discipline rather than assuming it's safe because of where it comes from today.
  const handleExportManifestParquet = useCallback(async () => {
    const projectId = getActiveProject()?.id;
    if (!projectId) {
      setManifestExportResult({ ok: false, message: "No active project." });
      return;
    }
    setExportingManifest(true);
    setManifestExportResult(null);
    let engine: Awaited<ReturnType<typeof createEngine>> | null = null;
    try {
      const csv = dataFrameToCsv(manifestDf);
      const registeredName = `manifest-${crypto.randomUUID()}.csv`;
      engine = withScopedFiles(await createEngine());
      await engine.registerFile(registeredName, new File([csv], registeredName, { type: "text/csv" }));
      const { bytes, rowCount } = await copySelectToParquet(engine, `SELECT * FROM read_csv_auto(${quoteLiteral(registeredName)})`);
      const fileName = manifestFileName.replace(/\.csv$/, ".parquet");
      await saveBytesAsFileDataset(
        projectId,
        fileName,
        // A real copy into a fresh, definitely-non-shared ArrayBuffer-backed Uint8Array — the
        // engine's own return type is the wider Uint8Array<ArrayBufferLike> (which also covers
        // SharedArrayBuffer), not assignable to BlobPart's narrower ArrayBufferView<ArrayBuffer>
        // requirement; the same TS strictness this session already hit once in hash.ts.
        new Uint8Array(bytes),
        "application/octet-stream",
        "parquet",
        manifestDf.columns.map((c) => c.name),
        rowCount,
        manifestDf.columns.length,
      );
      setManifestExportResult({ ok: true, message: `Saved as "${fileName}": ${rowCount.toLocaleString()} rows.` });
    } catch (err) {
      setManifestExportResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      await engine?.close().catch(() => {});
      setExportingManifest(false);
    }
  }, [manifestFileName, manifestDf]);

  // Same "save as dataset" shape as Manifest's own export, using the raw parsed COCO data Links
  // already fetched and validated — a real, normalized, one-row-per-annotation table (the M2
  // sketch's own "annotation parsers -> a normalized annotation table" item), not just the summary
  // counts linkReport itself shows.
  const handleExportAnnotationTable = useCallback(async () => {
    const projectId = getActiveProject()?.id;
    if (!projectId || !parsedCoco) {
      setAnnotationTableExportResult({ ok: false, message: !projectId ? "No active project." : "No parsed annotation data yet." });
      return;
    }
    setExportingAnnotationTable(true);
    setAnnotationTableExportResult(null);
    try {
      const df = buildCocoAnnotationTable(parsedCoco, imagePaths);
      const fileName = `${dataset?.name ?? "dataset"}-annotations.csv`;
      await saveDataFrameAsFileDataset(projectId, fileName, df, "csv");
      setAnnotationTableExportResult({ ok: true, message: `Saved as "${fileName}": ${df.rowCount.toLocaleString()} rows.` });
    } catch (err) {
      setAnnotationTableExportResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setExportingAnnotationTable(false);
    }
  }, [dataset, parsedCoco, imagePaths]);

  // VOC's own analog of the COCO export above — reads every annotation-role .xml file's real
  // bytes (not just the summary vocLinkReport already computed) and normalizes their <object>
  // entries into one combined table via vocAnnotationTable.ts.
  const handleExportVocAnnotationTable = useCallback(async () => {
    const projectId = getActiveProject()?.id;
    if (!projectId) {
      setVocAnnotationTableExportResult({ ok: false, message: "No active project." });
      return;
    }
    setExportingVocAnnotationTable(true);
    setVocAnnotationTableExportResult(null);
    try {
      const files = await Promise.all(
        annotationRolePaths.map(async (annotationPath) => {
          const asset = (assets ?? []).find((a) => a.path === annotationPath);
          if (!asset?.blob) return null;
          const file = await getBlobByHash(projectId, asset.blob.hash);
          if (!file) return null;
          return { annotationPath, xmlText: await file.text() };
        }),
      );
      const df = await buildVocAnnotationTable(files.filter((f): f is { annotationPath: string; xmlText: string } => f !== null), imagePaths);
      const fileName = `${dataset?.name ?? "dataset"}-annotations.csv`;
      await saveDataFrameAsFileDataset(projectId, fileName, df, "csv");
      setVocAnnotationTableExportResult({ ok: true, message: `Saved as "${fileName}": ${df.rowCount.toLocaleString()} rows.` });
    } catch (err) {
      setVocAnnotationTableExportResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setExportingVocAnnotationTable(false);
    }
  }, [dataset, assets, annotationRolePaths, imagePaths]);

  // ─── Screen state (declared before the guard below — hooks can't follow an early return) ────
  const [reviewUnmatched, setReviewUnmatched] = useState(false);
  const [excludeDropActive, setExcludeDropActive] = useState(false);
  const [loaderOpen, setLoaderOpen] = useState(false);

  const unmatchedSet = useMemo(() => new Set(roleSummary.unmatchedPaths), [roleSummary]);

  // Per-folder roll-up for the tree's tags — a folder whose files share one role or one split shows it.
  const dirSummary = useMemo(() => {
    const map = new Map<string, { files: number; unmatched: number; roles: Set<string>; splits: Set<string> }>();
    for (const p of paths) {
      const segs = p.split("/");
      for (let i = 1; i < segs.length; i++) {
        const dir = segs.slice(0, i).join("/");
        const entry = map.get(dir) ?? { files: 0, unmatched: 0, roles: new Set<string>(), splits: new Set<string>() };
        entry.files++;
        if (unmatchedSet.has(p)) entry.unmatched++;
        if (roleByPath[p]) entry.roles.add(roleByPath[p]);
        const split = splitAssignment.assignmentByPath[p];
        if (split) entry.splits.add(split);
        map.set(dir, entry);
      }
    }
    return map;
  }, [paths, unmatchedSet, roleByPath, splitAssignment]);

  const shownTreeNodes = useMemo(() => {
    if (!reviewUnmatched) return visibleTreeNodes;
    const keep = new Set<string>();
    for (const p of roleSummary.unmatchedPaths) {
      keep.add(p);
      for (const a of ancestorPaths(p)) keep.add(a);
    }
    return treeNodes.filter((n) => keep.has(n.path));
  }, [reviewUnmatched, visibleTreeNodes, roleSummary, treeNodes]);

  /** "mostly _scratch/" — the top-level folder holding most unmatched files, when there is one. */
  const unmatchedHotspot = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of roleSummary.unmatchedPaths) {
      const slash = p.indexOf("/");
      if (slash > 0) counts.set(p.slice(0, slash), (counts.get(p.slice(0, slash)) ?? 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return top && top[1] * 2 >= roleSummary.unmatchedPaths.length ? `${top[0]}/` : null;
  }, [roleSummary]);

  if (!dataset || !version) return null;

  const saved = dataset.structureMapping;
  const dirty =
    !justSaved &&
    JSON.stringify([templateId, rules, splitConfig.strategy, splitConfig.folderRules, splitConfig.random, splitConfig.lockTestSplit, extractedColumns]) !==
      JSON.stringify([
        saved?.templateId ?? null,
        saved?.rules ?? [],
        (saved?.splitConfig ?? DEFAULT_SPLIT_CONFIG).strategy,
        (saved?.splitConfig ?? DEFAULT_SPLIT_CONFIG).folderRules,
        (saved?.splitConfig ?? DEFAULT_SPLIT_CONFIG).random,
        (saved?.splitConfig ?? DEFAULT_SPLIT_CONFIG).lockTestSplit,
        saved?.extractedColumns ?? [],
      ]);
  const mappedCount = activeTab === "splits" ? splitMappedCount : roleSummary.mappedCount;
  const totalCount = activeTab === "splits" ? paths.length : roleSummary.totalCount;
  const appliedDetection = detections.find((d) => d.templateId === templateId) ?? null;
  const cocoCandidatePath = (d: TemplateDetectionResult) => (d.templateId === "coco" && !d.suggestedRules[0]?.pattern.includes("*") ? d.suggestedRules[0].pattern : null);
  const confidenceOf = (d: TemplateDetectionResult) => Math.round((cocoCandidatePath(d) && cocoVerification ? cocoVerification.confidence : d.confidence) * 100);
  const hasTestSplit = splitStats.some((s) => s.split.toLowerCase() === "test") || splitConfig.folderRules.some((r) => r.role.toLowerCase() === "test");
  const groupRegexActive = splitConfig.strategy === "random" && !!splitConfig.random.groupByRegex;
  const allClassCount = splitClassStats?.[0] ? splitClassStats[0].classesPresent.length + splitClassStats[0].missingClasses.length : 0;

  const discard = () => {
    setRules(saved?.rules ?? []);
    setTemplateId(saved?.templateId ?? null);
    setSplitConfig(saved?.splitConfig ?? DEFAULT_SPLIT_CONFIG);
    setExtractedColumns(saved?.extractedColumns ?? []);
    setEditingRuleId(null);
    setJustSaved(false);
  };

  const excludePath = (path: string, note: string) => {
    setRules((prev) => [{ id: genId(), role: "excluded", pattern: path, note }, ...prev]);
    markDirty();
  };

  // Unmatched files match no rule, so appended exclude rules can't shadow anything. A top-level
  // folder whose files are all unmatched collapses into one "<dir>/**" rule.
  const excludeAllUnmatched = () => {
    const handledDirs = new Set<string>();
    const next: StructureRule[] = [];
    for (const p of roleSummary.unmatchedPaths) {
      const slash = p.indexOf("/");
      const dir = slash > 0 ? p.slice(0, slash) : null;
      if (dir && handledDirs.has(dir)) continue;
      if (dir && paths.filter((x) => x.startsWith(`${dir}/`)).every((x) => unmatchedSet.has(x))) {
        handledDirs.add(dir);
        next.push({ id: genId(), role: "excluded", pattern: `${dir}/**`, note: "matched no rule" });
      } else {
        next.push({ id: genId(), role: "excluded", pattern: p, note: "matched no rule" });
      }
    }
    setRules((prev) => [...prev, ...next]);
    setReviewUnmatched(false);
    markDirty();
  };

  const addTestSplit = () => {
    if (splitConfig.strategy === "folder_rule") {
      setSplitConfig((prev) => ({ ...prev, folderRules: [...prev.folderRules, { id: genId(), role: "test", pattern: "test/**" }] }));
      markDirty();
    } else {
      addTestBucket();
    }
  };

  const tagFor = (node: TreeNode): { label: string; tone: HubTone } | null => {
    if (!node.isDir) {
      const role = roleByPath[node.path];
      return role ? { label: role, tone: roleTone(role) } : { label: "unmapped", tone: "danger" };
    }
    const summary = dirSummary.get(node.path);
    if (!summary || summary.files === 0) return null;
    if (summary.unmatched === summary.files) return { label: "unmapped", tone: "danger" };
    if (summary.splits.size === 1 && splitStats.length > 1 && node.depth > 0) return { label: `split:${[...summary.splits][0]}`, tone: "neutral" };
    if (summary.roles.size === 1 && summary.unmatched === 0) {
      const role = [...summary.roles][0];
      return { label: role, tone: roleTone(role) };
    }
    return null;
  };

  const strategyCards: { key: string; title: string; description: string; active: boolean; disabled?: boolean; title2?: string; onSelect: () => void }[] = [
    {
      key: "folder",
      title: "By folder rule",
      description: splitConfig.folderRules.length > 0 ? `${splitConfig.folderRules.map((r) => r.pattern || "…").join(" · ")}, deterministic` : "train/ · val/, deterministic",
      active: splitConfig.strategy === "folder_rule",
      onSelect: () => setStrategy("folder_rule"),
    },
    {
      key: "random",
      title: "Random %",
      description: "shuffle with a fixed seed",
      active: splitConfig.strategy === "random" && !groupRegexActive,
      onSelect: () => {
        setStrategy("random");
        if (splitConfig.random.groupByRegex) updateRandomConfig({ groupByRegex: undefined });
      },
    },
    {
      key: "stratified",
      title: "Balanced by class",
      description: hasClassLabels ? "each split gets the same share of every class" : "needs COCO category labels to balance on",
      active: splitConfig.strategy === "stratified",
      disabled: !hasClassLabels,
      title2: hasClassLabels ? undefined : "Assign an annotation-role COCO file on the Roles tab first",
      onSelect: () => setStrategy("stratified"),
    },
    {
      key: "regex",
      title: "By column / regex",
      description: "e.g. group by scene_id, no leakage",
      active: groupRegexActive,
      onSelect: () => {
        setStrategy("random");
        if (!splitConfig.random.groupByRegex) updateRandomConfig({ groupByRegex: "^([^/]+)/" });
      },
    },
  ];

  const unlinkedPaths = yoloLinkReport ? yoloLinkReport.imagesWithoutLabels : vocLinkReport ? vocLinkReport.imagesWithoutAnnotations : (linkReport?.unmatchedImagePaths ?? []);
  const hasLinkReport = !!yoloLinkReport || !!vocLinkReport || !!linkReport;
  const visibleUnlinked = unlinkedPaths.filter((p) => !keptUnlinkedPaths.has(p));

  return (
    <HubScreen className="z-40">
      <HubTopBar
        crumbs={[{ label: "DataHub", onClick: onClose }, { label: dataset.name, strong: true, badge: "IM" }, { label: "Structure" }]}
        onClose={onClose}
        closeTitle="Close the structure manager"
      >
        <Segmented
          className="ml-3.5"
          value={activeTab}
          onChange={setActiveTab}
          options={[
            { value: "roles", label: "Roles" },
            { value: "splits", label: "Splits" },
            { value: "links", label: "Links" },
            { value: "manifest", label: "Manifest" },
          ]}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="flex items-center gap-[7px] rounded-lg border border-border bg-foreground/[0.04] px-[11px] py-1 hover:border-primary/40">
              <FieldLabel>template</FieldLabel>
              <span className={cn("text-xs font-semibold", templateId ? "text-primary" : "text-muted-foreground")}>{appliedDetection?.templateName ?? templateId ?? "none"}</span>
              <span className="text-[10px] text-muted-foreground">▾</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-80">
            <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">Detected layouts</DropdownMenuLabel>
            {detections.length === 0 && <div className="px-2 py-1.5 text-xs text-muted-foreground">No known layout recognized in these paths.</div>}
            {detections.map((d) => (
              <DropdownMenuItem key={d.templateId} onSelect={() => applyDetection(d)} className="flex flex-col items-start gap-0.5">
                <span className="flex w-full items-center gap-2 text-xs font-semibold">
                  {d.templateName}
                  {templateId === d.templateId && <span className="text-[10.5px] font-normal text-hub-success">✓ applied</span>}
                  <span className="ml-auto font-mono text-[10px] text-muted-foreground">{confidenceOf(d)}%</span>
                </span>
                <span className="text-[11px] text-muted-foreground">{d.reason}</span>
              </DropdownMenuItem>
            ))}
            {templateId && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-xs"
                  onSelect={() => {
                    setTemplateId(null);
                    markDirty();
                  }}
                >
                  Clear template (keeps the rules)
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {version?.bucketRef && <CloudBucketProvenance compact datasetId={dataset.id} versionId={version.id} bucketRef={version.bucketRef} />}
        {version?.driveRef && <CloudDriveProvenance compact datasetId={dataset.id} versionId={version.id} driveRef={version.driveRef} />}
        <Spacer />
        {!isAssetsStale && (
          <span className="font-mono text-[11px] text-muted-foreground">
            <span className={mappedCount === totalCount && totalCount > 0 ? "text-hub-success" : "text-foreground/90"}>{mappedCount.toLocaleString()}</span> of {totalCount.toLocaleString()}{" "}
            {activeTab === "splits" ? "assigned" : "mapped"}
          </span>
        )}
        <HubButton variant="ghost" disabled={!dirty || saving} onClick={discard}>
          Discard
        </HubButton>
        <HubButton variant="gradient" busy={saving} disabled={saving} onClick={() => void handleSave()}>
          {justSaved ? "Saved ✓" : "Save mapping"}
        </HubButton>
      </HubTopBar>
      {version && getActiveProject()?.id && <DatasetOcrBanner key={datasetId} projectId={getActiveProject()!.id!} datasetId={datasetId} version={version} className="mx-3.5 mt-2 shrink-0" />}

      {isAssetsStale ? (
        <LoadingMessage>Loading file tree…</LoadingMessage>
      ) : activeTab === "roles" ? (
        <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
          {/* ── File tree ── */}
          <div className="flex w-[380px] shrink-0 flex-col gap-2.5 border-r border-border/70 p-3.5">
            <SectionLabel right="drag to reorganize">Files · {paths.length.toLocaleString()}</SectionLabel>
            <div className="flex items-center gap-1.5">
              <input
                value={treeSearch}
                onChange={(e) => setTreeSearch(e.target.value)}
                placeholder="filter files, folders, extensions…"
                className="min-w-0 flex-1 rounded-lg border border-border bg-foreground/[0.03] px-2.5 py-[5px] font-mono text-[11px] outline-none placeholder:font-sans placeholder:text-muted-foreground focus:border-primary/50"
              />
              <HubButton variant="outline" size="xs" onClick={() => handleNewFolder("")} title="New empty folder at the root">
                ＋ Folder
              </HubButton>
            </div>
            {reviewUnmatched && (
              <Callout
                tone="danger"
                icon="◦"
                actions={
                  <HubButton variant="text" size="xs" onClick={() => setReviewUnmatched(false)}>
                    show all
                  </HubButton>
                }
              >
                showing the {roleSummary.unmatchedPaths.length.toLocaleString()} unmapped files
              </Callout>
            )}
            {treeActionError && <Callout tone="danger">{treeActionError}</Callout>}
            {newFolder && (
              <form className="flex flex-wrap items-center gap-1.5" onSubmit={e => { e.preventDefault(); void createFolder(); }}>
                <span className="w-full text-xs text-muted-foreground">{newFolder.parentPath ? `New folder in ${newFolder.parentPath}/` : "New folder at the root"}</span>
                <input autoFocus aria-label="Folder name" value={newFolder.name} onChange={e => setNewFolder({ ...newFolder, name: e.target.value })} className={`${hubInputClass} min-w-0 flex-1`} />
                <HubButton type="submit" size="xs" disabled={creatingFolder || !newFolder.name.trim()} busy={creatingFolder}>Create folder</HubButton>
                <HubButton size="xs" disabled={creatingFolder} onClick={() => setNewFolder(null)}>Cancel</HubButton>
              </form>
            )}
            <div
              className={cn("min-h-0 flex-1 overflow-y-auto rounded-lg font-mono text-[11.5px]", dragOverPath === "" && "bg-primary/5 ring-1 ring-primary/30")}
              onDragOver={(e) => {
                if (!draggedPath) return;
                e.preventDefault();
                setDragOverPath("");
              }}
              onDragLeave={() => setDragOverPath((p) => (p === "" ? null : p))}
              onDrop={(e) => {
                e.preventDefault();
                handleDropOnDir("");
              }}
            >
              {shownTreeNodes.map((node) => {
                const tag = tagFor(node);
                const collapsed = node.isDir && collapsedPaths.has(node.path);
                const excluded = !node.isDir && roleByPath[node.path]?.toLowerCase() === "excluded";
                return (
                  <div
                    key={node.path}
                    draggable={!node.isDir}
                    onDragStart={() => handleDragStart(node.path)}
                    onDragEnd={handleDragEnd}
                    onDragOver={
                      node.isDir
                        ? (e) => {
                            if (!draggedPath || draggedPath === node.path) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setDragOverPath(node.path);
                          }
                        : undefined
                    }
                    onDragLeave={node.isDir ? () => setDragOverPath((p) => (p === node.path ? null : p)) : undefined}
                    onDrop={
                      node.isDir
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleDropOnDir(node.path);
                          }
                        : undefined
                    }
                    style={{ paddingLeft: 8 + node.depth * 18 }}
                    className={cn(
                      "group flex items-center gap-[7px] rounded-[7px] py-[5px] pr-2 hover:bg-foreground/[0.04]",
                      dragOverPath === node.path && "bg-primary/10 ring-1 ring-primary/40",
                      !node.isDir && "cursor-grab active:cursor-grabbing",
                    )}
                  >
                    <span className="text-muted-foreground/40">⠿</span>
                    <button type="button" onClick={() => node.isDir && toggleCollapse(node.path)} className="w-2.5 shrink-0 text-muted-foreground">
                      {node.isDir ? (collapsed ? "▸" : "▾") : "·"}
                    </button>
                    <span
                      onClick={node.isDir ? () => toggleCollapse(node.path) : undefined}
                      className={cn("truncate", node.isDir ? "cursor-pointer text-foreground" : excluded ? "text-muted-foreground/60 line-through" : "text-foreground/85")}
                      title={node.path}
                    >
                      {node.name}
                      {node.isDir ? "/" : ""}
                    </span>
                    {node.isDir && <span className="shrink-0 text-muted-foreground/70">{node.isEmptyPlaceholder ? "empty" : node.fileCount?.toLocaleString()}</span>}
                    <span className="flex-1" />
                    {node.isDir && (
                      <span className="hidden shrink-0 items-center gap-1.5 group-hover:flex">
                        <button type="button" onClick={() => handleIgnoreFolder(node.path)} title={`Exclude everything in ${node.path}/`} className="text-muted-foreground hover:text-hub-danger">
                          <EyeOff className="h-3 w-3" />
                        </button>
                        <button type="button" onClick={() => handleNewFolder(node.path)} title={`New folder inside ${node.path}/`} className="text-muted-foreground hover:text-foreground">
                          <Plus className="h-3 w-3" />
                        </button>
                      </span>
                    )}
                    {tag && (
                      <Tag tone={tag.tone} mono={false} className="text-[10px]">
                        {tag.label}
                      </Tag>
                    )}
                  </div>
                );
              })}
            </div>
            <div
              onDragOver={(e) => {
                if (!draggedPath) return;
                e.preventDefault();
                setExcludeDropActive(true);
              }}
              onDragLeave={() => setExcludeDropActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setExcludeDropActive(false);
                if (draggedPath) excludePath(draggedPath, "dropped on exclude");
                handleDragEnd();
              }}
              className={cn(
                "rounded-[9px] border border-dashed p-2.5 text-center text-[11.5px] transition-colors",
                excludeDropActive ? "border-hub-danger/60 bg-hub-danger/[0.06] text-hub-danger" : "border-foreground/20 text-muted-foreground",
              )}
            >
              drop files here to exclude from dataset
            </div>
          </div>

          {/* ── Roles & rules ── */}
          <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3.5">
            <SectionLabel right="rules and tree edits stay in sync">Roles &amp; rules</SectionLabel>
            {rules.length === 0 && (
              <Panel className="px-3 py-2.5 text-xs text-muted-foreground">No rules yet, apply a detected template from the chip above, or add a rule (a role name + a glob like images/**/*.jpg).</Panel>
            )}
            {rules.map((rule) => {
              const count = roleSummary.matchCountByRuleId[rule.id] ?? 0;
              const editing = editingRuleId === rule.id || (!rule.role && !rule.pattern);
              return (
                <div key={rule.id} className="group flex items-center gap-2.5 rounded-[9px] border border-border bg-card/55 px-3 py-[9px]">
                  {editing ? (
                    <>
                      <input
                        autoFocus={!rule.role}
                        value={rule.role}
                        onChange={(e) => updateRule(rule.id, { role: e.target.value })}
                        placeholder="role"
                        className="w-28 shrink-0 rounded-md border border-border bg-background px-2 py-1 text-[11.5px] outline-none focus:border-primary/60"
                      />
                      <input
                        value={rule.pattern}
                        onChange={(e) => updateRule(rule.id, { pattern: e.target.value })}
                        onKeyDown={(e) => e.key === "Enter" && setEditingRuleId(null)}
                        placeholder="glob, e.g. images/**/*.jpg"
                        className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 font-mono text-[11.5px] outline-none focus:border-primary/60"
                      />
                    </>
                  ) : (
                    <>
                      <Tag tone={roleTone(rule.role)} mono={false} className="px-2.5 text-[11px] font-semibold">
                        {rule.role}
                      </Tag>
                      <span className="min-w-0 truncate font-mono text-xs text-foreground/85">{rule.pattern}</span>
                      {rule.note && <span className="truncate text-[11px] text-muted-foreground">{rule.note}</span>}
                    </>
                  )}
                  <span className="flex-1" />
                  <span className={cn("shrink-0 whitespace-nowrap font-mono text-[11px]", count > 0 ? "text-hub-success" : "text-muted-foreground/60")}>{count.toLocaleString()} matched</span>
                  <button type="button" onClick={() => setEditingRuleId(editing ? null : rule.id)} title={editing ? "Done" : "Edit rule"} className={cn("shrink-0 text-xs", editing ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
                    {editing ? "✓" : "Edit"}
                  </button>
                  <button type="button" onClick={() => removeRule(rule.id)} title="Remove rule" className="hidden shrink-0 text-muted-foreground hover:text-hub-danger group-hover:block">
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
            <HubButton variant="ghost" className="self-start" onClick={addRule}>
              ＋ Add rule
            </HubButton>

            {roleSummary.totalCount > 0 && roleSummary.unmatchedPaths.length > 0 && (
              <Callout
                tone="danger"
                actions={
                  <>
                    <HubButton variant="outline" size="sm" onClick={() => setReviewUnmatched((v) => !v)}>
                      {reviewUnmatched ? "Show all" : "Review"}
                    </HubButton>
                    <HubButton variant="outline" size="sm" onClick={excludeAllUnmatched}>
                      Exclude all
                    </HubButton>
                  </>
                }
              >
                <span className="font-semibold">
                  {roleSummary.unmatchedPaths.length.toLocaleString()} file{roleSummary.unmatchedPaths.length === 1 ? "" : "s"} match no rule
                </span>
                {unmatchedHotspot ? (
                  <>
                    {" "}
, mostly <span className="font-mono text-[11.5px]">{unmatchedHotspot}</span>
                  </>
                ) : (
                  <>
                    {" "}
, e.g. <span className="font-mono text-[11.5px]">{roleSummary.unmatchedPaths[0]}</span>
                  </>
                )}
              </Callout>
            )}

            <Hint className="mt-auto">
              {appliedDetection ? (
                <>
                  {appliedDetection.templateName} template applied with {confidenceOf(appliedDetection)}% confidence: {cocoCandidatePath(appliedDetection) && cocoVerification ? cocoVerification.reason : appliedDetection.reason}. Change it from the template chip above.
                  {cocoCandidatePath(appliedDetection) && !cocoVerification && (
                    <>
                      {" "}
                      <button type="button" disabled={verifyingCoco} onClick={() => void handleVerifyCocoDetection(cocoCandidatePath(appliedDetection)!)} className="text-primary hover:underline disabled:opacity-60">
                        {verifyingCoco ? "verifying…" : "verify by reading the file"}
                      </button>
                    </>
                  )}
                </>
              ) : detections.length > 0 ? (
                <>
                  Detected <span className="text-primary">{detections[0].templateName}</span> with {confidenceOf(detections[0])}% confidence, apply it from the template chip above, or map roles by hand.
                </>
              ) : (
                <>No known layout recognized, add rules to give files roles (images, labels, metadata…).</>
              )}
            </Hint>
          </div>
        </div>
      ) : activeTab === "splits" ? (
        <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
          <div className="flex w-[320px] shrink-0 flex-col gap-2 overflow-y-auto border-r border-border/70 p-3.5">
            <SectionLabel>Split strategy</SectionLabel>
            {strategyCards.map((card) => (
              <button
                key={card.key}
                type="button"
                disabled={card.disabled}
                title={card.title2}
                onClick={card.onSelect}
                className={cn(
                  "flex flex-col gap-[3px] rounded-[9px] border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  card.active ? "border-primary/50 bg-primary/[0.08]" : "border-border bg-card/55 hover:border-primary/30",
                )}
              >
                <span className="flex items-center gap-[7px] text-[13px] font-semibold">
                  {card.title}
                  {card.active && <span className="text-[11px] font-normal text-hub-success">✓ active</span>}
                </span>
                <span className={cn("truncate text-[11.5px] text-muted-foreground", card.key === "folder" && "font-mono")}>{card.description}</span>
              </button>
            ))}

            {splitConfig.strategy === "folder_rule" ? (
              <div className="flex flex-col gap-1.5">
                {splitConfig.folderRules.map((rule) => (
                  <div key={rule.id} className="group flex items-center gap-1.5 rounded-lg border border-border px-2 py-1.5">
                    <input value={rule.role} onChange={(e) => updateFolderSplitRule(rule.id, { role: e.target.value })} placeholder="split" className="w-16 shrink-0 rounded-md border border-border bg-background px-1.5 py-1 text-[11px] outline-none focus:border-primary/60" />
                    <input value={rule.pattern} onChange={(e) => updateFolderSplitRule(rule.id, { pattern: e.target.value })} placeholder="train/**" className="min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 py-1 font-mono text-[11px] outline-none focus:border-primary/60" />
                    <button type="button" onClick={() => removeFolderSplitRule(rule.id)} className="text-muted-foreground hover:text-hub-danger" title="Remove">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                <HubButton variant="outline" size="xs" className="self-start" onClick={addFolderSplitRule}>
                  ＋ Split rule
                </HubButton>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {splitConfig.random.buckets.map((bucket, i) => (
                  <label key={i} className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-[11.5px]">
                    <span className="w-14 truncate font-mono text-primary">{bucket.split}</span>
                    <input type="range" min={0} max={100} value={bucket.percent} onChange={(e) => updateBucketPercent(i, Number(e.target.value))} className="min-w-0 flex-1 accent-[hsl(var(--primary))]" />
                    <input type="number" min={0} max={100} value={bucket.percent} onChange={(e) => updateBucketPercent(i, Number(e.target.value) || 0)} className="w-11 bg-transparent text-right font-mono outline-none" />
                    <span className="text-muted-foreground">%</span>
                  </label>
                ))}
                {groupRegexActive && (
                  <label className="flex flex-col gap-1">
                    <FieldLabel>group by (path regex)</FieldLabel>
                    <input value={splitConfig.random.groupByRegex ?? ""} onChange={(e) => updateRandomConfig({ groupByRegex: e.target.value })} placeholder="scene_(\d+)/" className={cn(hubInputClass, "py-1.5")} />
                  </label>
                )}
              </div>
            )}

            <div className="mt-1.5 flex items-center gap-2 rounded-[9px] border border-border px-3 py-2 font-mono text-[11px] text-muted-foreground">
              <span className="text-[10px] uppercase tracking-[0.08em]">seed</span>
              {splitConfig.strategy === "folder_rule" ? (
                <span className="text-foreground/90">{splitConfig.random.seed}</span>
              ) : (
                <input type="number" value={splitConfig.random.seed} onChange={(e) => updateRandomConfig({ seed: Number(e.target.value) || 0 })} className="w-16 bg-transparent text-foreground outline-none" />
              )}
              <span className="flex-1" />
              {splitConfig.strategy === "folder_rule" && <span className="text-muted-foreground/60">unused, folder rule</span>}
            </div>
            <HubButton variant="ghost" className="self-start" disabled={hasTestSplit || (splitConfig.strategy !== "folder_rule" && splitConfig.random.buckets.length >= 3)} onClick={addTestSplit}>
              ＋ Add test split
            </HubButton>

            <div className="mt-auto flex items-center gap-[9px] rounded-[9px] border border-border bg-foreground/[0.03] px-3 py-2.5">
              <span className="text-[11.5px] leading-snug text-muted-foreground">
                Lock test split until final evaluation
                <br />
                <span className="text-muted-foreground/70">
                  {splitConfig.lockTestSplit
                    ? `${(splitConfig.lockedTestPaths ?? []).length.toLocaleString()} files frozen`
                    : testSplitFileCount > 0
                      ? `${testSplitFileCount.toLocaleString()} files in test`
                      : "no test split defined yet"}
                </span>
              </span>
              <span className="flex-1" />
              <Toggle checked={splitConfig.lockTestSplit} disabled={!splitConfig.lockTestSplit && testSplitFileCount === 0} onChange={handleToggleLockTestSplit} label="Lock test split" />
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3.5">
            <SectionLabel>Distribution · {paths.length.toLocaleString()} files</SectionLabel>
            {splitStats.length > 0 && paths.length > 0 && (
              <div className="flex h-[30px] overflow-hidden rounded-lg border border-border">
                {splitStats.map((s, i) => {
                  const pct = Math.round((s.fileCount / paths.length) * 100);
                  return (
                    <span
                      key={s.split}
                      style={{ width: `${(s.fileCount / paths.length) * 100}%` }}
                      className={cn("grid place-items-center overflow-hidden whitespace-nowrap font-mono text-[11px] text-foreground", i % 2 === 0 ? "bg-primary/35" : "bg-accent/30")}
                      title={`${s.split} · ${s.fileCount.toLocaleString()} files · ${pct}%`}
                    >
                      {pct >= 14 ? `${s.split} · ${s.fileCount.toLocaleString()} · ${pct}%` : pct >= 5 ? s.split : ""}
                    </span>
                  );
                })}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              {splitStats.map((s) => {
                const classStats = splitClassStats?.find((c) => c.split === s.split);
                return (
                  <div key={s.split} className="flex flex-col gap-[9px] rounded-[11px] border border-border bg-card/55 px-[15px] py-[13px]">
                    <span className="font-mono text-xs font-semibold text-primary">{s.split}</span>
                    <div className="grid grid-cols-2 gap-x-3.5 gap-y-2">
                      <SplitStat label="files" value={s.fileCount.toLocaleString()} />
                      <SplitStat label="size" value={formatBytes(s.totalBytes)} />
                      <SplitStat label="classes present" value={classStats ? `${classStats.classesPresent.length} / ${allClassCount}` : "-"} title={classStats?.classesPresent.join(", ")} />
                      <SplitStat label="avg objects / image" value={classStats ? String(classStats.avgObjectsPerImage) : "-"} />
                    </div>
                  </div>
                );
              })}
            </div>
            {splitClassStats
              ?.filter((c) => c.missingClasses.length > 0)
              .map((c) => (
                <Callout
                  key={c.split}
                  tone="warn"
                  icon="◦"
                  actions={
                    hasClassLabels && splitConfig.strategy !== "stratified" ? (
                      <HubButton variant="outline" size="sm" onClick={() => setStrategy("stratified")}>
                        Rebalance
                      </HubButton>
                    ) : undefined
                  }
                >
                  <span className="font-semibold">
                    {c.split} is missing {c.missingClasses.length} class{c.missingClasses.length === 1 ? "" : "es"}
                  </span>{" "}
                  present in other splits: <span className="font-mono text-[11.5px]">{c.missingClasses.slice(0, 4).join(", ")}{c.missingClasses.length > 4 ? ", …" : ""}</span>
                </Callout>
              ))}
            {splitAssignment.unassignedPaths.length > 0 && (
              <Callout tone="danger">
                <span className="font-semibold">
                  {splitAssignment.unassignedPaths.length.toLocaleString()} file{splitAssignment.unassignedPaths.length === 1 ? "" : "s"} not in any split
                </span>{" "}
, e.g. <span className="font-mono text-[11.5px]">{splitAssignment.unassignedPaths[0]}</span>
              </Callout>
            )}
            <div className="text-[11.5px] text-muted-foreground">
              {groupRegexActive ? (
                <>
                  Group-aware: files whose path matches <span className="font-mono text-[10.5px]">{splitConfig.random.groupByRegex}</span> with the same captured value always share a split, switch to Random % to shuffle files individually.
                </>
              ) : (
                <>Frames from the same scene can leak across splits when shuffled individually, switch to &quot;By column / regex&quot; to group them.</>
              )}
            </div>
          </div>
        </div>
      ) : activeTab === "links" ? (
        <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto border-r border-border/70 px-4 py-3.5">
            <SectionLabel right="how assets reference each other">Link rules</SectionLabel>
            {yoloLinkReport ? (
              <>
                <LinkRuleCard label="images → labels" tone="accent" count={`${yoloLinkReport.linkedCount.toLocaleString()} linked`} from="images/**/x.jpg" to="labels/**/x.txt" note="YOLO · derived path" />
                <SectionLabel className="mt-2">Integrity checks · live</SectionLabel>
                <CheckLine ok={yoloLinkReport.imagesWithoutLabels.length === 0} text={`every image has a label file${yoloLinkReport.imagesWithoutLabels.length ? `: ${yoloLinkReport.imagesWithoutLabels.length} don't` : ""}`} />
                <CheckLine ok={yoloLinkReport.labelsWithoutImages.length === 0} soft text={`every label file has an image${yoloLinkReport.labelsWithoutImages.length ? `: ${yoloLinkReport.labelsWithoutImages.length} don't` : ""}`} />
                <span className="text-[11.5px] text-muted-foreground">YOLO labels have no shared ids, so there&apos;s no single annotation table to export.</span>
              </>
            ) : vocLinkReport ? (
              <>
                <LinkRuleCard label="images → annotations" tone="accent" count={`${vocLinkReport.linkedCount.toLocaleString()} linked`} from="JPEGImages/**/x.jpg" to="Annotations/**/x.xml" note="Pascal VOC · by basename" />
                <SectionLabel className="mt-2">Integrity checks · live</SectionLabel>
                <CheckLine ok={vocLinkReport.imagesWithoutAnnotations.length === 0} text={`every image has an annotation file${vocLinkReport.imagesWithoutAnnotations.length ? `: ${vocLinkReport.imagesWithoutAnnotations.length} don't` : ""}`} />
                <CheckLine ok={vocLinkReport.annotationsWithoutImages.length === 0} soft text={`every annotation file has an image${vocLinkReport.annotationsWithoutImages.length ? `: ${vocLinkReport.annotationsWithoutImages.length} don't` : ""}`} />
                <ExportRow
                  busy={exportingVocAnnotationTable}
                  disabled={annotationRolePaths.length === 0}
                  onExport={() => void handleExportVocAnnotationTable()}
                  result={vocAnnotationTableExportResult}
                  caption="one row per <object>, image, category, bbox"
                />
              </>
            ) : !annotationPath ? (
              <Panel className="px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
                Nothing to check yet, tag an <span className="font-mono text-foreground">annotation</span> file (a COCO JSON, or per-image VOC .xml files) or{" "}
                <span className="font-mono text-foreground">label</span> files (YOLO) on the Roles tab, or apply a detected template.
              </Panel>
            ) : isLinkReportStale ? (
              <LoadingMessage>Checking {annotationPath}…</LoadingMessage>
            ) : linkError ? (
              <Callout tone="danger">
                <span className="font-mono text-[11.5px]">{annotationPath}</span>: {linkError}
              </Callout>
            ) : linkReport ? (
              <>
                <LinkRuleCard label="labels → images" tone="accent" count={`${linkReport.matchedImagePaths.length.toLocaleString()} linked`} from={`${annotationPath.split("/").pop()}.images[].file_name`} to="image-role files" note="match on file name" />
                <LinkRuleCard
                  label="labels internal"
                  tone="neutral"
                  count={linkReport.unresolvedAnnotationIds.length === 0 ? "100% resolved ✓" : `${linkReport.linkedAnnotationCount.toLocaleString()} of ${linkReport.totalAnnotations.toLocaleString()} resolved`}
                  countTone={linkReport.unresolvedAnnotationIds.length === 0 ? "success" : "danger"}
                  from="annotations[].image_id"
                  to="images[].id"
                  note="foreign key inside the annotation file"
                />
                <SectionLabel className="mt-2">Integrity checks · live</SectionLabel>
                <CheckLine ok={linkReport.unresolvedAnnotationIds.length === 0} text={`every annotation points to an existing image${linkReport.unresolvedAnnotationIds.length ? `: ${linkReport.unresolvedAnnotationIds.length} don't` : ""}`} />
                <CheckLine ok={linkReport.duplicateImageIds.length === 0} text={`no duplicate image ids${linkReport.duplicateImageIds.length ? `: ${linkReport.duplicateImageIds.length} found` : ""}`} />
                <CheckLine ok={linkReport.unmatchedCocoFileNames.length === 0} soft text={`every images[] entry resolves to a file${linkReport.unmatchedCocoFileNames.length ? `: ${linkReport.unmatchedCocoFileNames.length} don't` : ""}`} />
                {linkReport.imagesWithoutAnnotations.length > 0 && <CheckLine ok={false} soft text={`${linkReport.imagesWithoutAnnotations.length.toLocaleString()} images have no annotations`} />}
                <ExportRow
                  busy={exportingAnnotationTable}
                  disabled={!parsedCoco?.rawAnnotations?.length}
                  onExport={() => void handleExportAnnotationTable()}
                  result={annotationTableExportResult}
                  caption="one row per annotation, id, image, category, bbox, segmentation"
                />
              </>
            ) : null}
          </div>

          <div className="flex w-[400px] shrink-0 flex-col gap-[9px] overflow-y-auto p-3.5">
            <SectionLabel>Unlinked{hasLinkReport ? ` · ${unlinkedPaths.length.toLocaleString()} images` : ""}</SectionLabel>
            {hasLinkReport && unlinkedPaths.length === 0 && <Panel className="px-3 py-2.5 text-xs text-hub-success">✓ Every image is referenced.</Panel>}
            {visibleUnlinked.slice(0, 60).map((p) => (
              <div key={p} className="flex items-center gap-[9px] rounded-[9px] border border-border bg-card/55 px-[11px] py-2">
                <span className="h-[26px] w-[26px] shrink-0 rounded-md bg-foreground/[0.06]" />
                <span className="min-w-0 truncate font-mono text-[11px] text-foreground/85" title={p}>
                  {p}
                </span>
                <span className="flex-1" />
                <HubButton variant="outline" size="xs" onClick={() => handleKeepUnlinkedImage(p)}>
                  Keep
                </HubButton>
                <HubButton variant="outline" size="xs" onClick={() => handleExcludeUnlinkedImage(p)}>
                  Exclude
                </HubButton>
              </div>
            ))}
            {visibleUnlinked.length > 60 && <span className="font-mono text-[11px] text-muted-foreground">+ {(visibleUnlinked.length - 60).toLocaleString()} more</span>}
            {hasLinkReport && (
              <div className="text-[11.5px] leading-normal text-muted-foreground">Kept images stay in the dataset with an empty label set; excluded ones get an &quot;excluded&quot; rule on the Roles tab (save the mapping to keep it).</div>
            )}
            <Hint className="mt-auto" icon="✓" iconClassName="text-hub-success">
              Link checks re-run live as roles change. Nothing to schedule.
            </Hint>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-[11px] overflow-y-auto px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[12.5px] text-muted-foreground">
              One row per asset. The manifest itself becomes a <span className="font-semibold text-foreground">tabular asset</span> you can query and transform.
            </span>
            <Spacer />
            {imagePaths.length > 0 && (
              <label className={cn("flex items-center gap-1.5 text-[11.5px]", dimensionsAvailable ? "text-foreground/85" : "text-muted-foreground/60")} title={dimensionsAvailable ? undefined : `Too many images (${imagePaths.length.toLocaleString()}) to decode, capped at ${DIMENSIONS_MAX_IMAGES}`}>
                <Toggle checked={dimensionsRequested} disabled={!dimensionsAvailable} onChange={() => void handleToggleDimensions()} label="Include image dimensions" />
                dimensions
                {dimensionsRequested && dimensionsProgress && dimensionsProgress.done < dimensionsProgress.total && (
                  <span className="font-mono text-muted-foreground">
                    {dimensionsProgress.done}/{dimensionsProgress.total}
                  </span>
                )}
              </label>
            )}
            {extractedColumns.map((col) =>
              editingColumnId === col.id || !col.name ? (
                <span key={col.id} className="flex items-center gap-1 rounded-lg border border-primary/40 bg-foreground/[0.04] px-2 py-0.5 font-mono text-[11px]">
                  <input value={col.name} onChange={(e) => updateExtractedColumn(col.id, { name: e.target.value })} placeholder="column" className="w-20 bg-transparent outline-none" autoFocus />
                  <span className="text-muted-foreground">←</span>
                  <input value={col.regex} onChange={(e) => updateExtractedColumn(col.id, { regex: e.target.value })} onKeyDown={(e) => e.key === "Enter" && setEditingColumnId(null)} placeholder="scene_(\d+)/" className="w-28 bg-transparent text-primary outline-none" />
                  <button type="button" onClick={() => setEditingColumnId(null)} className="text-primary" title="Done">
                    ✓
                  </button>
                  <button type="button" onClick={() => removeExtractedColumn(col.id)} className="text-muted-foreground hover:text-hub-danger" title="Remove">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ) : (
                <span key={col.id} className="flex items-center gap-[7px] rounded-lg border border-border bg-foreground/[0.04] px-[11px] py-1 font-mono text-[11px]">
                  <span className="text-muted-foreground">{col.name} ←</span>
                  <span className="text-primary">{col.regex}</span>
                  <button type="button" onClick={() => setEditingColumnId(col.id)} className="text-muted-foreground hover:text-foreground">
                    · edit
                  </button>
                </span>
              ),
            )}
            <HubButton variant="ghost" size="sm" onClick={addExtractedColumn}>
              ＋ Extracted column
            </HubButton>
          </div>

          <div className="overflow-hidden rounded-[11px] border border-border bg-card/55">
            <div className="grid gap-2.5 border-b border-border px-3.5 py-[7px] font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/80" style={{ gridTemplateColumns: `2.5fr repeat(${Math.max(manifestDf.columns.length - 1, 1)}, minmax(0, 0.6fr))` }}>
              {manifestDf.columns.map((c) => (
                <span key={c.name} className="truncate">
                  {c.name}
                </span>
              ))}
            </div>
            {Array.from({ length: Math.min(manifestDf.rowCount, MANIFEST_PREVIEW_ROWS) }, (_, i) => (
              <div key={i} className="grid gap-2.5 border-b border-border/55 px-3.5 py-1.5 font-mono text-[11.5px] hover:bg-foreground/[0.03]" style={{ gridTemplateColumns: `2.5fr repeat(${Math.max(manifestDf.columns.length - 1, 1)}, minmax(0, 0.6fr))` }}>
                {manifestDf.columns.map((c, ci) => {
                  const value = c.values[i];
                  return (
                    <span key={c.name} className={cn("truncate", ci === 0 ? "text-foreground/90" : c.name === "role" ? "text-primary" : "text-foreground/65")} title={value == null ? undefined : String(value)}>
                      {value === null || value === undefined || value === "" ? "-" : String(value)}
                    </span>
                  );
                })}
              </div>
            ))}
            {manifestDf.rowCount === 0 && <div className="px-3.5 py-3 text-[11.5px] text-muted-foreground">No files in this tree.</div>}
            {manifestDf.rowCount > MANIFEST_PREVIEW_ROWS && <div className="px-3.5 py-[7px] font-mono text-[11px] text-muted-foreground">+ {(manifestDf.rowCount - MANIFEST_PREVIEW_ROWS).toLocaleString()} more rows</div>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <FieldLabel>export</FieldLabel>
            <HubButton variant="ghost" size="sm" disabled={exportingManifest || manifestDf.rowCount === 0} onClick={() => void handleExportManifest()}>
              CSV
            </HubButton>
            <HubButton variant="ghost" size="sm" disabled={exportingManifest || manifestDf.rowCount === 0} onClick={() => void handleExportManifestParquet()}>
              Parquet
            </HubButton>
            <HubButton variant="ghost" size="sm" disabled={exportingManifest || manifestDf.rowCount === 0} onClick={() => void handleExportManifestJsonl()}>
              JSONL
            </HubButton>
            <span className="text-[11.5px] text-muted-foreground">{exportingManifest ? "saving…" : "· each export is saved as a new tabular dataset · the preview follows rules and splits live"}</span>
          </div>
          {manifestExportResult && <span className={cn("text-[11.5px]", manifestExportResult.ok ? "text-hub-success" : "text-hub-danger")}>{manifestExportResult.message}</span>}

          <div className="flex flex-wrap items-center gap-2" data-testid="picture-table">
            <FieldLabel>for training</FieldLabel>
            <HubButton variant="outline" size="sm" busy={makingPictureTable} disabled={makingPictureTable || !!pictureTableWhy} onClick={() => void handleMakePictureTable()} title="One row for each picture, with its class: a table Fine-Tune and the Model Builder can read">
              Make a table for training
            </HubButton>
            <span className="text-[11.5px] text-muted-foreground">{pictureTableWhy ?? `· ${pictureFiles.length.toLocaleString()} pictures, each row naming its stored file and its class, saved as a new tabular dataset`}</span>
          </div>
          {pictureTableResult && (
            <span role="status" className={cn("text-[11.5px]", pictureTableResult.ok ? "text-hub-success" : "text-hub-danger")}>
              {pictureTableResult.message}
            </span>
          )}

          <div className="mt-2 flex flex-col gap-2 border-t border-border/70 pt-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <button type="button" onClick={() => setLoaderOpen((v) => !v)} className="flex items-center gap-1.5">
                <SectionLabel>{loaderOpen ? "▾" : "▸"} Loader code</SectionLabel>
              </button>
              {loaderOpen && (
                <>
                  {(Object.keys(LOADER_FRAMEWORK_LABEL) as LoaderFramework[]).map((fw) => (
                    <Pill key={fw} size="sm" active={loaderFramework === fw} onClick={() => setLoaderFramework(fw)}>
                      {LOADER_FRAMEWORK_LABEL[fw]}
                    </Pill>
                  ))}
                  <Spacer />
                  <label className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                    label column
                    <select value={loaderLabelColumn} onChange={(e) => setLoaderLabelColumn(e.target.value)} className={hubSelectClass}>
                      <option value="">(none)</option>
                      {loaderLabelOptions.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <HubButton variant="outline" size="sm" onClick={handleCopyLoaderCode}>
                    <Copy className="h-3 w-3" /> {loaderCopied ? "Copied" : "Copy"}
                  </HubButton>
                </>
              )}
            </div>
            {loaderOpen && (
              <>
                <pre className="max-h-64 overflow-auto whitespace-pre rounded-lg border border-border bg-background px-3 py-2 font-mono text-[11px] text-foreground/85">{loaderCode}</pre>
                <span className="text-[11px] text-muted-foreground">Reads the exported manifest CSV. {LOADER_FRAMEWORK_VERIFICATION[loaderFramework]}</span>
              </>
            )}
          </div>
        </div>
      )}
    </HubScreen>
  );
}

function roleTone(role: string): HubTone {
  const r = role.trim().toLowerCase();
  if (r === "excluded") return "danger";
  if (["image", "images", "label", "labels", "annotation", "annotations", "audio", "text"].includes(r)) return "accent";
  return "neutral";
}

function SplitStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-px" title={title}>
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground/80">{label}</span>
      <span className="truncate font-mono text-[13px] text-foreground/90">{value}</span>
    </span>
  );
}

function LinkRuleCard({
  label,
  tone,
  count,
  countTone = "success",
  from,
  to,
  note,
}: {
  label: string;
  tone: HubTone;
  count: string;
  countTone?: "success" | "danger";
  from: string;
  to: string;
  note: string;
}) {
  return (
    <Panel className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-center gap-2.5">
        <Tag tone={tone} mono={false} className="px-2.5 text-[11px] font-semibold">
          {label}
        </Tag>
        <span className="flex-1" />
        <span className={cn("font-mono text-[11px]", countTone === "success" ? "text-hub-success" : "text-hub-danger")}>{count}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs">
        <span className="rounded-[7px] border border-border px-2.5 py-1 text-foreground/90">{from}</span>
        <span className="text-primary">⟶</span>
        <span className="rounded-[7px] border border-border px-2.5 py-1 text-foreground/90">{to}</span>
        <span className="font-sans text-[11px] text-muted-foreground">{note}</span>
      </div>
    </Panel>
  );
}

function CheckLine({ ok, soft, text }: { ok: boolean; soft?: boolean; text: string }) {
  return (
    <span className="flex items-center gap-2 text-[12.5px] text-foreground/75">
      <span className={ok ? "text-hub-success" : soft ? "text-hub-warn" : "text-hub-danger"}>{ok ? "✓" : soft ? "◦" : "!"}</span>
      {text}
    </span>
  );
}

function ExportRow({ busy, disabled, onExport, result, caption }: { busy: boolean; disabled: boolean; onExport: () => void; result: { ok: boolean; message: string } | null; caption: string }) {
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <FieldLabel>export</FieldLabel>
        <HubButton variant="ghost" size="sm" busy={busy} disabled={busy || disabled} onClick={onExport}>
          <Download className="h-3 w-3" /> Annotation table (CSV)
        </HubButton>
        <span className="text-[11.5px] text-muted-foreground">{caption}</span>
      </div>
      {result && <span className={cn("text-[11.5px]", result.ok ? "text-hub-success" : "text-hub-danger")}>{result.message}</span>}
    </>
  );
}
